import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gitProjectId } from '../../../pm/task/ref';
import { HooksDeps, HooksOptions, installTaskSync, isTaskSyncInstalled, realHooksDeps, taskSyncStatus, uninstallTaskSync } from '../install';
import { ManifestStore } from '../manifest';
import { readBundledSkill } from '../skill';

let root: string;
let home: string;
let cwd: string;
let deps: HooksDeps;
let realGitDeps: HooksDeps;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-install-'));
  home = path.join(root, 'home');
  cwd = path.join(root, 'cwd');
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const manifest = new ManifestStore(path.join(root, 'data', 'task-sync', 'install-manifest.json'));
  // not a repository, no `pm project use`
  deps = { manifest, configuredProjectId: () => undefined, git: () => ({ status: 128, stdout: '' }) };
  realGitDeps = { ...realHooksDeps(), manifest, configuredProjectId: () => undefined };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const opts = (o: Partial<HooksOptions> = {}): HooksOptions => ({
  scope: 'user', claude: true, codex: true, skill: true, git: false, gitTemplate: false, cli: 'good7ob', dryRun: false, cwd, home, ...o,
});
const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf-8');
const linkedRepo = (id = '7') => {
  execFileSync('git', ['init', '-q', cwd]);
  execFileSync('git', ['-C', cwd, 'config', '--local', 'good7ob.projectId', id]);
};

