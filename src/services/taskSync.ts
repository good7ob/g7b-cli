/**
 * Task status sync (prd-0192, arc-0008 / api-0004 §6.1): the signal result every signalling endpoint returns, and
 * the one-line texts the hook, `agent start / end` and `--task` print for it. The server's `message` is the text;
 * the fallbacks below only cover an old server and network fallbacks.
 */

export type SignalSource = 'CLAIM' | 'RUN' | 'SKILL' | 'HOOK' | 'CODE' | 'PLATFORM' | 'TIMEOUT';
export type SignalOutcome = 'ADVANCED' | 'ALREADY' | 'RENEWED' | 'DUPLICATE' | 'IGNORED' | 'RELEASED' | 'DONE' | 'BLOCKED' | 'FAILED';

export interface SignalResult {
  taskId: number | null;
  taskNo: string | null;
  ref?: string;
  source: SignalSource;
  kind?: 'START' | 'RENEW' | 'END';
  outcome: SignalOutcome;
  reason?: string | null;
  reasonDetail?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  executorWritten?: boolean;
  lease?: { enforced?: boolean; expiresAt?: string; holder?: { display?: string } } | null;
  guard?: { missing?: unknown[]; overridePath?: string; overrideCommand?: string } | null;
  traceWritten?: boolean;
  message?: string;
}

export type IdSource = 'ENV' | 'PROMPT' | 'LINK' | 'BRANCH' | 'COMMIT' | 'EXPLICIT';

export interface SignalTrigger {
  type: 'SESSION' | 'PROMPT' | 'COMMIT' | 'MANUAL_CMD';
  idSource?: IdSource;
  ref?: string;
  hookEvent?: 'SessionStart' | 'UserPromptSubmit' | 'SessionEnd';
  branch?: string;
}

/** Sent as `client` with every signal (api-0004 §6.3 C1); the server counts hook versions from it. */
export interface ClientInfo {
  cliVersion: string;
  rulesVersion: number | null;
}

export function clientInfo(cliVersion: string, rulesVersion: number | null): ClientInfo {
  return { cliVersion, rulesVersion };
}

/** Everything but IGNORED / FAILED moved or kept the task where it should be. */
export function isSuccessOutcome(o: SignalOutcome): boolean {
  return o !== 'IGNORED' && o !== 'FAILED';
}

/** `#41-5`, else `#165`, else the caller's own ref. */
export function taskLabel(r: Pick<SignalResult, 'taskNo' | 'taskId' | 'ref'>): string {
  if (r.taskNo) return `#${String(r.taskNo).replace(/^#/, '')}`;
  if (r.taskId != null) return `#${r.taskId}`;
  return r.ref ?? '-';
}

const OUTCOME_TEXT: Partial<Record<SignalOutcome, (label: string) => string>> = {
  ADVANCED: (l) => `已开始 ${l}`,
  ALREADY: (l) => `${l} 已在进行中`,
  RENEWED: (l) => `${l} 执行占用已续期`,
  DUPLICATE: (l) => `${l} 已在进行中（重复信号）`,
  RELEASED: (l) => `${l} 已释放执行占用`,
  DONE: (l) => `${l} 已交验收`,
  BLOCKED: (l) => `${l} 已转受阻`,
};

/** The server's `message` when given, else a fallback by outcome / reason. */
export function describeSignal(r: SignalResult): string {
  if (r.message) return r.message;
  const label = taskLabel(r);
  const byOutcome = OUTCOME_TEXT[r.outcome];
  if (byOutcome) return byOutcome(label);
  switch (r.reason) {
    case 'NOT_FOUND':
      return `任务 ${label} 不存在或无权编辑`;
    case 'DELETED':
      return `任务 ${label} 已删除，未更新`;
    case 'NO_PERMISSION':
      return `未能更新任务 ${label} 的状态：无编辑权限${r.reasonDetail === 'SEAT' ? '（非开发席位）' : ''}`;
    case 'STATUS_NOT_ALLOWED':
      return `任务 ${label} 当前状态（${r.fromStatus ?? '-'}）不能开始`;
    case 'LEASE_HELD':
      return `任务 ${label} 正由 ${r.lease?.holder?.display ?? '他人'} 执行`;
    case 'GUARD_REFUSED':
      return `任务 ${label} 被开工守卫拦下：${r.guard?.overrideCommand ?? '-'}`;
    default:
      return `未能更新任务 ${label} 的状态（${r.reason ?? r.outcome}）`;
  }
}
