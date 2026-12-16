import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PRE_PUSH_MARKER, manualSnippet, prePushScript } from '../gitHook';
import { HooksDeps, HooksOptions, PartResult, installTaskSync, realHooksDeps, taskSyncStatus, uninstallTaskSync } from '../install';
import { ManifestStore } from '../manifest';

const SCRIPT = `#!/bin/sh
# good7ob:task-sync pre-push v1
input=$(cat; printf x)
input=\${input%x}
dir=$(dirname "$0")
prev="$dir/pre-push.good7ob-prev"
if [ -x "$prev" ] && ! cmp -s "$prev" "$dir/pre-push"; then
  printf '%s' "$input" 2>/dev/null | "$prev" "$@" || exit $?
fi
command -v good7ob >/dev/null 2>&1 && printf '%s' "$input" 2>/dev/null | good7ob agent hook git-pre-push "$@" || true
exit 0
`;
const LINE = 'refs/heads/main abc refs/heads/main 000\n';
const NO_MAIN = '#!/bin/sh\nwhile read l r rr rs; do case "$rr" in refs/heads/main) exit 7;; esac; done\nexit 0\n';

let root: string;
let home: string;
let repo: string;
let bin: string;
let deps: HooksDeps;
let manifestFile: string;
const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };

const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const opts = (o: Partial<HooksOptions> = {}): HooksOptions => ({
  scope: 'user', claude: false, codex: false, skill: false, git: true, gitTemplate: false, cli: 'good7ob', dryRun: false, cwd: repo, home, ...o,
});
const part = (rows: PartResult[], name = 'git') => rows.find((r) => r.part === name)!;
const install = (o: Partial<HooksOptions> = {}) => part(installTaskSync(opts(o), deps));
const uninstall = (o: Partial<HooksOptions> = {}) => part(uninstallTaskSync(opts(o), deps));
const status = (o: Partial<HooksOptions> = {}) => part(taskSyncStatus(opts(o), deps));
const hook = (name = 'pre-push') => path.join(repo, '.git/hooks', name);
const text = (f: string) => fs.readFileSync(f, 'utf-8');
const writeHook = (f: string, t: string, mode = 0o755) => {
  fs.writeFileSync(f, t);
  fs.chmodSync(f, mode);
};
/** Runs the installed hook the way git does; `good7ob` is a stub that records its arguments and stdin. */
const push = (input: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync('.git/hooks/pre-push', ['origin', 'u r l'], { cwd: repo, input, encoding: 'utf-8', env: { PATH: `${bin}:/usr/bin:/bin`, ...env } });
const stubSaw = () => (fs.existsSync(path.join(root, 'saw')) ? text(path.join(root, 'saw')) : undefined);
/** Every file under the repository's .git/hooks and its config, with content and mode. */
const snapshot = () => {
  const out: Record<string, string> = { config: text(path.join(repo, '.git/config')) };
  const dir = path.join(repo, '.git/hooks');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) out[f] = `${(fs.lstatSync(path.join(dir, f)).mode & 0o777).toString(8)} ${text(path.join(dir, f))}`;
  return out;
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-hook-')));
  home = path.join(root, 'home');
  repo = path.join(root, 'repo');
  bin = path.join(root, 'bin');
  [home, repo, bin].forEach((d) => fs.mkdirSync(d));
  process.env.GIT_CONFIG_GLOBAL = path.join(home, '.gitconfig'); // never the real ~/.gitconfig
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeHook(path.join(bin, 'good7ob'), `#!/bin/sh\n{ printf '%s|' "$@"; cat; } > '${root}/saw'\nexit 3\n`);
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'good7ob.projectId', '1');
  manifestFile = path.join(root, 'data', 'install-manifest.json');
  deps = { ...realHooksDeps(), manifest: new ManifestStore(manifestFile), configuredProjectId: () => undefined };
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('prePushScript', () => {
  it('固定文本，LF、无 \\r（Windows Git sh），--cli 换命令名，不含 Key', () => {
    expect(prePushScript('good7ob')).toBe(SCRIPT);
    expect(prePushScript('good7ob')).not.toContain('\r');
    expect(prePushScript('good7ob-dev')).toContain('command -v good7ob-dev >/dev/null');
    expect(prePushScript('good7ob-dev')).toContain('| good7ob-dev agent hook git-pre-push "$@"');
  });
});

