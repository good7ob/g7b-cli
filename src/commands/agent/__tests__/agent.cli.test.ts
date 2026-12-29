import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerAgentCommands } from '../index';
import { bizError, ok, runCli } from '../../../utils/__tests__/cliHarness';
import configService from '../../../services/ConfigService';
import { AgentStateStore, busyState } from '../state';

// os.homedir() is mocked, not $HOME: vitest workers keep a private process.env that libuv never sees, so a
// $HOME override would let these tests write the real ~/.good7ob/agent-state.json.
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let tmpHome: string;

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cli-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
});
afterEach(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('good7ob agent next', () => {
  it('skips a business-code 409 claim and exits 4 when nothing is left', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'next'], (m, url) =>
      m === 'get' ? ok([{ id: 1 }]) : bizError(409, '任务已被领取')
    );
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/1/claim', undefined);
    expect(r.exitCode).toBe(4);
    expect(new AgentStateStore(path.join(tmpHome, '.good7ob')).read()).toEqual({ status: 'idle' });
  });

  it('claims, then reports busy with exit 3 on the next call', async () => {
    const task = { id: 3, taskNo: 'T3', name: 'n', status: 'in_progress', estimatedHours: null };
    const first = await runCli(registerAgentCommands, ['agent', 'next', '--json'], (m) =>
      m === 'get' ? ok([{ id: 3 }]) : ok(task)
    );
    expect(first.exitCode).toBeUndefined();
    expect(JSON.parse(first.stdout).slot).toMatchObject({ status: 'busy', taskId: 3 });
    const second = await runCli(registerAgentCommands, ['agent', 'next'], ok(task));
    expect(second.exitCode).toBe(3);
  });
});

describe('good7ob agent next (registered runner)', () => {
  const runner = { runnerId: 12, runnerKey: 'mbp', hostLabel: 'mbp:good7ob', slots: 1, envTags: [], agentKind: 'CLAUDE_CODE', registeredAt: 'now' };
  const assigned = { id: 11, taskNo: 'T11', name: 'dev step', assignmentId: 9, runId: 3, stepId: 45, nodeCode: 'DEV', requiredJob: 'DEV', nodePrompt: '实现并提交 PR' };

  it('polls with ?runnerId=, claims with ?runnerId= and prints the assigned-item context', async () => {
    new AgentStateStore(path.join(tmpHome, '.good7ob')).writeRunner(runner);
    const r = await runCli(registerAgentCommands, ['agent', 'next'], (m) => (m === 'get' ? ok([assigned]) : ok({ id: 11, status: 'in_progress' })));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.get).toHaveBeenCalledWith('/progress/agent-tasks', expect.objectContaining({ params: { runnerId: 12 } }));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/11/claim?runnerId=12', undefined);   // M6: agent next never opens a runner session
    expect(r.stdout).toContain('分配 #9  运行 #3  步骤 #45  节点 DEV（岗位 DEV）');
    expect(r.stdout).toContain('节点提示: 实现并提交 PR');
    expect(r.stdout).toContain('分配: #9  运行: #3  步骤: #45  节点: DEV');
  });

  it('--json carries slot, task (with node brief) and runner', async () => {
    new AgentStateStore(path.join(tmpHome, '.good7ob')).writeRunner(runner);
    const r = await runCli(registerAgentCommands, ['agent', 'next', '--json'], (m) => (m === 'get' ? ok([assigned]) : ok({ id: 11, status: 'in_progress' })));
    const out = JSON.parse(r.stdout);
    expect(out.slot).toMatchObject({ taskId: 11, assignmentId: 9, stepId: 45, nodeCode: 'DEV' });
    expect(out.task.nodePrompt).toBe('实现并提交 PR');
    expect(out.runner.runnerId).toBe(12);
  });

  it('exits 5 with a clear message when the only items are assigned to another runner (409)', async () => {
    new AgentStateStore(path.join(tmpHome, '.good7ob')).writeRunner(runner);
    const r = await runCli(registerAgentCommands, ['agent', 'next'], (m) =>
      m === 'get' ? ok([assigned]) : bizError(409, 'ASSIGNED_TO_OTHER: 任务 11 已分配给同一员工的另一台 Runner #3')
    );
    expect(r.exitCode).toBe(5);
    expect(r.stdout).toContain('已分配给其他 Runner（409）');
    expect(r.stderr).toContain('ASSIGNED_TO_OTHER');
  });
});

