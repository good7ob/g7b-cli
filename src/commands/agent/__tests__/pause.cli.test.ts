import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerAgentCommands } from '../index';
import { noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';
import configService from '../../../services/ConfigService';
import { PROFILE_ENV } from '../../../services/profile';
import { AgentStateStore, busyState } from '../state';
import { PAUSE_FILE, readPause } from '../pause';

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

  it('idle: no queue pull or claim; the runner goes offline (its unclaimed leases go back) and only the employee beats', async () => {
    await runCli(registerAgentCommands, ['agent', 'pause']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], handler);
    expect(r.exitCode).toBeUndefined();
    const c = calls(r);
    expect(c.some((x) => x.startsWith('get /progress/agent-tasks'))).toBe(false);
    expect(c.some((x) => x.includes('/claim'))).toBe(false);
    // no runner beat while paused and idle: the scheduler must not see a free slot here and lease work to it
    expect(r.http.post).not.toHaveBeenCalledWith('/api/v1/me/heartbeat', expect.objectContaining({ runnerId: 12 }));
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', undefined);
    // once on pausing, once more on exit (finish)
    expect(r.http.delete.mock.calls.map((c) => c[0])).toEqual(['/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12', '/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12']);
    expect(r.stdout).toContain('Runner 已下线，未开始的分配退回队列');
    expect(r.stdout).toContain('已暂停接单，不领取新任务');
  });

  it('busy: the running task keeps its runner beat (lease renewal), nothing new is claimed', async () => {
    new AgentStateStore(root()).write(busyState({ id: 11 } as any, Date.now(), 60));
    await runCli(registerAgentCommands, ['agent', 'pause']);
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', 'mbp'], handler);
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp' });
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
});