describe('git 部件：安装', () => {
  it('TS-26 没有 pre-push：写入、755；再装一次「无需改动」', () => {
    expect(install()).toMatchObject({ action: 'installed', path: hook(), version: 1 });
    expect(text(hook())).toContain(PRE_PUSH_MARKER);
    expect(fs.statSync(hook()).mode & 0o777).toBe(0o755);
    expect(install().action).toBe('unchanged');
    expect(status().action).toBe('installed');
  });
  it('未关联的仓库：skipped，不写；本次带 --project（写映射）就装', () => {
    git('config', '--unset', 'good7ob.projectId');
    expect(install()).toMatchObject({ action: 'skipped', note: '仓库未关联项目' });
    expect(fs.existsSync(hook())).toBe(false);
    expect(install({ projectId: 7, dryRun: true }).action).toBe('installed');
    expect(fs.existsSync(hook())).toBe(false);
    expect(install({ projectId: 7 }).action).toBe('installed');
  });
  it('全局配置里的 good7ob.projectId 不算关联', () => {
    git('config', '--unset', 'good7ob.projectId');
    git('config', '--global', 'good7ob.projectId', '9');
    expect(install().action).toBe('skipped');
  });
  it('--no-git：不出现这个部件，也不动文件', () => {
    expect(installTaskSync(opts({ git: false }), deps).map((r) => r.part)).toEqual(['project-map']);
    expect(fs.existsSync(hook())).toBe(false);
  });
  it('Runner 的工作目录（setup）：即使是已关联的仓库也不装', () => {
    expect(install({ runnerWorkDir: true, scope: 'project' })).toMatchObject({ action: 'skipped', note: 'Runner 工作目录不装 git hook' });
    expect(fs.existsSync(hook())).toBe(false);
  });
  it('不在 git 仓库：skipped', () => {
    expect(install({ cwd: home })).toMatchObject({ action: 'skipped', note: '不是 git 仓库' });
  });
  it('worktree 与子目录：写到主仓库的 hooks（--git-common-dir）', () => {
    git('commit', '--allow-empty', '-qm', 'i');
    git('worktree', 'add', '-q', path.join(root, 'wt'));
    expect(install({ cwd: path.join(root, 'wt') }).path).toBe(hook());
    uninstall();
    fs.mkdirSync(path.join(repo, 'sub'));
    expect(install({ cwd: path.join(repo, 'sub') }).path).toBe(hook());
    expect(fs.existsSync(hook())).toBe(true);
  });
  it('换 --cli：原地更新；默认 --cli 也能卸载', () => {
    install();
    expect(status({ cli: 'good7ob-dev' }).action).toBe('outdated');
    expect(install({ cli: 'good7ob-dev' }).action).toBe('updated');
    expect(text(hook())).toBe(prePushScript('good7ob-dev'));
    expect(uninstall().action).toBe('removed');
    expect(fs.existsSync(hook())).toBe(false);
  });
});

describe('安装后的 pre-push', () => {
  it('参数和 stdin 原样交给 good7ob；它失败也不挡推送', () => {
    install();
    const r = push(LINE);
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
    expect(stubSaw()).toBe(`agent|hook|git-pre-push|origin|u r l|${LINE}`);
  });
  it('没有 good7ob 命令：安静退出 0', () => {
    install();
    const r = push(LINE, { PATH: '/usr/bin:/bin' });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
  });
  it('TS-28 原来就有 pre-push：改名后先运行，退出码原样、拦住时不上报；放行时再上报', () => {
    writeHook(hook(), NO_MAIN);
    expect(install()).toMatchObject({ action: 'installed', note: expect.stringContaining('pre-push.good7ob-prev') });
    expect(text(hook('pre-push.good7ob-prev'))).toBe(NO_MAIN);
    expect(push(LINE).status).toBe(7);
    expect(stubSaw()).toBeUndefined();
    const other = 'refs/heads/x abc refs/heads/x 000\n';
    expect(push(other).status).toBe(0);
    expect(stubSaw()).toContain(other);
  });
  it.each([['空', ''], ['多行', LINE + LINE], ['没有末尾换行', 'a b c d'], ['末尾空行', 'a b c d\n\n']])('原 hook 收到的 stdin 与参数逐字节相同（%s）', (_n, input) => {
    writeHook(hook(), `#!/bin/sh\ncat > '${root}/prev-in'\nprintf '%s|' "$@" > '${root}/prev-args'\n`);
    install();
    expect(push(input).status).toBe(0);
    expect(text(path.join(root, 'prev-in'))).toBe(input);
    expect(text(path.join(root, 'prev-args'))).toBe('origin|u r l|');
  });
  it('原 hook 不读 stdin、没有 shebang、没有执行权限', () => {
    writeHook(hook(), 'exit 5\n');
    install();
    expect(push(LINE.repeat(20_000)).status).toBe(5);
    uninstall();
    fs.chmodSync(hook(), 0o644); // git ignores a hook that is not executable: so do we
    install();
    expect(push(LINE).status).toBe(0);
    uninstall();
    expect(fs.statSync(hook()).mode & 0o777).toBe(0o644);
  });
});

