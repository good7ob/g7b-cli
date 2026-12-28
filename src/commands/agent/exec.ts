/**
 * `good7ob agent start / end` — occupy a task for one agent session (prd-0071 rp-pm-agent-0041..0055,
 * backend api-agent-exec-lease). The backend keeps a Redis lease per task so two windows of the same user
 * cannot work it at once, and sums the execution time.
 *
 * Business failures arrive as HTTP 200 + body.code; ApiClient turns them into an Error carrying `code` and
 * `payload`, so a 409 holder is read from `payload.data.holder`.
 */

import { InputError, fmtDateTime } from '../../utils/cliHelpers';
import { CLAUDE_SESSION_ENV, SESSION_ENV, SESSION_SHAPE, envSessionId } from '../../services/session';
import { ClientInfo, SignalResult, SignalTrigger, describeSignal, isSuccessOutcome } from '../../services/taskSync';

export { SESSION_ENV };
/** Somebody else holds the task (409), like `agent next`'s "slot busy". */
export const EXIT_HELD = 3;

export interface ExecHolder {
  display?: string | null;
  startedAt?: number | null;
}

/** `--session` > `G7B_SESSION_ID` > `CLAUDE_CODE_SESSION_ID`; blank = none. */
export function resolveSessionId(opt: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = (opt ?? '').trim() || envSessionId(env);
  if (!value) return undefined;
  if (!SESSION_SHAPE.test(value)) throw new InputError('sessionId 只能含字母、数字、- 和 _，长度 1~128');
  return value;
}

export function requireSessionId(opt: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const id = resolveSessionId(opt, env);
  if (!id) throw new InputError(`缺少会话 ID：用 --session <uuid> 指定，或设置环境变量 ${SESSION_ENV}（Claude Code 内自带 ${CLAUDE_SESSION_ENV}）`);
  return id;
}

export function fmtSeconds(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return [h ? `${h} 小时` : '', h || m ? `${m} 分` : '', `${s} 秒`].filter(Boolean).join(' ');
}

/** g7b #83: `--estimate <hours>` = the AI's own estimate, (0, 1000]. */
export function parseEstimate(raw: string | undefined): number | undefined {
  if (raw == null) return undefined;
  const n = Number(String(raw).trim());
  if (!String(raw).trim() || !Number.isFinite(n) || n <= 0 || n > 1000) throw new InputError('--estimate 须是大于 0 且不超过 1000 的小时数');
  return n;
}

/** What a SKILL-sourced signal carries besides its own fields (api-0004 §6.3 C1 / C2, §6.8 第 5 条). */
export interface SignalExtra {
  trigger?: SignalTrigger;
  client?: ClientInfo;
}

/**
 * `source: 'SKILL'` is sent explicitly rather than left to the server's default: an old server ignores it, and the
 * new one's statistics then never depend on a default.
 */
function skillFields(extra?: SignalExtra): Record<string, unknown> {
  if (!extra) return {};
  return { source: 'SKILL', ...(extra.trigger ? { trigger: extra.trigger } : {}), ...(extra.client ? { client: extra.client } : {}) };
}

export function startBody(sessionId: string, estimatedHours?: number, extra?: SignalExtra): Record<string, unknown> {
  return { sessionId, ...(estimatedHours != null ? { estimatedHours } : {}), ...skillFields(extra) };
}

export type EndOutcome = { outcome: 'done' | 'blocked'; summary?: string };

/** g7b #83: `--done [--summary]` / `--blocked <reason>`; both or a blank reason are input errors. */
export function parseOutcome(opts: { done?: boolean; blocked?: string; summary?: string }): EndOutcome | undefined {
  const summary = opts.summary?.trim() || undefined;
  if (opts.done && opts.blocked != null) throw new InputError('--done 与 --blocked 只能选一个');
  if (opts.blocked != null) {
    const reason = opts.blocked.trim();
    if (!reason) throw new InputError('--blocked 须写明受阻原因');
    return { outcome: 'blocked', summary: reason };
  }
  if (opts.done) return { outcome: 'done', ...(summary ? { summary } : {}) };
  if (summary) throw new InputError('--summary 只与 --done 一起使用');
  return undefined;
}

export function endBody(sessionId: string | undefined, force: boolean, outcome?: EndOutcome, extra?: SignalExtra): Record<string, unknown> {
  return { ...(sessionId ? { sessionId } : {}), ...(force ? { force: true } : {}), ...(outcome ?? {}), ...skillFields(extra) };
}

/** `r.signal` as one line (`✓ ` success / `! ` otherwise); no signal (old server) → undefined. */
export function describeSignalLine(r: any): string | undefined {
  const sig: SignalResult | undefined = r?.signal;
  if (!sig || typeof sig !== 'object' || !sig.outcome) return undefined;
  return `${isSuccessOutcome(sig.outcome) ? '✓' : '!'} ${describeSignal(sig)}`;
}

export const SEAT_DENIED_TEXT = '你在该组织持非开发席位，不能改任务状态（SEAT_PERMISSION_DENIED）。需要的话请组织管理员调整席位';

/** Team plan, a seat without development rights (12-15 decision): HTTP 403 + code SEAT_PERMISSION_DENIED. */
export function isSeatDenied(e: any): boolean {
  return e?.status === 403 && e?.code === 'SEAT_PERMISSION_DENIED';
}

export const execPath = (taskId: number, action: 'start' | 'end') => `/progress/tasks/${taskId}/agent-exec/${action}`;

export function describeStart(r: any): string {
  if (!r?.enforced) {
    return `! 任务 #${r?.taskId} 的执行占用未启用（后端开关关闭或占用存储不可用）：不做互斥，也不计时`;
  }
  const verb = r.renewed ? '执行占用已续期' : '已开始执行';
  return `✓ 任务 #${r.taskId} ${verb}（${r.subStatus ?? '-'}）\n  执行者: ${r.display ?? '-'}  开始: ${fmtDateTime(r.startedAt)}`;
}

const TASK_STATUS_TEXT: Record<string, string> = {
  awaiting_completion_approval: '待验收',
  blocked: '受阻',
};

export function describeEnd(r: any): string {
  const status = r?.taskStatus ? `\n  任务状态: ${TASK_STATUS_TEXT[r.taskStatus] ?? r.taskStatus}` : '';
  if (!r?.endReason) return `任务 #${r?.taskId} 当前没有执行占用，无需结束${status}`;
  const why = r.endReason === 'FORCE' ? '（强制释放）' : '';
  return `✓ 任务 #${r.taskId} 已结束执行${why}\n  本次: ${fmtSeconds(r.durationSeconds)}  累计: ${fmtSeconds(r.agentExecSeconds)}${status}`;
}

/** The 409 holder of an AgentExecConflictException, or null for any other error. */
export function holderOf(e: any): ExecHolder | null {
  if (e?.code !== 409 && e?.status !== 409) return null;
  return e?.payload?.data?.holder ?? null;
}

export function describeConflict(e: any, holder: ExecHolder, hintForce: boolean): string {
  const lines = [`✗ ${e.message}`, `  占用者: ${holder.display ?? '-'}  开始: ${fmtDateTime(holder.startedAt)}`];
  if (hintForce) lines.push('  如确需接管，加 --force 强制释放（仅任务负责人或项目管理员）');
  return lines.join('\n');
}
