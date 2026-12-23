import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveAgentConfig } from '../config';
import { Api, claimPath, runRound } from '../round';
import { runnerSessionId } from '../leaseRenew';
import { AgentStateStore, IDLE, busyState } from '../state';

const T0 = Date.parse('2026-10-06T00:00:00.000Z');
const cfg = resolveAgentConfig({});
const conflict = () => Object.assign(new Error('已被领取'), { code: 409 });

function setup(api: Partial<Api>) {
  const store = new AgentStateStore(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-round-')));
  const fake = { get: vi.fn(api.get), post: vi.fn(api.post ?? (async () => ({}))) };
  return { store, api: fake, deps: { api: fake, store, cfg, now: () => T0 } };
}

describe('runRound', () => {
  it('busy: checks the task but does not pull the queue', async () => {
    const { store, api, deps } = setup({ get: async () => ({ status: 'in_progress' }) });
    store.write(busyState({ id: 7 }, T0, 60));
    const r = await runRound(deps, vi.fn());
    expect(r.kind).toBe('busy');
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith('/progress/tasks/7');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('idle: skips a 409 and claims the next one', async () => {
    const { store, api, deps } = setup({
      get: async () => [{ id: 1 }, { id: 2, taskNo: 'T2', name: 'two', estimatedHours: 1 }],
      post: async (url: string) => {
        if (url === '/progress/tasks/1/claim') throw conflict();
        return { id: 2, taskNo: 'T2', name: 'two', status: 'in_progress', estimatedHours: 1 };
      },
    });
    const forward = vi.fn(async () => undefined);
    const r = await runRound(deps, forward);
    expect(r.kind).toBe('claimed');
    expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/progress/tasks/1/claim', '/progress/tasks/2/claim']);
    const slot = store.read();
    expect(slot).toMatchObject({ status: 'busy', taskId: 2, taskNo: 'T2', deadline: new Date(T0 + 3600_000).toISOString() });
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ id: 2, taskNo: 'T2', claimedAtMs: T0 }));
  });

  it('DF-36 paused + idle: no queue pull, no claim', async () => {
    const { api, deps } = setup({ get: async () => [{ id: 1 }] });
    const forward = vi.fn();
    const r = await runRound({ ...deps, paused: () => true }, forward);
    expect(r.kind).toBe('paused');
    expect(api.get).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it('DF-36 paused + busy: the slot is still reconciled, a finished task frees it, nothing new is claimed', async () => {
    const { store, api, deps } = setup({
      get: async (url: string) => (url === '/progress/tasks/7' ? { status: 'awaiting_acceptance' } : [{ id: 8 }]),
    });
    store.write(busyState({ id: 7 }, T0, 60));
    const r = await runRound({ ...deps, paused: () => true });
    expect(r.kind).toBe('paused');
    expect(api.get.mock.calls.map((c) => c[0])).toEqual(['/progress/tasks/7']);
    expect(api.post).not.toHaveBeenCalled();
    expect(store.read()).toEqual(IDLE);
  });

  it('passes agent.projectId to the queue query', async () => {
    const { api, deps } = setup({ get: async () => [] });
    const r = await runRound({ ...deps, cfg: { ...cfg, projectId: 9 } });
    expect(r.kind).toBe('empty');
    expect(api.get).toHaveBeenCalledWith('/progress/agent-tasks', { projectId: 9 });
  });

  it('registered runner: queue and claim carry runnerId, the assignment context lands in the slot and the forward', async () => {
    const assigned = { id: 11, taskNo: 'T11', name: 'dev step', assignmentId: 9, runId: 3, stepId: 45, nodeCode: 'DEV', nodePrompt: 'do it' };
    const { store, api, deps } = setup({
      get: async () => [assigned, { id: 12, name: 'free' }],
      post: async () => ({ id: 11, status: 'in_progress' }),
    });
    const forward = vi.fn(async () => undefined);
    const r = await runRound({ ...deps, runnerId: 7 }, forward);
    expect(r.kind).toBe('claimed');
    expect(api.get).toHaveBeenCalledWith('/progress/agent-tasks', { runnerId: 7 });
    expect(api.post).toHaveBeenCalledWith('/progress/tasks/11/claim?runnerId=7');
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 11, assignmentId: 9, runId: 3, stepId: 45, nodeCode: 'DEV' });
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ id: 11, assignmentId: 9, runId: 3, stepId: 45, nodeCode: 'DEV' }));
    expect((r as any).task.nodePrompt).toBe('do it');
  });

  it('claim sends the configured model next to runnerId; unset or blank omits it', async () => {
    const run = async (extra: object) => {
      const { api, deps } = setup({ get: async () => [{ id: 11 }], post: async () => ({ id: 11, status: 'in_progress' }) });
      await runRound({ ...deps, ...extra });
      return api.post.mock.calls[0][0];
    };
    expect(await run({ runnerId: 7, model: 'claude-sonnet-4-5' })).toBe('/progress/tasks/11/claim?runnerId=7&model=claude-sonnet-4-5');
    expect(await run({ model: 'gpt 5/x' })).toBe('/progress/tasks/11/claim?model=gpt+5%2Fx');
    expect(await run({ runnerId: 7 })).toBe('/progress/tasks/11/claim?runnerId=7');
    expect(await run({ runnerId: 7, leaseSession: true })).toBe('/progress/tasks/11/claim?runnerId=7&sessionId=r7_b');
    expect(await run({ runnerId: 7, model: '  ' })).toBe('/progress/tasks/11/claim?runnerId=7');
  });

  it('409 ASSIGNED_TO_OTHER is skipped, never fought over; nothing else -> assigned_elsewhere', async () => {
    const other = () => Object.assign(new Error('ASSIGNED_TO_OTHER: 任务 1 已分配给同一员工的另一台 Runner #3'), { code: 409 });
    const { store, api, deps } = setup({
      get: async () => [{ id: 1, assignmentId: 9 }],
      post: async () => {
        throw other();
      },
    });
    const log = vi.fn();
    const r = await runRound({ ...deps, runnerId: 7, log });
    expect(r).toEqual({ kind: 'assigned_elsewhere', refused: [1] });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('已分配给其他 Runner'));
    expect(store.read()).toEqual(IDLE);
  });

  it('400 JOB_MISMATCH is skipped and the next item claimed', async () => {
    const { api, deps } = setup({
      get: async () => [{ id: 1 }, { id: 2 }],
      post: async (url: string) => {
        if (url.startsWith('/progress/tasks/1/')) throw Object.assign(new Error('JOB_MISMATCH: 岗位不含 测试'), { code: 400 });
        return { id: 2, status: 'in_progress' };
      },
    });
    const log = vi.fn();
    const r = await runRound({ ...deps, log });
    expect(r.kind).toBe('claimed');
    expect(api.post.mock.calls.map((c) => c[0])).toEqual(['/progress/tasks/1/claim', '/progress/tasks/2/claim']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('岗位不匹配'));
  });

  it('a step the heartbeat stopped is freed without a second release', async () => {
    const { store, api, deps } = setup({ get: async (url: string) => (url === '/progress/tasks/7' ? { status: 'in_progress' } : []) });
    store.write({ ...busyState({ id: 7, stepId: 45 }, T0 - 91 * 60_000, 60), stopRequestedAt: new Date(T0).toISOString() });
    const r = await runRound(deps);
    expect(r.kind).toBe('empty');
    expect(api.post).not.toHaveBeenCalled();
    expect(store.read()).toEqual(IDLE);
  });

  it('forward failure releases the task and frees the slot', async () => {
    const { store, api, deps } = setup({
      get: async () => [{ id: 5 }],
      post: async (url: string) =>
        url.endsWith('/claim') ? { id: 5, status: 'in_progress' } : { taskId: 5, status: 'pending_agent', releaseCount: 1 },
    });
    const r = await runRound(deps, async () => {
      throw new Error('webhook 返回 HTTP 500');
    });
    expect(r.kind).toBe('forward_failed');
    expect(api.post).toHaveBeenLastCalledWith('/progress/tasks/5/release', {
      reason: '转交本机 agent 失败: webhook 返回 HTTP 500',
    });
    expect(store.read()).toEqual(IDLE);
  });

  it('past deadline + grace: releases with a reason, then claims anew in the same round', async () => {
    const { store, api, deps } = setup({
      get: async (url: string) => (url === '/progress/tasks/7' ? { status: 'in_progress' } : []),
      post: async () => ({ taskId: 7, status: 'pending_agent', releaseCount: 1 }),
    });
    store.write(busyState({ id: 7 }, T0 - 91 * 60_000, 60));
    const r = await runRound(deps);
    expect(r.kind).toBe('empty');
    const [url, body] = api.post.mock.calls[0] as any[];
    expect(url).toBe('/progress/tasks/7/release');
    expect(body.reason).toMatch(/超时疑似 agent 中断.*预计时长 60 分钟/);
    expect(store.read()).toEqual(IDLE);
  });

  it('task moved on by the agent: frees the slot without releasing', async () => {
    const { store, api, deps } = setup({
      get: async (url: string) => (url === '/progress/tasks/7' ? { status: 'completed' } : []),
    });
    store.write(busyState({ id: 7 }, T0, 60));
    await runRound(deps);
    expect(api.post).not.toHaveBeenCalled();
    expect(store.read()).toEqual(IDLE);
  });

  it('status lookup failure leaves the slot unchanged', async () => {
    const { store, deps } = setup({
      get: async () => {
        throw new Error('network');
      },
    });
    const slot = busyState({ id: 7 }, T0, 60);
    store.write(slot);
    expect((await runRound(deps)).kind).toBe('busy');
    expect(store.read()).toEqual(slot);
  });
});