describe('good7ob agent listen --once', () => {
  const calls = (r: Awaited<ReturnType<typeof runCli>>) =>
    (['post', 'get', 'delete'] as const).flatMap((m) => r.http[m].mock.calls.map((c) => `${m} ${c[0]}`));

  beforeEach(() => {
    // the singleton was built against the mocked (nonexistent) home: keep the config in memory only
    vi.spyOn(configService, 'saveConfig').mockImplementation(() => undefined);
    configService.set('agent', { forward: { command: 'true' }, envTags: ['test'] });
  });
  afterEach(() => configService.set('agent', undefined));

  it('registers the runner, beats, polls assigned-first, persists runnerId and goes offline on exit', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--slots', '2', '--env', 'dev', '--host-id', 'mbp'], (m, url) => {
      if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 12, hostKey: 'mbp', slots: 2, envTags: ['dev'], agentKind: 'CLAUDE_CODE', status: 'online' });
      if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({ stopStepIds: [] });
      return ok([]);
    });
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/runners', {
      runnerKey: 'mbp',
      hostLabel: `${os.hostname()}:${path.basename(process.cwd())}`,
      agentKind: 'CLAUDE_CODE',
      slots: 2,
      envTags: ['dev'],
    });
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/heartbeat', { runnerId: 12, runnerKey: 'mbp' });
    expect(r.http.get).toHaveBeenCalledWith('/progress/agent-tasks', expect.objectContaining({ params: { runnerId: 12 } }));
    expect(r.http.delete).toHaveBeenCalledWith('/api/v1/me/heartbeat?runnerKey=mbp&runnerId=12', undefined);
    expect(new AgentStateStore(path.join(tmpHome, '.good7ob')).readRunner()).toMatchObject({ runnerId: 12, runnerKey: 'mbp', slots: 2, envTags: ['dev'] });
    expect(r.stdout).toContain('Runner 已注册: #12');
    expect(r.stdout).toContain('slots=2 只用于向调度器申报容量');
  });

  it('--model beats env beats agent.model; the effective model is claimed and shown', async () => {
    configService.set('agent', { forward: { command: 'true' }, model: 'cfg-model' });
    const handler = (m: string, url: string) =>
      m === 'post' && url === '/api/v1/me/runners' ? ok({ id: 12, hostKey: 'mbp' }) : m === 'get' ? ok([{ id: 11 }]) : ok({ id: 11, status: 'in_progress' });
    const claimUrl = (r: Awaited<ReturnType<typeof runCli>>) => r.http.post.mock.calls.map((c) => String(c[0])).find((u) => u.includes('/claim'));
    try {
      const a = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--model', 'flag-model'], handler);
      expect(claimUrl(a)).toBe('/progress/tasks/11/claim?runnerId=12&model=flag-model&sessionId=rc_b');
      expect(a.stdout).toContain('模型 flag-model');
      process.env.GOOD7OB_RUNNER_MODEL = 'env-model';
      new AgentStateStore(path.join(tmpHome, '.good7ob')).write({ status: 'idle' } as any);
      const b = await runCli(registerAgentCommands, ['agent', 'next'], handler);
      expect(claimUrl(b)).toBe('/progress/tasks/11/claim?runnerId=12&model=env-model'); // M6: agent next, no session
      delete process.env.GOOD7OB_RUNNER_MODEL;
      new AgentStateStore(path.join(tmpHome, '.good7ob')).write({ status: 'idle' } as any);
      const c = await runCli(registerAgentCommands, ['agent', 'next'], handler);
      expect(claimUrl(c)).toBe('/progress/tasks/11/claim?runnerId=12&model=cfg-model');
    } finally {
      delete process.env.GOOD7OB_RUNNER_MODEL;
    }
  });

  it('config supplies the defaults (agent.envTags) when no flag is given', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) =>
      m === 'post' && url === '/api/v1/me/runners' ? ok({ id: 3 }) : ok([])
    );
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/me/runners', expect.objectContaining({ slots: 1, envTags: ['test'], runnerKey: os.hostname() }));
  });

  it('a human key is refused before any heartbeat or polling (rp-auto-sched-0009)', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) =>
      m === 'post' && url === '/api/v1/me/runners' ? bizError(403, '仅 AI 员工 Key 可注册 Runner') : ok([])
    );
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('仅 AI 员工 Key 可注册 Runner');
    expect(calls(r)).toEqual(['post /api/v1/me/runners']);
    expect(new AgentStateStore(path.join(tmpHome, '.good7ob')).readRunner()).toBeNull();
  });

  it('stopStepIds from the heartbeat marks the matching local step and is reported', async () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.write({ ...busyState({ id: 11, stepId: 45 } as any, Date.now(), 60) });
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
      if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 12 });
      if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({ stopStepIds: [45] });
      return ok({ status: 'in_progress' });
    });
    expect(r.stdout).toContain('后端要求停止步骤: 45');
    expect(r.stdout).toContain('步骤 #45）已标记停止');
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 11, stopRequestedAt: expect.any(String) });
  });

  it('rejects bad flags before any request', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once', '--slots', '9']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--slots');
    expect(calls(r)).toEqual([]);
  });
});

