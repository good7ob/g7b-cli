/**
 * Runner lease (arc-0008 §8.11, api-0004 §6.3 C3): a registered runner claims with `sessionId=r<runner36>_<task36>`,
 * the server opens the agent-exec lease for that session, and `agent listen` renews it every 20 minutes while the
 * slot is busy (`agent-exec/start`, source SKILL, same session = renew), so a long step never expires at 60 minutes.
 */

import { createHash } from 'crypto';
import { ClientInfo } from '../../services/taskSync';
import { session10Of } from '../../services/session';
import { SessionStateStore } from './hook/sessionState';
import { AgentStateStore } from './state';

export const LEASE_RENEW_INTERVAL_MS = 20 * 60_000;

/** The server keeps 10 characters of a session id (session10Of): the runner's id must fit, or two tasks collide. */
const SESSION_ID_MAX = 10;

/**
 * `r<runnerId base36>_<taskId base36>` when it fits in 10 characters (12-16 review M3: `rnr12t1650` and `rnr12t1651`
 * both cut to `rnr12t1650`); else `h` + 9 base36 characters of a SHA-256 over both ids. `_` is no base36 digit
 * (N2: with `t`, (2342, 3) and (1, 3639) were both `r1t2t3`), it passes SESSION_SHAPE, the session-state file name
 * and the server's session10Of (which drops only `-`). The two forms never meet (`r…_…` vs `h…`).
 */
export function runnerSessionId(runnerId: number | undefined, taskId: number | string): string | undefined {
  if (runnerId == null) return undefined;
  let task: string;
  try {
    task = BigInt(String(taskId)).toString(36);
  } catch {
    task = String(taskId);
  }
  const compact = `r${BigInt(Math.trunc(runnerId)).toString(36)}_${task}`;
  if (compact.length <= SESSION_ID_MAX && /^r[a-z0-9]+_[a-z0-9]+$/.test(compact)) return compact;
  const digest = createHash('sha256').update(`${runnerId}:${taskId}`).digest();
  const n = BigInt(`0x${digest.subarray(0, 12).toString('hex')}`);
  return `h${n.toString(36).padStart(SESSION_ID_MAX - 1, '0').slice(-(SESSION_ID_MAX - 1))}`;
}

/** Short, so a renewal never holds up the heartbeat (12-16 review M4). */
export const LEASE_RENEW_TIMEOUT_MS = 3000;

/** `kill(pid, 0)`: true while the process exists (EPERM = exists, owned by someone else). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
}

export interface ChildTracker {
  started(pid: number): void;
  exited(pid: number): void;
  alive(pid: number): boolean;
}

/**
 * N8: children this listen process handed over are known by their exit event; only a pid it does not know (a child
 * started before listen was restarted) is probed with `kill(pid, 0)`.
 */
export function createChildTracker(probe: (pid: number) => boolean = pidAlive): ChildTracker {
  const known = new Map<number, 'running' | 'exited'>();
  return {
    started: (pid) => void (known.get(pid) !== 'exited' && known.set(pid, 'running')),
    exited: (pid) => void known.set(pid, 'exited'),
    alive: (pid) => {
      const s = known.get(pid);
      return s ? s === 'running' : probe(pid);
    },
  };
}

/**
 * One call per heartbeat beat (not awaited by the beat); renews when the busy slot's session was last renewed (or
 * claimed) ≥ interval ago. Stops for the slot's session once the forwarded child is gone, the session state file it
 * had is deleted (`agent end`, SessionEnd) or a renewal answers RELEASED / IGNORED: renewing after the end would
 * open the lease again. Never throws; a failure is logged once until it changes; never two renewals at once.
 */
export function createLeaseRenewer(d: {
  api: { post(url: string, body: unknown, config?: { timeout?: number }): Promise<any> };
  store: AgentStateStore;
  log(m: string): void;
  now?: () => number;
  intervalMs?: number;
  client?: ClientInfo;
  sessions?: SessionStateStore;
  alive?: (pid: number) => boolean;
}): () => Promise<void> {
  const now = d.now ?? Date.now;
  const interval = d.intervalMs ?? LEASE_RENEW_INTERVAL_MS;
  const alive = d.alive ?? pidAlive;
  let last: { key: string; at: number; seenState: boolean; stopped: boolean } | undefined;
  let lastError = '';
  let inFlight = false;
  const stop = (why: string, taskId: number) => {
    if (last && !last.stopped) d.log(`任务 #${taskId} 停止续期执行占用：${why}`);
    if (last) last.stopped = true;
  };
  return async () => {
    if (inFlight) return;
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
    if (last?.key !== key) last = { key, at: Date.parse(slot.claimedAt) || now(), seenState: false, stopped: false };
    if (last.stopped) return;
    if (slot.childExitedAt) return stop(`子进程 ${slot.childPid ?? ''} 已退出`, slot.taskId);
    if (slot.childPid != null && !alive(slot.childPid)) return stop(`子进程 ${slot.childPid} 已退出`, slot.taskId);
    try {
      const state = (d.sessions ?? new SessionStateStore()).read(session10Of(slot.sessionId));
      if (state) last.seenState = true;
      else if (last.seenState) return stop('会话已结束', slot.taskId);
    } catch {
      /* unreadable state: decide on the other signs */
    }
    if (now() - last.at < interval) return;
    inFlight = true;
    try {
      const r = await d.api.post(
        `/progress/tasks/${slot.taskId}/agent-exec/start`,
        { sessionId: slot.sessionId, source: 'SKILL', ...(d.client ? { client: d.client } : {}) },
        { timeout: LEASE_RENEW_TIMEOUT_MS }
      );
      const outcome = r?.signal?.outcome;
      // an internal error of the server in a 200 answer: not renewed, retried on the next beat like a 500
      if (outcome === 'FAILED') throw new Error('平台回复 FAILED');
      last.at = now();
      lastError = '';
      if (outcome === 'RELEASED' || outcome === 'IGNORED') stop(`平台回复 ${outcome}`, slot.taskId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== lastError) d.log(`任务 #${slot.taskId} 执行占用续期失败（下次心跳重试）: ${msg}`);
      lastError = msg;
    } finally {
      inFlight = false;
    }
  };
}
