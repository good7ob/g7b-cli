import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerAgentCommands } from '../index';
import { noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';
import apiClient from '../../../services/ApiClient';
import configService from '../../../services/ConfigService';
import { PROFILE_ENV } from '../../../services/profile';
import { AgentStateStore, busyState } from '../state';
import { PAUSE_FILE, pauseAwareBeat, readPause } from '../pause';

// Same isolation as agent.cli.test.ts: os.homedir() is mocked so nothing touches the real ~/.good7ob*.
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let tmpHome: string;
const root = () => path.join(tmpHome, '.good7ob');

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-pause-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
  delete process.env[PROFILE_ENV];
});
afterEach(() => {
  delete process.env[PROFILE_ENV];
  fs.rmSync(tmpHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const statusJson = async () => JSON.parse((await runCli(registerAgentCommands, ['agent', 'status', '--json'])).stdout);

describe('DF-36 good7ob agent pause / resume', () => {
  it('pause writes the local flag (no request), status --json shows it, resume clears it', async () => {
    expect((await statusJson()).paused).toBeNull();

    const p = await runCli(registerAgentCommands, ['agent', 'pause', '--reason', 'memory', '--json']);
    expect(p.exitCode).toBeUndefined();
    expect(noHttpCalls(p)).toBe(true);
    const out = JSON.parse(p.stdout);
    expect(out).toMatchObject({ paused: true, alreadyPaused: false, pausedAt: expect.any(String), reason: 'memory' });
    expect(fs.existsSync(path.join(root(), PAUSE_FILE))).toBe(true);
    expect((await statusJson()).paused).toEqual({ pausedAt: out.pausedAt, reason: 'memory' });
    expect((await runCli(registerAgentCommands, ['agent', 'status'])).stdout).toContain('接单: 已暂停');

    // a second pause keeps the first one (its time and reason) as it is
    const again = await runCli(registerAgentCommands, ['agent', 'pause', '--reason', 'manual', '--json']);
    expect(JSON.parse(again.stdout)).toMatchObject({ paused: true, alreadyPaused: true, pausedAt: out.pausedAt, reason: 'memory' });

    const r = await runCli(registerAgentCommands, ['agent', 'resume', '--json']);
    expect(r.exitCode).toBeUndefined();
    expect(noHttpCalls(r)).toBe(true);
    expect(JSON.parse(r.stdout)).toEqual({ paused: false, wasPaused: true });
    expect((await statusJson()).paused).toBeNull();
    expect(fs.existsSync(path.join(root(), PAUSE_FILE))).toBe(false);

    const twice = await runCli(registerAgentCommands, ['agent', 'resume']);
    expect(twice.exitCode).toBeUndefined();
    expect(twice.stdout).toContain('没有暂停');
  });

  it('text output says the running task is not interrupted', async () => {
    const p = await runCli(registerAgentCommands, ['agent', 'pause']);
    expect(p.stdout).toContain('已暂停接单');
    expect(p.stdout).toContain('正在执行的任务不受影响');
    expect(readPause(root())).toMatchObject({ pausedAt: expect.any(String) });
    expect(readPause(root())?.reason).toBeUndefined();
  });

  it('rejects an over-long reason before writing anything', async () => {
    const p = await runCli(registerAgentCommands, ['agent', 'pause', '--reason', 'x'.repeat(201)]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr).toContain('--reason');
    expect(readPause(root())).toBeNull();
  });

  it('a corrupt flag file still counts as paused (never claim by accident) and resume removes it', async () => {
    fs.mkdirSync(root(), { recursive: true });
    fs.writeFileSync(path.join(root(), PAUSE_FILE), '{oops');
    expect(readPause(root())).toEqual({ pausedAt: null });
    await runCli(registerAgentCommands, ['agent', 'resume']);
    expect(readPause(root())).toBeNull();
  });

  it('the flag belongs to the active profile (same data dir as the slot, #161)', async () => {
    process.env[PROFILE_ENV] = 'p1';
    await runCli(registerAgentCommands, ['agent', 'pause']);
    expect(readPause(path.join(tmpHome, '.good7ob-profiles', 'p1'))).not.toBeNull();
    delete process.env[PROFILE_ENV];
    expect(readPause(root())).toBeNull();
    expect((await statusJson()).paused).toBeNull();
  });
});

describe('DF-36 agent listen while paused', () => {
  const calls = (r: Awaited<ReturnType<typeof runCli>>) =>
    (['post', 'get', 'delete'] as const).flatMap((m) => r.http[m].mock.calls.map((c) => `${m} ${c[0]}`));
  const handler = (m: string, url: string) => {
    if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 12, hostKey: 'mbp' });
    if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({ stopStepIds: [] });
    if (m === 'get' && url === '/progress/tasks/11') return ok({ status: 'in_progress' });
    if (m === 'get') return ok([{ id: 21 }]);
    return ok({ id: 21, status: 'in_progress' });
  };

  beforeEach(() => {
    vi.spyOn(configService, 'saveConfig').mockImplementation(() => undefined);
    configService.set('agent', { forward: { command: 'true' } });
  });
  afterEach(() => configService.set('agent', undefined));

  it('old backend (answer without paused), idle: no queue pull or claim; the runner goes offline (its unclaimed leases go back)', async () => {
    await runCli(registerAgentCommands, ['agent', 'pause', '--reason', 'memory']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], handler);
    expect(r.exitCode).toBeUndefined();
    const c = calls(r);
    expect(c.some((x) => x.startsWith('get /progress/agent-tasks'))).toBe(false);
    expect(c.some((x) => x.includes('/claim'))).toBe(false);
    // the paused beat tells the backend; its answer has no `paused`, so this backend would keep leasing work here
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp', paused: true, pauseReason: 'memory' });
    // once on pausing (#164 fallback), once more on exit (finish)
    expect(r.http.delete.mock.calls.map((c) => c[0])).toEqual(['/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12', '/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12']);
    expect(r.stdout).toContain('Runner 已下线，未开始的分配退回队列');
    expect(r.stdout).toContain('已暂停接单，不领取新任务');
  });

  it('busy: the running task keeps its runner beat (lease renewal), nothing new is claimed', async () => {
    new AgentStateStore(root()).write(busyState({ id: 11 } as any, Date.now(), 60));
    await runCli(registerAgentCommands, ['agent', 'pause']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], handler);
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp', paused: true });
    const c = calls(r);
    expect(c.some((x) => x.startsWith('get /progress/agent-tasks'))).toBe(false);
    expect(c).toContain('get /progress/tasks/11');
    expect(new AgentStateStore(root()).read()).toMatchObject({ status: 'busy', taskId: 11 });
    expect(r.http.delete).toHaveBeenCalledTimes(1); // only the exit's: the running task keeps the runner online
  });

  it('after resume listen claims again with the runner beat', async () => {
    await runCli(registerAgentCommands, ['agent', 'pause']);
    await runCli(registerAgentCommands, ['agent', 'resume']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], handler);
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp' });
    expect(calls(r).some((x) => x.startsWith('post /progress/tasks/21/claim?runnerId=12'))).toBe(true);
    expect(r.http.delete).toHaveBeenCalledTimes(1); // only the exit's
  });

  it('new backend (answer paused: true), idle: every beat says paused with the reason, the runner stays online, no DELETE', async () => {
    const knows = (m: string, url: string) =>
      m === 'post' && url === '/api/v1/me/heartbeat' ? ok({ stopStepIds: [], reassignHint: false, paused: true }) : handler(m, url);
    await runCli(registerAgentCommands, ['agent', 'pause', '--reason', 'memory']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], knows);
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp', paused: true, pauseReason: 'memory' });
    expect(r.http.post).not.toHaveBeenCalledWith('/api/v1/me/heartbeat', undefined);
    expect(calls(r).some((x) => x.includes('/claim'))).toBe(false);
    expect(r.http.delete).toHaveBeenCalledTimes(1); // only the exit's: the backend keeps it online as paused
    expect(r.stdout).toContain('Runner 保持在线');
    expect(r.stdout).not.toContain('Runner 已下线');
    // agent status --json keeps its shape (the desktop reads it)
    expect((await statusJson()).paused).toEqual({ pausedAt: expect.any(String), reason: 'memory' });
  });
});

