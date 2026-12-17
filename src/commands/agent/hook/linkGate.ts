/**
 * Whether a hook may signal in this repository (12-16 product decision, TS-113; N6 for project level): only in a
 * repository linked to a platform project (`git config --local good7ob.projectId`, never the global
 * GOOD7OB_PROJECT_ID), or in a session the Runner started (GOOD7OB_TASK_ID). The same for a project-level hook: its
 * settings file is committed, the local link is not, so a teammate's fresh clone stays silent. In an unlinked
 * repository nothing is recognised and no platform call is made (log outcome UNLINKED); at most one hint line per
 * repository per day.
 */

import * as fs from 'fs';
import * as path from 'path';
import { taskSyncDir } from './sessionState';
import { ManagedEvent, SUBCOMMAND } from '../hooks/settingsHooks';

export type HookScope = 'user' | 'project';
export type LinkState = 'linked' | 'env' | 'project-scope' | 'unlinked';

export function linkState(scope: HookScope, env: NodeJS.ProcessEnv, gitProject: number | undefined): LinkState {
  if ((env.GOOD7OB_TASK_ID ?? '').trim()) return 'env';
  if (gitProject !== undefined) return scope === 'project' ? 'project-scope' : 'linked';
  return 'unlinked';
}

export const UNLINKED_HINT =
  '本仓库未关联 Good7ob 项目，任务同步未启用：good7ob pm project use <id> 后在本仓库运行 good7ob agent hooks install（或 good7ob agent hooks install --project <id>）';

/** N6: a project-level hook in a clone without the local link (the settings file came with the repository). */
export const UNLINKED_PROJECT_HINT =
  '本仓库未关联 Good7ob 项目，仓库里的任务同步 hook 不发信号：运行 good7ob agent hooks install --scope project --project <id>（只写本机 git config --local good7ob.projectId）';

const MAX_REPOS = 200;

function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** `{ "<repo root>": "YYYY-MM-DD" }`: the day the unlinked hint was last shown for each repository. */
export class UnlinkedHintStore {
  constructor(private readonly file: string = path.join(taskSyncDir(), 'unlinked-hints.json')) {}

  private read(): Record<string, string> {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }

  /** True once per repository per local day, recorded at once; a write failure counts as shown (no spamming). */
  shouldHint(repoRoot: string, nowMs: number): boolean {
    const day = localDay(nowMs);
    const all = this.read();
    if (all[repoRoot] === day) return false;
    delete all[repoRoot];
    all[repoRoot] = day;
    const keys = Object.keys(all);
    const kept = keys.length > MAX_REPOS ? Object.fromEntries(keys.slice(-MAX_REPOS).map((k) => [k, all[k]])) : all;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, JSON.stringify(kept), { encoding: 'utf-8', mode: 0o600 });
    } catch {
      return false;
    }
    return true;
  }
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * L6: with both a user-level and a project-level hook installed Claude Code runs both. The project-level one wins
 * (it is not limited to linked repositories, so letting it yield could lose a signal in an unlinked repository):
 * the user-level hook sees our `--scope project` command for the same event in the project's settings and does
 * nothing. Any cli name counts (`hooks install --cli`). Unreadable settings = not installed.
 */
export function projectHookInstalled(projectDir: string | undefined, event: ManagedEvent): boolean {
  if (!projectDir) return false;
  const ours = new RegExp(`(^|\\s)${escapeRe(SUBCOMMAND[event])} --scope project(\\s|$)`);
  for (const name of ['settings.json', 'settings.local.json']) {
    try {
      const groups = JSON.parse(fs.readFileSync(path.join(projectDir, '.claude', name), 'utf-8'))?.hooks?.[event];
      if (!Array.isArray(groups)) continue;
      if (groups.some((g: any) => Array.isArray(g?.hooks) && g.hooks.some((h: any) => typeof h?.command === 'string' && ours.test(h.command)))) return true;
    } catch {
      /* missing or not JSON */
    }
  }
  return false;
}
