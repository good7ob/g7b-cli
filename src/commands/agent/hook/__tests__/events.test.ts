import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createBudget } from '../budget';
import { HookHttpError } from '../hookHttp';
import { HookDeps, onPrompt, onSessionEnd, onSessionStart, renderHookStdout } from '../events';
import { UNLINKED_HINT, UnlinkedHintStore } from '../linkGate';
import { SessionStateStore } from '../sessionState';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-events-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

type Fake = HookDeps & { http: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; hasKey: () => boolean } };

/** Default: a linked repository (user scope, good7ob.projectId = 1, repo root /r). */
function fakeDeps(o: {
  configured?: { projectId?: number; orgId?: number };
  gitProject?: number | undefined;
  branch?: string;
  env?: NodeJS.ProcessEnv;
  scope?: 'user' | 'project';
  cliVersion?: string;
  rules?: { rulesVersion: number; hookMinCliVersion: string };
  repoRoot?: string | undefined;
} = {}): Fake {
  const sub = fs.mkdtempSync(path.join(dir, 'd-'));
  const get = vi.fn(async (url: string) => (url === '/progress/task-sync/rules' ? o.rules : undefined));
  return {
    http: { hasKey: () => true, get, post: vi.fn() },
    budget: createBudget(),
    store: new SessionStateStore(path.join(sub, 'sessions')),
    env: o.env ?? {},
    home: path.join(sub, 'home'),
    now: () => Date.now(),
    gitBranch: () => o.branch,
    gitProjectId: () => ('gitProject' in o ? o.gitProject : 1),
    repoRoot: () => ('repoRoot' in o ? o.repoRoot : '/r'),
    scope: o.scope ?? 'user',
    hints: new UnlinkedHintStore(path.join(sub, 'unlinked-hints.json')),
    configured: o.configured ?? {},
    rulesFile: path.join(sub, 'rules.json'),
    cliVersion: o.cliVersion ?? '0.6.0',
    upgrade: 'npm i -g @good7ob/cli',
  } as unknown as Fake;
}