describe('installTaskSync', () => {
  it('TS-26 默认 user：settings、skill、Codex 各一行「已安装」，不含 Key', () => {
    const r = installTaskSync(opts({ scope: 'user' }), deps);
    expect(r.map((x) => [x.part, x.action])).toEqual([['claude', 'installed'], ['skill', 'installed'], ['codex', 'installed'], ['project-map', 'skipped']]);
    expect(r.find((x) => x.part === 'project-map')?.note).toBe('不是 git 仓库');
    expect(read(home, '.claude/skills/good7ob-task-sync/SKILL.md')).toBe(readBundledSkill());
    const s = JSON.parse(read(home, '.claude/settings.json'));
    expect(s.hooks.SessionStart[0].hooks[0].command).toBe('good7ob agent hook session-start');
    const all = ['.claude/settings.json', '.claude/skills/good7ob-task-sync/SKILL.md', '.codex/AGENTS.md'].map((f) => read(home, f)).join('');
    expect(all).not.toMatch(/g7k_|Bearer|apiKey/);
    expect(read(home, '.codex/AGENTS.md')).toMatch(/^<!-- good7ob:task-sync:begin v1 -->\n/);
    expect(isTaskSyncInstalled(home, cwd)).toBe(true);
  });
  it('TS-27 再装一次全部「无需改动」；卸载后与安装前逐字节相同', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const original = '{\n    "model": "sonnet",\n    "hooks": {\n        "Stop": [\n            {\n                "hooks": [\n                    {\n                        "type": "command",\n                        "command": "echo hi"\n                    }\n                ]\n            }\n        ]\n    }\n}';
    fs.writeFileSync(path.join(home, '.claude/settings.json'), original);
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex/AGENTS.md'), '# mine');
    installTaskSync(opts(), deps);
    expect(read(home, '.claude/settings.json')).toMatch(/^\{\n {4}"model"/);
    expect(installTaskSync(opts(), deps).filter((x) => x.part !== 'project-map').every((x) => x.action === 'unchanged')).toBe(true);
    const u = uninstallTaskSync(opts(), deps);
    expect(u.filter((x) => x.part !== 'project-map').map((x) => x.action)).toEqual(['removed', 'removed', 'removed']);
    expect(read(home, '.claude/settings.json')).toBe(original);
    expect(read(home, '.codex/AGENTS.md')).toBe('# mine');
    expect(fs.existsSync(path.join(home, '.claude/skills'))).toBe(false);
    expect(uninstallTaskSync(opts(), deps).filter((x) => x.part !== 'project-map').every((x) => x.action === 'absent')).toBe(true);
  });
  it('AGENTS.md 里已有旧版区块：替换为「已更新」，分隔符沿用首次安装记下的，卸载仍逐字节还原', () => {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex/AGENTS.md'), '# mine');
    installTaskSync(opts(), deps);
    const file = path.join(home, '.codex/AGENTS.md');
    fs.writeFileSync(file, read(file).replace('begin v1 -->', 'begin v0 -->').replace('规则版本：1', '规则版本：0'));
    expect(installTaskSync(opts(), deps).find((x) => x.part === 'codex')?.action).toBe('updated');
    uninstallTaskSync(opts(), deps);
    expect(read(file)).toBe('# mine');
  });
  it('旧版我们的条目：「已更新」', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook' }] }] } }));
    expect(installTaskSync(opts(), deps)[0]).toMatchObject({ part: 'claude', action: 'updated' });
  });
  it('原来没有 ~/.claude 与 ~/.codex：卸载后什么都不留', () => {
    installTaskSync(opts(), deps);
    uninstallTaskSync(opts(), deps);
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
    expect(fs.readdirSync(home)).toEqual([]);
  });
  it('安装后用户自己改过 settings：卸载只删我们的，保留用户的改动', () => {
    installTaskSync(opts(), deps);
    const f = path.join(home, '.claude/settings.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(read(f)), model: 'opus' }, null, 2) + '\n');
    uninstallTaskSync(opts(), deps);
    expect(JSON.parse(read(f))).toEqual({ model: 'opus' });
  });
  it('settings.json 不是合法 JSON：claude 部件 failed 且文件不变，skill 与 codex 照装', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude/settings.json'), '{ broken');
    const r = installTaskSync(opts(), deps);
    expect(r.find((x) => x.part === 'claude')).toMatchObject({ action: 'failed', note: expect.stringContaining('不是合法 JSON') });
    expect(read(home, '.claude/settings.json')).toBe('{ broken');
    expect(r.find((x) => x.part === 'skill')?.action).toBe('installed');
    expect(r.find((x) => x.part === 'codex')?.action).toBe('installed');
  });
  it('TS-29 --scope project：写 ./.claude/settings.json、./.claude/skills、./AGENTS.md', () => {
    linkedRepo();
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# repo rules\n');
    installTaskSync(opts({ scope: 'project' }), realGitDeps);
    expect(read(cwd, 'AGENTS.md')).toMatch(/^# repo rules\n\n<!-- good7ob:task-sync:begin v1 -->/);
    expect(fs.existsSync(path.join(cwd, '.claude/skills/good7ob-task-sync/SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
    uninstallTaskSync(opts({ scope: 'project' }), realGitDeps);
    expect(read(cwd, 'AGENTS.md')).toBe('# repo rules\n');
    expect(fs.existsSync(path.join(cwd, '.claude'))).toBe(false);
  });
  it('--scope project 写入的会话 hook 命令带 --scope project', () => {
    linkedRepo();
    installTaskSync(opts({ scope: 'project' }), realGitDeps);
    const s = JSON.parse(read(cwd, '.claude/settings.json'));
    expect(s.hooks.UserPromptSubmit[0].hooks[0].command).toBe('good7ob agent hook prompt --scope project');
    expect(s.hooks.Stop[0].hooks[0].command).toBe('good7ob agent report-usage --hook');
  });
  describe('N6 --scope project 只装在已关联的仓库里', () => {
    it('git 仓库但没有映射、也没给 --project：拒绝安装，什么都不写', () => {
      execFileSync('git', ['init', '-q', cwd]);
      expect(() => installTaskSync(opts({ scope: 'project' }), { ...realGitDeps, configuredProjectId: () => 3 })).toThrow(/未关联 Good7ob 项目.*--project <N>/);
      expect(fs.existsSync(path.join(cwd, '.claude'))).toBe(false);
      expect(fs.existsSync(path.join(cwd, 'AGENTS.md'))).toBe(false);
      expect(gitProjectId(cwd)).toBeUndefined();
    });
    it('不是 git 仓库：拒绝（关联写不进去）；--dry-run 也拒绝', () => {
      expect(() => installTaskSync(opts({ scope: 'project', projectId: 7 }), deps)).toThrow(/不是 git 仓库/);
      execFileSync('git', ['init', '-q', cwd]);
      expect(() => installTaskSync(opts({ scope: 'project', dryRun: true }), realGitDeps)).toThrow(/未关联/);
    });
    it('带 --project N：写入映射后安装；已有映射：直接安装', () => {
      execFileSync('git', ['init', '-q', cwd]);
      installTaskSync(opts({ scope: 'project', projectId: 7 }), realGitDeps);
      expect(gitProjectId(cwd)).toBe(7);
      expect(fs.existsSync(path.join(cwd, '.claude/settings.json'))).toBe(true);
      expect(() => installTaskSync(opts({ scope: 'project' }), realGitDeps)).not.toThrow();
    });
    it('setup 给 Runner 工作目录装（runnerWorkDir）：不要求关联，靠 GOOD7OB_TASK_ID', () => {
      expect(installTaskSync(opts({ scope: 'project', runnerWorkDir: true }), deps).find((x) => x.part === 'claude')?.action).toBe('installed');
    });
  });
  it('--no-claude / --no-skill / --no-codex 只装其余部件', () => {
    const r = installTaskSync(opts({ claude: false, codex: false }), deps);
    expect(r.map((x) => x.part)).toEqual(['skill', 'project-map']);
    expect(fs.existsSync(path.join(home, '.claude/settings.json'))).toBe(false);
  });
  it('--project 7 在仓库里写 good7ob.projectId，卸载时删除', () => {
    execFileSync('git', ['init', '-q', cwd]);
    const r = installTaskSync(opts({ projectId: 7 }), realGitDeps);
    expect(r.find((x) => x.part === 'project-map')).toMatchObject({ action: 'installed', version: 7 });
    expect(gitProjectId(cwd)).toBe(7);
    expect(installTaskSync(opts({ projectId: 7 }), realGitDeps).find((x) => x.part === 'project-map')?.action).toBe('unchanged');
    uninstallTaskSync(opts(), realGitDeps);
    expect(gitProjectId(cwd)).toBeUndefined();
  });
  it('仓库里没指定项目：project-map 跳过（未指定项目）；有 pm project use 时写它', () => {
    execFileSync('git', ['init', '-q', cwd]);
    expect(installTaskSync(opts(), realGitDeps).find((x) => x.part === 'project-map')).toMatchObject({ action: 'skipped', note: '未指定项目' });
    installTaskSync(opts(), { ...realGitDeps, configuredProjectId: () => 3 });
    expect(gitProjectId(cwd)).toBe(3);
  });
  it('M5 安装前就有的 Stop hook（install-hook 装的）：卸载时保留，settings 逐字节还原', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const original = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook', timeout: 30 }] }] } }, null, 2) + '\n';
    fs.writeFileSync(path.join(home, '.claude/settings.json'), original);
    installTaskSync(opts(), deps);
    expect(JSON.parse(read(home, '.claude/settings.json')).hooks.SessionStart).toBeDefined();
    uninstallTaskSync(opts(), deps);
    expect(read(home, '.claude/settings.json')).toBe(original);
  });
  it('M5 安装前就有 good7ob.projectId：install 显示「无需改动 项目 N」不提示未关联，卸载不删；--project 改了它则卸载时恢复原值', () => {
    execFileSync('git', ['init', '-q', cwd]);
    execFileSync('git', ['-C', cwd, 'config', '--local', 'good7ob.projectId', '5']);
    const r = installTaskSync(opts(), realGitDeps);
    expect(r.find((x) => x.part === 'project-map')).toMatchObject({ action: 'unchanged', version: '5' });
    uninstallTaskSync(opts(), realGitDeps);
    expect(gitProjectId(cwd)).toBe(5);
    installTaskSync(opts({ projectId: 9 }), realGitDeps);
    expect(gitProjectId(cwd)).toBe(9);
    uninstallTaskSync(opts(), realGitDeps);
    expect(gitProjectId(cwd)).toBe(5);
  });
  it('N7 安装后映射被改过：卸载不还原、保留当前值，并说明', () => {
    execFileSync('git', ['init', '-q', cwd]);
    execFileSync('git', ['-C', cwd, 'config', '--local', 'good7ob.projectId', '5']);
    installTaskSync(opts({ projectId: 9 }), realGitDeps);
    execFileSync('git', ['-C', cwd, 'config', '--local', 'good7ob.projectId', '11']);
    const r = uninstallTaskSync(opts(), realGitDeps).find((x) => x.part === 'project-map');
    expect(r).toMatchObject({ action: 'skipped', version: '11' });
    expect(r?.note).toContain('安装后已改为项目 11（安装时写的是 9），保留');
    expect(gitProjectId(cwd)).toBe(11);
    execFileSync('git', ['-C', cwd, 'config', '--local', '--unset', 'good7ob.projectId']);
    installTaskSync(opts({ projectId: 7 }), realGitDeps);
    execFileSync('git', ['-C', cwd, 'config', '--local', 'good7ob.projectId', '8']);
    uninstallTaskSync(opts(), realGitDeps);
    expect(gitProjectId(cwd)).toBe(8);
  });
  it('M5 原文格式特殊（单行 JSON、CRLF 的 AGENTS.md）：卸载后语义没变就写回原文，逐字节还原', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const settings = '{"model":"sonnet","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}';
    fs.writeFileSync(path.join(home, '.claude/settings.json'), settings);
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const agents = '# mine\r\n\r\nrules\r\n\n\n';
    fs.writeFileSync(path.join(home, '.codex/AGENTS.md'), agents);
    installTaskSync(opts(), deps);
    uninstallTaskSync(opts(), deps);
    expect(read(home, '.claude/settings.json')).toBe(settings);
    expect(read(home, '.codex/AGENTS.md')).toBe(agents);
  });
  it('M5 安装后用户改了别的设置：不写回原文，只删我们的', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude/settings.json'), '{"model":"sonnet"}');
    installTaskSync(opts(), deps);
    const f = path.join(home, '.claude/settings.json');
    fs.writeFileSync(f, read(f).replace('"sonnet"', '"opus"'));
    uninstallTaskSync(opts(), deps);
    expect(JSON.parse(read(f))).toEqual({ model: 'opus' });
  });
  describe('N1 清单丢失 / 旧构建装过：卸载仍删得掉我们的会话 hook', () => {
    const manifestFile = () => path.join(root, 'data', 'task-sync', 'install-manifest.json');
    const SESSION = ['SessionStart', 'UserPromptSubmit', 'SessionEnd'];
    it('删除 manifest 后重装（无需改动、不写文件）再卸载：会话 hook 删掉，Stop 保留，逐字节还原安装前（install-hook 装过 Stop）', () => {
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      const original = JSON.stringify({ model: 'sonnet', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook', timeout: 30 }] }] } }, null, 2) + '\n';
      fs.writeFileSync(path.join(home, '.claude/settings.json'), original);
      installTaskSync(opts(), deps);
      fs.rmSync(manifestFile());
      expect(installTaskSync(opts(), deps).find((x) => x.part === 'claude')?.action).toBe('unchanged');
      expect(deps.manifest.read().keptEvents ?? {}).toEqual({}); // nothing written → nothing recorded
      uninstallTaskSync(opts(), deps);
      expect(read(home, '.claude/settings.json')).toBe(original);
    });
    it('干净机器装过、manifest 丢了：卸载删掉全部会话 hook，最多留下 Stop', () => {
      installTaskSync(opts(), deps);
      fs.rmSync(manifestFile());
      installTaskSync(opts(), deps);
      uninstallTaskSync(opts(), deps);
      const f = path.join(home, '.claude/settings.json');
      const hooks = fs.existsSync(f) ? JSON.parse(read(f)).hooks ?? {} : {};
      for (const e of SESSION) expect(hooks[e]).toBeUndefined();
      expect(Object.keys(hooks).every((e) => e === 'Stop')).toBe(true);
    });
    it('旧构建装过全部 4 个事件（没有 manifest）再用新版装：记录的保留事件最多是 Stop，卸载删掉会话 hook', () => {
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      const old = { hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'Stop'].map((e) => [e, [{ hooks: [{ type: 'command', command: e === 'Stop' ? 'good7ob agent report-usage --hook' : `good7ob agent hook ${e === 'SessionStart' ? 'session-start' : e === 'SessionEnd' ? 'session-end' : 'prompt'}`, timeout: 3 }] }]])) };
      fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify(old, null, 2) + '\n');
      expect(installTaskSync(opts(), deps).find((x) => x.part === 'claude')?.action).toBe('updated');
      const kept = Object.values(deps.manifest.read().keptEvents ?? {}).flat();
      expect(kept.every((e) => e === 'Stop')).toBe(true);
      uninstallTaskSync(opts(), deps);
      const hooks = JSON.parse(read(home, '.claude/settings.json')).hooks ?? {};
      for (const e of SESSION) expect(hooks[e]).toBeUndefined();
    });
  });
  it('N5 卸载时文件写不进去（只读）：部件 failed，清单里的原文与保留事件都还在；改回可写后再卸载仍逐字节还原', () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const settings = '{"model":"sonnet","hooks":{"Stop":[{"hooks":[{"type":"command","command":"good7ob agent report-usage --hook","timeout":30}]}]}}';
    const agents = '# mine\r\n';
    const sf = path.join(home, '.claude/settings.json');
    const af = path.join(home, '.codex/AGENTS.md');
    fs.writeFileSync(sf, settings);
    fs.writeFileSync(af, agents);
    installTaskSync(opts(), deps);
    fs.chmodSync(sf, 0o444);
    fs.chmodSync(af, 0o444);
    try {
      const u = uninstallTaskSync(opts(), deps);
      expect(u.find((x) => x.part === 'claude')?.action).toBe('failed');
      expect(u.find((x) => x.part === 'codex')?.action).toBe('failed');
      const m = deps.manifest.read();
      expect(m.original?.[sf]).toBe(settings);
      expect(m.keptEvents?.[sf]).toEqual(['Stop']);
      expect(m.original?.[af]).toBe(agents);
      expect(af in m.agentsSep).toBe(true);
    } finally {
      fs.chmodSync(sf, 0o644);
      fs.chmodSync(af, 0o644);
    }
    uninstallTaskSync(opts(), deps);
    expect(read(sf)).toBe(settings);
    expect(read(af)).toBe(agents);
  });
  it('--dry-run 什么都不写', () => {
    const r = installTaskSync(opts({ dryRun: true }), deps);
    expect(r.slice(0, 3).map((x) => x.action)).toEqual(['installed', 'installed', 'installed']);
    expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'data'))).toBe(false);
  });
});

describe('taskSyncStatus', () => {
  it('status：装前「未装」，装后「已安装」，skill 版本低于包内为「版本落后」', () => {
    expect(taskSyncStatus(opts(), deps).slice(0, 3).map((x) => x.action)).toEqual(['absent', 'absent', 'absent']);
    installTaskSync(opts(), deps);
    expect(taskSyncStatus(opts(), deps).slice(0, 3).map((x) => x.action)).toEqual(['installed', 'installed', 'installed']);
    const f = path.join(home, '.claude/skills/good7ob-task-sync/SKILL.md');
    fs.writeFileSync(f, read(f).replace('version: 1', 'version: 0'));
    expect(taskSyncStatus(opts(), deps).find((x) => x.part === 'skill')).toMatchObject({ action: 'outdated', version: 0 });
  });
  it('project 级装的是 user 级命令（没有 --scope project）：版本落后', () => {
    linkedRepo();
    installTaskSync(opts({ scope: 'project' }), realGitDeps);
    const f = path.join(cwd, '.claude/settings.json');
    fs.writeFileSync(f, read(f).replace(/ --scope project/g, ''));
    expect(taskSyncStatus(opts({ scope: 'project' }), deps)[0].action).toBe('outdated');
  });
});
