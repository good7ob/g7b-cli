import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerAgentCommands } from '../index';
import { bizError, httpError, noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';
import { fmtSeconds, resolveSessionId } from '../exec';
import { InputError } from '../../../utils/cliHelpers';
import { CLI_VERSION } from '../../../services/version';
import { SessionStateStore } from '../hook/sessionState';
import apiClient from '../../../services/ApiClient';

// agent start / end write <dataDir>/task-sync/sessions and read the work slot: keep them in a temp home
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});
let tmpHome: string;
const sessions = () => new SessionStateStore(path.join(tmpHome, '.good7ob/task-sync/sessions'));
const client = { cliVersion: CLI_VERSION, rulesVersion: null };
/** What every SKILL call carries besides its own fields (api-0004 §6.3 C1 / C2). */
const skill = (ref: string) => ({ source: 'SKILL', trigger: { type: 'MANUAL_CMD', idSource: 'EXPLICIT', ref }, client });

const SID = 'aaaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const started = { taskId: 2857, subStatus: 'agent_executing', display: '杨健 · aaaaaaaaaa', startedAt: 1794306888213, lastBeatAt: 1794306888213, renewed: false, enforced: true };
// the exact body seen on dev: HTTP 200 + code 409
const held = { code: 409, msg: '任务 2857 正由 杨健 · aaaaaaaaaa 执行中', success: false, data: { holder: { display: '杨健 · aaaaaaaaaa', startedAt: 1794306888213 } } };

// Claude Code itself exports CLAUDE_CODE_SESSION_ID, so both variables are isolated for every test
const ENV_KEYS = ['G7B_SESSION_ID', 'CLAUDE_CODE_SESSION_ID', 'GOOD7OB_PROJECT_ID', 'GOOD7OB_ORG_ID'] as const;
const saved = ENV_KEYS.map((k) => process.env[k]);
const setSession = (v: string) => void (process.env.G7B_SESSION_ID = v);
beforeEach(() => {
  ENV_KEYS.forEach((k) => delete process.env[k]);
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-exec-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
});
afterEach(() => {
  ENV_KEYS.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  fs.rmSync(tmpHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('resolveSessionId', () => {
  it('prefers the option, falls back to G7B_SESSION_ID, blank means none', () => {
    expect(resolveSessionId(' abc ', { G7B_SESSION_ID: 'env' })).toBe('abc');
    expect(resolveSessionId(undefined, { G7B_SESSION_ID: 'env' })).toBe('env');
    expect(resolveSessionId('  ', {})).toBeUndefined();
    expect(resolveSessionId(undefined, { G7B_SESSION_ID: '' })).toBeUndefined();
  });
  it('order: --session > G7B_SESSION_ID > CLAUDE_CODE_SESSION_ID', () => {
    const both = { G7B_SESSION_ID: 'g7b', CLAUDE_CODE_SESSION_ID: 'claude' };
    expect(resolveSessionId('opt', both)).toBe('opt');
    expect(resolveSessionId(undefined, both)).toBe('g7b');
    expect(resolveSessionId(undefined, { CLAUDE_CODE_SESSION_ID: 'claude' })).toBe('claude');
    expect(resolveSessionId(undefined, { G7B_SESSION_ID: ' ', CLAUDE_CODE_SESSION_ID: 'claude' })).toBe('claude');
    expect(resolveSessionId(undefined, {})).toBeUndefined();
  });
  it('rejects a shape the backend would answer 1001 to', () => {
    expect(() => resolveSessionId('a b', {})).toThrow(InputError);
    expect(() => resolveSessionId('x'.repeat(129), {})).toThrow(InputError);
  });
});

describe('fmtSeconds', () => {
  it('renders seconds / minutes / hours', () => {
    expect(fmtSeconds(20)).toBe('20 秒');
    expect(fmtSeconds(65)).toBe('1 分 5 秒');
    expect(fmtSeconds(3700)).toBe('1 小时 1 分 40 秒');
    expect(fmtSeconds(null)).toBe('—');
  });
});

describe('good7ob agent start', () => {
  it('posts {sessionId} to agent-exec/start and prints the holder', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok(started));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', { sessionId: SID, ...skill('2857') });
    expect(r.stdout).toContain('任务 #2857 已开始执行');
    expect(r.stdout).toContain('杨健 · aaaaaaaaaa');
  });

  it('reads G7B_SESSION_ID when --session is absent', async () => {
    setSession(SID);
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857'], ok(started));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', { sessionId: SID, ...skill('2857') });
  });

  it('--session wins over the environment', async () => {
    setSession('from-env');
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', 'from-opt'], ok(started));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', { sessionId: 'from-opt', ...skill('2857') });
  });

  it('errors out without any request when no session id is available', async () => {
    setSession('');
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857'], ok(started));
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
    expect(r.stderr).toContain('G7B_SESSION_ID');
  });

  it('falls back to CLAUDE_CODE_SESSION_ID as the third level', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = SID;
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857'], ok(started));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', { sessionId: SID, ...skill('2857') });
  });

  it('rejects a bad task id without a request', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', 'abc', '--session', SID], ok(started));
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });

  it('says renewed when the same session starts again', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok({ ...started, renewed: true }));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('续期');
  });

  it('--json prints the response data untouched', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID, '--json'], ok(started));
    expect(JSON.parse(r.stdout)).toEqual(started);
  });

  it('a 409 carried in an HTTP 200 body exits 3 and shows who holds the task', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], held);
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain('任务 2857 正由 杨健 · aaaaaaaaaa 执行中');
    expect(r.stderr).toContain('2026-');
  });

  it('a 409 with --json prints status/holder on stdout and exits 3', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID, '--json'], held);
    expect(r.exitCode).toBe(3);
    expect(JSON.parse(r.stdout)).toEqual({ status: 'conflict', message: held.msg, holder: held.data.holder });
  });

  it('switch off (enforced:false) is a notice, not a failure', async () => {
    const off = { taskId: 2857, subStatus: null, display: null, startedAt: 1794306888213, lastBeatAt: 1794306888213, renewed: false, enforced: false };
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok(off));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('未启用');
  });

  it('other business errors (1001 wrong status) exit 1 with the server message', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], bizError(1001, '任务 2857 当前状态不是 in_progress，不能开始执行'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('不是 in_progress');
  });
});