describe('onPrompt', () => {
  it('TS-31 提示词带 #41-5：by-no 解析后以 HOOK 开始，注入结果与结束提示', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.http.get.mockResolvedValue({ id: 165, taskNo: '41-5', name: '信号统一处理' });
    d.http.post.mockResolvedValue({ enforced: true, signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED', message: '已开始 #41-5《信号统一处理》' } });
    const o = await onPrompt({ session_id: 'aaaaaaaaaa-bbbb', prompt: '开始做 #41-5', cwd: '/r' }, d);
    expect(d.http.get).toHaveBeenCalledWith('/progress/tasks/by-no', { no: '41-5', projectId: 1 }, d.budget, 1200);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', {
      sessionId: 'aaaaaaaaaa', source: 'HOOK',
      trigger: { type: 'PROMPT', idSource: 'PROMPT', ref: '#41-5', hookEvent: 'UserPromptSubmit' },
      client: { cliVersion: '0.6.0', rulesVersion: null },
    }, d.budget);
    expect(o.additionalContext).toContain('已开始 #41-5《信号统一处理》');
    expect(o.additionalContext).toContain('good7ob agent end 165 --done --summary');
    expect(o.additionalContext).toContain('good7ob agent end 165 --blocked');
    expect(o).toMatchObject({ taskId: 165, outcome: 'ADVANCED' });
    expect(d.store.read('aaaaaaaaaa')).toMatchObject({ taskId: 165, displayNo: '41-5' });
  });
  it('任务链接是内部 id，不查 by-no', async () => {
    const d = fakeDeps();
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED' } });
    await onPrompt({ session_id: 's1', prompt: '看 https://good7ob.com/project-management/detail/1?taskId=165' }, d);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start',
      expect.objectContaining({ trigger: expect.objectContaining({ idSource: 'LINK', ref: 'taskId=165' }) }), d.budget);
  });
  it('TS-32 两个任务号：不发信号，提示确认任务号', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    const o = await onPrompt({ session_id: 's1', prompt: '#41-5 和 #41-6' }, d);
    expect(d.http.post).not.toHaveBeenCalled();
    expect(o.additionalContext).toBe('提示词里出现了 #41-5、#41-6 共 2 个任务，请确认任务号：确定本次做哪个后运行 good7ob agent start <任务>');
  });
  it('TS-34 显示号但无作用域（Runner 会话、仓库没有 projectId、也没配项目）：不发信号，提示 pm project use', async () => {
    const d = fakeDeps({ scope: 'project', gitProject: undefined, configured: {}, env: { GOOD7OB_TASK_ID: '41-5' } });
    const o = await onPrompt({ session_id: 's1', prompt: '继续' }, d);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(o.additionalContext).toBe('无法确定项目，请运行 good7ob pm project use <id>');
  });
  it('N6 project 级 hook 在未关联仓库（队友 clone 下来，没有 local 关联）：不发信号，日志 outcome=UNLINKED', async () => {
    const d = fakeDeps({ scope: 'project', gitProject: undefined, configured: { projectId: 1 }, env: { GOOD7OB_PROJECT_ID: '1' } });
    const o = await onPrompt({ session_id: 's1', prompt: '做 #41-5' }, d);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(o.outcome).toBe('UNLINKED');
    expect(o.additionalContext).toContain('good7ob agent hooks install --scope project --project <id>');
  });
  it('M7 提示词的显示号解析不到：保持安静（同分支来源），不发开始信号', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.http.get.mockRejectedValue(Object.assign(new Error('任务不存在'), { kind: 'biz', code: 1002 }));
    const o = await onPrompt({ session_id: 's1', prompt: '做 #99-1' }, d);
    expect(d.http.post).not.toHaveBeenCalled();
    expect(o.additionalContext).toBeUndefined();
    expect(o.outcome).toBe('NOT_FOUND');
  });
  it('M7 提示词点名的任务开始信号回 NOT_FOUND：也保持安静', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.http.get.mockResolvedValue({ id: 165, taskNo: '41-5' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'IGNORED', reason: 'NOT_FOUND' } });
    const o = await onPrompt({ session_id: 's1', prompt: '做 #41-5' }, d);
    expect(o.additionalContext).toBeUndefined();
  });
  it('M7 环境变量点名的显示号解析不到：仍提示确认任务号', async () => {
    const d = fakeDeps({ configured: { projectId: 1 }, env: { GOOD7OB_TASK_ID: '99-1' } });
    d.http.get.mockRejectedValue(Object.assign(new Error('任务不存在'), { kind: 'biz', code: 1002 }));
    const o = await onPrompt({ session_id: 's1', prompt: '继续' }, d);
    expect(o.additionalContext).toBe('任务 #99-1 不存在或无权编辑，请确认任务号');
  });
  it('TS-36 已完成：不改状态，提示「已完成，请确认任务号」', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.http.get.mockResolvedValue({ id: 165, taskNo: '41-5' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'IGNORED', reason: 'STATUS_NOT_ALLOWED', fromStatus: 'completed' } });
    const o = await onPrompt({ session_id: 's1', prompt: '继续做 #41-5' }, d);
    expect(o.additionalContext).toBe('任务 #41-5 已完成，请确认任务号');
    expect(d.store.read('s1')).toBeUndefined();
  });
  it('TS-39 已占用：续期，不注入；提示词点名另一个任务只提示不切换（DD4）', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', kind: 'RENEW', outcome: 'RENEWED' } });
    const quiet = await onPrompt({ session_id: 's1', prompt: '继续' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', expect.objectContaining({ source: 'HOOK' }), d.budget);
    expect(quiet.additionalContext).toBeUndefined();
    expect(d.store.read('s1')?.renewedAt).not.toBe('a');
    const other = await onPrompt({ session_id: 's1', prompt: '参考 #41-6' }, d);
    expect(other.additionalContext).toBe('本会话正在做 #41-5；提示词提到了 #41-6。要切换请先运行 good7ob agent end 165，再运行 good7ob agent start 41-6');
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.store.read('s1')?.taskId).toBe(165);
    expect((await onPrompt({ session_id: 's1', prompt: '#41-5 继续' }, d)).additionalContext).toBeUndefined();
  });
  it('续期被拒（任务已不在进行中）：删状态，同一次调用里重新识别', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post
      .mockResolvedValueOnce({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'IGNORED', reason: 'STATUS_NOT_ALLOWED', fromStatus: 'awaiting_completion_approval' } })
      .mockResolvedValueOnce({ signal: { taskId: 166, taskNo: '41-6', source: 'HOOK', outcome: 'ADVANCED' } });
    d.http.get.mockResolvedValue({ id: 166, taskNo: '41-6' });
    const o = await onPrompt({ session_id: 's1', prompt: '下一个 #41-6' }, d);
    expect(d.http.post).toHaveBeenLastCalledWith('/progress/tasks/166/agent-exec/start', expect.anything(), d.budget);
    expect(o.additionalContext).toContain('已开始 #41-6');
    expect(d.store.read('s1')?.taskId).toBe(166);
  });
  it('旧服务端（没有 signal 字段、或 1001）：不注入错误，只记日志', async () => {
    const d = fakeDeps({ configured: { projectId: 1 } });
    d.http.get.mockResolvedValue({ id: 165, taskNo: '41-5' });
    d.http.post.mockRejectedValue(Object.assign(new Error('参数错误'), { kind: 'biz', code: 1001 }));
    const o = await onPrompt({ session_id: 's1', prompt: '#41-5' }, d);
    expect(o.additionalContext).toBeUndefined();
    expect(o.err).toContain('1001');
    const legacy = fakeDeps({ configured: { projectId: 1 } });
    legacy.http.get.mockResolvedValue({ id: 165, taskNo: '41-5' });
    legacy.http.post.mockResolvedValue({ enforced: false, taskId: 165 });
    const l = await onPrompt({ session_id: 's1', prompt: '#41-5' }, legacy);
    expect(l.additionalContext).toBeUndefined();
    expect(legacy.store.read('s1')?.taskId).toBe(165);
  });
  it('没有识别到任务号：什么都不注入、不调接口', async () => {
    const d = fakeDeps({ branch: 'main' });
    expect(await onPrompt({ session_id: 's1', prompt: '帮我看下这个函数' }, d)).toEqual({});
    expect(d.http.post).not.toHaveBeenCalled();
  });
});

