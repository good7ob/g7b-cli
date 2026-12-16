/**
 * Runner lease (arc-0008 §8.11, api-0004 §6.3 C3): a registered runner claims with `sessionId=rnr<runnerId>t<taskId>`,
 * the server opens the agent-exec lease for that session, and `agent listen` renews it every 20 minutes while the
 * slot is busy (`agent-exec/start`, source SKILL, same session = renew), so a long step never expires at 60 minutes.
 */

import { ClientInfo } from '../../services/taskSync';
import { AgentStateStore } from './state';

export const LEASE_RENEW_INTERVAL_MS = 20 * 60_000;

export function runnerSessionId(runnerId: number | undefined, taskId: number): string | undefined {
  return runnerId != null ? `rnr${runnerId}t${taskId}` : undefined;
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
