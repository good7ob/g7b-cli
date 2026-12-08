/**
 * Token usage of the step the local slot holds, read from the Claude Code session that reports it.
 *
 * fix: BUG-634 (good7ob dev, id 2127743062239444993; no GitHub issue) — Runner steps showed 0 tokens on the run page
 * and the cost page: the forwarded `claude -p` session never passed `--tokens`, and the Stop hook writes task-level
 * efforts only. Step tokens / cost come from work records carrying `stepId` (backend RunCostMapper.workRecordsOfStep),
 * so a step report from the slot now writes one such record (4 token kinds + model → priced) and also self-reports
 * the same tokens with done / fail (kept when the record fails). Explicit `--tokens` wins; GOOD7OB_STEP_USAGE=off
 * turns it off.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SESSION_SHAPE, envSessionId } from '../../services/session';
import { AgentStateStore } from '../agent/state';
import { SessionUsage, parseTranscript } from '../agent/usage';
import { StepTarget, TokenReport } from './input';

export const STEP_USAGE_ENV = 'GOOD7OB_STEP_USAGE';

interface Api {
  post(url: string, data?: any): Promise<any>;
}

/** `<home>/.claude/projects/<any project>/<sessionId>.jsonl`: the agent may have cd-ed away from where it started. */
export function findSessionTranscript(sessionId: string, home = os.homedir()): string | undefined {
  const root = path.join(home, '.claude', 'projects');
  if (!fs.existsSync(root)) return undefined;
  return fs
    .readdirSync(root)
    .map((d) => path.join(root, d, `${sessionId}.jsonl`))
    .find((f) => fs.existsSync(f));
}

export const tokensOf = (u: SessionUsage): TokenReport => ({
  input: u.inputTokens,
  output: u.outputTokens,
  cacheRead: u.cacheReadTokens,
  cacheWrite: u.cacheWriteTokens,
});

/** `POST /forge/ai-work-record` body linking the usage to the step (backend fills run / node from the step too). */
export function stepWorkRecordBody(
  u: SessionUsage,
  s: { taskId: number; runId: number; stepId: number; nodeCode?: string | null },
  sessionId: string,
  now = new Date()
): Record<string, unknown> {
  return {
    summary: `运行 #${s.runId} 步骤 #${s.stepId}${s.nodeCode ? ` ${s.nodeCode}` : ''} 的 token 用量（读取 Claude Code 会话自动上报）`,
    aiAgent: 'claude-code',
    outputPath: `runs/${s.runId}/steps/${s.stepId}`,
    status: 'success',
    result: 'completed',
    source: 'CLI',
    completedAt: now.toISOString(),
    taskId: s.taskId,
    runId: s.runId,
    stepId: s.stepId,
    ...(s.nodeCode ? { nodeCode: s.nodeCode } : {}),
    sessionId,
    ...(u.modelCode ? { modelVersion: u.modelCode } : {}),
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens,
    cacheWriteTokens: u.cacheWriteTokens,
    tokenUsage: u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens,
    durationMs: u.workSeconds * 1000,
  };
}

/**
 * Returns `body` with `tokens` added when the target is the slot's step and the session usage since the claim is
 * readable; writes the step's work record first. Never throws: token reporting must not block the step report.
 */
export async function withSessionUsage(
  api: Api,
  store: AgentStateStore,
  t: StepTarget,
  body: Record<string, unknown>,
  warn: (m: string) => void,
  env: NodeJS.ProcessEnv = process.env
): Promise<Record<string, unknown>> {
  if (!t.fromSlot || body.tokens !== undefined || (env[STEP_USAGE_ENV] ?? '').trim().toLowerCase() === 'off') return body;
  try {
    const slot = store.read();
    if (slot.status === 'idle' || slot.stepId !== t.stepId) return body;
    const sessionId = envSessionId(env);
    if (!sessionId || !SESSION_SHAPE.test(sessionId)) {
      warn('· 未自动上报 token：不在 Claude Code 会话内（没有 CLAUDE_CODE_SESSION_ID），需要时用 --tokens 自报');
      return body;
    }
    const file = findSessionTranscript(sessionId);
    if (!file) {
      warn(`· 未自动上报 token：找不到会话 ${sessionId} 的 transcript（~/.claude/projects/*/${sessionId}.jsonl），需要时用 --tokens 自报`);
      return body;
    }
    const usage = parseTranscript(fs.readFileSync(file, 'utf-8'), Date.parse(slot.claimedAt));
    if (usage.messageCount === 0) return body;
    try {
      await api.post('/forge/ai-work-record', stepWorkRecordBody(usage, { ...slot, runId: t.runId, stepId: t.stepId }, sessionId));
    } catch (e) {
      warn(`! token 工作记录写入失败（token 仍随步骤自报，但不计价）: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { ...body, tokens: tokensOf(usage) };
  } catch (e) {
    warn(`! 未自动上报 token：${e instanceof Error ? e.message : String(e)}`);
    return body;
  }
}