describe('onSessionStart', () => {
  it('session-start：env 优先于分支；没有识别到时不注入任何内容（TS-33）', async () => {
    const d = fakeDeps({ env: { GOOD7OB_TASK_ID: '165', G7B_SESSION_ID: 'rnr12t165' }, branch: 'feat/83-x' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ALREADY' } });
    await onSessionStart({ session_id: 'claude-uuid', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start',
      expect.objectContaining({ sessionId: 'rnr12t165', trigger: expect.objectContaining({ type: 'SESSION', idSource: 'ENV', hookEvent: 'SessionStart' }) }), d.budget);
    const quiet = fakeDeps({ branch: 'main' });
    expect((await onSessionStart({ session_id: 's2' }, quiet)).additionalContext).toBeUndefined();
  });
  it('TS-113 未关联仓库 + 分支 fix/123-typo：不发信号、不读 rules，只注入一次未关联提示', async () => {
    const d = fakeDeps({ gitProject: undefined, branch: 'fix/123-typo', cliVersion: '0.3.0', rules: { rulesVersion: 1, hookMinCliVersion: '0.6.0' } });
    const first = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(first.additionalContext).toBe(UNLINKED_HINT);
    expect(first.outcome).toBe('UNLINKED');
    const p = await onPrompt({ session_id: 's1', cwd: '/r', prompt: '修一下 #41-5 的错别字' }, d);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(p.additionalContext).toBeUndefined();
    expect(p.outcome).toBe('UNLINKED');
    const notRepo = fakeDeps({ gitProject: undefined, repoRoot: undefined });
    expect((await onSessionStart({ session_id: 's2', cwd: '/tmp' }, notRepo)).additionalContext).toBeUndefined();
  });
  it('TS-113 未关联仓库 + GOOD7OB_TASK_ID=165：照常以 HOOK 开始', async () => {
    const d = fakeDeps({ gitProject: undefined, branch: 'fix/123-typo', env: { GOOD7OB_TASK_ID: '165' } });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED' } });
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start',
      expect.objectContaining({ trigger: expect.objectContaining({ idSource: 'ENV' }) }), d.budget);
  });
  it('TS-113 已关联仓库 + 分支 fix/123-typo：以 HOOK 对内部 id 123 开始', async () => {
    const d = fakeDeps({ gitProject: 7, branch: 'fix/123-typo' });
    d.http.post.mockResolvedValue({ signal: { taskId: 123, taskNo: '9-2', source: 'HOOK', outcome: 'ADVANCED' } });
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/123/agent-exec/start',
      expect.objectContaining({ trigger: expect.objectContaining({ idSource: 'BRANCH', branch: 'fix/123-typo' }) }), d.budget);
  });
  it('分支里的号不是自己的任务（NOT_FOUND）：保持安静', async () => {
    const d = fakeDeps({ branch: 'fix/123-typo' });
    d.http.post.mockResolvedValue({ signal: { taskId: null, taskNo: null, ref: '123', source: 'HOOK', outcome: 'IGNORED', reason: 'NOT_FOUND' } });
    expect((await onSessionStart({ session_id: 's1', cwd: '/r' }, d)).additionalContext).toBeUndefined();
  });
  it('N6 project 级 hook：已关联仓库照常发信号，未关联不发（session-start）', async () => {
    const d = fakeDeps({ scope: 'project', gitProject: 1, branch: 'fix/123-typo' });
    d.http.post.mockResolvedValue({ signal: { taskId: 123, source: 'HOOK', outcome: 'ADVANCED' } });
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/123/agent-exec/start', expect.anything(), d.budget);
    const u = fakeDeps({ scope: 'project', gitProject: undefined, branch: 'fix/123-typo' });
    expect((await onSessionStart({ session_id: 's1', cwd: '/r' }, u)).outcome).toBe('UNLINKED');
    expect(u.http.post).not.toHaveBeenCalled();
  });
  it('TS-40 / TS-41：只在 session-start 检查版本；prompt 不读 rules', async () => {
    const d = fakeDeps({ cliVersion: '0.3.0', rules: { rulesVersion: 1, hookMinCliVersion: '0.5.0' }, branch: 'main' });
    expect((await onSessionStart({ session_id: 's1' }, d)).additionalContext)
      .toBe('good7ob CLI / 任务同步 skill 版本过低，请运行：npm i -g @good7ob/cli，然后 good7ob agent hooks install');
    d.http.get.mockClear();
    await onPrompt({ session_id: 's1', prompt: 'hi' }, d);
    expect(d.http.get).not.toHaveBeenCalledWith('/progress/task-sync/rules', expect.anything(), expect.anything(), undefined);
  });
  it('M2 session-start 顺序：先本地 git，再发开始信号，最后拉 rules（上限 700 ms）', async () => {
    const d = fakeDeps({ branch: 'fix/123-typo', rules: { rulesVersion: 1, hookMinCliVersion: '0.5.0' } });
    const order: string[] = [];
    d.gitBranch = () => (order.push('git'), 'fix/123-typo');
    d.http.post.mockImplementation(async () => (order.push('start'), { signal: { taskId: 123, source: 'HOOK', outcome: 'ADVANCED' } }));
    d.http.get.mockImplementation(async (url: string) => (order.push(url === '/progress/task-sync/rules' ? 'rules' : url), { rulesVersion: 1, hookMinCliVersion: '0.5.0' }));
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(order).toEqual(['git', 'start', 'rules']);
    expect(d.http.get).toHaveBeenCalledWith('/progress/task-sync/rules', {}, d.budget, 700);
  });
  it('N9 gitProjectId 一次 session-start 只算一次（续期被拒、重新识别的路径也是）', async () => {
    const d = fakeDeps({ branch: 'fix/123-typo' });
    d.gitProjectId = vi.fn(() => 1);
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockImplementation(async (url: string) =>
      url.includes('/165/') ? { signal: { taskId: 165, source: 'HOOK', kind: 'RENEW', outcome: 'IGNORED', reason: 'NOT_HELD' } } : { signal: { taskId: 123, source: 'HOOK', outcome: 'ADVANCED' } });
    const o = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(o).toMatchObject({ taskId: 123, outcome: 'ADVANCED' });
    expect(d.gitProjectId).toHaveBeenCalledTimes(1);
  });
  it('M2 已占用：先续期，再拉 rules', async () => {
    const d = fakeDeps({ branch: 'main' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    const order: string[] = [];
    d.http.post.mockImplementation(async () => (order.push('renew'), { signal: { taskId: 165, source: 'HOOK', outcome: 'RENEWED' } }));
    d.http.get.mockImplementation(async () => (order.push('rules'), undefined));
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(order).toEqual(['renew', 'rules']);
  });
  it('M2 预算耗尽：开始信号没发出去 → err=budget exhausted（算失败）', async () => {
    const d = fakeDeps({ branch: 'fix/123-typo' });
    d.http.post.mockRejectedValue(new HookHttpError('exhausted', 'budget exhausted'));
    d.http.get.mockRejectedValue(new HookHttpError('exhausted', 'budget exhausted'));
    const o = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(o.err).toBe('budget exhausted');
    expect(o.additionalContext).toBeUndefined();
  });
  it('M2 开始成功但没时间拉 rules：也记 budget exhausted', async () => {
    const d = fakeDeps({ branch: 'fix/123-typo' });
    d.http.post.mockResolvedValue({ signal: { taskId: 123, source: 'HOOK', outcome: 'ADVANCED', message: '已开始 #9-2' } });
    d.http.get.mockRejectedValue(new HookHttpError('exhausted', 'budget exhausted'));
    const o = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(o).toMatchObject({ taskId: 123, outcome: 'ADVANCED', err: 'budget exhausted' });
    expect(o.additionalContext).toContain('已开始 #9-2');
  });
  it('M2 / TS-42 没识别到任务、rules 也拉不到（平台不可达）：日志记 rules 失败，不注入', async () => {
    const d = fakeDeps({ branch: 'main' });
    d.http.get.mockRejectedValue(new HookHttpError('timeout', 'timeout'));
    const o = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(o.err).toBe('rules timeout');
    expect(o.additionalContext).toBeUndefined();
  });
  it('已占用（resume / compact）：续期，不重新识别', async () => {
    const d = fakeDeps({ branch: 'feat/83-x' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', kind: 'RENEW', outcome: 'RENEWED' } });
    const o = await onSessionStart({ session_id: 's1', source: 'resume' }, d);
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', expect.objectContaining({ trigger: { type: 'SESSION', hookEvent: 'SessionStart' } }), d.budget);
    expect(o.additionalContext).toBeUndefined();
  });
  it('H2 未关联仓库 + 有会话状态 + 续期被拒（IGNORED）：删状态后不再按分支开始，只给未关联提示', async () => {
    const d = fakeDeps({ gitProject: undefined, branch: 'fix/123-typo' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', outcome: 'IGNORED', reason: 'STATUS_NOT_ALLOWED' } });
    const o = await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', expect.anything(), d.budget);
    expect(d.http.post).not.toHaveBeenCalledWith('/progress/tasks/123/agent-exec/start', expect.anything(), expect.anything());
    expect(d.store.read('s1')).toBeUndefined();
    expect(o.outcome).toBe('UNLINKED');
    expect(o.additionalContext).toContain(UNLINKED_HINT);
  });
  it('H2 prompt 同样：续期被拒后未关联仓库不发开始信号', async () => {
    const d = fakeDeps({ gitProject: undefined, branch: 'fix/123-typo' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', outcome: 'IGNORED', reason: 'STATUS_NOT_ALLOWED' } });
    const o = await onPrompt({ session_id: 's1', prompt: '继续 #41-6', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.http.get).not.toHaveBeenCalledWith('/progress/tasks/by-no', expect.anything(), expect.anything(), expect.anything());
    expect(o.outcome).toBe('UNLINKED');
  });
  it('M3 session-start：GOOD7OB_TASK_ID 与状态文件里的任务不同 → 丢弃旧状态，按 env 开始新任务', async () => {
    const d = fakeDeps({ env: { GOOD7OB_TASK_ID: '200' }, branch: 'main' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 200, source: 'HOOK', outcome: 'ADVANCED' } });
    await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/200/agent-exec/start', expect.objectContaining({ trigger: expect.objectContaining({ idSource: 'ENV' }) }), d.budget);
    expect(d.store.read('s1')?.taskId).toBe(200);
  });
  it('M3 session-start：GOOD7OB_TASK_ID 与状态一致（id 或显示号）→ 照常续期', async () => {
    for (const env of ['165', '41-5']) {
      const d = fakeDeps({ env: { GOOD7OB_TASK_ID: env } });
      d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
      d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', outcome: 'RENEWED' } });
      await onSessionStart({ session_id: 's1', cwd: '/r' }, d);
      expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', expect.objectContaining({ trigger: { type: 'SESSION', hookEvent: 'SessionStart' } }), d.budget);
    }
  });
  it('session-start 清理 7 天前的状态文件', async () => {
    const d = fakeDeps({ branch: 'main' });
    d.store.write('old', { taskId: 1, displayNo: null, startedAt: 'x', renewedAt: 'x' });
    const old = (Date.now() - 8 * 24 * 3600_000) / 1000;
    fs.utimesSync(path.join((d.store as any).dir, 'old.json'), old, old);
    await onSessionStart({ session_id: 's1' }, d);
    expect(d.store.read('old')).toBeUndefined();
  });
});

describe('onSessionEnd', () => {
  it('未关联仓库里本会话已占用的任务：prompt 照常续期，session-end 照常释放', async () => {
    const d = fakeDeps({ gitProject: undefined });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', kind: 'RENEW', outcome: 'RENEWED' } });
    await onPrompt({ session_id: 's1', cwd: '/r', prompt: '继续' }, d);
    expect(d.http.post).toHaveBeenLastCalledWith('/progress/tasks/165/agent-exec/start', expect.anything(), d.budget);
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', kind: 'END', outcome: 'RELEASED' } });
    await onSessionEnd({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenLastCalledWith('/progress/tasks/165/agent-exec/end', expect.anything(), d.budget);
  });
  it('TS-38 session-end：有占用 → 不带结果的结束信号并删状态；没有 → 不调接口', async () => {
    const d = fakeDeps();
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    d.http.post.mockResolvedValue({ signal: { taskId: 165, source: 'HOOK', kind: 'END', outcome: 'RELEASED' } });
    const o = await onSessionEnd({ session_id: 's1' }, d);
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/end',
      { sessionId: 's1', source: 'HOOK', trigger: { type: 'SESSION', hookEvent: 'SessionEnd' }, client: { cliVersion: '0.6.0', rulesVersion: null } }, d.budget);
    expect(o.additionalContext).toBeUndefined();
    expect(o).toMatchObject({ taskId: 165, outcome: 'RELEASED' });
    expect(d.store.read('s1')).toBeUndefined();
    const none = fakeDeps();
    await onSessionEnd({ session_id: 's9' }, none);
    expect(none.http.post).not.toHaveBeenCalled();
  });
});

describe('renderHookStdout', () => {
  it('renderHookStdout 与 api §6.6 一致；没有内容不输出', () => {
    expect(renderHookStdout('SessionStart', 'x')).toBe('{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"x"}}');
    expect(renderHookStdout('UserPromptSubmit', undefined)).toBe('');
  });
});

describe('signal.outcome=FAILED（后端内部异常，HTTP 200）按临时故障处理，同以前的 500', () => {
  const failed = (kind: string) => ({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', kind, outcome: 'FAILED', reason: 'INTERNAL_ERROR', message: '内部错误' } });
  const heldDeps = () => {
    const d = fakeDeps({ branch: 'feat/83-x' });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    return d;
  };
  it('续期（session-start / prompt）：保留会话状态，不重新识别，不注入，日志记失败', async () => {
    for (const run of [
      (d: Fake) => onSessionStart({ session_id: 's1', cwd: '/r', source: 'resume' }, d),
      (d: Fake) => onPrompt({ session_id: 's1', cwd: '/r', prompt: '继续' }, d),
    ]) {
      const d = heldDeps();
      d.http.post.mockResolvedValue(failed('RENEW'));
      const o = await run(d);
      expect(o).toMatchObject({ taskId: 165, outcome: 'FAILED/INTERNAL_ERROR', err: 'signal FAILED' });
      expect(o.additionalContext).toBeUndefined();
      expect(d.http.post).toHaveBeenCalledTimes(1);
      expect(d.store.read('s1')).toEqual({ taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    }
  });
  it('续期 FAILED 之后会话结束：照常发结束信号', async () => {
    const d = heldDeps();
    d.http.post.mockResolvedValueOnce(failed('RENEW')).mockResolvedValueOnce({ signal: { taskId: 165, source: 'HOOK', outcome: 'RELEASED' } });
    await onPrompt({ session_id: 's1', cwd: '/r', prompt: '继续' }, d);
    const o = await onSessionEnd({ session_id: 's1', cwd: '/r' }, d);
    expect(d.http.post).toHaveBeenLastCalledWith('/progress/tasks/165/agent-exec/end', expect.anything(), d.budget);
    expect(o).toMatchObject({ taskId: 165, outcome: 'RELEASED' });
  });
  it('开始（session-start / prompt）：不写会话状态，不注入，日志记失败', async () => {
    for (const run of [
      (d: Fake) => onSessionStart({ session_id: 's1', cwd: '/r' }, d),
      (d: Fake) => onPrompt({ session_id: 's1', cwd: '/r', prompt: '继续' }, d),
    ]) {
      const d = fakeDeps({ branch: 'feat/165-x' });
      d.http.post.mockResolvedValue(failed('START'));
      const o = await run(d);
      expect(o).toMatchObject({ taskId: 165, outcome: 'FAILED/INTERNAL_ERROR', err: 'signal FAILED' });
      expect(o.additionalContext).toBeUndefined();
      expect(d.store.read('s1')).toBeUndefined();
    }
  });
  it('session-end：与抛 500 时一样删掉状态文件，日志记失败', async () => {
    const answers = [
      (d: Fake) => d.http.post.mockResolvedValue(failed('END')),
      (d: Fake) => d.http.post.mockRejectedValue(new HookHttpError('http', 'boom', { status: 500 })),
    ];
    for (const answer of answers) {
      const d = heldDeps();
      answer(d);
      const o = await onSessionEnd({ session_id: 's1', cwd: '/r' }, d);
      expect(o.err).toBeTruthy();
      expect(d.store.read('s1')).toBeUndefined();
    }
  });
});
