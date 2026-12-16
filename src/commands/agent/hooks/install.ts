/**
 * `agent hooks install / uninstall / status` (arc-0008 §8.7, api-0004 §6.6) as functions over one options object.
 * Parts, in order: claude (settings.json hooks), skill, codex (AGENTS.md block), project-map (git config), then git and
 * git-template (gitHook.ts; the git hook goes by the link project-map has just written).
 * Each part computes its target, compares it with what is there (idempotent: same → "unchanged"), writes unless
 * --dry-run, and records what it created in the manifest so uninstall restores the machine byte for byte.
 * A failing part (e.g. settings.json not JSON) is reported as failed and the others go on.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import configService from '../../../services/ConfigService';
import { removeAgentsBlock, renderAgentsBlock, upsertAgentsBlock } from './agentsMdBlock';
import {
  installGitHook, installGitTemplate, mappedProject, repoRootOf, statusGitHook, statusGitTemplate, uninstallGitHook, uninstallGitTemplate,
} from './gitHook';
import { InstallManifest, ManifestStore, ensureDir } from './manifest';
import { ManagedEvent, hasManagedHooks, readSettings, serializeLike, withManagedHooks, withoutManagedHooks } from './settingsHooks';
import { readBundledSkill, skillBody, skillDir, skillVersionOf } from './skill';

export type Scope = 'user' | 'project';
export type PartName = 'claude' | 'skill' | 'codex' | 'project-map' | 'git' | 'git-template';
export type PartAction = 'installed' | 'updated' | 'unchanged' | 'skipped' | 'removed' | 'failed' | 'absent' | 'outdated';

export interface PartResult {
  part: PartName;
  path: string;
  action: PartAction;
  version?: string | number;
  note?: string;
  /** lines for the person to add to a hook this tool does not manage, printed below the part's line */
  snippet?: string;
}

export interface HooksOptions {
  scope: Scope;
  claude: boolean;
  codex: boolean;
  skill: boolean;
  /** the pre-push of this repository; on uninstall the template too */
  git: boolean;
  /** install only: also the template for repositories created later */
  gitTemplate: boolean;
  projectId?: number;
  cli: string;
  dryRun: boolean;
  cwd: string;
  home: string;
  /**
   * N6: set only by `setup` for the runner's work dir, whose sessions all come with GOOD7OB_TASK_ID: a project-level
   * install there needs no repository link. Not a command-line option.
   */
  runnerWorkDir?: boolean;
}

export interface HooksDeps {
  manifest: ManifestStore;
  configuredProjectId(): number | undefined;
  git(args: string[], cwd: string, env?: NodeJS.ProcessEnv): { status: number; stdout: string };
}

export const ACTION_TEXT: Record<PartAction, string> = {
  installed: '已安装',
  updated: '已更新',
  unchanged: '无需改动',
  skipped: '跳过',
  removed: '已删除',
  failed: '失败',
  absent: '未装',
  outdated: '版本落后',
};

/** Any version of our AGENTS.md block. */
const BLOCK_BEGIN = /<!-- good7ob:task-sync:begin v\d+ -->/;

const SESSION_EVENTS: ManagedEvent[] = ['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'Stop'];
/** The only managed event another installer (install-hook, usage reporting) may have put there before us. */
const KEEPABLE: ManagedEvent[] = ['Stop'];

export function realHooksDeps(): HooksDeps {
  return {
    manifest: new ManifestStore(),
    configuredProjectId: () => {
      const v = configService.get('projectId');
      return v != null && Number(v) > 0 ? Number(v) : undefined;
    },
    git: (args, cwd, env) => {
      const r = spawnSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 });
      return { status: r.error ? 1 : r.status ?? 1, stdout: String(r.stdout ?? '') };
    },
  };
}

const settingsPath = (o: HooksOptions) => path.join(o.scope === 'user' ? o.home : o.cwd, '.claude', 'settings.json');
const agentsPath = (o: HooksOptions) => (o.scope === 'user' ? path.join(o.home, '.codex', 'AGENTS.md') : path.join(o.cwd, 'AGENTS.md'));
const skillFile = (o: HooksOptions) => path.join(skillDir(o.scope, o.home, o.cwd), 'SKILL.md');
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