describe('prd-0192 runner session (arc-0008 §8.11)', () => {
  it('TS-79 注册过的 Runner 领取时带 sessionId=r<runner36>_<task36>，槽位记下会话号', async () => {
    expect(claimPath(165, 12, 'claude-sonnet-4-6', 'rc_4l')).toBe('/progress/tasks/165/claim?runnerId=12&model=claude-sonnet-4-6&sessionId=rc_4l');
    expect(claimPath(165)).toBe('/progress/tasks/165/claim');
    const { store, api, deps } = setup({ get: async () => [{ id: 165 }], post: async () => ({ id: 165, status: 'in_progress' }) });
    const forward = vi.fn(async () => undefined);
    await runRound({ ...deps, runnerId: 12, leaseSession: true }, forward);
    expect(api.post.mock.calls[0][0]).toContain('sessionId=rc_4l');
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 165, sessionId: 'rc_4l' });
    expect(forward).toHaveBeenCalledWith(expect.objectContaining({ id: 165, sessionId: 'rc_4l' }));
  });
  it('M6 注册过的 Runner 但单独运行 agent next（没有 leaseSession）：不带 sessionId，槽里也不记', async () => {
    const { store, api, deps } = setup({ get: async () => [{ id: 165 }], post: async () => ({ id: 165 }) });
    await runRound({ ...deps, runnerId: 12 });
    expect(api.post.mock.calls[0][0]).toBe('/progress/tasks/165/claim?runnerId=12');
    expect((store.read() as any).sessionId).toBeUndefined();
  });
  it('没注册 Runner（agent next 单用）不带 sessionId（DD7 接管）', async () => {
    expect(runnerSessionId(undefined, 165)).toBeUndefined();
    const { store, api, deps } = setup({ get: async () => [{ id: 165 }], post: async () => ({ id: 165 }) });
    await runRound(deps);
    expect(api.post.mock.calls[0][0]).toBe('/progress/tasks/165/claim');
    expect((store.read() as any).sessionId).toBeUndefined();
  });
});

