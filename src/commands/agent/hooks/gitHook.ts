/**
 * The git pre-push hook of task status sync (arc-0008 §8.7, api-0004 §6.6), as two install parts:
 *   git           `<common dir>/hooks/pre-push` of a linked repository (all its worktrees share it)
 *   git-template  `~/.good7ob/git-template` + global `init.templateDir`, for repositories created later (--git-template)
 *
 * Somebody else's pre-push is renamed to `pre-push.good7ob-prev`; our script runs it first with the same arguments and
 * stdin, and its exit code stands. It is left alone when renaming would break it (it looks at its own
 * file name, see foreignHook.ts) or when `core.hooksPath` says git looks elsewhere: then the person gets a snippet to add.
 *
 * Whether a file is ours is read from its content (the exact script, or the hash recorded when it was written), so a
 * lost manifest does not matter; our script with somebody's edits in it is never overwritten nor deleted.
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PRE_COMMIT_LINE, dependsOnItsName } from './foreignHook';
import type { HooksDeps, HooksOptions, PartResult } from './install';
import { InstallManifest, ensureDir } from './manifest';

const HOOK = 'pre-push';
export const PRE_PUSH_MARKER = '# good7ob:task-sync pre-push v1';
export const PREV_SUFFIX = '.good7ob-prev';
const TMP_SUFFIX = '.good7ob-tmp';
/** Where `pre-commit install` moves an existing hook, which it then runs from its own. */
const LEGACY = `${HOOK}.legacy`;
const VERSION = 1;

/**
 * api-0004 §6.6, with three changes: the trailing `x` keeps the stdin byte for byte (`$(…)` drops trailing newlines, and
 * an empty push would hand the old hook a blank line); run as `pre-push.legacy`, so by pre-commit, an older pre-commit
 * hook in `prev` is left out (the two would call each other; pre-commit notices and refuses the push); and what a CLI
 * that cannot start prints (no node on this PATH) is dropped instead of showing on every push.
 */
export function prePushScript(cli: string): string {
  return `#!/bin/sh
${PRE_PUSH_MARKER}
input=$(cat; printf x)
input=\${input%x}
prev="$(dirname "$0")/${HOOK}${PREV_SUFFIX}"
case "$0" in *.legacy) grep -q '${PRE_COMMIT_LINE}' "$prev" 2>/dev/null && prev= ;; esac
if [ -x "$prev" ]; then
  printf '%s' "$input" 2>/dev/null | "$prev" "$@" || exit $?
fi
command -v ${cli} >/dev/null 2>&1 || exit 0
out=$(printf '%s' "$input" 2>/dev/null | ${cli} agent hook git-pre-push "$@" 2>&1) && [ -n "$out" ] && printf '%s\\n' "$out" >&2
exit 0
`;
}

/** For a hook we do not manage: goes at its end, keeps the failure of the command before it, never fails itself. */
export function manualSnippet(cli: string): string {
  return `# good7ob 任务同步：加到你的 pre-push 末尾（这个 hook 不由 good7ob 管理；前面的命令读过 stdin 的话，先存下来再分别传入）
g7b_rc=$?; [ "$g7b_rc" -eq 0 ] || exit "$g7b_rc"
command -v ${cli} >/dev/null 2>&1 && ${cli} agent hook git-pre-push "$@" || true
`;
}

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
export function hooksDirOf(cwd: string, git: HooksDeps['git']): { dir: string; hooksPath?: string; linked?: boolean } | { skip: string } {
  const root = repoRootOf(cwd, git);
  const common = root && git(['rev-parse', '--git-common-dir'], root);
  if (!root || !common || common.status !== 0) return { skip: '不是 git 仓库' };
  const gitDir = path.resolve(root, common.stdout.trim());
  const dir = path.join(gitDir, 'hooks');
  const linked = leadsOutside(dir, gitDir);
  const conf = git(['config', '--type=path', '--get', 'core.hooksPath'], root);
  const configured = conf.status === 0 ? path.resolve(root, conf.stdout.trim()) : undefined;
  if (configured && real(configured) !== real(dir)) return { dir, hooksPath: configured, linked };
  return linked ? { dir, hooksPath: dir, linked } : { dir };
}

// ---- files -------------------------------------------------------------------------------------------------------

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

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

function ownerOf(file: string, m: InstallManifest): { owner: Owner; text: string } {
  if (!exists(file)) return { owner: 'none', text: '' };
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch {
    return { owner: 'foreign', text }; // dangling symlink, unreadable
  }
  const cli = /^command -v (\S+) /m.exec(text)?.[1];
  if ((cli && text === prePushScript(cli)) || m.gitHooks?.[file] === sha256(text)) return { owner: 'ours', text };
  return { owner: text.includes(PRE_PUSH_MARKER) ? 'edited' : 'foreign', text };
}