function writeTracked(file: string, text: string, m: InstallManifest): void {
  ensureDir(path.dirname(file), m);
  if (!fs.existsSync(file) && !m.created.includes(file)) m.created.push(file);
  fs.writeFileSync(file, text, 'utf-8');
}

function forget(m: InstallManifest, p: string): void {
  m.created = m.created.filter((x) => x !== p);
}

/** Removes the directories we created that are empty now (deepest first), and stale manifest entries. */
function cleanupCreated(m: InstallManifest): void {
  for (const p of [...m.created].sort((a, b) => b.length - a.length)) {
    try {
      const st = fs.statSync(p);
      if (st.isDirectory() && fs.readdirSync(p).length === 0) {
        fs.rmdirSync(p);
        forget(m, p);
      }
    } catch {
      forget(m, p);
    }
  }
}

/** Keeps the text a file had before our first install (later installs do not overwrite it). */
function rememberOriginal(m: InstallManifest, file: string, raw: string | null): void {
  if (raw == null) return;
  m.original ??= {};
  if (!(file in m.original)) m.original[file] = raw;
}

function forgetOriginal(m: InstallManifest, file: string): void {
  if (m.original) delete m.original[file];
}

const sameJson = (raw: string, value: unknown): boolean => {
  try {
    return JSON.stringify(JSON.parse(raw)) === JSON.stringify(value);
  } catch {
    return false;
  }
};

/** Text equality that ignores line endings and trailing blank lines (what removing our block may change). */
const sameText = (a: string, b: string) => a.replace(/\r\n/g, '\n').replace(/\s+$/, '') === b.replace(/\r\n/g, '\n').replace(/\s+$/, '');

// ---- parts -------------------------------------------------------------------------------------------------------

function installClaude(o: HooksOptions, m: InstallManifest): PartResult {
  const file = settingsPath(o);
  try {
    const cur = readSettings(file);
    const { settings, changed } = withManagedHooks(cur.value, o.cli, SESSION_EVENTS, o.scope);
    if (!changed && cur.exists) return { part: 'claude', path: file, action: 'unchanged' };
    if (!o.dryRun) {
      writeTracked(file, serializeLike(cur.raw, settings), m);
      // N1: recorded only by an install that really wrote the file, and only the Stop of install-hook can be
      // "there before us": the session hooks have no other installer (an old build's copies are still ours)
      rememberOriginal(m, file, cur.raw);
      m.keptEvents ??= {};
      if (!(file in m.keptEvents)) m.keptEvents[file] = KEEPABLE.filter((e) => hasManagedHooks(cur.value, o.cli, [e]));
    }
    return { part: 'claude', path: file, action: cur.exists && hasAny(cur.value, o.cli) ? 'updated' : 'installed' };
  } catch (e) {
    return { part: 'claude', path: file, action: 'failed', note: msgOf(e) };
  }
}

function hasAny(settings: any, cli: string): boolean {
  return SESSION_EVENTS.some((e) => hasManagedHooks(settings, cli, [e]));
}

function uninstallClaude(o: HooksOptions, m: InstallManifest): PartResult {
  const file = settingsPath(o);
  try {
    const cur = readSettings(file);
    if (!cur.exists) return { part: 'claude', path: file, action: 'absent' };
    // N1: no trustworthy record (manifest lost, other profile, old build) → all our hooks go except, at most, Stop
    const kept = (m.keptEvents?.[file] ?? KEEPABLE).filter((e) => KEEPABLE.includes(e as ManagedEvent));
    const { settings, changed } = withoutManagedHooks(cur.value, o.cli, SESSION_EVENTS.filter((e) => !kept.includes(e)));
    if (!changed) return { part: 'claude', path: file, action: 'absent' };
    if (!o.dryRun) {
      const original = m.original?.[file];
      if (m.created.includes(file) && Object.keys(settings ?? {}).length === 0) {
        fs.rmSync(file, { force: true });
        forget(m, file);
      } else {
        // M5: unchanged in meaning → the original bytes (its own formatting), else our serialization
        fs.writeFileSync(file, original != null && sameJson(original, settings) ? original : serializeLike(cur.raw, settings), 'utf-8');
      }
      // N5: the records go only once the file is written; a failed write leaves them for the next uninstall
      forgetOriginal(m, file);
      if (m.keptEvents) delete m.keptEvents[file];
    }
    return { part: 'claude', path: file, action: 'removed' };
  } catch (e) {
    return { part: 'claude', path: file, action: 'failed', note: msgOf(e) };
  }
}

