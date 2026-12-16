/**
 * The git pre-push hook of task status sync (arc-0008 §8.7, api-0004 §6.6), as two install parts:
 *   git           `<common dir>/hooks/pre-push` of a linked repository (all its worktrees share it)
 *   git-template  `~/.good7ob/git-template` + global `init.templateDir`, for repositories created later (--git-template)
 *
 * What happens with a pre-push that is there already:
 *   written by pre-commit or prek  ours goes to `pre-push.legacy`, which they run; a hook already there stays, alone
 *   a shell script that surely does the same under another name (foreignHook.ts)  renamed to `pre-push.good7ob-prev`;
 *     our script runs it first with the same arguments and stdin, and its exit code stands
 *   anything else, and `core.hooksPath`  left alone; the person gets a snippet to add
 *
 * Whether a file is ours is read from the file alone: the script carries a hash of the rest of itself, so a script of an
 * older version can be updated and removed without the manifest, and one that somebody edited is neither overwritten nor
 * deleted.
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Advice, GENERATED_LINE, adviceFor, safeToRename } from './foreignHook';
import type { HooksDeps, HooksOptions, PartResult } from './install';
import { InstallManifest, ensureDir } from './manifest';

const HOOK = 'pre-push';
export const PRE_PUSH_MARKER = '# good7ob:task-sync pre-push v1';
export const PREV_SUFFIX = '.good7ob-prev';
const TMP_SUFFIX = '.good7ob-tmp';
/** Where pre-commit and prek move an existing hook, which they then run from their own. */
const LEGACY = `${HOOK}.legacy`;
/** Where lefthook moves it; it does not run it. */
const OLD = `${HOOK}.old`;
const VERSION = 1;

/**
 * api-0004 §6.6, with three changes: the trailing `x` keeps the stdin byte for byte (`$(…)` drops trailing newlines, and
 * an empty push would hand the old hook a blank line); run as `pre-push.legacy`, so by pre-commit or prek, a hook of
 * theirs in `prev` is left out (the two would call each other, and they refuse the push over it); and what a CLI
 * that cannot start prints (no node on this PATH) is dropped instead of showing on every push.
 */