describe('M4 转交给命令时把子进程 pid 记进工作槽', () => {
  it('forward 返回 pid → 槽里有 childPid；返回 undefined（webhook / 命令已退出）不写', async () => {
    const { store, deps } = setup({ get: async () => [{ id: 165 }], post: async () => ({ id: 165 }) });
    await runRound({ ...deps, runnerId: 12, leaseSession: true }, async () => 4242);
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 165, childPid: 4242 });
    const b = setup({ get: async () => [{ id: 166 }], post: async () => ({ id: 166 }) });
    await runRound({ ...b.deps, runnerId: 12 }, async () => undefined);
    expect((b.store.read() as any).childPid).toBeUndefined();
  });
  it('N4 转交已成功、记 childPid 失败：只记日志，不退回任务，槽保持 busy', async () => {
    const { store, api, deps } = setup({ get: async () => [{ id: 165 }], post: async () => ({ id: 165 }) });
    const log = vi.fn();
    const real = store.withLock.bind(store);
    let calls = 0;
    vi.spyOn(store, 'withLock').mockImplementation(async (fn: any) => {
      calls += 1;
      if (calls === 2) throw new Error('lock timeout');
      return real(fn);
    });
    const r = await runRound({ ...deps, runnerId: 12, leaseSession: true, log }, async () => 4242);
    expect(r.kind).toBe('claimed');
    expect(api.post).not.toHaveBeenCalledWith(expect.stringContaining('/release'), expect.anything());
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 165 });
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/记录子进程 pid 4242 失败.*lock timeout/);
  });
});