function statusClaude(o: HooksOptions): PartResult {
  const file = settingsPath(o);
  try {
    const cur = readSettings(file);
    if (!hasAny(cur.value, o.cli)) return { part: 'claude', path: file, action: 'absent' };
    return { part: 'claude', path: file, action: withManagedHooks(cur.value, o.cli, SESSION_EVENTS, o.scope).changed ? 'outdated' : 'installed' };
  } catch (e) {
    return { part: 'claude', path: file, action: 'failed', note: msgOf(e) };
  }
}

function installSkill(o: HooksOptions, m: InstallManifest): PartResult {
  const file = skillFile(o);
  try {
    const text = readBundledSkill();
    const version = skillVersionOf(text) ?? undefined;
    const cur = readText(file);
    if (cur === text) return { part: 'skill', path: file, action: 'unchanged', version };
    if (!o.dryRun) writeTracked(file, text, m);
    return { part: 'skill', path: file, action: cur == null ? 'installed' : 'updated', version };
  } catch (e) {
    return { part: 'skill', path: file, action: 'failed', note: msgOf(e) };
  }
}

function uninstallSkill(o: HooksOptions, m: InstallManifest): PartResult {
  const dir = skillDir(o.scope, o.home, o.cwd);
  if (!fs.existsSync(dir)) return { part: 'skill', path: path.join(dir, 'SKILL.md'), action: 'absent' };
  try {
    if (!o.dryRun) {
      fs.rmSync(dir, { recursive: true, force: true });
      forget(m, dir);
      forget(m, path.join(dir, 'SKILL.md'));
    }
    return { part: 'skill', path: path.join(dir, 'SKILL.md'), action: 'removed' };
  } catch (e) {
    return { part: 'skill', path: path.join(dir, 'SKILL.md'), action: 'failed', note: msgOf(e) };
  }
}

function statusSkill(o: HooksOptions): PartResult {
  const file = skillFile(o);
  const cur = readText(file);
  if (cur == null) return { part: 'skill', path: file, action: 'absent' };
  let bundled: number | null = null;
  try {
    bundled = skillVersionOf(readBundledSkill());
  } catch {
    /* package without assets: compare nothing */
  }
  const installed = skillVersionOf(cur);
  const old = bundled != null && (installed == null || installed < bundled);
  return { part: 'skill', path: file, action: old ? 'outdated' : 'installed', version: installed ?? undefined };
}

function agentsBlock(): { block: string; version: number } {
  const text = readBundledSkill();
  const version = skillVersionOf(text) ?? 1;
  return { block: renderAgentsBlock(skillBody(text), version), version };
}

function installCodex(o: HooksOptions, m: InstallManifest): PartResult {
  const file = agentsPath(o);
  try {
    const { block, version } = agentsBlock();
    const cur = readText(file);
    const hadBlock = BLOCK_BEGIN.test(cur ?? '');
    const up = upsertAgentsBlock(cur ?? '', block);
    if (!up.changed && cur != null) return { part: 'codex', path: file, action: 'unchanged', version };
    if (!o.dryRun) {
      if (!hadBlock) rememberOriginal(m, file, cur);
      writeTracked(file, up.content, m);
      // the separator is only ours when this install put the block in; replacing a block keeps the recorded one
      if (!hadBlock) m.agentsSep[file] = up.sepAdded;
    }
    return { part: 'codex', path: file, action: hadBlock ? 'updated' : 'installed', version };
  } catch (e) {
    return { part: 'codex', path: file, action: 'failed', note: msgOf(e) };
  }
}