export function prePushScript(cli: string): string {
  return signed(`#!/bin/sh
${PRE_PUSH_MARKER}
input=$(cat; printf x)
input=\${input%x}
prev="$(dirname "$0")/${HOOK}${PREV_SUFFIX}"
case "$0" in *.legacy) grep -Eq '${GENERATED_LINE}' "$prev" 2>/dev/null && prev= ;; esac
if [ -x "$prev" ]; then
  printf '%s' "$input" 2>/dev/null | "$prev" "$@" || exit $?
fi
command -v ${cli} >/dev/null 2>&1 || exit 0
out=$(printf '%s' "$input" 2>/dev/null | ${cli} agent hook git-pre-push "$@" 2>&1) && [ -n "$out" ] && printf '%s\\n' "$out" >&2
exit 0
`);
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const MARKER_LINE = /^# good7ob:task-sync pre-push v(\d+)$/m;
const CHECK_LINE = /^# self-check ([0-9a-f]{64})\n/m;

/** Adds, below the marker, the hash of everything else in the script. */
export const signed = (text: string) => text.replace(MARKER_LINE, (marker) => `${marker}\n# self-check ${sha256(text)}`);

/** Written by this tool, by any version of it and for any --cli, and not edited since. */
const untouched = (text: string) => MARKER_LINE.test(text) && CHECK_LINE.exec(text)?.[1] === sha256(text.replace(CHECK_LINE, ''));
const versionOf = (text: string) => Number(MARKER_LINE.exec(text)?.[1] ?? VERSION);

// ---- the repository ----------------------------------------------------------------------------------------------

export function repoRootOf(cwd: string, git: HooksDeps['git']): string | undefined {
  const r = git(['rev-parse', '--show-toplevel'], cwd);
  return r.status === 0 ? r.stdout.trim() || cwd : undefined;
}

export function mappedProject(cwd: string, git: HooksDeps['git']): string | undefined {
  const r = git(['config', '--local', '--get', 'good7ob.projectId'], cwd);
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Is the hooks directory a link to somewhere outside the .git directory (the repository's own versioned files, say)? */
function leadsOutside(dir: string, common: string): boolean {
  if (!exists(dir)) return false;
  try {
    const rel = path.relative(fs.realpathSync(common), fs.realpathSync(dir));
    return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  } catch {
    return true; // a dangling link
  }
}

/**
 * The shared hooks directory. `hooksPath` is set when the hooks git runs are not ours to change: `core.hooksPath` (any
 * level) names another directory, or `dir` itself is a link out of .git (`linked`; then nothing in it is touched).
 */
export function hooksDirOf(cwd: string, git: HooksDeps['git']): { root: string; dir: string; hooksPath?: string; linked?: boolean } | { skip: string } {
  const root = repoRootOf(cwd, git);
  const common = root && git(['rev-parse', '--git-common-dir'], root);
  if (!root || !common || common.status !== 0) return { skip: '不是 git 仓库' };
  const gitDir = path.resolve(root, common.stdout.trim());
  const dir = path.join(gitDir, 'hooks');
  const linked = leadsOutside(dir, gitDir);
  const conf = git(['config', '--type=path', '--get', 'core.hooksPath'], root);
  const configured = conf.status === 0 ? path.resolve(root, conf.stdout.trim()) : undefined;
  if (configured && real(configured) !== real(dir)) return { root, dir, hooksPath: configured, linked };
  return linked ? { root, dir, hooksPath: dir, linked } : { root, dir };
}

// ---- files -------------------------------------------------------------------------------------------------------

const readBytes = (f: string) => {
  try {
    return fs.readFileSync(f);
  } catch {
    return null;
  }
};

/** lstat, so a dangling symlink counts as there. */
function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

type Owner = 'none' | 'ours' | 'edited' | 'foreign';

function ownerOf(file: string): { owner: Owner; text: string } {
  if (!exists(file)) return { owner: 'none', text: '' };
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch {
    return { owner: 'foreign', text }; // dangling symlink, unreadable
  }
  return { owner: untouched(text) ? 'ours' : MARKER_LINE.test(text) ? 'edited' : 'foreign', text };
}

/**
 * Puts the script in place through a temporary file. With `moveTo`, the file there now is renamed first, and back again
 * when the script cannot follow.
 */
function placeScript(file: string, text: string, m: InstallManifest, moveTo?: string): void {
  const tmp = file + TMP_SUFFIX;
  ensureDir(path.dirname(file), m);
  fs.writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o755 });
  try {
    try {
      fs.chmodSync(tmp, 0o755); // the mode above is subject to the umask
    } catch {
      /* Windows */
    }
    if (moveTo) fs.renameSync(file, moveTo);
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      if (moveTo) fs.renameSync(moveTo, file);
      throw e;
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const dropScript = (file: string) => fs.rmSync(file, { force: true });

const executable = (file: string) => process.platform === 'win32' || (fs.statSync(file).mode & 0o100) !== 0;

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- part: git ---------------------------------------------------------------------------------------------------

/** Not ours to change: what the person adds by hand, or that it is there already (`unchanged` / `installed`). */
function byHand(a: Advice, why: string, present: 'unchanged' | 'installed'): PartResult {
  if (a.added) return { part: 'git', path: a.file, action: present, note: '已手动加入' };
  return { part: 'git', path: a.file, action: 'skipped', note: `${why}，不改。${a.how}`, snippet: a.snippet };
}

const whyElsewhere = (at: { dir: string; hooksPath?: string }) =>
  at.hooksPath === at.dir ? `${at.dir} 是指向 ${real(at.dir)} 的链接` : `仓库设置了 core.hooksPath（${at.hooksPath}）`;
const UNSURE = '不能确认已有的 pre-push 改名后还照常工作';

/** A dangling link or an unreadable file is not. */
const renamable = (file: string) => {
  const bytes = readBytes(file);
  return !!bytes && safeToRename(bytes);
};

const WOULD_LOSE = '现在的 pre-push 是 pre-commit / prek 生成的，它还会运行你自己的 pre-push.legacy；我们的脚本只能放在那里，会把它顶掉';
const EDITED = (file: string) => `${file} 里有本工具的脚本，但内容被改过，不动；不再需要时请手动处理`;

/**
 * Where our script goes: pre-push, or pre-push.legacy when pre-commit or prek wrote the pre-push. They run what is
 * there, keep it when installed again, and move it back to pre-push when they go.
 */
const spotIn = (dir: string) =>
  path.join(dir, new RegExp(GENERATED_LINE, 'm').test(readBytes(path.join(dir, HOOK))?.toString() ?? '') ? LEGACY : HOOK);

export function installGitHook(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  // 12-16 decision: repositories the runner works in get no git hook (claim, session hooks and `agent end` cover them)
  if (o.runnerWorkDir) return { part: 'git', path: o.cwd, action: 'skipped', note: 'Runner 工作目录不装 git hook' };
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  const file = spotIn(at.dir);
  // project-map has run before this part, so the link is in place; only --dry-run has to look ahead
  const linked = /^\d+$/.test(mappedProject(o.cwd, d.git) ?? '') || (o.dryRun && (o.projectId ?? d.configuredProjectId()) != null);
  if (!linked) return { part: 'git', path: file, action: 'skipped', note: '仓库未关联项目' };
  const advice = adviceFor(at.root, at.hooksPath ? path.join(at.hooksPath, HOOK) : file, o.cli);
  if (at.hooksPath) return byHand(advice, whyElsewhere(at), 'unchanged');
  const prev = path.join(at.dir, HOOK + PREV_SUFFIX);
  const script = prePushScript(o.cli);
  const underTool = path.basename(file) === LEGACY;
  try {
    const { owner, text } = ownerOf(file);
    if (owner === 'edited') return { part: 'git', path: file, action: 'skipped', note: EDITED(file) };
    if (owner === 'ours' && text === script && executable(file)) return { part: 'git', path: file, action: 'unchanged', version: VERSION };
    if (owner === 'foreign' && (underTool || advice.added)) return byHand(advice, WOULD_LOSE, 'unchanged');
    if (exists(prev) && (owner === 'foreign' || (owner === 'none' && underTool))) {
      return { part: 'git', path: file, action: 'skipped', note: `pre-push 已被别的工具改写，而 ${prev} 里还有更早的 hook，不覆盖；请合并后重新安装` };
    }
    if (owner === 'foreign' && !renamable(file)) return byHand(advice, UNSURE, 'unchanged');
    if (!o.dryRun) placeScript(file, script, m, owner === 'foreign' ? prev : undefined);
    return {
      part: 'git', path: file, action: owner === 'ours' ? 'updated' : 'installed', version: VERSION,
      note: owner === 'foreign' ? `原 hook 改名为 ${path.basename(prev)}，推送时先运行` : underTool ? '由现在的 pre-push 调用' : undefined,
    };
  } catch (e) {
    return { part: 'git', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function uninstallGitHook(o: HooksOptions, d: HooksDeps): PartResult {
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  const file = spotIn(at.dir);
  const prev = path.join(at.dir, HOOK + PREV_SUFFIX);
  const { owner } = ownerOf(file);
  const advice = adviceFor(at.root, at.hooksPath ? path.join(at.hooksPath, HOOK) : file, o.cli);
  // without core.hooksPath, `added` is also true of our own script
  const note = advice.added && (at.hooksPath || owner === 'foreign') ? `${advice.file} 里手动加的片段请自行删除` : undefined;
  if (at.linked) return { part: 'git', path: file, action: 'absent', note };
  try {
    if (owner === 'edited') return { part: 'git', path: file, action: 'skipped', note: EDITED(file) };
    // a tool installed after us has moved our script aside
    const mine = [HOOK, LEGACY, OLD].map((name) => path.join(at.dir, name)).filter((f) => ownerOf(f).owner === 'ours');
    const hasPrev = exists(prev);
    // the old hook goes where our script is, so to where that tool would have put it
    const slot = hasPrev && !exists(path.join(at.dir, HOOK)) ? path.join(at.dir, HOOK) : mine[0];
    if (!slot) {
      if (!hasPrev) return { part: 'git', path: file, action: 'absent', note };
      return { part: 'git', path: file, action: 'skipped', note: `pre-push 已被别的工具改写，不动；安装前的 hook 还在 ${prev}，请自行处理` };
    }
    if (!o.dryRun) {
      if (hasPrev) fs.renameSync(prev, slot); // replaces our script in one step: content, mode and mtime as before
      mine.filter((f) => !hasPrev || f !== slot).forEach(dropScript);
    }
    return { part: 'git', path: slot, action: 'removed', note: hasPrev ? '已还原原来的 hook' : note };
  } catch (e) {
    return { part: 'git', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function statusGitHook(o: HooksOptions, d: HooksDeps): PartResult {
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  const file = spotIn(at.dir);
  const advice = adviceFor(at.root, at.hooksPath ? path.join(at.hooksPath, HOOK) : file, o.cli);
  if (at.hooksPath) return byHand(advice, whyElsewhere(at), 'installed');
  const { owner, text } = ownerOf(file);
  if (owner === 'ours') return { part: 'git', path: file, action: text === prePushScript(o.cli) ? 'installed' : 'outdated', version: versionOf(text) };
  if (owner === 'edited') return { part: 'git', path: file, action: 'outdated', note: '内容被改过' };
  if (owner === 'foreign' && path.basename(file) === LEGACY) return byHand(advice, WOULD_LOSE, 'installed');
  if (owner === 'foreign' && (advice.added || !renamable(file))) return byHand(advice, UNSURE, 'installed');
  return { part: 'git', path: file, action: 'absent' };
}

// ---- part: git-template ------------------------------------------------------------------------------------------

const templateDir = (home: string) => path.join(home, '.good7ob', 'git-template');
const KEY = 'init.templateDir';

/** git reads `~/.gitconfig` of `o.home`, whatever HOME this process has (GIT_CONFIG_GLOBAL still wins). */
const globalGit = (o: HooksOptions, d: HooksDeps, args: string[]) => d.git(['config', ...args], o.home, { HOME: o.home });

function configuredTemplate(o: HooksOptions, d: HooksDeps): string | undefined {
  for (const level of [['--global', '--includes'], ['--system']]) {
    const r = globalGit(o, d, [...level, '--type=path', '--get', KEY]);
    if (r.status === 0) return path.resolve(o.home, r.stdout.trim());
  }
  return undefined;
}

/** Files git may write global settings to; read before the write so the one it picked can be restored exactly. */
function globalConfigFiles(home: string): string[] {
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [process.env.GIT_CONFIG_GLOBAL, path.join(home, '.gitconfig'), path.join(xdg, 'git', 'config')].filter((f): f is string => !!f);
}

/** Sets init.templateDir and records the config file's size and hash before it (never its text: it may hold tokens). */
function setTemplateConfig(o: HooksOptions, d: HooksDeps, m: InstallManifest): void {
  const before = new Map(globalConfigFiles(o.home).map((f) => [path.resolve(f), readBytes(f)]));
  if (globalGit(o, d, ['--global', KEY, templateDir(o.home)]).status !== 0) throw new Error(`git config --global ${KEY} 失败`);
  const origin = globalGit(o, d, ['--global', '--show-origin', '-z', '--get', KEY]).stdout.split('\0')[0].replace(/^file:/, '');
  const file = path.resolve(o.home, origin);
  if (!before.has(file)) return;
  const bytes = before.get(file) ?? null;
  m.gitConfig = { file, size: bytes ? bytes.length : null, sha256: bytes ? sha256(bytes) : null };
}

/** git leaves an empty file, or a newline it had to add; what is left equal to the recorded state is put back exactly. */
function restoreConfigBytes(m: InstallManifest): void {
  const rec = m.gitConfig;
  const now = rec && readBytes(rec.file);
  if (rec && now) {
    const size = rec.size;
    if (size == null) {
      if (now.length === 0) fs.rmSync(rec.file);
    } else if (now.length > size && sha256(now.subarray(0, size)) === rec.sha256 && now.subarray(size).toString().trim() === '') {
      fs.writeFileSync(rec.file, now.subarray(0, size));
    }
  }
  delete m.gitConfig;
}

const excludeOf = (home: string) => path.join(templateDir(home), 'info', 'exclude');

/**
 * The `info/exclude` git's own template gives a new repository; with init.templateDir git uses ours alone, and tools
 * that append to the file expect it to be there. Read from a throwaway repository, as each git build has its own place.
 */
function defaultExclude(o: HooksOptions, d: HooksDeps): Buffer | null {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-git-template-'));
  try {
    d.git(['init', '-q', tmp], tmp, { HOME: o.home, GIT_CONFIG_GLOBAL: os.devNull, GIT_TEMPLATE_DIR: undefined, GIT_DIR: undefined, GIT_WORK_TREE: undefined });
    return readBytes(path.join(tmp, '.git', 'info', 'exclude'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Nothing in a template without one matters enough to fail the install. */
function placeExclude(o: HooksOptions, d: HooksDeps, m: InstallManifest): void {
  const file = excludeOf(o.home);
  const bytes = exists(file) ? null : defaultExclude(o, d);
  if (!bytes) return;
  ensureDir(path.dirname(file), m);
  fs.writeFileSync(file, bytes);
  m.templateExclude = sha256(bytes);
}

/** Only while it is as we wrote it, or (manifest lost) as git would. */
function dropExclude(o: HooksOptions, d: HooksDeps, m: InstallManifest): void {
  const bytes = readBytes(excludeOf(o.home));
  if (bytes && (sha256(bytes) === m.templateExclude || defaultExclude(o, d)?.equals(bytes))) fs.rmSync(excludeOf(o.home));
  delete m.templateExclude;
}

export function installGitTemplate(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const dir = templateDir(o.home);
  const file = path.join(dir, 'hooks', HOOK);
  try {
    const conf = configuredTemplate(o, d);
    if (conf && real(conf) !== real(dir)) {
      return { part: 'git-template', path: file, action: 'skipped', note: `${KEY} 已指向 ${conf}，不改；要用的话请把 pre-push 放进它的 hooks 目录`, snippet: prePushScript(o.cli) };
    }
    const script = prePushScript(o.cli);
    const cur = ownerOf(file);
    if (cur.owner === 'edited' || cur.owner === 'foreign') return { part: 'git-template', path: file, action: 'skipped', note: EDITED(file) };
    const same = cur.text === script;
    if (same && conf) return { part: 'git-template', path: file, action: 'unchanged', version: VERSION };
    if (!o.dryRun) {
      if (!same) placeScript(file, script, m);
      placeExclude(o, d, m);
      if (!conf) setTemplateConfig(o, d, m);
    }
    return { part: 'git-template', path: file, action: cur.owner === 'ours' ? 'updated' : 'installed', version: VERSION };
  } catch (e) {
    return { part: 'git-template', path: file, action: 'failed', note: msgOf(e) };
  }
}

/** Removed whenever it is there, also without --git-template: an uninstall leaves nothing of ours behind. */
export function uninstallGitTemplate(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const dir = templateDir(o.home);
  const file = path.join(dir, 'hooks', HOOK);
  try {
    const { owner } = ownerOf(file);
    const conf = globalGit(o, d, ['--global', '--type=path', '--get', KEY]);
    const pointsHere = conf.status === 0 && real(path.resolve(o.home, conf.stdout.trim())) === real(dir);
    if (owner === 'edited' || owner === 'foreign') return { part: 'git-template', path: file, action: 'skipped', note: EDITED(file) };
    if (owner === 'none' && !pointsHere) return { part: 'git-template', path: file, action: 'absent' };
    if (!o.dryRun) {
      if (pointsHere) {
        if (globalGit(o, d, ['--global', '--unset', KEY]).status !== 0) throw new Error(`git config --global --unset ${KEY} 失败`);
        restoreConfigBytes(m);
      } else delete m.gitConfig;
      dropScript(file);
      dropExclude(o, d, m);
      for (const p of [path.dirname(file), path.dirname(excludeOf(o.home)), dir]) {
        try {
          fs.rmdirSync(p); // only when empty
        } catch {
          /* something of the person's is in there, or it is gone */
        }
      }
    }
    return { part: 'git-template', path: file, action: 'removed' };
  } catch (e) {
    return { part: 'git-template', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function statusGitTemplate(o: HooksOptions, d: HooksDeps): PartResult {
  const file = path.join(templateDir(o.home), 'hooks', HOOK);
  const { owner, text } = ownerOf(file);
  if (owner === 'none') return { part: 'git-template', path: file, action: 'absent', note: '可选，--git-template' };
  const conf = configuredTemplate(o, d);
  const active = conf != null && real(conf) === real(templateDir(o.home));
  return { part: 'git-template', path: file, action: active && text === prePushScript(o.cli) ? 'installed' : 'outdated', version: versionOf(text) };
}