describe('good7ob agent end', () => {
  const ended = { taskId: 2857, endReason: 'END', durationSeconds: 20, agentExecSeconds: 65 };

  it('posts {sessionId} only by default', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], ok(ended));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', { sessionId: SID, ...skill('2857') });
    expect(r.stdout).toContain('已结束执行');
    expect(r.stdout).toContain('20 秒');
    expect(r.stdout).toContain('1 分 5 秒');
  });

  it('sends {} when no session is known and --force adds force:true', async () => {
    setSession('');
    const a = await runCli(registerAgentCommands, ['agent', 'end', '2857'], ok(ended));
    expect(a.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', skill('2857'));
    const b = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--force'], ok({ ...ended, endReason: 'FORCE' }));
    expect(b.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', { force: true, ...skill('2857') });
    expect(b.stdout).toContain('强制');
  });

  it('falls back to G7B_SESSION_ID', async () => {
    setSession(SID);
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857'], ok(ended));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', { sessionId: SID, ...skill('2857') });
  });

  it('nothing held (endReason null) is success, exit 0', async () => {
    const none = { taskId: 2857, endReason: null, durationSeconds: null, agentExecSeconds: null };
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], ok(none));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('没有执行占用');
    const j = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--json'], ok(none));
    expect(JSON.parse(j.stdout)).toEqual(none);
  });

  it('409 (somebody else holds it) exits 3 and hints --force', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], held);
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain('杨健 · aaaaaaaaaa');
    expect(r.stderr).toContain('--force');
  });

  it('403 on --force exits 1 with the server message', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--force'], bizError(403, '仅任务负责人或项目管理员可强制释放'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('仅任务负责人或项目管理员可强制释放');
  });
});