function uninstallCodex(o: HooksOptions, m: InstallManifest): PartResult {
  const file = agentsPath(o);
  const cur = readText(file);
  if (cur == null) return { part: 'codex', path: file, action: 'absent' };
  const r = removeAgentsBlock(cur, m.agentsSep[file] ?? '\n');
  if (!r.changed) return { part: 'codex', path: file, action: 'absent' };
  try {
    if (!o.dryRun) {
      const original = m.original?.[file];
      if (m.created.includes(file) && r.content === '') {
        fs.rmSync(file, { force: true });
        forget(m, file);
      } else {
        fs.writeFileSync(file, original != null && sameText(original, r.content) ? original : r.content, 'utf-8');
      }
      forgetOriginal(m, file); // N5: after the write only
      delete m.agentsSep[file];
    }
    return { part: 'codex', path: file, action: 'removed' };
  } catch (e) {
    return { part: 'codex', path: file, action: 'failed', note: msgOf(e) };
  }
}

function statusCodex(o: HooksOptions): PartResult {
  const file = agentsPath(o);
  const cur = readText(file);
  const m = cur && /<!-- good7ob:task-sync:begin v(\d+) -->/.exec(cur);
  if (!m) return { part: 'codex', path: file, action: 'absent' };
  try {
    const { block, version } = agentsBlock();
    return { part: 'codex', path: file, action: cur!.includes(block) ? 'installed' : 'outdated', version };
  } catch {
    return { part: 'codex', path: file, action: 'installed', version: Number(m[1]) };
  }
}

function installProjectMap(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const root = repoRootOf(o.cwd, d.git);
  if (!root) return { part: 'project-map', path: o.cwd, action: 'skipped', note: '不是 git 仓库' };
  const cur = mappedProject(o.cwd, d.git);
  // M5: an existing mapping wins over the `pm project use` default; only --project changes it
  if (o.projectId == null && cur) return { part: 'project-map', path: root, action: 'unchanged', version: cur };
  const projectId = o.projectId ?? d.configuredProjectId();
  if (projectId == null) return { part: 'project-map', path: root, action: 'skipped', note: '未指定项目' };
  if (cur === String(projectId)) return { part: 'project-map', path: root, action: 'unchanged', version: projectId };
  if (!o.dryRun) {
    const r = d.git(['config', '--local', 'good7ob.projectId', String(projectId)], o.cwd);
    if (r.status !== 0) return { part: 'project-map', path: root, action: 'failed', note: 'git config 失败' };
    m.projectMap ??= {};
    // prev: the value before our first write (kept across re-installs); wrote: what we wrote last (N7)
    m.projectMap[root] = { prev: root in m.projectMap ? m.projectMap[root].prev : cur ?? null, wrote: String(projectId) };
  }
  return { part: 'project-map', path: root, action: cur ? 'updated' : 'installed', version: projectId };
}

function uninstallProjectMap(o: HooksOptions, d: HooksDeps, m: InstallManifest): PartResult {
  const root = repoRootOf(o.cwd, d.git);
  if (!root) return { part: 'project-map', path: o.cwd, action: 'skipped', note: '不是 git 仓库' };
  const cur = mappedProject(o.cwd, d.git);
  if (!cur) return { part: 'project-map', path: root, action: 'absent' };
  const rec = m.projectMap?.[root];
  // M5: a mapping this tool did not write stays
  if (!rec) return { part: 'project-map', path: root, action: 'skipped', note: '安装前已有，保留', version: cur };
  // N7: changed by someone after our write → it is theirs now: keep it, say so, and stop tracking it
  if (rec.wrote !== cur) {
    if (!o.dryRun) delete m.projectMap![root];
    const wrote = rec.wrote != null ? `（安装时写的是 ${rec.wrote}）` : '';
    return { part: 'project-map', path: root, action: 'skipped', version: cur, note: `安装后已改为项目 ${cur}${wrote}，保留；要解除请运行 git config --local --unset good7ob.projectId` };
  }
  if (!o.dryRun) {
    const args = rec.prev != null ? ['config', '--local', 'good7ob.projectId', rec.prev] : ['config', '--local', '--unset', 'good7ob.projectId'];
    const r = d.git(args, o.cwd);
    if (r.status !== 0) return { part: 'project-map', path: root, action: 'failed', note: 'git config 失败' };
    delete m.projectMap![root];
  }
  return rec.prev != null
    ? { part: 'project-map', path: root, action: 'updated', version: rec.prev, note: `恢复为安装前的项目 ${rec.prev}` }
    : { part: 'project-map', path: root, action: 'removed', version: cur };
}

