/**
 * Task number recognition for the session hooks (arc-0008 §8.2, DD3): env GOOD7OB_TASK_ID → prompt (prompt event
 * only) → current branch. A prompt's `#41` / `#41-5` is a display number, a task link's `taskId=` and a branch's bare
 * number are internal ids. One source naming several different tasks stops the search (the caller asks the person).
 */

import { IdSource } from '../../../services/taskSync';

export type TaskRef =
  | { kind: 'id'; id: number; raw: string; idSource: IdSource }
  | { kind: 'no'; no: string; raw: string; idSource: IdSource };

export type RefPick = { status: 'one'; ref: TaskRef } | { status: 'many'; refs: TaskRef[] } | { status: 'none' };

const FENCE = /```[\s\S]*?(?:```|$)/g;
const INLINE = /`[^`\n]*`/g;
const LINK = /\/project-management\/detail\/\d+\?(?:[^\s#]*&)?taskId=(\d{1,18})(?!\d)/g;
// arc-0008 §8.2: not after a letter, digit, `/` or `#` (backend#1638, PR#12, a/#3), nor after `PR` / `MR` / `issue(s)`
// with an optional `:` and spaces (PR #12, PR: #12, issues #3). No leading 0 (#041, #41-05); a bare number has at
// most 5 digits (#123456 is no task number). Groups: 1-2 = `N-M`, 3 = bare `N`.
const HASH = /(?<![\w/#])(?<!\b(?:pr|mr|issues?)\s*:?\s*)#(?:([1-9]\d{0,8})-([1-9]\d{0,5})|([1-9]\d{0,4}))(?![\d\w]|-\d)/gi;
// a list item at the start of a line (`#1. …`) names no task; `请做 #3213.` at the end of a sentence still does
const LIST_ITEM = /^[ \t]*#\d+\.(?=\s|$)/gm;
const ENV_ID = /^\d+$/;
const ENV_NO = /^\d+-\d+$/;
// last branch segment only (arc R1): `N-M` first (41-5-signal, 2026-12), else a leading number (83-sync, 165)
const SEG_NO = /^(\d{1,9})-(\d{1,6})(?=[-_]|$)/;
const SEG_ID = /^(\d{1,9})(?=[-_]|$)/;
// a date-like segment (release/2026-12, hotfix/2026-12-16) names no task at all: no fallback to the bare number
const SEG_DATE = /^(19|20)\d{2}-(0[1-9]|1[0-2])(?=[-_]|$)/; // two-digit month: feat/2015-3-fix is task 2015-3
// a rough "might carry a task number" for pre-push; the real parsing is the server's PullRequestTitleParser
const MAYBE_SUBJECT = /g7b\s*#\d/i;

export function refsFromEnv(value: string | undefined): TaskRef[] {
  const v = (value ?? '').trim();
  if (ENV_ID.test(v)) return [{ kind: 'id', id: Number(v), raw: v, idSource: 'ENV' }];
  if (ENV_NO.test(v)) return [{ kind: 'no', no: v, raw: v, idSource: 'ENV' }];
  return [];
}

/** Code fences (an unclosed one runs to the end) and inline code never name a task. */
export function stripCode(text: string): string {
  return text.replace(FENCE, ' ').replace(INLINE, ' ');
}

export function refsFromPrompt(prompt: string): TaskRef[] {
  // list markers become spaces of the same length, so the positions (and the order of the refs) stay
  const text = stripCode(prompt ?? '').replace(LIST_ITEM, (m) => ' '.repeat(m.length));
  const found: { at: number; ref: TaskRef }[] = [];
  for (const m of text.matchAll(LINK)) {
    const raw = `taskId=${m[1]}`;
    found.push({ at: (m.index ?? 0) + m[0].length - raw.length, ref: { kind: 'id', id: Number(m[1]), raw, idSource: 'LINK' } });
  }
  for (const m of text.matchAll(HASH)) {
    const no = m[3] != null ? m[3] : `${m[1]}-${m[2]}`;
    found.push({ at: m.index ?? 0, ref: { kind: 'no', no, raw: m[0], idSource: 'PROMPT' } });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.ref);
}

export function refsFromBranch(branch: string | undefined): TaskRef[] {
  const b = (branch ?? '').trim();
  if (!b || b === 'HEAD') return [];
  const seg = b.slice(b.lastIndexOf('/') + 1);
  if (SEG_DATE.test(seg)) return [];
  const no = SEG_NO.exec(seg);
  if (no) return [{ kind: 'no', no: `${no[1]}-${no[2]}`, raw: b, idSource: 'BRANCH' }];
  const id = SEG_ID.exec(seg);
  if (id) return [{ kind: 'id', id: Number(id[1]), raw: b, idSource: 'BRANCH' }];
  return [];
}

export function refKey(r: TaskRef): string {
  return r.kind === 'id' ? `id:${r.id}` : `no:${r.no}`;
}

/** The first source with a result; several different tasks in it → many (stop, do not look further). */
export function pickTaskRef(sources: TaskRef[][]): RefPick {
  for (const refs of sources) {
    if (!refs.length) continue;
    const unique: TaskRef[] = [];
    const seen = new Set<string>();
    for (const r of refs) {
      if (seen.has(refKey(r))) continue;
      seen.add(refKey(r));
      unique.push(r);
    }
    return unique.length === 1 ? { status: 'one', ref: unique[0] } : { status: 'many', refs: unique };
  }
  return { status: 'none' };
}

/**
 * The numbers a commit subject may name (`#165`, `#41-5`), none without a `g7b #`. Every number after it counts: the
 * server reads lists (`g7b #165, #166`), and one too many here costs nothing.
 */
export function subjectRefs(subject: string): string[] {
  const at = subject.search(MAYBE_SUBJECT);
  return at < 0 ? [] : [...new Set(subject.slice(at).match(/#\d+(?:-\d+)?/g) ?? [])];
}

/** pre-push: could the branch or a commit subject name a task? Decides only whether the "no task" hint shows. */
export function mightHaveTaskRef(branch: string, subjects: string[]): boolean {
  return refsFromBranch(branch).length > 0 || subjects.some((s) => subjectRefs(s).length > 0);
}