describe('good7ob agent status / reset', () => {
  const runner = { runnerId: 12, runnerKey: 'mbp', hostLabel: 'mbp:good7ob', slots: 2, envTags: ['dev'], agentKind: 'CLAUDE_CODE', registeredAt: '2026-10-29T00:00:00.000Z' };

  it('status shows the registration, reset clears it unless --keep-runner', async () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.writeRunner(runner);
    const s = await runCli(registerAgentCommands, ['agent', 'status']);
    expect(s.stdout).toContain('Runner: Runner #12  mbp:good7ob（hostId mbp）');
    expect(s.stdout).toContain('slots: 2  env: dev  agentKind: CLAUDE_CODE');
    const j = await runCli(registerAgentCommands, ['agent', 'status', '--json']);
    expect(JSON.parse(j.stdout).runner).toEqual(runner);

    const keep = await runCli(registerAgentCommands, ['agent', 'reset', '--keep-runner']);
    expect(keep.exitCode).toBeUndefined();
    expect(store.readRunner()).toEqual(runner);
    const r = await runCli(registerAgentCommands, ['agent', 'reset']);
    expect(r.stdout).toContain('Runner 注册记录已清除');
    expect(store.readRunner()).toBeNull();
    expect((await runCli(registerAgentCommands, ['agent', 'status'])).stdout).toContain('Runner: 未注册');
  });
});