function statusProjectMap(o: HooksOptions, d: HooksDeps): PartResult {
  const root = repoRootOf(o.cwd, d.git);
  if (!root) return { part: 'project-map', path: o.cwd, action: 'skipped', note: '不是 git 仓库' };
  const cur = mappedProject(o.cwd, d.git);
  return cur ? { part: 'project-map', path: root, action: 'installed', version: cur } : { part: 'project-map', path: root, action: 'absent' };
}

// ---- entry points ------------------------------------------------------------------------------------------------

function withManifest(o: HooksOptions, d: HooksDeps, run: (m: InstallManifest) => PartResult[]): PartResult[] {
  const m = d.manifest.read();
  const results = run(m);
  if (!o.dryRun) {
    try {
      d.manifest.write(m);
    } catch {
      /* the parts are done; a lost manifest only weakens the byte-for-byte uninstall */
    }
  }
  return results;
}

/**
 * N6 (12-16 decision): a project-level hook signals only in a repository linked through `git config --local
 * good7ob.projectId` (the settings file is committed, the link is not: a teammate's clone must not signal into a
 * guessed project). So installing one needs the link, or `--project N` to write it.
 */
function requireProjectLink(o: HooksOptions, d: HooksDeps): void {
  if (o.scope !== 'project' || o.runnerWorkDir) return;
  if (!repoRootOf(o.cwd, d.git)) throw new Error(`${o.cwd} 不是 git 仓库：--scope project 的 hook 只在关联了 Good7ob 项目的仓库里发信号`);
  if (o.projectId == null && !mappedProject(o.cwd, d.git)) {
    throw new Error('本仓库未关联 Good7ob 项目，--scope project 的 hook 不会发信号：带上 --project <N> 重新安装（写入 git config --local good7ob.projectId）');
  }
}

export function installTaskSync(o: HooksOptions, d: HooksDeps = realHooksDeps()): PartResult[] {
  requireProjectLink(o, d);
  return withManifest(o, d, (m) => {
    const r: PartResult[] = [];
    if (o.claude) r.push(installClaude(o, m));
    if (o.skill) r.push(installSkill(o, m));
    if (o.codex) r.push(installCodex(o, m));
    r.push(installProjectMap(o, d, m));
    if (o.git) r.push(installGitHook(o, d, m));
    if (o.gitTemplate) r.push(installGitTemplate(o, d, m));
    return r;
  });
}

export function uninstallTaskSync(o: HooksOptions, d: HooksDeps = realHooksDeps()): PartResult[] {
  return withManifest(o, d, (m) => {
    const r: PartResult[] = [];
    if (o.claude) r.push(uninstallClaude(o, m));
    if (o.skill) r.push(uninstallSkill(o, m));
    if (o.codex) r.push(uninstallCodex(o, m));
    r.push(uninstallProjectMap(o, d, m));
    if (o.git) r.push(uninstallGitHook(o, d, m), uninstallGitTemplate(o, d, m));
    if (!o.dryRun) cleanupCreated(m);
    return r;
  });
}

export function taskSyncStatus(o: HooksOptions, d: HooksDeps = realHooksDeps()): PartResult[] {
  const r: PartResult[] = [];
  if (o.claude) r.push(statusClaude(o));
  if (o.skill) r.push(statusSkill(o));
  if (o.codex) r.push(statusCodex(o));
  r.push(statusProjectMap(o, d));
  if (o.git) {
    const m = d.manifest.read();
    r.push(statusGitHook(o, d, m), statusGitTemplate(o, d, m));
  }
  return r;
}

/** Our SessionStart hook is in the user's or the project's settings (only local files are read). */
export function isTaskSyncInstalled(home: string, cwd: string, cli: string = 'good7ob'): boolean {
  for (const file of [path.join(home, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json')]) {
    try {
      if (hasManagedHooks(readSettings(file).value, cli, ['SessionStart'])) return true;
    } catch {
      /* unreadable: not ours */
    }
  }
  return false;
}
