/**
 * Hook version check (arc-0008 §8.6), session-start only: the rules of GET /progress/task-sync/rules, cached 24 h in
 * `<dataDir>/task-sync/rules.json`. The CLI older than `hookMinCliVersion`, or an installed skill older than
 * `rulesVersion`, adds one notice to the session; it never blocks it. The minimum version lives on the server only.
 */

import * as fs from 'fs';
import * as path from 'path';
import { Budget } from './budget';
import { HookHttp } from './hookHttp';
import { SKILL_NAME, skillVersionOf } from '../hooks/skill';

export interface SyncRules {
  rulesVersion: number;
  hookMinCliVersion: string;
  latestCliVersion?: string;
  skillName?: string;
}

export const RULES_PATH = '/progress/task-sync/rules';
export const RULES_TTL_MS = 24 * 3600_000;

function parts(v: string): number[] {
  return String(v ?? '')
    .trim()
    .replace(/^v/, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The installed skill's `version`: the project's (./.claude/skills) first, then the user's (~/.claude/skills). */
export function installedSkillVersion(cwd: string, home: string): number | null {
  for (const root of [cwd, home]) {
    try {
      const v = skillVersionOf(fs.readFileSync(path.join(root, '.claude', 'skills', SKILL_NAME, 'SKILL.md'), 'utf-8'));
      if (v != null) return v;
    } catch {
      /* not installed there */
    }
  }
  return null;
}

function isRules(v: any): v is SyncRules {
  return v && typeof v.rulesVersion === 'number' && typeof v.hookMinCliVersion === 'string';
}

/** A rules refresh never takes more than this, so it cannot eat the budget of the start signal (12-16 review M2). */
export const RULES_CAP_MS = 700;

/**
 * Cached rules when fresh; else refreshed within the budget (at most RULES_CAP_MS); a failed refresh falls back to the
 * stale cache and is reported to `onError`.
 */
export async function loadRules(http: HookHttp, budget: Budget, file: string, nowMs: number, onError?: (e: unknown) => void): Promise<SyncRules | null> {
  let cached: { fetchedAt: number; rules: SyncRules } | undefined;
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (v && typeof v.fetchedAt === 'number' && isRules(v.rules)) cached = v;
  } catch {
    /* no cache */
  }
  if (cached && nowMs - cached.fetchedAt < RULES_TTL_MS) return cached.rules;
  try {
    const rules = await http.get(RULES_PATH, {}, budget, RULES_CAP_MS);
    if (!isRules(rules)) return cached?.rules ?? null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify({ fetchedAt: nowMs, rules }), { encoding: 'utf-8', mode: 0o600 });
    } catch {
      /* cache is best effort */
    }
    return rules;
  } catch (e) {
    onError?.(e);
    return cached?.rules ?? null;
  }
}

export function versionNotice(rules: SyncRules | null, cliVersion: string, skillVersion: number | null, upgrade: string): string | null {
  if (!rules) return null;
  const cliOld = compareSemver(cliVersion, rules.hookMinCliVersion) < 0;
  const skillOld = skillVersion != null && skillVersion < rules.rulesVersion;
  if (!cliOld && !skillOld) return null;
  return `good7ob CLI / 任务同步 skill 版本过低，请运行：${upgrade}，然后 good7ob agent hooks install`;
}
