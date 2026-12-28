import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerAgentCommands } from '../../index';
import { runCli } from '../../../../utils/__tests__/cliHarness';
import { UNLINKED_HINT } from '../../hook/linkGate';
import { manualSnippet } from '../foreignHook';

vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let tmpHome: string;
let tmpCwd: string;
const savedKey = process.env.GOOD7OB_API_KEY;
const savedGitConfig = process.env.GIT_CONFIG_GLOBAL;
beforeEach(() => {
  delete process.env.GOOD7OB_API_KEY; // status reads the rules version only with a key: never reach a real platform
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-cli-'));
  tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-cwd-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
  process.env.GIT_CONFIG_GLOBAL = path.join(tmpHome, '.gitconfig'); // never the real one
  vi.spyOn(process, 'cwd').mockReturnValue(tmpCwd);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (savedKey === undefined) delete process.env.GOOD7OB_API_KEY;
  else process.env.GOOD7OB_API_KEY = savedKey;
  if (savedGitConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGitConfig;
  fs.rmSync(tmpHome, { recursive: true, force: true });
  fs.rmSync(tmpCwd, { recursive: true, force: true });
});

describe('good7ob agent hooks', () => {
  it('install 每个部件一行中文动作；--json 为 [{part,path,action,version,note,snippet}]', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install', '--json']);
    expect(r.exitCode).toBeUndefined();
    const rows = JSON.parse(r.stdout);
    expect(rows[0]).toEqual({ part: 'claude', path: path.join(tmpHome, '.claude/settings.json'), action: 'installed', version: undefined });
    expect(rows.map((x: any) => x.part)).toEqual(['claude', 'skill', 'codex', 'project-map', 'git']);
    const again = await runCli(registerAgentCommands, ['agent', 'hooks', 'install']);
    expect(again.stdout).toContain('无需改动');
    expect(again.stdout).toContain(path.join(tmpHome, '.claude/settings.json'));
    expect(again.stdout.trim().split('\n').pop()).toBe(UNLINKED_HINT);
  });
  it('status 打印部件与 CLI 版本；uninstall 删干净', async () => {
    await runCli(registerAgentCommands, ['agent', 'hooks', 'install']);
    const s = await runCli(registerAgentCommands, ['agent', 'hooks', 'status']);
    expect(s.stdout).toContain('已安装');
    expect(s.stdout).toMatch(/CLI 版本: \d+\.\d+\.\d+/);
    expect(s.stdout).toContain('平台规则版本: 未知（未登录）'); // no key in this home: not "unreachable"
    const u = await runCli(registerAgentCommands, ['agent', 'hooks', 'uninstall']);
    expect(u.stdout).toContain('已删除');
    expect(fs.existsSync(path.join(tmpHome, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, '.codex'))).toBe(false);
  });
  it('M5 仓库已映射项目：install 不再提示未关联', async () => {
    const { execFileSync } = await import('child_process');
    execFileSync('git', ['init', '-q', tmpCwd]);
    execFileSync('git', ['-C', tmpCwd, 'config', '--local', 'good7ob.projectId', '5']);
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install']);
    expect(r.stdout).toMatch(/仓库项目映射  无需改动  .*  项目 5/);
    expect(r.stdout).not.toContain(UNLINKED_HINT);
  });
  it('任一部件失败 → 退出 1，其余照做', async () => {
    fs.mkdirSync(path.join(tmpHome, '.claude'));
    fs.writeFileSync(path.join(tmpHome, '.claude/settings.json'), '{ broken');
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install']);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('失败');
    expect(fs.existsSync(path.join(tmpHome, '.codex/AGENTS.md'))).toBe(true);
  });
  it('--cli 校验', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install', '--cli', 'good7ob; rm -rf /']);
    expect(r.exitCode).toBe(1);
    expect(fs.existsSync(path.join(tmpHome, '.claude'))).toBe(false);
  });
  it('--scope 只能是 user / project', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install', '--scope', 'global']);
    expect(r.exitCode).toBe(1);
  });
  it('N6 install --scope project 在未关联的仓库：非 0 退出，提示先关联或带 --project', async () => {
    const { execFileSync } = await import('child_process');
    execFileSync('git', ['init', '-q', tmpCwd]);
    const r = await runCli(registerAgentCommands, ['agent', 'hooks', 'install', '--scope', 'project']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/✗ 安装失败: 本仓库未关联 Good7ob 项目.*--project <N>/);
    expect(fs.existsSync(path.join(tmpCwd, '.claude'))).toBe(false);
  });
  it('install-hook 兼容：只装 Stop，并提示已并入（arc §8.7）', async () => {
    const r = await runCli(registerAgentCommands, ['agent', 'install-hook']);
    const s = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude/settings.json'), 'utf-8'));
    expect(Object.keys(s.hooks)).toEqual(['Stop']);
    expect(s.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook', timeout: 30 }] }]);
    expect(r.stdout).toContain('已并入 good7ob agent hooks install（一次装好 skill、会话 hook 与 git hook）');
    const again = await runCli(registerAgentCommands, ['agent', 'install-hook']);
    expect(again.stdout).toContain('无需改动');
  });
  it('git hook：默认装，--no-git 不装，--git-template 另写模板；core.hooksPath 时把片段单独打印出来', async () => {
    const { execFileSync } = await import('child_process');
    execFileSync('git', ['init', '-q', tmpCwd]);
    const args = ['agent', 'hooks', 'install', '--no-claude', '--no-codex', '--no-skill', '--project', '5'];
    const none = await runCli(registerAgentCommands, [...args, '--no-git']);
    expect(none.stdout).not.toContain('git pre-push');
    const r = await runCli(registerAgentCommands, [...args, '--git-template']);
    expect(r.stdout).toMatch(/git pre-push  已安装  .*\/\.git\/hooks\/pre-push  v1/);
    expect(r.stdout).toContain(`git 模板  已安装  ${path.join(tmpHome, '.good7ob/git-template/hooks/pre-push')}`);
    const u = await runCli(registerAgentCommands, ['agent', 'hooks', 'uninstall']);
    expect(u.stdout).toMatch(/git pre-push  已删除/);
    expect(u.stdout).toMatch(/git 模板  已删除/);
    expect(fs.existsSync(path.join(tmpHome, '.gitconfig'))).toBe(false);
    execFileSync('git', ['-C', tmpCwd, 'config', 'core.hooksPath', '.husky']);
    const h = await runCli(registerAgentCommands, args);
    expect(h.exitCode).toBeUndefined();
    expect(h.stdout).toMatch(/git pre-push  跳过  /);
    expect(h.stdout.split('\n')).toEqual(expect.arrayContaining(manualSnippet('good7ob').trim().split('\n')));
    for (const a of [[...args, '--json'], ['agent', 'hooks', 'status', '--json']]) {
      const row = JSON.parse((await runCli(registerAgentCommands, a)).stdout).find((x: any) => x.part === 'git');
      expect(row).toMatchObject({ action: 'skipped', note: expect.stringContaining('core.hooksPath'), snippet: manualSnippet('good7ob') });
    }
  });
});
