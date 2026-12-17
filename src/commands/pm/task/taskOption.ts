import chalk from 'chalk';
import apiClient from '../../../services/ApiClient';
import { SignalOutcome, SignalResult, describeSignal, taskLabel } from '../../../services/taskSync';
import { InputError, collect, describeError, stripControl } from '../../../utils/cliHelpers';
import { describeResolved, isDisplayNoRef, resolveTaskRefForSync } from './ref';

/**
 * `--task <ref>` of the platform commands (prd-0192 rp-pm-sync-0036, api-0004 §6.4): the tasks an operation belongs to
 * go along as `taskIds`; the server links and starts them and answers one result per task in `taskSync`, next to `data`.
 */
export const MAX_TASK_REFS = 10;
export const TASK_OPTION = [
  '--task <ref>',
  '关联任务：内部 id（纯数字）或显示号（41-5），可重复，最多 10 个，须同一项目；操作成功后关联并开始这些任务',
] as const;
export const collectTask = collect;

/** A task named with `--task`: the id that is sent, and what the user typed. */
export interface NamedTask {
  id: number;
  ref: string;
}

/** Names from the server on one line: no control characters, and no line break that could pass for a result of its own. */
const oneLine = (text: string) => stripControl(text).replace(/\s*\n\s*/g, ' ');

/**
 * Every ref is checked before the first request; display numbers then go through by-no (resolveTaskRefForSync). The same
 * task twice counts once. A failed lookup is thrown without its `code`: a command would explain it with its own texts
 * (1002 = 「设计文档不存在」).
 *
 * `verify` also reads each task by its id, for a command whose `taskIds` replace the linked ones: the server passes over
 * an id the caller cannot see, so a mistyped one would leave the object with no task. Display numbers are read as well:
 * by-no does not apply an AI employee's product scope, the read by id does.
 */
export async function resolveTasks(refs: string[], opts: { cwd?: string; verify?: boolean } = {}): Promise<NamedTask[]> {
  const unique = Array.from(new Set(refs.map((r) => (isDisplayNoRef(r.trim()) ? r.trim().replace('#', '') : r.trim()))));
  const bad = unique.find((r) => !isDisplayNoRef(r) && !(/^[1-9]\d*$/.test(r) && Number.isSafeInteger(Number(r))));
  if (bad !== undefined && /^#\d+$/.test(bad)) {
    throw new InputError(`顶层任务的显示号（${bad}）不能用，请写内部 id（纯数字）：看 good7ob pm task list 的 ID 列，或任务详情页网址里的 taskId=`);
  }
  if (bad !== undefined) throw new InputError(`任务号格式：内部 id（如 165）或显示号（如 41-5），收到: ${bad || '(空)'}`);
  if (unique.length > MAX_TASK_REFS) throw new InputError(`--task 最多 ${MAX_TASK_REFS} 个，当前 ${unique.length} 个`);

  const named = new Map<number, NamedTask>();
  for (const ref of unique) {
    try {
      const resolved = await resolveTaskRefForSync(ref, opts.cwd);
      if (opts.verify) {
        const task = await apiClient.get(`/progress/tasks/${resolved.id}`);
        if (!task) throw new Error('服务器没有返回任务');
        resolved.task = task;
      }
      const note = describeResolved(ref, resolved);
      if (note) console.error(oneLine(note));
      const id = Number(resolved.id);
      if (!named.has(id)) named.set(id, { id, ref });
    } catch (e) {
      if (e instanceof InputError) throw e;
      throw new Error(`--task ${ref} 查不到任务：${describeError(e)}`);
    }
  }
  return Array.from(named.values());
}

/** `{ taskIds }` for a JSON body; `{}` without `--task`, so the body stays what it was. */
export const taskIdsBody = (tasks: NamedTask[]): { taskIds?: number[] } => (tasks.length ? { taskIds: tasks.map((t) => t.id) } : {});

