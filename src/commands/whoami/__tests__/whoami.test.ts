import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HOOKS_HINT, registerWhoamiCommands } from '../index';
import { bizError, ok, runCli } from '../../../utils/__tests__/cliHarness';
import { withManagedHooks } from '../../agent/hooks/settingsHooks';

// whoami reads ~/.claude/settings.json and ./.claude/settings.json: keep both in temp dirs
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});
let tmpHome: string;
let tmpCwd: string;
beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'whoami-home-'));
  tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'whoami-cwd-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
  vi.spyOn(process, 'cwd').mockReturnValue(tmpCwd);
});
afterEach(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
  fs.rmSync(tmpCwd, { recursive: true, force: true });
});

const whoami = (args: string[] = [], response = ok(EMPLOYEE)) => runCli(registerWhoamiCommands, ['whoami', ...args], response);

const EMPLOYEE = {
  actorType: 'AGENT', userId: 42, channel: 'CLI',
  employee: { id: 7, orgId: 58, nickname: 'Cursor\x1b[2J Agent', mcpRole: 'DEVELOPER', capabilityScope: { tools: ['task_read', 'comment'], productIds: [10, 11] } },
};

afterEach(() => vi.restoreAllMocks());

describe('whoami', () => {
  it('GETs /api/v1/me/actor and shows the employee block (control characters stripped)', async () => {
    const r = await whoami();
    expect(r.http.get).toHaveBeenCalledWith('/api/v1/me/actor', { params: undefined });
    expect(r.stdout).toContain('身份:     AGENT（AI 员工）');
    expect(r.stdout).toContain('用户 ID:  42');
    expect(r.stdout).toContain('渠道:     CLI');
    expect(r.stdout).toContain('昵称:   Cursor Agent');
    expect(r.stdout).toContain('组织:   58');
    expect(r.stdout).toContain('角色:   DEVELOPER');
    expect(r.stdout).toContain('能力:   task_read, comment');
    expect(r.stdout).toContain('产品:   10, 11');
    expect(r.stdout).not.toContain('\x1b');
    expect(r.exitCode).toBeUndefined();
  });

  it('shows a plain user without the employee block; empty productIds means unrestricted', async () => {
    const r = await whoami([], ok({ actorType: 'USER', userId: 42, channel: 'CLI' }));
    expect(r.stdout).toContain('身份:     USER（人类用户）');
    expect(r.stdout).not.toContain('AI 员工:');
    const e = await whoami([], ok({ ...EMPLOYEE, employee: { ...EMPLOYEE.employee, capabilityScope: { tools: [], productIds: [] } } }));
    expect(e.stdout).toContain('能力:   （无）');
    expect(e.stdout).toContain('产品:   不限');
  });

  it('prints the raw actor with --json', async () => {
    expect(JSON.parse((await whoami(['--json'])).stdout)).toEqual(EMPLOYEE);
  });

  it('maps an auth failure', async () => {
    const r = await whoami([], bizError(401, 'expired'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('未登录或凭证已失效');
  });

  it('未安装任务同步时末尾提示一行；--json 不提示', async () => {
    const r = await runCli(registerWhoamiCommands, ['whoami'], ok({ actorType: 'USER', userId: 5 }));
    expect(r.stdout.split('\n').pop()).toBe('提示：运行 good7ob agent hooks install 让任务状态自动同步');
    expect(HOOKS_HINT).toBe('提示：运行 good7ob agent hooks install 让任务状态自动同步');
    expect((await runCli(registerWhoamiCommands, ['whoami', '--json'], ok({ actorType: 'USER' }))).stdout).not.toContain('提示');
  });

  it('已安装（user 或 project 级 settings 里有我们的 SessionStart）不提示', async () => {
    fs.mkdirSync(path.join(tmpCwd, '.claude'));
    fs.writeFileSync(path.join(tmpCwd, '.claude/settings.json'), JSON.stringify(withManagedHooks({}, 'good7ob', undefined, 'project').settings));
    const r = await runCli(registerWhoamiCommands, ['whoami'], ok({ actorType: 'USER', userId: 5 }));
    expect(r.stdout).not.toContain('提示');
  });
});