describe('good7ob agent end (slot step)', () => {
  const heldStep = () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.write({ ...busyState({ id: 11, runId: 3, stepId: 45, orgId: 7 } as any, Date.now(), 60) });
    return store;
  };

  it('TS-25 槽持有同一任务的步骤：--done 回报 run step done，再发不带结果的 end 释放占用，槽清空', async () => {
    const store = heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--done', '--summary', '已交付', '--session', 'sess-1'], ok({ status: 'succeeded' }));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenNthCalledWith(1, '/api/v1/orgs/7/runs/3/steps/45/done', { summary: '已交付' });
    expect(r.http.post).toHaveBeenNthCalledWith(2, '/progress/tasks/11/agent-exec/end', expect.not.objectContaining({ outcome: expect.anything() }));
    expect(r.http.post).toHaveBeenNthCalledWith(2, '/progress/tasks/11/agent-exec/end', expect.objectContaining({ sessionId: 'sess-1', source: 'SKILL' }));
    expect(r.http.put).not.toHaveBeenCalled();
    expect(r.stdout).toContain('运行 #3 步骤 #45 已回报完成');
    expect(store.read()).toEqual({ status: 'idle' });
  });
  it('L1 步骤已回报但释放占用失败：--json 下 stdout 是 JSON（stepReport + released:false），退出 0', async () => {
    heldStep();
    const handler = (m: string, url: string) => (url.endsWith('/agent-exec/end') ? bizError(1001, '网络抖了') : ok({ status: 'succeeded' }));
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--done', '--session', 'sess-1', '--json'], handler);
    expect(r.exitCode).toBeUndefined();
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ taskId: 11, released: false, stepReport: expect.stringContaining('运行 #3 步骤 #45 已回报完成') });
    expect(out.error).toContain('网络抖了');
  });
  it('--blocked <原因> 回报 run step fail BLOCKED', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--blocked', '等待 Question #5 答复', '--session', 'sess-1'], ok({ status: 'failed' }));
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/orgs/7/runs/3/steps/45/fail', { reason: 'BLOCKED', message: '等待 Question #5 答复' });
    expect(r.http.post).not.toHaveBeenCalledWith('/progress/tasks/11/agent-exec/end', expect.objectContaining({ outcome: expect.anything() }));
  });
  it('步骤回报失败：退出 1，不发 agent-exec/end', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--done', '--session', 'sess-1'], bizError(2719, '步骤不属于本机'));
    expect(r.exitCode).toBe(1);
    expect(r.http.post).not.toHaveBeenCalledWith('/progress/tasks/11/agent-exec/end', expect.anything());
  });
  it('没有步骤：照旧发带结果的 end，并清空同一任务的工作槽', async () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.write(busyState({ id: 11 } as any, Date.now(), 60));
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--done', '--session', 'sess-1'], ok({ taskId: 11, endReason: 'SESSION_END', taskStatus: 'awaiting_completion_approval' }));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/11/agent-exec/end', expect.objectContaining({ outcome: 'done', source: 'SKILL' }));
    expect(store.read()).toEqual({ status: 'idle' });
  });
  it('槽里是别的任务：不动工作槽', async () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.write(busyState({ id: 12, runId: 3, stepId: 45, orgId: 7 } as any, Date.now(), 60));
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--done', '--session', 'sess-1'], ok({ taskId: 11, endReason: 'END' }));
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 12 });
  });
  it('不带结果的 end 不动工作槽（README 的现有约定）', async () => {
    const store = heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'end', '11', '--session', 'sess-1'], ok({ taskId: 11, endReason: 'END' }));
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/11/agent-exec/end', expect.not.objectContaining({ outcome: expect.anything() }));
    expect(store.read()).toMatchObject({ status: 'busy', taskId: 11 });
  });
  it('agent done 仍可用，行为不变', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11'], ok({ status: 'succeeded' }));
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/orgs/7/runs/3/steps/45/done', {});
  });
});

