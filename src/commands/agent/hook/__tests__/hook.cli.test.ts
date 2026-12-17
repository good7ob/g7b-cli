import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { noHttpCalls, ok, runCli } from '../../../../utils/__tests__/cliHarness';
import { createBudget } from '../budget';
import { HookDeps } from '../events';
import { HookHttp, createHookHttp } from '../hookHttp';
import { hookIo, registerHookCommands } from '../index';
import { UnlinkedHintStore } from '../linkGate';
import { SessionStateStore } from '../sessionState';

vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let tmpHome: string;
let server: http.Server;
let blackhole: string;
const savedProfile = process.env.GOOD7OB_PROFILE;

beforeAll(async () => {
  server = http.createServer(() => undefined); // never answers
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  blackhole = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});
let finish: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-cli-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
  // the real finish writes stdout and exits the process; here it only prints
  finish = vi.spyOn(hookIo, 'finish').mockImplementation((out: string) => {
    if (out) console.log(out);
  });
});
afterEach(() => {
  if (savedProfile === undefined) delete process.env.GOOD7OB_PROFILE;
  else process.env.GOOD7OB_PROFILE = savedProfile;
  fs.rmSync(tmpHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function depsWith(h: HookHttp): HookDeps {
  return {
    http: h,
    budget: createBudget(),
    store: new SessionStateStore(),
    env: {},
    home: tmpHome,
    now: () => Date.now(),
    gitBranch: () => undefined,
    gitProjectId: () => 1,
    repoRoot: () => '/r',
    scope: 'user',
    hints: new UnlinkedHintStore(path.join(tmpHome, 'hints.json')),
    configured: { projectId: 1 },
    rulesFile: path.join(tmpHome, 'rules.json'),
    cliVersion: '0.6.0',
    upgrade: 'u',
  };
}

const registerWith = (factory: (event: any, scope: any) => HookDeps) => (program: Command) => registerHookCommands(program.command('agent'), factory);
const stdin = (text: string) => vi.spyOn(hookIo, 'readStdin').mockResolvedValue({ text, timedOut: false });
const logOf = (...p: string[]) => fs.readFileSync(path.join(tmpHome, ...p, 'task-sync', 'hook.log'), 'utf-8');

describe('good7ob agent hook (command level)', () => {
  it('TS-42 平台不可达：3 秒内结束，stdout 为空，退出码 0，hook.log 记一行失败（不含 Key、不含提示词）', async () => {
    stdin('{"session_id":"s1","prompt":"秘密需求 #41-5"}');
    const factory = vi.fn(() => depsWith(createHookHttp({ apiUrl: blackhole, apiKey: 'g7k_secret' })));
    const t = Date.now();
    const r = await runCli(registerWith(factory), ['agent', 'hook', 'prompt'], ok(null));
    expect(Date.now() - t).toBeLessThan(3000);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
    const log = logOf('.good7ob');
    expect(log).toMatch(/prompt task=- outcome=- ms=\d+ err=timeout/);
    expect(log).not.toContain('秘密需求');
    expect(log).not.toContain('g7k_secret');
  });
  it('TS-43 没有 Key：不发请求，安静退出 0', async () => {
    stdin('{"session_id":"s1"}');
    const d = depsWith({ hasKey: () => false, get: vi.fn(), post: vi.fn() });
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'session-start'], ok(null));
    expect(noHttpCalls(r)).toBe(true);
    expect(d.http.get).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('');
  });
  it('stdin 不是 JSON 也退出 0，日志记下', async () => {
    stdin('not json');
    const d = depsWith({ hasKey: () => true, get: vi.fn(), post: vi.fn() });
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('');
    expect(logOf('.good7ob')).toMatch(/prompt task=- outcome=- ms=\d+ err=stdin 不是 JSON/);
  });
  it('M1 stdin 在预算内没读完：放弃，日志记 stdin timeout，不发请求', async () => {
    vi.spyOn(hookIo, 'readStdin').mockResolvedValue({ text: '{"session_id":"s1","pro', timedOut: true });
    const d = depsWith({ hasKey: () => true, get: vi.fn(), post: vi.fn() });
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('');
    expect(d.http.post).not.toHaveBeenCalled();
    expect(logOf('.good7ob')).toMatch(/prompt task=- outcome=- ms=\d+ err=stdin timeout/);
  });
  describe('L6 user 级与 project 级同时装了：只跑一次（project 级优先，user 级让出）', () => {
    const projectWith = (events: Record<string, string>) => {
      const dir = fs.mkdtempSync(path.join(tmpHome, 'proj-'));
      fs.mkdirSync(path.join(dir, '.claude'));
      const hooks = Object.fromEntries(Object.entries(events).map(([e, cmd]) => [e, [{ hooks: [{ type: 'command', command: cmd, timeout: 5 }] }]]));
      fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks }));
      return dir;
    };
    const signalling = () => depsWith({
      hasKey: () => true,
      get: vi.fn().mockResolvedValue({ id: 165, taskNo: '41-5' }),
      post: vi.fn().mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED', message: '已开始' } }),
    });
    it('项目里装了同一事件的 --scope project hook：user 级直接退出 0，不发请求，日志记 DEFER_PROJECT', async () => {
      const dir = projectWith({ UserPromptSubmit: 'good7ob agent hook prompt --scope project' });
      stdin(JSON.stringify({ session_id: 's1', prompt: '开始做 #41-5', cwd: dir }));
      const d = signalling();
      const r = await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
      expect(r.exitCode).toBeUndefined();
      expect(r.stdout).toBe('');
      expect(d.http.get).not.toHaveBeenCalled();
      expect(d.http.post).not.toHaveBeenCalled();
      expect(logOf('.good7ob')).toMatch(/prompt task=- outcome=DEFER_PROJECT ms=\d+ err=-/);
    });
    it('CLAUDE_PROJECT_DIR 优先于 stdin 的 cwd', async () => {
      const dir = projectWith({ SessionStart: 'g7b agent hook session-start --scope project' });
      stdin(JSON.stringify({ session_id: 's1', cwd: path.join(tmpHome, 'elsewhere') }));
      const d = { ...signalling(), env: { CLAUDE_PROJECT_DIR: dir } };
      await runCli(registerWith(() => d), ['agent', 'hook', 'session-start'], ok(null));
      expect(d.http.post).not.toHaveBeenCalled();
      expect(logOf('.good7ob')).toContain('outcome=DEFER_PROJECT');
    });
    it('project 级 hook 自己照常运行；项目里只装了别的事件、或只是 user 级写法时，user 级也照常', async () => {
      const dir = projectWith({ UserPromptSubmit: 'good7ob agent hook prompt --scope project' });
      stdin(JSON.stringify({ session_id: 's1', prompt: '开始做 #41-5', cwd: dir }));
      const p = { ...signalling(), scope: 'project' as const };
      await runCli(registerWith(() => p), ['agent', 'hook', 'prompt', '--scope', 'project'], ok(null));
      expect(p.http.post).toHaveBeenCalled();
      const other = projectWith({ SessionStart: 'good7ob agent hook session-start --scope project', UserPromptSubmit: 'good7ob agent hook prompt' });
      stdin(JSON.stringify({ session_id: 's2', prompt: '开始做 #41-5', cwd: other }));
      const u = signalling();
      await runCli(registerWith(() => u), ['agent', 'hook', 'prompt'], ok(null));
      expect(u.http.post).toHaveBeenCalled();
    });
  });
  it('事件里抛出的异常也被吞掉', async () => {
    stdin('{"session_id":"s1","prompt":"#41-5"}');
    const d = depsWith({ hasKey: () => true, get: vi.fn(), post: vi.fn() });
    d.gitProjectId = () => {
      throw new Error('boom');
    };
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    expect(r.exitCode).toBeUndefined();
    expect(logOf('.good7ob')).toContain('err=boom');
  });
  it('开始成功：stdout 是 hookSpecificOutput JSON', async () => {
    stdin('{"session_id":"s1","prompt":"开始做 #41-5"}');
    const d = depsWith({
      hasKey: () => true,
      get: vi.fn().mockResolvedValue({ id: 165, taskNo: '41-5' }),
      post: vi.fn().mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED', message: '已开始 #41-5《x》' } }),
    });
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(out.hookSpecificOutput.additionalContext).toContain('已开始 #41-5《x》');
    expect(logOf('.good7ob')).toMatch(/prompt task=165 outcome=ADVANCED ms=\d+ err=-/);
  });
  it('session-end 不输出', async () => {
    stdin('{"session_id":"s1"}');
    const d = depsWith({ hasKey: () => true, get: vi.fn(), post: vi.fn().mockResolvedValue({ signal: { outcome: 'RELEASED' } }) });
    d.store.write('s1', { taskId: 165, displayNo: '41-5', startedAt: 'a', renewedAt: 'a' });
    const r = await runCli(registerWith(() => d), ['agent', 'hook', 'session-end'], ok(null));
    expect(r.stdout).toBe('');
    expect(d.http.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/end', expect.anything(), d.budget);
  });
  it('TS-45 用当前配置档：GOOD7OB_PROFILE=dev 时日志写到 ~/.good7ob-profiles/dev/task-sync/hook.log', async () => {
    process.env.GOOD7OB_PROFILE = 'dev';
    stdin('{"session_id":"s1"}');
    const d = depsWith({ hasKey: () => true, get: vi.fn(), post: vi.fn() });
    await runCli(registerWith(() => d), ['agent', 'hook', 'session-end'], ok(null));
    expect(logOf('.good7ob-profiles', 'dev')).toMatch(/session-end task=- outcome=- /);
    expect(fs.existsSync(path.join(tmpHome, '.good7ob', 'task-sync', 'hook.log'))).toBe(false);
  });
  it('H1 每条路径最后都经 hookIo.finish 收尾一次（写完 stdout 立刻 exit 0，不等挂着的 DNS 解析）', async () => {
    stdin('{"session_id":"s1"}');
    await runCli(registerWith(() => depsWith({ hasKey: () => false, get: vi.fn(), post: vi.fn() })), ['agent', 'hook', 'session-start'], ok(null));
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenLastCalledWith('');
    stdin('{"session_id":"s1","prompt":"开始做 #41-5"}');
    const d = depsWith({
      hasKey: () => true,
      get: vi.fn().mockResolvedValue({ id: 165, taskNo: '41-5' }),
      post: vi.fn().mockResolvedValue({ signal: { taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED', message: 'ok' } }),
    });
    await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    expect(finish).toHaveBeenCalledTimes(2);
    expect(JSON.parse(finish.mock.calls[1][0] as string).hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    d.gitProjectId = () => {
      throw new Error('boom');
    };
    await runCli(registerWith(() => d), ['agent', 'hook', 'prompt'], ok(null));
    expect(finish).toHaveBeenCalledTimes(3);
  });
  it('--scope project 传给 deps 工厂；缺省为 user', async () => {
    stdin('{}');
    const factory = vi.fn(() => depsWith({ hasKey: () => false, get: vi.fn(), post: vi.fn() }));
    await runCli(registerWith(factory), ['agent', 'hook', 'prompt', '--scope', 'project'], ok(null));
    expect(factory).toHaveBeenLastCalledWith('prompt', 'project');
    await runCli(registerWith(factory), ['agent', 'hook', 'prompt'], ok(null));
    expect(factory).toHaveBeenLastCalledWith('prompt', 'user');
    await runCli(registerWith(factory), ['agent', 'hook', 'session-start', '--scope', 'weird'], ok(null));
    expect(factory).toHaveBeenLastCalledWith('session-start', 'user');
  });
});
