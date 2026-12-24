/**
 * DF-36 (prd-0194 1.0.5): `good7ob agent pause` / `resume` — stop and restart `agent listen` taking new tasks on this
 * machine (the desktop's resource gate calls them under memory pressure / high load).
 *
 * The backend has no runner pause state (auto_runner, the heartbeat body and RunnerVo.status know online / busy /
 * offline / stale only), so the pause is a local flag, `<data dir>/agent-pause.json`, which listen reads every round
 * and every heartbeat:
 *  - no new claim while it exists; a running task is not interrupted (its slot is still reconciled, its lease renewed);
 *  - paused with an idle slot, the runner goes offline (DELETE heartbeat: its unclaimed leases go back to the pool) and
 *    only the employee heartbeat is sent, so the scheduler never leases work to a runner that will not take it.
 *
 * Per data dir, so per profile (#161). No request and no credential read (#162): no keychain prompt for the desktop.
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import apiClient from '../../services/ApiClient';
import { dataDir } from '../../services/flavor';
import { InputError, checkMaxLength, emit } from '../../utils/cliHelpers';
import { BeatOutcome, sendBeat } from '../heartbeat';
import { HeartbeatRunner, offlinePath } from './runner';

export const PAUSE_FILE = 'agent-pause.json';
const MAX_REASON = 200;

export interface PauseState {
  /** ISO time; null when the flag exists but cannot be read — still paused, so nothing is claimed by accident. */
  pausedAt: string | null;
  reason?: string;
}

const fileOf = (dir: string) => path.join(dir, PAUSE_FILE);

export function readPause(dir: string = dataDir()): PauseState | null {
  let raw: string;
  try {
    raw = fs.readFileSync(fileOf(dir), 'utf-8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : { pausedAt: null };
  }
  try {
    const j = JSON.parse(raw);
    return { pausedAt: typeof j?.pausedAt === 'string' ? j.pausedAt : null, ...(typeof j?.reason === 'string' ? { reason: j.reason } : {}) };
  } catch {
    return { pausedAt: null };
  }
}

export function writePause(dir: string, state: PauseState): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = fileOf(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** @returns whether a flag was there */
export function clearPause(dir: string): boolean {
  try {
    fs.unlinkSync(fileOf(dir));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

/** One line for `agent status` / `service status`. */
export function describePause(p: PauseState | null): string {
  if (!p) return '接单: 正常';
  const detail = [p.pausedAt, p.reason].filter(Boolean).join('，');
  return `接单: 已暂停${detail ? `（${detail}）` : ''}，good7ob agent resume 恢复`;
}

export interface PauseProbe {
  paused: () => boolean;
  slotIdle: () => boolean;
  /** listen's round in flight (resolved when none); awaited only while paused, so a normal beat never waits. */
  round: () => Promise<unknown>;
}

/**
 * listen's heartbeat: paused with an idle slot, the runner goes offline once (DELETE: its unclaimed leases go back to
 * the pool) and only the employee beats (keeps the 401 check and lastBeatAt); otherwise the runner beat as before.
 * ponytail: the scheduler may still lease to the runner until that beat (≤ 30 s); the DELETE releases what it leased.
 */
export function pauseAwareBeat(runner: HeartbeatRunner, probe: PauseProbe, log: (m: string) => void): () => Promise<BeatOutcome> {
  let offline = false;
  const pausedIdle = async () => {
    if (!probe.paused()) return false;
    // fix: #164 https://github.com/good7ob/g7b-cli/pull/164 (review S1) — a claim in flight when the pause lands
    // decides whether the slot is idle: judge after the round, or the DELETE may beat the claim to the backend
    await probe.round();
    return probe.paused() && probe.slotIdle();
  };
  return async () => {
    if (!(await pausedIdle())) {
      if (offline) log('Runner 心跳恢复，重新上线');
      offline = false;
      return sendBeat(runner);
    }
    if (!offline) {
      try {
        await apiClient.delete(offlinePath(runner));
        offline = true;
        log('已暂停接单且工作槽空闲：Runner 已下线，未开始的分配退回队列，只保留 AI 员工心跳');
      } catch (e) {
        log(`暂停后让 Runner 下线失败，下次心跳重试: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return sendBeat();
  };
}

function fail(prefix: string, e: unknown): never {
  console.error(e instanceof InputError ? `✗ 参数错误: ${e.message}` : `✗ ${prefix}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

export function registerPauseCommands(agent: Command): void {
  agent
    .command('pause')
    .description('Stop `agent listen` taking new tasks on this machine (local; a running task carries on). Paused with an idle slot, the runner shows offline and its unclaimed assignments go back to the pool')
    .option('--reason <text>', `Why, shown by agent status / service status (≤ ${MAX_REASON} chars), e.g. memory`)
    .option('--json', 'Output as JSON')
    .action((opts) => {
      try {
        const reason = opts.reason === undefined ? undefined : checkMaxLength(String(opts.reason).trim(), MAX_REASON, '--reason');
        const dir = dataDir();
        const cur = readPause(dir);
        // an existing pause (maybe someone else's, with its own reason) is kept as it is
        const state: PauseState = cur ?? { pausedAt: new Date().toISOString(), ...(reason ? { reason } : {}) };
        if (!cur) writePause(dir, state);
        emit(opts.json, { paused: true, alreadyPaused: !!cur, ...state }, () =>
          `${cur ? '已经是暂停状态，保持不变' : '✓ 已暂停接单'}：agent listen 下一轮起不再领取新任务，正在执行的任务不受影响（good7ob agent resume 恢复）`
        );
      } catch (e) {
        fail('暂停接单失败', e);
      }
    });

  agent
    .command('resume')
    .description('Let `agent listen` take new tasks again (from its next round)')
    .option('--json', 'Output as JSON')
    .action((opts) => {
      try {
        const wasPaused = clearPause(dataDir());
        emit(opts.json, { paused: false, wasPaused }, () =>
          wasPaused ? '✓ 已恢复接单：agent listen 下一轮起继续领取任务' : '没有暂停，接单照常'
        );
      } catch (e) {
        fail('恢复接单失败', e);
      }
    });
}