describe('git 部件：不冲掉别人的 hook', () => {
  it('已有备份、当前 pre-push 又被别的工具覆盖：不动两个文件，skipped；卸载也只说明', () => {
    writeHook(hook('pre-push.good7ob-prev'), 'old');
    writeHook(hook(), 'new foreign');
    const before = snapshot();
    expect(install()).toMatchObject({ action: 'skipped', note: expect.stringContaining('.good7ob-prev') });
    expect(uninstall()).toMatchObject({ action: 'skipped', note: expect.stringContaining('.good7ob-prev') });
    expect({ ...snapshot(), config: '' }).toEqual({ ...before, config: '' });
  });
  it('我们的脚本被人改过：不覆盖、不删除，说明原因', () => {
    install();
    writeHook(hook(), text(hook()).replace('exit 0\n', 'echo mine\nexit 0\n'));
    const before = snapshot();
    expect(install()).toMatchObject({ action: 'skipped', note: expect.stringContaining('改过') });
    expect(uninstall()).toMatchObject({ action: 'skipped', note: expect.stringContaining('改过') });
    expect(snapshot()).toEqual(before);
  });
  it.each([
    ['husky 4', '#!/bin/sh\n# husky\n. "$(dirname "$0")/husky.sh"\n'],
    ['basename $0', '#!/bin/sh\nhook=$(basename "$0")\nexec run-hooks "$hook" "$@"\n'],
    ['overcommit', '#!/usr/bin/env ruby\nhook_type = File.basename($0)\n'],
  ])('原 hook 靠自己的文件名分派（%s），改名会让它失效：不改，给出手动片段', (_n, body) => {
    writeHook(hook(), body);
    expect(install()).toMatchObject({ action: 'skipped', note: expect.stringContaining('文件名'), snippet: manualSnippet('good7ob') });
    expect(text(hook())).toBe(body);
    expect(fs.existsSync(hook('pre-push.good7ob-prev'))).toBe(false);
  });
  it('符号链接的 pre-push：改名后照常执行，卸载后仍是同一个链接', () => {
    fs.mkdirSync(path.join(repo, 'tools'));
    writeHook(path.join(repo, 'tools/check'), 'exit 4\n');
    fs.symlinkSync('../../tools/check', hook());
    install();
    expect(push(LINE).status).toBe(4);
    uninstall();
    expect(fs.readlinkSync(hook())).toBe('../../tools/check');
    expect(text(path.join(repo, 'tools/check'))).toBe('exit 4\n');
  });
  it('pre-commit 后来接管、把我们的脚本放到 pre-push.legacy：不重复装，不循环；卸载只去掉我们的', () => {
    writeHook(hook(), NO_MAIN);
    install();
    const pc = `#!/bin/sh\n# hook-impl --hook-type=pre-push (pre-commit)\n"$(dirname "$0")/pre-push.legacy" "$@"\n`;
    fs.renameSync(hook(), hook('pre-push.legacy'));
    writeHook(hook(), pc);
    expect(install()).toMatchObject({ action: 'unchanged', path: hook('pre-push.legacy') });
    expect(push(LINE).status).toBe(7);
    expect(uninstall().action).toBe('removed');
    expect(text(hook())).toBe(pc);
    expect(text(hook('pre-push.legacy'))).toBe(NO_MAIN);
    expect(fs.existsSync(hook('pre-push.good7ob-prev'))).toBe(false);
  });
  it('pre-commit 先装、我们后装、pre-commit 再装一次：两个 hook 互相指着也只各跑一次', () => {
    const pc = `#!/bin/sh\n# pre-commit\necho run >> '${root}/pc'\n[ -x "$(dirname "$0")/pre-push.legacy" ] || exit 0\n"$(dirname "$0")/pre-push.legacy" "$@"\n`;
    writeHook(hook(), pc);
    install();
    fs.renameSync(hook(), hook('pre-push.legacy'));
    writeHook(hook(), pc);
    const r = spawnSync('.git/hooks/pre-push', ['origin', 'u'], { cwd: repo, input: LINE, timeout: 5000, env: { PATH: `${bin}:/usr/bin:/bin` } });
    expect(r.status).toBe(0);
    expect(text(path.join(root, 'pc'))).toBe('run\n');
    expect(stubSaw()).toContain(LINE);
    uninstall();
    expect(text(hook())).toBe(pc);
    expect(fs.readdirSync(path.dirname(hook())).filter((f) => /^pre-push\.(?!sample)/.test(f))).toEqual([]);
  });
  it('写脚本失败：原 hook 放回原位，部件 failed，不留临时文件', () => {
    writeHook(hook(), NO_MAIN);
    fs.mkdirSync(hook('pre-push.good7ob-tmp')); // the script cannot be written
    const before = fs.readdirSync(path.dirname(hook())).sort();
    expect(install().action).toBe('failed');
    expect(text(hook())).toBe(NO_MAIN);
    expect(fs.readdirSync(path.dirname(hook())).sort()).toEqual(before);
  });
});