describe('good7ob agent done', () => {
  const heldStep = () => {
    const store = new AgentStateStore(path.join(tmpHome, '.good7ob'));
    store.write({ ...busyState({ id: 11, runId: 3, stepId: 45, orgId: 7 } as any, Date.now(), 60) });
    return store;
  };

  it('a held run step with --status blocked reports the step failed with code BLOCKED, not done (TC-3374)', async () => {
    const store = heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11', '--status', 'blocked', '--summary', '等待 Question #5 答复：RP-B 未关联'], ok({ status: 'failed' }));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/orgs/7/runs/3/steps/45/fail', { reason: 'BLOCKED', message: '等待 Question #5 答复：RP-B 未关联' });
    expect(r.http.post).not.toHaveBeenCalledWith(expect.stringMatching(/\/done$/), expect.anything());
    expect(r.http.put).not.toHaveBeenCalled();
    expect(store.read()).toEqual({ status: 'idle' });
  });

  it('a held run step with --status blocked and no summary still sends a reason message', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11', '--status', 'blocked'], ok({ status: 'failed' }));
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/orgs/7/runs/3/steps/45/fail', { reason: 'BLOCKED', message: expect.stringContaining('等待人') });
  });

  it('a held run step without --status still reports the step done', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11'], ok({ status: 'succeeded' }));
    expect(r.http.post).toHaveBeenCalledWith('/api/v1/orgs/7/runs/3/steps/45/done', {});
  });

  // BUG-236 C-1 (backend #1634): print the status the server stored, not the requested one
  it('a completion the server routed to acceptance says it was submitted for approval', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'done', '3'], ok({ id: 3, status: 'awaiting_completion_approval', acceptanceRequired: true }));
    expect(r.http.put).toHaveBeenCalledWith('/progress/tasks/3', { status: 'completed' });
    expect(r.stdout).toBe('✓ 任务 #3 已提交验收，当前为完成待验收；验收人在「成果验证」或「待我处理」中通过后，后续阶段（如测试）才会开始。本地工作槽已空闲');
    expect(r.stdout).not.toContain('已更新为');
  });

  it('awaiting status without the flag still counts as submitted for approval', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'done', '3'], ok({ id: 3, status: 'awaiting_completion_approval' }));
    expect(r.stdout).toContain('✓ 任务 #3 已提交验收');
  });

  it('another actual status is printed next to the requested one', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'done', '3', '--status', 'completed'], ok({ id: 3, status: 'in_progress' }));
    expect(r.stdout).toBe('✓ 任务 #3 当前状态为 in_progress（请求的是 completed），本地工作槽已空闲');
  });

  it('keeps the old line when the actual status matches the request (or is not returned)', async () => {
    const same = await runCli(registerAgentCommands, ['agent', 'done', '3'], ok({ id: 3, status: 'completed', acceptanceRequired: false }));
    expect(same.stdout).toBe('✓ 任务 #3 已更新为 completed，本地工作槽已空闲');
    const none = await runCli(registerAgentCommands, ['agent', 'done', '3'], ok(null));
    expect(none.stdout).toBe('✓ 任务 #3 已更新为 completed，本地工作槽已空闲');
  });

  it('--json prints the requested and the actual status', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'done', '3', '--json'], ok({ id: 3, status: 'awaiting_completion_approval', acceptanceRequired: true }));
    expect(JSON.parse(r.stdout)).toEqual({ taskId: 3, requestedStatus: 'completed', status: 'awaiting_completion_approval', acceptanceRequired: true });
  });

  it('a held run step whose task went to acceptance adds the approval hint', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11'], ok({ status: 'succeeded', taskStatus: 'awaiting_completion_approval' }));
    expect(r.stdout).toContain('任务状态: awaiting_completion_approval');
    expect(r.stdout).toContain('已提交验收：验收人在「成果验证」或「待我处理」中通过后，后续阶段（如测试）才会开始');
  });

  it('a held run step without acceptance has no approval hint; --json wraps the step report', async () => {
    heldStep();
    const r = await runCli(registerAgentCommands, ['agent', 'done', '11', '--json'], ok({ status: 'succeeded', taskStatus: 'completed' }));
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ taskId: 11 });
    expect(out.stepReport).toContain('任务状态: completed');
    expect(out.stepReport).not.toContain('已提交验收');
  });

  it('surfaces the backend state-machine error verbatim', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'done', '3'], bizError(400, '需先进入 awaiting_completion_approval'));
    expect(r.http.put).toHaveBeenCalledWith('/progress/tasks/3', { status: 'completed' });
    expect(r.stderr).toContain('需先进入 awaiting_completion_approval');
    expect(r.exitCode).toBe(1);
  });
});