/** After one of these the task is in progress. A platform DUPLICATE is not: the server answers ALREADY for those. */
const IN_PROGRESS: readonly SignalOutcome[] = ['ADVANCED', 'ALREADY', 'RENEWED'];

const REFUSED_BY: Record<string, string> = {
  SEAT: '非开发席位',
  EMPLOYEE_CAPABILITY: 'AI 员工没有写任务的权限',
  EMPLOYEE_SCOPE: '任务不在 AI 员工的产品范围内',
};

const nameOf = (t: NamedTask) => (t.ref === String(t.id) ? `内部 id ${t.id}` : `${t.ref}（内部 id ${t.id}）`);

/** A task the caller cannot see comes back without id and number, only with the `ref` (= the id) that was sent. */
const isAbout = (r: SignalResult, t: NamedTask) => String(r.taskId ?? r.ref) === String(t.id);

/** One result as text. It ends with the internal id: that is what a bare number typed with `--task` is. */
function lineOf(r: SignalResult, named: NamedTask[]): string {
  let text = describeSignal(r);
  const notes: string[] = [];
  if (r.outcome === 'DUPLICATE') {
    text = `${r.message ?? `${taskLabel(r)} 10 分钟内已处理过同一信号`}，这次没有更新它`;
    if (r.fromStatus) notes.push(`处理时的状态：${r.fromStatus}`);
  } else if (r.reason === 'NO_PERMISSION' && r.message && REFUSED_BY[r.reasonDetail ?? '']) {
    notes.push(REFUSED_BY[r.reasonDetail ?? '']);
  }
  // without a task id the `#166` of the server's text is the internal id as well, not a display number
  const task = r.taskId == null ? named.find((t) => isAbout(r, t)) : undefined;
  if (task && task.ref !== String(task.id)) notes.push(task.ref);
  const id = r.taskId ?? task?.id;
  if (id != null) notes.push(`内部 id ${id}`);
  return notes.length ? `${text}（${notes.join('，')}）` : text;
}

/**
 * What happened to each task, on stderr (stdout and the exit code belong to the operation, which succeeded: 0040).
 *
 * A named task without a result is never passed off as started. The server leaves out a task that was linked before and
 * is completed / cancelled; a server without the feature ignores `taskIds` and leaves out everything. With no result at
 * all the two look the same, so both are said; any result proves the server knows `taskIds`.
 */
export function printTaskSync(
  rows: SignalResult[] | undefined,
  named: NamedTask[] = [],
  write: (line: string) => void = (line) => console.error(line)
): void {
  const results = (rows ?? []).filter((r) => r?.outcome);
  const missing = named.filter((t) => !results.some((r) => isAbout(r, t)));
  if (!results.length && !missing.length) return;
  const warn = (text: string) => write(chalk.stderr.yellow.bold(`  ⚠ ${oneLine(text)}`));

  write('关联任务：');
  for (const r of results) {
    if (IN_PROGRESS.includes(r.outcome)) {
      write(`  ✓ ${oneLine(lineOf(r, named))}`);
      continue;
    }
    warn(lineOf(r, named));
    // not guard.overrideCommand: it names `pm task update --prereq-reason`, which this CLI does not have
    if (r.reason === 'GUARD_REFUSED' && r.guard?.overridePath) write(`    任务详情：${oneLine(r.guard.overridePath)}`);
  }
  if (!missing.length) return;
  if (!results.length) {
    warn(`服务器没有返回处理结果，不能确认这些任务已关联或已开始：${missing.map(nameOf).join('、')}`);
    write('    可能是服务器版本还不支持 --task（会直接忽略），也可能是任务此前已关联、且已完成或已取消（不会再开始）');
    write('    查看任务状态：good7ob pm task get <内部 id>');
    return;
  }
  missing.forEach((t) =>
    warn(`${nameOf(t)}：服务器没有返回它的结果，不能当作已开始；通常是它此前已关联、且已完成或已取消。查看状态：good7ob pm task get ${t.id}`));
}