describe('g7b #83: agent start --estimate / agent end --done | --blocked', () => {
  const ended = { taskId: 2857, endReason: 'END', durationSeconds: 20, agentExecSeconds: 65 };

  it('start --estimate sends estimatedHours', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID, '--estimate', '2.5'], ok(started));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', { sessionId: SID, estimatedHours: 2.5, ...skill('2857') });
  });

  it('start --estimate outside (0, 1000] errors out without a request', async () => {
    for (const bad of ['0', '-1', 'abc', '1001']) {
      const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID, '--estimate', bad], ok(started));
      expect(r.exitCode).toBe(1);
      expect(noHttpCalls(r)).toBe(true);
    }
  });

  it('end --done --summary sends outcome done and prints the task status', async () => {
    const r = await runCli(
      registerAgentCommands,
      ['agent', 'end', '2857', '--session', SID, '--done', '--summary', 'PR #12 已合并'],
      ok({ ...ended, taskStatus: 'awaiting_completion_approval' }),
    );
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', { sessionId: SID, outcome: 'done', summary: 'PR #12 已合并', ...skill('2857') });
    expect(r.stdout).toContain('任务状态: 待验收');
  });

  // BUG-236 (1-36): --done without a run step says it was submitted for acceptance, as agent done does
  const HINT = '已提交验收：验收人在「成果验证」或「推进 › 等我的」中通过后，任务才算完成';

  it('end --done that the server put in acceptance adds the approval hint after the task status', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--done'], ok({ ...ended, taskStatus: 'awaiting_completion_approval' }));
    expect(r.stdout).toContain(`  任务状态: 待验收\n  ${HINT}`);
  });

  it('no approval hint for another status, no status, --blocked, or an end without --done', async () => {
    const other = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--done'], ok({ ...ended, taskStatus: 'in_progress' }));
    expect(other.stdout).toContain('任务状态: in_progress');
    const none = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--done'], ok(ended));
    const blocked = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--blocked', 'x'], ok({ ...ended, taskStatus: 'awaiting_completion_approval' }));
    const plain = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], ok({ ...ended, taskStatus: 'awaiting_completion_approval' }));
    for (const r of [other, none, blocked, plain]) expect(r.stdout).not.toContain('已提交验收');
  });

  it('end --done --json adds the requested and the actual status (as agent done --json); other ends stay raw', async () => {
    const res = { ...ended, taskStatus: 'awaiting_completion_approval' };
    const j = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--done', '--json'], ok(res));
    expect(JSON.parse(j.stdout)).toEqual({ ...res, requestedStatus: 'completed', status: 'awaiting_completion_approval', acceptanceRequired: true });
    const none = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--done', '--json'], ok(ended));
    expect(JSON.parse(none.stdout)).toEqual({ ...ended, requestedStatus: 'completed', status: null, acceptanceRequired: false });
    const plain = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--json'], ok(res));
    expect(JSON.parse(plain.stdout)).toEqual(res);
  });

  it('end --blocked <reason> sends outcome blocked with the reason as summary', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, '--blocked', '缺测试账号'], ok({ ...ended, taskStatus: 'blocked' }));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', { sessionId: SID, outcome: 'blocked', summary: '缺测试账号', ...skill('2857') });
    expect(r.stdout).toContain('任务状态: 受阻');
  });

  it('--done with --blocked, a blank reason or --summary alone are input errors', async () => {
    for (const args of [['--done', '--blocked', 'x'], ['--blocked', ' '], ['--summary', 'x']]) {
      const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID, ...args], ok(ended));
      expect(r.exitCode).toBe(1);
      expect(noHttpCalls(r)).toBe(true);
    }
  });
});

