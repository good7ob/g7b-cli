/**
 * Token usage of the step the local slot holds, read from the Claude Code session that was forwarded that step.
 *
 * fix: BUG-634 (good7ob dev, id 2127743062239444993; no GitHub issue) — Runner steps showed 0 tokens on the run page
 * and the cost page: the forwarded `claude -p` session never passed `--tokens`, and the Stop hook writes task-level
 * efforts only (and does not run under `--safe-mode`). Step tokens / cost come from work records carrying `stepId`
 * (backend RunCostMapper.workRecordsOfStep, summed without dedup), so a step report from the slot writes one such
 * record (4 token kinds + model → priced) and also self-reports the same tokens with done / fail.
 *
 * Guards (independent review of PR #144):
 * - only the session `agent listen` forwarded this step (env GOOD7OB_SLOT_STEP_ID = the slot's step) charges its
 *   tokens — a person finishing the step from another Claude Code session must not charge theirs (M2);
 * - the record is written once per held step (`usageRecordedAt` on the slot), so a re-run after a failed done / fail
 *   does not double the step (M1);
 * - subagent transcripts (`<session>/subagents/*.jsonl`) are added (S1).
 * Explicit `--tokens` wins; GOOD7OB_STEP_USAGE=off turns it off. Never blocks the step report.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CLAUDE_SESSION_ENV, SESSION_ENV, SESSION_SHAPE } from '../../services/session';
import { AgentStateStore } from '../agent/state';
import { SLOT_STEP_ENV } from '../agent/forward';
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

/** Main transcript plus `<dir>/<sessionId>/subagents/*.jsonl`, each cut at `sinceMs`, summed. Model: the main one's. */
export function sessionUsage(mainFile: string, sinceMs: number): SessionUsage {
  const subDir = path.join(path.dirname(mainFile), path.basename(mainFile, '.jsonl'), 'subagents');
  const subs = fs.existsSync(subDir) ? fs.readdirSync(subDir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(subDir, f)) : [];
  const [main, ...rest] = [mainFile, ...subs].map((f) => parseTranscript(fs.readFileSync(f, 'utf-8'), sinceMs));
  return rest.reduce(
    (a, u) => ({
      ...a,
      inputTokens: a.inputTokens + u.inputTokens,
      outputTokens: a.outputTokens + u.outputTokens,
      cacheReadTokens: a.cacheReadTokens + u.cacheReadTokens,
      cacheWriteTokens: a.cacheWriteTokens + u.cacheWriteTokens,
      messageCount: a.messageCount + u.messageCount,
      modelCode: a.modelCode ?? u.modelCode,
    }),
    main
  );
}

export const tokensOf = (u: SessionUsage): TokenReport => ({
  input: u.inputTokens,
  output: u.outputTokens,
  cacheRead: u.cacheReadTokens,
  cacheWrite: u.cacheWriteTokens,
});

/**
 * `POST /forge/ai-work-record` body linking the usage to the step (backend fills run / node from the step too).
 * No session id: the full id never goes on the wire (services/session.ts). The model must match an `ai_model`
 * code with a price in force to be priced ACTUAL; otherwise the backend falls back to the automation's estimate
 * (ESTIMATED) or leaves the cost unpriced (tokens still count).
 */
export function stepWorkRecordBody(
  u: SessionUsage,
  s: { taskId: number; runId: number; stepId: number; nodeCode?: string | null },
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
    ...(u.modelCode ? { modelVersion: u.modelCode } : {}),
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cacheReadTokens: u.cacheReadTokens,
    cacheWriteTokens: u.cacheWriteTokens,
    tokenUsage: u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens,
    durationMs: u.workSeconds * 1000,
  };
}

/** Transcript name: Claude Code's own session id first (G7B_SESSION_ID may be an agent-window id). */
const transcriptSessionId = (env: NodeJS.ProcessEnv): string | undefined =>
  [env[CLAUDE_SESSION_ENV], env[SESSION_ENV]].map((v) => (v ?? '').trim()).find(Boolean);

/** Remembers on the slot that this step's record is written (only while the slot still holds the step). */
async function markRecorded(store: AgentStateStore, stepId: number): Promise<void> {
  await store.withLock(async () => {
    const cur = store.read();
    if (cur.status !== 'idle' && cur.stepId === stepId) store.write({ ...cur, usageRecordedAt: new Date().toISOString() });
  });
}

/**
 * Returns `body` with `tokens` added when the target is the slot's step, this is the session forwarded that step and
 * its usage since the claim is readable; writes the step's work record first (once). Never throws.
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
    const sessionId = transcriptSessionId(env);
    if (!sessionId || !SESSION_SHAPE.test(sessionId)) return body; // not a Claude Code session (Codex, a terminal)
    if ((env[SLOT_STEP_ENV] ?? '').trim() !== String(t.stepId)) {
      warn(`· 未自动上报 token：本会话不是 agent listen 转交执行步骤 #${t.stepId} 的会话（${SLOT_STEP_ENV} 不符），需要时用 --tokens 自报`);
      return body;
    }
    const file = findSessionTranscript(sessionId);
    if (!file) {
      warn(`· 未自动上报 token：找不到会话 ${sessionId} 的 transcript（~/.claude/projects/*/${sessionId}.jsonl），需要时用 --tokens 自报`);
      return body;
    }
    const usage = sessionUsage(file, Date.parse(slot.claimedAt));
    if (usage.messageCount === 0) return body;
    if (!slot.usageRecordedAt) {
      try {
        await api.post('/forge/ai-work-record', stepWorkRecordBody(usage, { ...slot, runId: t.runId, stepId: t.stepId }));
        await markRecorded(store, t.stepId);
      } catch (e) {
        warn(`! token 工作记录写入失败（token 仍随步骤自报，但不计价）: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ...body, tokens: tokensOf(usage) };
  } catch (e) {
    warn(`! 未自动上报 token：${e instanceof Error ? e.message : String(e)}`);
    return body;
  }
}
