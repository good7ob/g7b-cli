/**
 * Task progress on `pm task` (prd-0071 1.0.19, api-0071): the `--progress` request fields, the effective progress
 * with its source in get/list, and the `hints` a created task answers with (backend good7ob/backend#1690).
 */
import { InputError, parseIntInRange } from '../../../utils/cliHelpers';

/** `--progress <0-100|auto>`: a number is a manual progress, `auto` (update only) clears it back to the status estimate. */
export function progressFields(options: { progress?: string }, allowAuto: boolean): Record<string, unknown> {
  if (options.progress === undefined) return {};
  const raw = options.progress.trim();
  if (allowAuto && raw.toLowerCase() === 'auto') return { clearProgress: true };
  const hint = allowAuto ? '0-100 的整数或 auto' : '0-100 的整数';
  try {
    return { progress: parseIntInRange(raw, '--progress', 0, 100) };
  } catch (error) {
    throw error instanceof InputError ? new InputError(`${error.message}（取值：${hint}）`) : error;
  }
}

const SOURCE_LABEL: Record<string, string> = { ESTIMATED: '（估）', ROLLUP: '（汇总）' };

/** `30%（估）` for a status estimate, `60%` for a manual or completed value; a backend without `progressSource` shows the bare number. */
export function fmtProgress(task: { progress?: number | null; progressSource?: string } | null | undefined, empty = '-'): string {
  if (typeof task?.progress !== 'number') return empty;
  return `${task.progress}%${SOURCE_LABEL[task.progressSource ?? ''] ?? ''}`;
}

interface Hint {
  code?: string;
  message?: string;
}

/** How to fill in what a known hint says is missing; other codes show the backend's wording alone. */
const HINT_FIX: Record<string, string> = {
  ESTIMATED_HOURS_MISSING: '--estimated-hours N',
  DEADLINE_MISSING: '--deadline YYYY-MM-DD',
};

/** One 提示 line per hint the backend sent with the created task; nothing is made up when it sent none. */
export function printHints(task: { id?: unknown; hints?: Hint[] | null } | null | undefined): void {
  (task?.hints ?? []).forEach((h) => {
    if (!h?.message) return;
    const fix = HINT_FIX[h.code ?? ''];
    console.log(`提示：${h.message}${fix ? `；可用 pm task update ${task?.id ?? '<任务>'} ${fix} 补填` : ''}`);
  });
}