describe('prd-0192: agent start / end with display numbers, source SKILL and the signal result', () => {
  it('TS-99 显示号经 by-no 换成 id，带 source SKILL、trigger、client；打印 signal.message 并写会话状态', async () => {
    process.env.GOOD7OB_PROJECT_ID = '1';
    const r = await runCli(registerAgentCommands, ['agent', 'start', '41-5', '--session', SID, '--estimate', '2'], (m) =>
      m === 'get' ? ok({ id: 165, name: '信号统一处理', projectId: 1, taskNo: '41-5' })
        : ok({ ...started, taskId: 165, signal: { taskId: 165, taskNo: '41-5', source: 'SKILL', outcome: 'ADVANCED', message: '已开始 #41-5《信号统一处理》' } }));
    expect(r.exitCode).toBeUndefined();
    expect(r.http.get).toHaveBeenCalledWith('/progress/tasks/by-no', expect.objectContaining({ params: { no: '41-5', projectId: 1 } }));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', {
      sessionId: SID, estimatedHours: 2, source: 'SKILL',
      trigger: { type: 'MANUAL_CMD', idSource: 'EXPLICIT', ref: '41-5' }, client: { cliVersion: CLI_VERSION, rulesVersion: null },
    });
    expect(r.stderr).toContain('41-5 → 任务 165「信号统一处理」');
    expect(r.stdout).toContain('已开始 #41-5《信号统一处理》');
    expect(sessions().read('aaaaaaaaaa')).toMatchObject({ taskId: 165, displayNo: '41-5' });
  });
  it('L3 SKILL 来源的 client.rulesVersion 是已安装 skill 的版本（start 与 end）', async () => {
    const dir = path.join(tmpHome, '.claude', 'skills', 'good7ob-task-sync');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: good7ob-task-sync\nversion: 3\n---\n\nbody\n');
    const a = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok(started));
    expect(a.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', expect.objectContaining({ client: { cliVersion: CLI_VERSION, rulesVersion: 3 } }));
    const b = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], ok({ taskId: 2857, endReason: 'END' }));
    expect(b.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/end', expect.objectContaining({ client: { cliVersion: CLI_VERSION, rulesVersion: 3 } }));
  });
  it('#41-5 写法同样按显示号', async () => {
    process.env.GOOD7OB_PROJECT_ID = '1';
    const r = await runCli(registerAgentCommands, ['agent', 'start', '#41-5', '--session', SID], (m) => (m === 'get' ? ok({ id: 165, name: 'n', projectId: 1 }) : ok(started)));
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', expect.objectContaining({ trigger: expect.objectContaining({ ref: '#41-5' }) }));
  });
  it('纯数字仍按内部 id，不查 by-no', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok(started));
    expect(r.http.get).not.toHaveBeenCalled();
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks/2857/agent-exec/start', expect.objectContaining({ sessionId: SID, source: 'SKILL' }));
    expect(sessions().read('aaaaaaaaaa')?.taskId).toBe(2857);
  });
  it('N9 agent start / end 声明自己解释席位错误（ApiClient 不再打 Permission denied.）', async () => {
    const declared = vi.spyOn(apiClient, 'explainsSeatErrors');
    await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], ok(started));
    await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID], ok({ taskId: 2857, endReason: 'END' }));
    expect(declared).toHaveBeenCalledTimes(2);
    declared.mockRestore();
  });
  it('Team 套餐非开发席位：HTTP 403 SEAT_PERMISSION_DENIED → 清楚说明，退出 1（12-15 决定）', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '2857', '--session', SID], httpError(403, { code: 'SEAT_PERMISSION_DENIED', msg: '席位不允许' }));
    expect(r.stderr).toContain('你在该组织持非开发席位，不能改任务状态（SEAT_PERMISSION_DENIED）');
    expect(r.exitCode).toBe(1);
    expect(sessions().read('aaaaaaaaaa')).toBeUndefined();
  });
  it('signal 为 IGNORED / NO_PERMISSION / SEAT 时同样说明并退出 1', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID],
      ok({ taskId: 2857, signal: { taskId: 2857, taskNo: '41-6', source: 'SKILL', outcome: 'IGNORED', reason: 'NO_PERMISSION', reasonDetail: 'SEAT' } }));
    expect(r.stderr).toContain('无编辑权限（非开发席位）');
    expect(r.exitCode).toBe(1);
  });
  it('agent end 成功后删掉同一任务的会话状态；别的任务的不动', async () => {
    sessions().write('aaaaaaaaaa', { taskId: 2857, displayNo: null, startedAt: 'a', renewedAt: 'a' });
    await runCli(registerAgentCommands, ['agent', 'end', '9', '--session', SID], ok({ taskId: 9, endReason: 'END' }));
    expect(sessions().read('aaaaaaaaaa')?.taskId).toBe(2857);
    const r = await runCli(registerAgentCommands, ['agent', 'end', '2857', '--session', SID],
      ok({ taskId: 2857, endReason: 'END', signal: { taskId: 2857, source: 'SKILL', outcome: 'RELEASED', message: '已释放 #2857' } }));
    expect(r.stdout).toContain('已释放 #2857');
    expect(sessions().read('aaaaaaaaaa')).toBeUndefined();
  });
  it('显示号但无作用域：InputError，不发请求', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'start', '41-5', '--session', SID]);
    expect(r.stderr).toContain('无法确定项目，请运行 good7ob pm project use <id>');
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });
});
