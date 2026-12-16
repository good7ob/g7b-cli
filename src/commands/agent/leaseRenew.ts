/**
 * Runner lease (arc-0008 §8.11, api-0004 §6.3 C3): a registered runner claims with `sessionId=r<runner36>t<task36>`,
 * the server opens the agent-exec lease for that session, and `agent listen` renews it every 20 minutes while the
 * slot is busy (`agent-exec/start`, source SKILL, same session = renew), so a long step never expires at 60 minutes.
 */

import { createHash } from 'crypto';
import { ClientInfo } from '../../services/taskSync';
import { AgentStateStore } from './state';

export const LEASE_RENEW_INTERVAL_MS = 20 * 60_000;

/** The server keeps 10 characters of a session id (session10Of): the runner's id must fit, or two tasks collide. */
const SESSION_ID_MAX = 10;

/**
 * `r<runnerId base36>t<taskId base36>` when it fits in 10 characters (12-16 review M3: `rnr12t1650` and `rnr12t1651`
 * both cut to `rnr12t1650`); else `h` + 9 base36 characters of a SHA-256 over both ids. The two forms never meet
 * (`r…` vs `h…`).
 */
export function runnerSessionId(runnerId: number | undefined, taskId: number | string): string | undefined {
  if (runnerId == null) return undefined;
  let task: string;
  try {
    task = BigInt(String(taskId)).toString(36);
  } catch {
    task = String(taskId);
  }
  const compact = `r${BigInt(Math.trunc(runnerId)).toString(36)}t${task}`;
  if (compact.length <= SESSION_ID_MAX && /^[a-z0-9]+$/.test(compact)) return compact;
  const digest = createHash('sha256').update(`${runnerId}:${taskId}`).digest();
  const n = BigInt(`0x${digest.subarray(0, 12).toString('hex')}`);
  return `h${n.toString(36).padStart(SESSION_ID_MAX - 1, '0').slice(-(SESSION_ID_MAX - 1))}`;
}

/**
 * One call per heartbeat beat; renews when the busy slot's session was last renewed (or claimed) ≥ interval ago.
 * Never throws; a failure is logged once until it changes.
 */
export function createLeaseRenewer(d: {
  api: { post(url: string, body: unknown): Promise<any> };
  store: AgentStateStore;
  log(m: string): void;
  now?: () => number;
  intervalMs?: number;
  client?: ClientInfo;
}): () => Promise<void> {
  const now = d.now ?? Date.now;
  const interval = d.intervalMs ?? LEASE_RENEW_INTERVAL_MS;
  let last: { key: string; at: number } | undefined;
  let lastError = '';
  return async () => {
    let slot;
    try {
      slot = d.store.read();
    } catch {
      return;
    }
    if (slot.status === 'idle' || !slot.sessionId) {
      last = undefined;
      return;
    }
    const key = `${slot.taskId}:${slot.sessionId}:${slot.claimedAt}`;
    if (last?.key !== key) last = { key, at: Date.parse(slot.claimedAt) || now() };
    if (now() - last.at < interval) return;
    try {
      await d.api.post(`/progress/tasks/${slot.taskId}/agent-exec/start`, {
        sessionId: slot.sessionId,
        source: 'SKILL',
        ...(d.client ? { client: d.client } : {}),
      });
      last.at = now();
      lastError = '';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== lastError) d.log(`任务 #${slot.taskId} 执行占用续期失败（下次心跳重试）: ${msg}`);
      lastError = msg;
    }
  };
}