/**
 * Puts the script in place through a temporary file. With `moveTo`, the file there now is renamed first, and back again
 * when the script cannot follow. Recorded only once it is written.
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
  (m.gitHooks ??= {})[file] = sha256(text);
}

function dropScript(file: string, m: InstallManifest): void {
  fs.rmSync(file, { force: true });
  if (m.gitHooks) delete m.gitHooks[file];
}

const executable = (file: string) => process.platform === 'win32' || (fs.statSync(file).mode & 0o100) !== 0;

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---- part: git ---------------------------------------------------------------------------------------------------

/** The person's own hook under core.hooksPath that already has our snippet (husky 9 keeps it one level up from `_`). */
function snippetIn(hooksPath: string): string | undefined {
  const files = [path.join(hooksPath, HOOK), ...(path.basename(hooksPath) === '_' ? [path.join(path.dirname(hooksPath), HOOK)] : [])];
  return files.find((f) => {
    try {
      return fs.readFileSync(f, 'utf-8').includes('agent hook git-pre-push');
    } catch {
      return false;
    }
  });
}

function hooksPathResult(o: HooksOptions, { dir, hooksPath }: { dir: string; hooksPath: string }): PartResult {
  const why = hooksPath === dir ? `${dir} 是指向 ${real(dir)} 的链接` : `仓库设置了 core.hooksPath（${hooksPath}）`;
  const note = `${why}，不改；推送要同步任务，请手动把 ${o.cli} agent hook git-pre-push 加进那里的 pre-push`;
  return { part: 'git', path: path.join(hooksPath, HOOK), action: 'skipped', note, snippet: manualSnippet(o.cli) };
}

const byPreCommit = (file: string) => new RegExp(PRE_COMMIT_LINE, 'm').test(readBytes(file)?.toString() ?? '');

/** Our script where pre-commit moved it (`pre-push.legacy`), while the pre-push there now is pre-commit's and runs it. */
function chainedLegacy(dir: string, m: InstallManifest): string | undefined {
  const legacy = path.join(dir, LEGACY);
  return byPreCommit(path.join(dir, HOOK)) && ownerOf(legacy, m).owner === 'ours' ? legacy : undefined;
}

/** Our script left at `pre-push.legacy` with no pre-commit to run it: nothing but a way to run twice. */
function dropStrayLegacy(dir: string, m: InstallManifest): void {
  const legacy = path.join(dir, LEGACY);
  if (!byPreCommit(path.join(dir, HOOK)) && ownerOf(legacy, m).owner === 'ours') dropScript(legacy, m);
}

const EDITED = (file: string) => `${file} 里有本工具的脚本，但内容被改过，不动；不再需要时请手动处理`;