describe('#164 S1: the paused-heartbeat waits for a round in flight', () => {
  const runner = { runnerId: 12, runnerKey: 'mbp' };
  const OFFLINE = '/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12';
  const PAUSED = { pausedAt: '2026-12-24T09:00:00.000Z', reason: 'memory' };
  const PAUSED_BEAT = { runnerId: 12, runnerKey: 'mbp', paused: true, pauseReason: 'memory' };
  const deferred = () => {
    let settle!: () => void;
    const promise = new Promise<void>((r) => (settle = r));
    return { promise, settle };
  };
  const spies = () => ({
    post: vi.spyOn(apiClient, 'post').mockResolvedValue({ stopStepIds: [] } as any),
    del: vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as any),
  });

  it('a pause that lands while a claim is in flight does not take the runner offline: the claim filled the slot', async () => {
    const { post, del } = spies();
    let idle = true;
    const round = deferred();
    const beat = pauseAwareBeat(runner, { pause: () => PAUSED, slotIdle: () => idle, round: () => round.promise }, () => undefined);
    const pending = beat();
    // the claim answer comes back after the beat started: the slot is busy now
    idle = false;
    round.settle();
    await pending;
    expect(del).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith('/api/v1/me/heartbeat', PAUSED_BEAT);
  });

  it('already offline: a paused round in flight does not bring the runner back online for a beat', async () => {
    const { post, del } = spies();
    let round: Promise<unknown> = Promise.resolve();
    const beat = pauseAwareBeat(runner, { pause: () => PAUSED, slotIdle: () => true, round: () => round }, () => undefined);
    await beat();
    expect(del.mock.calls.map((c) => c[0])).toEqual([OFFLINE]);
    const inFlight = deferred();
    round = inFlight.promise;
    const pending = beat();
    inFlight.settle();
    await pending;
    expect(del).toHaveBeenCalledTimes(1);
    // the first beat told the (old) backend and went offline; the second stays an employee beat
    expect(post.mock.calls.map((c) => c[1])).toEqual([PAUSED_BEAT, undefined]);
  });

  it('not paused: the runner beat goes out at once, without waiting for the round', async () => {
    const { post } = spies();
    const beat = pauseAwareBeat(runner, { pause: () => null, slotIdle: () => true, round: () => new Promise(() => undefined) }, () => undefined);
    await beat();
    expect(post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp' });
  });
});