describe('core.hooksPath（husky）', () => {
  beforeEach(() => {
    git('config', 'core.hooksPath', '.husky');
    fs.mkdirSync(path.join(repo, '.husky'));
  });
  it('TS-28 不改任何 hooks 目录，只给片段', () => {
    writeHook(path.join(repo, '.husky/pre-push'), 'npm test\n');
    const r = install();
    expect(r).toMatchObject({ action: 'skipped', snippet: manualSnippet('good7ob') });
    expect(r.note).toContain('good7ob agent hook git-pre-push');
    expect(r.note).toContain('.husky');
    expect(fs.existsSync(hook())).toBe(false);
    expect(text(path.join(repo, '.husky/pre-push'))).toBe('npm test\n');
    expect(status().action).toBe('skipped');
  });
  it('片段接在原 hook 后面：前面失败时照样拦住、不上报；成功时上报', () => {
    for (const [first, code] of [['false', 1], ['true', 0]] as const) {
      writeHook(path.join(repo, '.husky/pre-push'), `#!/bin/sh\n${first}\n${manualSnippet('good7ob')}`);
      const r = spawnSync('.husky/pre-push', ['origin', 'u'], { cwd: repo, input: LINE, env: { PATH: `${bin}:/usr/bin:/bin` } });
      expect(r.status).toBe(code);
      expect(stubSaw() !== undefined).toBe(code === 0);
    }
    expect(install()).toMatchObject({ action: 'unchanged', path: path.join(repo, '.husky/pre-push') });
    expect(status().action).toBe('installed');
  });
  it('husky 9（core.hooksPath = .husky/_）：认得加在 .husky/pre-push 里的片段', () => {
    git('config', 'core.hooksPath', '.husky/_');
    writeHook(path.join(repo, '.husky/pre-push'), manualSnippet('good7ob'), 0o644);
    expect(install().action).toBe('unchanged');
  });
  it('装好之后才设 core.hooksPath：卸载仍能去掉 .git/hooks 里的', () => {
    git('config', '--unset', 'core.hooksPath');
    install();
    git('config', 'core.hooksPath', '.husky');
    expect(uninstall().action).toBe('removed');
    expect(fs.existsSync(hook())).toBe(false);
  });
  it('core.hooksPath 就是默认目录：照常安装', () => {
    git('config', 'core.hooksPath', '.git/hooks');
    expect(install().action).toBe('installed');
  });
});