export function installGitHook(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  // 12-16 decision: repositories the runner works in get no git hook (claim, session hooks and `agent end` cover them)
  if (o.runnerWorkDir) return { part: 'git', path: o.cwd, action: 'skipped', note: 'Runner 工作目录不装 git hook' };
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  const file = path.join(at.dir, HOOK);
  // project-map has run before this part, so the link is in place; only --dry-run has to look ahead
  const linked = /^\d+$/.test(mappedProject(o.cwd, d.git) ?? '') || (o.dryRun && (o.projectId ?? d.configuredProjectId()) != null);
  if (!linked) return { part: 'git', path: file, action: 'skipped', note: '仓库未关联项目' };
  if (at.hooksPath) {
    const added = snippetIn(at.hooksPath);
    return added ? { part: 'git', path: added, action: 'unchanged', note: '已手动加入' } : hooksPathResult(o, { dir: at.dir, hooksPath: at.hooksPath });
  }
  const prev = file + PREV_SUFFIX;
  const script = prePushScript(o.cli);
  try {
    const legacy = chainedLegacy(at.dir, m);
    if (legacy) return { part: 'git', path: legacy, action: 'unchanged', version: VERSION, note: '由现在的 pre-push 调用' };
    const cur = ownerOf(file, m);
    if (cur.owner === 'edited') return { part: 'git', path: file, action: 'skipped', note: EDITED(file) };
    if (cur.owner === 'ours' && cur.text === script && executable(file)) return { part: 'git', path: file, action: 'unchanged', version: VERSION };
    if (cur.owner === 'foreign') {
      if (exists(prev)) {
        return { part: 'git', path: file, action: 'skipped', note: `pre-push 已被别的工具改写，而 ${prev} 里还有更早的 hook，不覆盖；请合并后重新安装` };
      }
      const bytes = readBytes(file);
      if (!bytes || dependsOnItsName(bytes)) {
        return { part: 'git', path: file, action: 'skipped', note: '已有的 pre-push 改名后可能失效（用到自己的文件名、引入别的文件，或读不出来），不改；请手动加入下面的片段', snippet: manualSnippet(o.cli) };
      }
    }
    if (!o.dryRun) {
      dropStrayLegacy(at.dir, m);
      placeScript(file, script, m, cur.owner === 'foreign' ? prev : undefined);
    }
    return {
      part: 'git', path: file, action: cur.owner === 'ours' ? 'updated' : 'installed', version: VERSION,
      note: cur.owner === 'foreign' ? `原 hook 改名为 ${path.basename(prev)}，推送时先运行` : undefined,
    };
  } catch (e) {
    return { part: 'git', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function uninstallGitHook(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  const file = path.join(at.dir, HOOK);
  const prev = file + PREV_SUFFIX;
  const added = at.hooksPath && snippetIn(at.hooksPath);
  const note = added ? `${added} 里手动加的片段请自行删除` : undefined;
  if (at.linked) return { part: 'git', path: file, action: 'absent', note };
  try {
    const { owner } = ownerOf(file, m);
    if (owner === 'edited') return { part: 'git', path: file, action: 'skipped', note: EDITED(file) };
    // the place our script has now, which is where the old hook goes back to
    const slot = owner === 'ours' || owner === 'none' ? file : chainedLegacy(at.dir, m);
    const hasPrev = exists(prev);
    if (!o.dryRun) dropStrayLegacy(at.dir, m);
    if (!slot) {
      if (!hasPrev) return { part: 'git', path: file, action: 'absent', note };
      return { part: 'git', path: file, action: 'skipped', note: `pre-push 已被别的工具改写，不动；安装前的 hook 还在 ${prev}，请自行处理` };
    }
    if (owner === 'none' && !hasPrev) return { part: 'git', path: file, action: 'absent', note };
    if (!o.dryRun) {
      if (hasPrev && slot !== file && byPreCommit(prev)) {
        fs.rmSync(prev); // pre-commit is back at pre-push already; as .legacy its old hook would refuse every push
        dropScript(slot, m);
      } else if (hasPrev) {
        fs.renameSync(prev, slot); // replaces our script in one step: content, mode and mtime as before
        if (m.gitHooks) delete m.gitHooks[slot];
      } else dropScript(slot, m);
      if (m.gitHooks) delete m.gitHooks[file];
    }
    return { part: 'git', path: slot, action: 'removed', note: hasPrev ? '已还原原来的 hook' : note };
  } catch (e) {
    return { part: 'git', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function statusGitHook(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const at = hooksDirOf(o.cwd, d.git);
  if ('skip' in at) return { part: 'git', path: o.cwd, action: 'skipped', note: at.skip };
  if (at.hooksPath) {
    const added = snippetIn(at.hooksPath);
    return added ? { part: 'git', path: added, action: 'installed', note: '已手动加入' } : hooksPathResult(o, { dir: at.dir, hooksPath: at.hooksPath });
  }
  const file = chainedLegacy(at.dir, m) ?? path.join(at.dir, HOOK);
  const { owner, text } = ownerOf(file, m);
  if (owner === 'ours') return { part: 'git', path: file, action: text === prePushScript(o.cli) ? 'installed' : 'outdated', version: VERSION };
  return { part: 'git', path: file, action: owner === 'edited' ? 'outdated' : 'absent', note: owner === 'edited' ? '内容被改过' : undefined };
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

export function installGitTemplate(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const dir = templateDir(o.home);
  const file = path.join(dir, 'hooks', HOOK);
  try {
    const conf = configuredTemplate(o, d);
    if (conf && real(conf) !== real(dir)) {
      return { part: 'git-template', path: file, action: 'skipped', note: `${KEY} 已指向 ${conf}，不改；要用的话请把 pre-push 放进它的 hooks 目录`, snippet: prePushScript(o.cli) };
    }
    const script = prePushScript(o.cli);
    const cur = ownerOf(file, m);
    if (cur.owner === 'edited' || cur.owner === 'foreign') return { part: 'git-template', path: file, action: 'skipped', note: EDITED(file) };
    const same = cur.text === script;
    if (same && conf) return { part: 'git-template', path: file, action: 'unchanged', version: VERSION };
    if (!o.dryRun) {
      if (!same) placeScript(file, script, m);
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
    const { owner } = ownerOf(file, m);
    const conf = globalGit(o, d, ['--global', '--type=path', '--get', KEY]);
    const pointsHere = conf.status === 0 && real(path.resolve(o.home, conf.stdout.trim())) === real(dir);
    if (owner === 'edited' || owner === 'foreign') return { part: 'git-template', path: file, action: 'skipped', note: EDITED(file) };
    if (owner === 'none' && !pointsHere) return { part: 'git-template', path: file, action: 'absent' };
    if (!o.dryRun) {
      if (pointsHere) {
        if (globalGit(o, d, ['--global', '--unset', KEY]).status !== 0) throw new Error(`git config --global --unset ${KEY} 失败`);
        restoreConfigBytes(m);
      } else delete m.gitConfig;
      dropScript(file, m);
      for (const p of [path.dirname(file), dir]) {
        try {
          fs.rmdirSync(p); // only when empty
        } catch {
          break;
        }
      }
    }
    return { part: 'git-template', path: file, action: 'removed' };
  } catch (e) {
    return { part: 'git-template', path: file, action: 'failed', note: msgOf(e) };
  }
}

export function statusGitTemplate(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const file = path.join(templateDir(o.home), 'hooks', HOOK);
  const { owner, text } = ownerOf(file, m);
  if (owner === 'none') return { part: 'git-template', path: file, action: 'absent', note: '可选，--git-template' };
  const conf = configuredTemplate(o, d);
  const active = conf != null && real(conf) === real(templateDir(o.home));
  return { part: 'git-template', path: file, action: active && text === prePushScript(o.cli) ? 'installed' : 'outdated', version: VERSION };
}