describe('runner paused on the backend (backend #1878)', () => {
  const runner = { runnerId: 12, runnerKey: 'mbp' };
  const OFFLINE = '/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12';
  const answer = (paused?: boolean) => ({ stopStepIds: [], reassignHint: false, ...(paused === undefined ? {} : { paused }) });

  it('the backend answers paused: true: every beat keeps saying paused, idle or not, and the runner is never taken offline', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(answer(true) as any);
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as any);
    const beat = pauseAwareBeat(runner, { pause: () => ({ pausedAt: null }), slotIdle: () => true, round: () => Promise.resolve() }, () => undefined);
    await beat();
    await beat();
    expect(post.mock.calls.map((c) => c[1])).toEqual([
      { runnerId: 12, runnerKey: 'mbp', paused: true },
      { runnerId: 12, runnerKey: 'mbp', paused: true },
    ]);
    expect(del).not.toHaveBeenCalled();
  });

  it('a backend that stops answering paused (rolled back) gets the #164 fallback: offline once the slot is idle', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValueOnce(answer(true) as any).mockResolvedValue(answer(false) as any);
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as any);
    const beat = pauseAwareBeat(runner, { pause: () => ({ pausedAt: null }), slotIdle: () => true, round: () => Promise.resolve() }, () => undefined);
    await beat();
    expect(del).not.toHaveBeenCalled();
    await beat();
    expect(del.mock.calls.map((c) => c[0])).toEqual([OFFLINE]);
    await beat();
    expect(post.mock.calls.map((c) => c[1])).toEqual([
      { runnerId: 12, runnerKey: 'mbp', paused: true },
      { runnerId: 12, runnerKey: 'mbp', paused: true },
      undefined,
    ]);
  });

  it('a failed paused beat is no answer about the backend: no DELETE on it', async () => {
    vi.spyOn(apiClient, 'post').mockRejectedValue(new Error('ECONNREFUSED'));
    const del = vi.spyOn(apiClient, 'delete').mockResolvedValue(undefined as any);
    const beat = pauseAwareBeat(runner, { pause: () => ({ pausedAt: null }), slotIdle: () => true, round: () => Promise.resolve() }, () => undefined);
    expect((await beat()).result).toBe('retry');
    expect(del).not.toHaveBeenCalled();
  });

  it('after resume the beat carries no paused field (the backend clears its pause)', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(answer(true) as any);
    let pause: { pausedAt: string | null } | null = { pausedAt: null };
    const beat = pauseAwareBeat(runner, { pause: () => pause, slotIdle: () => true, round: () => Promise.resolve() }, () => undefined);
    await beat();
    pause = null;
    await beat();
    expect(post.mock.calls[1][1]).toEqual({ runnerId: 12, runnerKey: 'mbp' });
  });
});