describe('git 部件：卸载逐字节还原', () => {
  it.each([['没有 hook', undefined], ['原来有 hook', NO_MAIN]])('TS-27 安装 → 重装 → 卸载（%s）', (_n, body) => {
    git('config', '--unset', 'good7ob.projectId');
    if (body) writeHook(hook(), body, 0o775);
    const before = snapshot();
    install({ projectId: 7 });
    install({ projectId: 7 });
    expect(uninstall().action).toBe('removed');
    expect(snapshot()).toEqual(before);
    expect(uninstall().action).toBe('absent');
  });
  it('原来没有 hooks 目录：卸载后也没有', () => {
    fs.rmSync(path.join(repo, '.git/hooks'), { recursive: true });
    install();
    uninstall();
    expect(fs.existsSync(path.join(repo, '.git/hooks'))).toBe(false);
  });
  it('安装记录丢失：照样还原', () => {
    writeHook(hook(), NO_MAIN);
    const before = snapshot();
    install();
    fs.rmSync(manifestFile);
    expect(uninstall().action).toBe('removed');
    expect(snapshot()).toEqual(before);
  });
  it('我们的 pre-push 已被删、备份还在：卸载把原 hook 放回去', () => {
    writeHook(hook(), NO_MAIN);
    install();
    fs.rmSync(hook());
    expect(uninstall().action).toBe('removed');
    expect(text(hook())).toBe(NO_MAIN);
  });
  it('--dry-run 什么都不动；映射已被改掉也能卸载', () => {
    install();
    const before = snapshot();
    expect(uninstall({ dryRun: true }).action).toBe('removed');
    expect(snapshot()).toEqual(before);
    git('config', '--unset', 'good7ob.projectId');
    expect(uninstall().action).toBe('removed');
  });
});

describe('--git-template', () => {
  const globalConfig = () => path.join(home, '.gitconfig');
  const tplHook = () => path.join(home, '.good7ob/git-template/hooks/pre-push');
  const tpl = (o: Partial<HooksOptions> = {}) => part(installTaskSync(opts({ git: false, gitTemplate: true, ...o }), deps), 'git-template');
  const untpl = (o: Partial<HooksOptions> = {}) => part(uninstallTaskSync(opts(o), deps), 'git-template');

  it('写模板并设 init.templateDir，新仓库带上 hook；幂等；不带参数的卸载也清理', () => {
    expect(tpl()).toMatchObject({ action: 'installed', path: tplHook() });
    expect(text(globalConfig())).toContain('templateDir');
    const fresh = path.join(root, 'fresh');
    execFileSync('git', ['init', '-q', fresh]);
    expect(text(path.join(fresh, '.git/hooks/pre-push'))).toBe(SCRIPT);
    expect(tpl().action).toBe('unchanged');
    expect(part(taskSyncStatus(opts(), deps), 'git-template').action).toBe('installed');
    expect(untpl().action).toBe('removed');
    expect(fs.existsSync(globalConfig())).toBe(false);
    expect(fs.existsSync(path.join(home, '.good7ob/git-template'))).toBe(false);
    expect(untpl().action).toBe('absent');
  });
  it.each([
    ['普通', '[user]\n\tname = t\n'],
    ['没有末尾换行', '[user]\n\tname = t'],
    ['已有 [init]', '[init]\n\tdefaultBranch = main\n[user]\n\tname = t\n'],
  ])('全局配置逐字节还原（%s），安装记录里没有它的内容', (_n, body) => {
    fs.writeFileSync(globalConfig(), body);
    tpl();
    expect(text(manifestFile)).not.toContain('name = t');
    untpl();
    expect(text(globalConfig())).toBe(body);
  });
  it('init.templateDir 已指向别处：不改，只提示', () => {
    fs.writeFileSync(globalConfig(), '[init]\n\ttemplateDir = ~/my-template\n');
    expect(tpl()).toMatchObject({ action: 'skipped', note: expect.stringContaining('my-template') });
    expect(text(globalConfig())).toBe('[init]\n\ttemplateDir = ~/my-template\n');
    expect(fs.existsSync(tplHook())).toBe(false);
    expect(untpl().action).toBe('absent');
  });
  it('卸载前 init.templateDir 被改到别处：只删我们的文件，配置保留', () => {
    tpl();
    git('config', '--global', 'init.templateDir', '/elsewhere');
    expect(untpl().action).toBe('removed');
    expect(git('config', '--global', '--get', 'init.templateDir')).toBe('/elsewhere');
  });
  it('安装记录丢失：文件、目录、配置都能去掉', () => {
    fs.writeFileSync(globalConfig(), '[user]\n\tname = t\n');
    tpl();
    fs.rmSync(manifestFile);
    untpl();
    expect(text(globalConfig())).toBe('[user]\n\tname = t\n');
    expect(fs.existsSync(path.join(home, '.good7ob/git-template'))).toBe(false);
  });
  it('--no-git 的卸载不碰模板', () => {
    tpl();
    expect(uninstallTaskSync(opts({ git: false }), deps).map((r) => r.part)).toEqual(['project-map']);
    expect(fs.existsSync(tplHook())).toBe(true);
  });
});
