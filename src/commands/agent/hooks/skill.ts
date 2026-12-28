/**
 * The task-sync skill (arc-0008 §7): one text, `assets/skills/good7ob-task-sync/SKILL.md` in the package. Installed
 * as a Claude Code skill and rendered into the Codex AGENTS.md block. Its front matter `version` equals the
 * backend's SyncRules.RULES_VERSION (src/__tests__/skillVersion.test.ts).
 */

import * as fs from 'fs';
import * as path from 'path';

export const SKILL_NAME = 'good7ob-task-sync';

/** Same root as version.ts's INSTALL_ROOT (dist/commands/agent/hooks → package root). */
const INSTALL_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

export function bundledSkillPath(root: string = INSTALL_ROOT): string {
  return path.join(root, 'assets', 'skills', SKILL_NAME, 'SKILL.md');
}

export function readBundledSkill(root?: string): string {
  return fs.readFileSync(bundledSkillPath(root), 'utf-8');
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

/** `version: N` of the front matter, or null. */
export function skillVersionOf(text: string): number | null {
  const fm = FRONT_MATTER.exec(text ?? '');
  const m = fm && /^version:\s*(\d+)\s*$/m.exec(fm[1]);
  return m ? Number(m[1]) : null;
}

/** The body without the front matter and the blank line after it. */
export function skillBody(text: string): string {
  return String(text ?? '').replace(FRONT_MATTER, '').replace(/^\r?\n/, '');
}

/** `~/.claude/skills/good7ob-task-sync` (user) or `./.claude/skills/good7ob-task-sync` (project). */
export function skillDir(scope: 'user' | 'project', home: string, cwd: string): string {
  return path.join(scope === 'user' ? home : cwd, '.claude', 'skills', SKILL_NAME);
}
