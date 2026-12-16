/**
 * The task-sync skill (arc-0008 §7): one text, `assets/skills/good7ob-task-sync/SKILL.md` in the package. Its front
 * matter `version` equals the backend's SyncRules.RULES_VERSION.
 */

export const SKILL_NAME = 'good7ob-task-sync';

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

/** `version: N` of the front matter, or null. */
export function skillVersionOf(text: string): number | null {
  const fm = FRONT_MATTER.exec(text ?? '');
  const m = fm && /^version:\s*(\d+)\s*$/m.exec(fm[1]);
  return m ? Number(m[1]) : null;
}
