import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from '../../../utils/__tests__/cliHarness';
import { readListenStatus, updateListenStatus } from '../../agent/listenStatus';
import { writePause } from '../../agent/pause';
import { KEY_INVALID_MESSAGE } from '../../agent/runner';
import { ServiceCommandDeps, registerServiceCommands } from '../index';
import {
  RunResult,
  Sys,
  buildSpec,
  controlHints,
  describeStatus,
  install,
  installPlan,
  keychainStep,
  notReady,
  parseLaunchctlPrint,
  parseSchtasks,
  parseSystemctlShow,
  status,
  uninstall,
} from '../service';
import {
  ServiceOs,
  launchdPlist,
  launchdPlistFile,
  launchdWrapper,
  launchdWrapperFile,
  serviceNames,
  servicePath,
  systemdUnit,
  systemdUnitFile,
  windowsScript,
} from '../spec';

// the shared ConfigService (via the harness) must never read the real ~/.good7ob*
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Records every call; answers from `answers` (first matching prefix of "cmd args…"), else exit 0. */
function fakeSys(osName: ServiceOs, answers: Record<string, RunResult> = {}): Sys & { calls: string[] } {
  const calls: string[] = [];
  return {
    os: osName,
    uid: 501,
    calls,
    run(cmd, args) {
      const line = [cmd, ...args].join(' ');
      calls.push(line);
      const key = Object.keys(answers).find((k) => line.startsWith(k));
      return key ? answers[key] : { code: 0, stdout: '', stderr: '' };
    },
  };
}

const spec = (osName: ServiceOs, profile: string | undefined = 'org115-emp41') =>
  buildSpec({
    profile,
    os: osName,
    home,
    nodePath: '/opt/node/bin/node',
    cliEntry: '/opt/good7ob/dist/index.js',
    pathEnv: '/usr/bin',
    toolPaths: ['/Users/u/.local/bin/claude', '/usr/bin/git'],
    lang: 'ja_JP.UTF-8',
  });

const writeProfile = (profile: string, cfg: Record<string, unknown>) => {
  const dir = path.join(home, '.good7ob-profiles', profile);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  return dir;
};

describe('service PATH and environment', () => {
  it('puts node, the tool dirs and ~/.local/bin before the system dirs, without duplicates', () => {
    const p = servicePath({ os: 'darwin', nodePath: '/n/bin/node', toolPaths: ['/a/claude', '/usr/bin/git', '/a/gh'], home: '/Users/u' });
    expect(p.split(':')).toEqual(['/n/bin', '/a', '/usr/bin', '/Users/u/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/bin', '/usr/sbin', '/sbin']);
  });

  it('keeps the current PATH on Windows after node and the tools', () => {
    const p = servicePath({ os: 'win32', nodePath: 'C:\\node\\node.exe', toolPaths: [], home: 'C:\\Users\\u', currentPath: 'C:\\Windows;c:\\node' });
    expect(p).toBe('C:\\node;C:\\Users\\u\\.local\\bin;C:\\Windows');
  });

  it('runs with the real HOME, the profile and a fixed PATH — no secrets', () => {
    const s = spec('darwin');
    expect(s.env).toEqual({
      HOME: home,
      PATH: `/opt/node/bin:/Users/u/.local/bin:/usr/bin:${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/bin:/usr/sbin:/sbin`,
      GOOD7OB_PROFILE: 'org115-emp41',
      LANG: 'ja_JP.UTF-8',
    });
    expect(s.dataDir).toBe(path.join(home, '.good7ob-profiles', 'org115-emp41'));
  });
});

describe('launchd (macOS)', () => {
  it('plist: wrapper as program, KeepAlive only after a failed exit, log in the profile', () => {
    const s = spec('darwin');
    const plist = launchdPlist(s);
    expect(launchdPlistFile(s)).toBe(path.join(home, 'Library/LaunchAgents/com.good7ob.runner.org115-emp41.plist'));
    expect(plist).toContain('<string>com.good7ob.runner.org115-emp41</string>');
    expect(plist).toContain(`<string>${launchdWrapperFile(s)}</string>`);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toContain(`<string>${path.join(s.dataDir, 'service.log')}</string>`);
    expect(plist).toContain('<key>GOOD7OB_PROFILE</key>');
  });

  it('plist escapes XML in paths', () => {
    const s = { ...spec('darwin'), env: { HOME: '/a&b<c>' } };
    expect(launchdPlist(s)).toContain('<string>/a&amp;b&lt;c&gt;</string>');
  });

  it('wrapper turns exit 6 into 0 (no restart) and forwards SIGTERM to listen', () => {
    const w = launchdWrapper(spec('darwin'));
    expect(w).toContain(`'/opt/node/bin/node' '/opt/good7ob/dist/index.js' '--profile' 'org115-emp41' 'agent' 'listen' &`);
    expect(w).toContain(`trap 'kill -TERM "$pid" 2>/dev/null' TERM INT HUP`);
    expect(w).toMatch(/if \[ "\$code" -eq 6 \]; then[\s\S]*exit 0\nfi\nexit "\$code"/);
  });

  it('install writes the wrapper (700) and plist, reloads the job; uninstall boots it out and removes both', () => {
    const s = spec('darwin');
    updateListenStatus(s.dataDir, { keyInvalidAt: '2026-11-01T00:00:00Z', lastBeatAt: '2026-11-01T00:00:00Z' });
    const sys = fakeSys('darwin');
    install(s, sys);
    expect(fs.statSync(launchdWrapperFile(s)).mode & 0o777).toBe(0o700);
    expect(fs.readFileSync(launchdPlistFile(s), 'utf-8')).toBe(launchdPlist(s));
    expect(sys.calls).toEqual([
      'launchctl bootout gui/501/com.good7ob.runner.org115-emp41',
      'launchctl enable gui/501/com.good7ob.runner.org115-emp41',
      `launchctl bootstrap gui/501 ${launchdPlistFile(s)}`,
    ]);
    // a reinstall clears the old "key rejected" mark
    expect(readListenStatus(s.dataDir)).toEqual({ lastBeatAt: '2026-11-01T00:00:00Z' });

    const sys2 = fakeSys('darwin');
    const r = uninstall(s, sys2);
    expect(sys2.calls).toEqual(['launchctl bootout gui/501/com.good7ob.runner.org115-emp41']);
    expect(r.removed).toEqual([launchdPlistFile(s), launchdWrapperFile(s)]);
    expect(fs.existsSync(launchdPlistFile(s))).toBe(false);
  });

  it('a failing bootstrap fails the install; bootout of a job that is not loaded does not', () => {
    const sys = fakeSys('darwin', {
      'launchctl bootout': { code: 113, stdout: '', stderr: 'Could not find service' },
      'launchctl bootstrap': { code: 5, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error' },
    });
    expect(() => install(spec('darwin'), sys)).toThrow(/launchctl bootstrap .* 失败（退出码 5）: Bootstrap failed/);
  });

  it('dry run writes and runs nothing', () => {
    const s = spec('darwin');
    const sys = fakeSys('darwin');
    const r = install(s, sys, { dryRun: true });
    expect(r.plan.files.map((f) => f.path)).toEqual([launchdWrapperFile(s), launchdPlistFile(s)]);
    expect(sys.calls).toEqual([]);
    expect(fs.existsSync(launchdPlistFile(s))).toBe(false);
  });
});

describe('systemd (Linux)', () => {
  it('unit: restart on failure except exit 6, environment, listen command', () => {
    const s = spec('linux');
    const unit = systemdUnit(s);
    expect(systemdUnitFile(s)).toBe(path.join(home, '.config/systemd/user/good7ob-runner-org115-emp41.service'));
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('RestartPreventExitStatus=6');
    expect(unit).toContain('KillMode=process');
    expect(unit).toContain(`Environment="HOME=${home}"`);
    expect(unit).toContain('Environment="GOOD7OB_PROFILE=org115-emp41"');
    expect(unit).toContain('ExecStart="/opt/node/bin/node" "/opt/good7ob/dist/index.js" "--profile" "org115-emp41" "agent" "listen"');
    expect(unit).toContain(`StandardOutput=append:${path.join(s.dataDir, 'service.log')}`);
    expect(unit).toContain('WantedBy=default.target');
  });

  it('escapes % and quotes in systemd words', () => {
    const s = { ...spec('linux'), env: { X: 'a%b"c' } };
    expect(systemdUnit(s)).toContain('Environment="X=a%%b\\"c"');
  });

  it('install reloads, enables and restarts the unit; uninstall disables, removes, reloads', () => {
    const s = spec('linux');
    const sys = fakeSys('linux');
    install(s, sys);
    expect(fs.existsSync(systemdUnitFile(s))).toBe(true);
    expect(sys.calls).toEqual([
      'systemctl --user daemon-reload',
      'systemctl --user enable good7ob-runner-org115-emp41.service',
      'systemctl --user restart good7ob-runner-org115-emp41.service',
    ]);
    const sys2 = fakeSys('linux');
    uninstall(s, sys2);
    expect(sys2.calls).toEqual(['systemctl --user disable --now good7ob-runner-org115-emp41.service', 'systemctl --user daemon-reload']);
    expect(fs.existsSync(systemdUnitFile(s))).toBe(false);
  });
});

describe('Windows scheduled task (trial)', () => {
  it('script loops on failure, stops on 0 and 6; task runs at logon', () => {
    const s = spec('win32');
    const script = windowsScript(s);
    expect(script).toContain('set "GOOD7OB_PROFILE=org115-emp41"');
    expect(script).toContain('if "%code%"=="6" goto keyinvalid');
    expect(script).toContain('if "%code%"=="0" goto end');
    expect(script).toContain('timeout /t 30 /nobreak >nul');
    expect(script.split('\r\n').length).toBeGreaterThan(5);
    const plan = installPlan(s, 0);
    expect(plan.commands[0].args).toEqual(expect.arrayContaining(['/Create', '/TN', 'good7ob-runner-org115-emp41', '/SC', 'ONLOGON', '/F']));
    expect(plan.commands[1].args).toEqual(['/Run', '/TN', 'good7ob-runner-org115-emp41']);
  });
});

describe('status', () => {
  it('parses launchctl print / systemctl show / schtasks', () => {
    expect(parseLaunchctlPrint('gui/501/x = {\n\tstate = running\n\tpid = 4242\n\tlast exit code = 0\n')).toEqual({ running: true, pid: 4242, lastExitCode: 0 });
    expect(parseLaunchctlPrint('\tstate = not running\n\tlast exit code = 1\n')).toEqual({ running: false, lastExitCode: 1 });
    expect(parseSystemctlShow('ActiveState=active\nMainPID=99\nExecMainStatus=0\n')).toEqual({ running: true, pid: 99, lastExitCode: 0 });
    expect(parseSystemctlShow('ActiveState=failed\nMainPID=0\nExecMainStatus=6\n')).toEqual({ running: false, lastExitCode: 6 });
    expect(parseSchtasks('TaskName: \\good7ob-runner-x\nStatus: Running\nLast Result: 0\n')).toEqual({ running: true, lastExitCode: 0 });
  });

  it('shows running state, last heartbeat and the log tail', () => {
    const s = spec('darwin');
    install(s, fakeSys('darwin'));
    fs.writeFileSync(path.join(s.dataDir, 'service.log'), Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n'));
    updateListenStatus(s.dataDir, { lastBeatAt: '2026-11-22T00:00:00.000Z', runnerId: 7 });
    const sys = fakeSys('darwin', { 'launchctl print': { code: 0, stdout: 'state = running\npid = 12\n', stderr: '' } });
    const st = status(s, sys, { lines: 3 });
    expect(st).toMatchObject({ installed: true, running: true, pid: 12, keyInvalid: false, logTail: ['line 13', 'line 14', 'line 15'] });
    const text = describeStatus(st, controlHints(s, 501), Date.parse('2026-11-22T00:00:30.000Z'));
    expect(text).toContain('状态: 运行中（pid 12）');
    expect(text).toContain('最近心跳: 2026-11-22T00:00:00.000Z（30 秒前）  Runner #7');
    expect(text).toContain('停用: launchctl bootout gui/501/com.good7ob.runner.org115-emp41');
    expect(text).toContain('卸载: good7ob service uninstall --profile org115-emp41');
  });

  it('says the key is invalid from listen-status or a systemd exit 6', () => {
    const s = spec('linux');
    install(s, fakeSys('linux'));
    updateListenStatus(s.dataDir, { keyInvalidAt: '2026-11-22T01:00:00Z' });
    const st = status(s, fakeSys('linux', { 'systemctl --user show': { code: 0, stdout: 'ActiveState=failed\nMainPID=0\nExecMainStatus=6\n', stderr: '' } }));
    expect(st).toMatchObject({ installed: true, running: false, lastExitCode: 6, keyInvalid: true });
    expect(describeStatus(st, controlHints(s, 0))).toContain('这台设备的 Key 已失效，请重新接入（2026-11-22T01:00:00Z）');

    updateListenStatus(s.dataDir, { keyInvalidAt: undefined });
    const st2 = status(s, fakeSys('linux', { 'systemctl --user show': { code: 0, stdout: 'ActiveState=inactive\nExecMainStatus=6\n', stderr: '' } }));
    expect(st2.keyInvalid).toBe(true);
  });

  it('DF-36: a paused listen shows as paused (the desktop reads it from status --json)', () => {
    const s = spec('darwin');
    install(s, fakeSys('darwin'));
    expect(status(s, fakeSys('darwin')).paused).toBeNull();
    writePause(s.dataDir, { pausedAt: '2026-12-24T01:00:00.000Z', reason: 'memory' });
    const st = status(s, fakeSys('darwin'));
    expect(st.paused).toEqual({ pausedAt: '2026-12-24T01:00:00.000Z', reason: 'memory' });
    expect(describeStatus(st, controlHints(s, 501))).toContain('接单: 已暂停（2026-12-24T01:00:00.000Z，memory）');
  });

  it('not installed', () => {
    const st = status(spec('darwin'), fakeSys('darwin', { 'launchctl print': { code: 113, stdout: '', stderr: 'not found' } }));
    expect(st).toMatchObject({ installed: false, running: false });
    expect(describeStatus(st, controlHints(spec('darwin'), 501))).toContain('状态: 未安装');
  });
});

describe('notReady', () => {
  it('needs a key and a forward', () => {
    expect(notReady(spec('darwin'))).toMatch(/还没有 Key/);
    writeProfile('org115-emp41', { apiKey: 'k' });
    expect(notReady(spec('darwin'))).toMatch(/还没有配置转发命令/);
    writeProfile('org115-emp41', { apiKey: 'k', agent: { forward: { command: 'x {taskId}' } } });
    expect(notReady(spec('darwin'))).toBeUndefined();
  });
});

describe('good7ob service (commands)', () => {
  /** `beat`: what the started service writes to listen-status.json while install waits (none: it stays silent). */
  const deps = (sys: Sys, beat?: (dir: string, at: string) => void): ServiceCommandDeps & { slept: number[] } => {
    let clock = Date.parse('2026-12-24T00:00:00Z');
    const slept: number[] = [];
    return {
      slept,
      sys: () => sys,
      spec: (profile, s) =>
        buildSpec({ profile, os: s.os, home, nodePath: '/n/node', cliEntry: '/c/index.js', pathEnv: '', toolPaths: [] }),
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
        beat?.(path.join(home, '.good7ob-profiles', 'p1'), new Date(clock).toISOString());
      },
    };
  };
  const ready = () => writeProfile('p1', { apiKey: 'k', agent: { forward: { command: 'x {taskId}' } } });

  it('install --dry-run prints the files and commands, touches nothing, warns about the missing key', async () => {
    const sys = fakeSys('darwin');
    const r = await runCli((p) => registerServiceCommands(p, deps(sys)), ['service', 'install', '--profile', 'p1', '--dry-run']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stderr).toContain('还没有 Key');
    expect(r.stdout).toContain('--dry-run');
    expect(r.stdout).toContain('<key>KeepAlive</key>');
    expect(r.stdout).toContain(`launchctl bootstrap gui/501 ${path.join(home, 'Library/LaunchAgents/com.good7ob.runner.p1.plist')}`);
    expect(sys.calls).toEqual([]);
  });

  it('install --dry-run does not wait for a heartbeat', async () => {
    ready();
    const d = deps(fakeSys('linux'));
    const r = await runCli((p) => registerServiceCommands(p, d), ['service', 'install', '--profile', 'p1', '--dry-run']);
    expect(r.exitCode).toBeUndefined();
    expect(d.slept).toEqual([]);
  });

  it('install refuses a profile without a key', async () => {
    const sys = fakeSys('linux');
    const r = await runCli((p) => registerServiceCommands(p, deps(sys)), ['service', 'install', '--profile', 'p1']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('安装后台服务失败');
    expect(sys.calls).toEqual([]);
  });

  it('install of a ready profile waits for the first heartbeat, then prints 已上线 and the status / stop / uninstall commands', async () => {
    const dir = ready();
    updateListenStatus(dir, { lastBeatAt: '2026-12-23T23:00:00Z' }); // a beat from before the install does not count
    const sys = fakeSys('linux');
    const d = deps(sys, (dir, at) => updateListenStatus(dir, { lastBeatAt: at }));
    const r = await runCli((p) => registerServiceCommands(p, d), ['service', 'install', '--profile', 'p1']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('✓ 已安装后台服务（systemd）');
    expect(r.stdout).toContain('等待第一次心跳（最多 60 秒）');
    expect(r.stdout).toContain('✓ 已上线：配置档 p1');
    expect(r.stdout.indexOf('已上线')).toBeGreaterThan(r.stdout.indexOf('等待第一次心跳'));
    expect(r.stdout).toContain('停用: systemctl --user stop good7ob-runner-p1.service');
    expect(r.stdout).toContain('卸载: good7ob service uninstall --profile p1');
    expect(r.stdout).toContain('loginctl enable-linger');
    expect(d.slept).toHaveLength(1);
    expect(sys.calls).toContain('systemctl --user restart good7ob-runner-p1.service');
  });

  it('install: no heartbeat within 60 s exits 1 with the same hint as setup', async () => {
    ready();
    const d = deps(fakeSys('linux'));
    const r = await runCli((p) => registerServiceCommands(p, d), ['service', 'install', '--profile', 'p1']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('✗ 60 秒内没有收到心跳');
    expect(r.stderr).toContain('查看: good7ob service status --profile p1');
    expect(d.slept.reduce((a, b) => a + b, 0)).toBe(60_000);
    expect(r.stdout).not.toContain('已上线');
  });

  it('install: listen exits 7 (keychain unreadable) or its key is rejected: exit 1 with the same hint as setup', async () => {
    ready();
    const unreadable = deps(fakeSys('darwin'), (dir, at) => updateListenStatus(dir, { credentialErrorAt: at, credentialError: '读取钥匙串条目超时' }));
    const r = await runCli((p) => registerServiceCommands(p, unreadable), ['service', 'install', '--profile', 'p1']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('✗ Runner 读不到钥匙串里的 Key：运行 good7ob --profile p1 credentials repair，再运行 good7ob service install --profile p1');
    expect(r.stderr).toContain('查看: good7ob service status --profile p1');
    expect(unreadable.slept).toHaveLength(1); // ends at once, not after 60 s

    const rejected = deps(fakeSys('darwin'), (dir, at) => updateListenStatus(dir, { keyInvalidAt: at }));
    const r2 = await runCli((p) => registerServiceCommands(p, rejected), ['service', 'install', '--profile', 'p1']);
    expect(r2.exitCode).toBe(1);
    expect(r2.stderr).toContain(`✗ ${KEY_INVALID_MESSAGE}：请在网页上重新生成令牌后运行 good7ob setup <新令牌>`);
  });

  it('status --json', async () => {
    const sys = fakeSys('darwin', { 'launchctl print': { code: 113, stdout: '', stderr: '' } });
    const r = await runCli((p) => registerServiceCommands(p, deps(sys)), ['service', 'status', '--profile', 'p1', '--json']);
    expect(JSON.parse(r.stdout)).toMatchObject({ name: serviceNames('p1').label, installed: false, manager: 'launchd' });
  });
});

describe('credentials in the keychain (arc-0015 §5.2)', () => {
  it('exit 7 (unreadable) stops the restarts on every system, like exit 6', () => {
    const w = launchdWrapper(spec('darwin'));
    expect(w).toMatch(/if \[ "\$code" -eq 7 \]; then\n.*credentials repair.*\n  exit 0\nfi/);
    expect(systemdUnit(spec('linux'))).toContain('RestartPreventExitStatus=6 7');
    const cmd = windowsScript(spec('win32'));
    expect(cmd).toContain('if "%code%"=="7" goto unreadable');
    expect(cmd.indexOf(':unreadable')).toBeGreaterThan(cmd.indexOf('goto end'));
  });

  it('status says how to repair, from listen-status or a last exit 7', () => {
    const s = spec('linux');
    install(s, fakeSys('linux'));
    updateListenStatus(s.dataDir, { credentialErrorAt: '2026-12-24T01:00:00Z', credentialError: '读取钥匙串条目超时' });
    const st = status(s, fakeSys('linux', { 'systemctl --user show': { code: 0, stdout: 'ActiveState=failed\nExecMainStatus=7\n', stderr: '' } }));
    expect(st).toMatchObject({ credentialUnreadable: true, keyInvalid: false });
    const text = describeStatus(st, controlHints(s, 0));
    expect(text).toContain('Runner 读不到钥匙串里的 Key（读取钥匙串条目超时）');
    expect(text).toContain('good7ob --profile org115-emp41 credentials repair');
    // a reinstall starts clean
    install(s, fakeSys('linux'));
    expect(readListenStatus(s.dataDir).credentialErrorAt).toBeUndefined();
  });

  it('a key recorded in the keychain counts as ready', () => {
    writeProfile('org115-emp41', { credentials: { store: 'keychain', names: ['api-key'] }, agent: { forward: { command: 'true' } } });
    expect(notReady(spec('darwin'))).toBeUndefined();
  });

  describe('install no longer offers the keychain (0.6.0); a profile already in it must be readable by the service', () => {
    const kc = () => {
      const entries = new Map<string, string>();
      return { entries, factory: async () => ({ get: async (a: string) => entries.get(a) ?? null, set: async (a: string, v: string) => void entries.set(a, v), delete: async (a: string) => entries.delete(a) }) };
    };
    const plaintext = () => writeProfile('org115-emp41', { apiKey: 'g7k_TEST_KEY_0000', agent: { forward: { command: 'true' } } });
    const env = { GOOD7OB_CREDENTIAL_STORE: '', CI: '' };
    const reads = (readable: boolean): Record<string, RunResult> => ({
      '/opt/node/bin/node /opt/good7ob/dist/index.js --profile org115-emp41 agent status --json': {
        code: 0,
        stdout: JSON.stringify(readable ? { credentialReadable: true } : { credentialReadable: false, credentialError: '读取钥匙串条目超时' }),
        stderr: '',
      },
    });

    it('a profile in plaintext, a keychain that works, even with yes: nothing moved, nothing asked, no keychain check', async () => {
      const dir = plaintext();
      const k = kc();
      const asked: string[] = [];
      const sys = fakeSys('darwin', reads(true));
      const opts = { yes: true, ask: async (q: string) => (asked.push(q), 'y'), keychain: k.factory, env, log: () => undefined };
      await keychainStep(spec('darwin'), sys, opts as Parameters<typeof keychainStep>[2]);
      const disk = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));
      expect(disk.apiKey).toBe('g7k_TEST_KEY_0000');
      expect(disk.credentials).toBeUndefined();
      expect(k.entries.size).toBe(0);
      expect(asked).toEqual([]);
      expect(sys.calls).toEqual([]);
    });

    it('a profile already in the keychain: the service environment reads it, or the install stops with repair', async () => {
      writeProfile('org115-emp41', { credentials: { store: 'keychain', names: ['api-key'] }, agent: { forward: { command: 'true' } } });
      const logs: string[] = [];
      const sys = fakeSys('darwin', reads(true));
      await keychainStep(spec('darwin'), sys, { keychain: kc().factory, env, log: (m) => logs.push(m) });
      expect(sys.calls.some((c) => c.endsWith('agent status --json'))).toBe(true);
      expect(logs.join('\n')).toContain('后台服务环境下能读到钥匙串里的 Key');
      await expect(keychainStep(spec('darwin'), fakeSys('darwin', reads(false)), { keychain: kc().factory, env })).rejects.toThrow('credentials repair');
    });
  });

  it('service install --yes is still accepted, and asks nothing about the keychain', async () => {
    const dir = writeProfile('p1', { apiKey: 'g7k_TEST_KEY_0000', agent: { forward: { command: 'x {taskId}' } } });
    process.env.GOOD7OB_CREDENTIAL_STORE = ''; // the default store, not the tests' forced file (setup.ts)
    let clock = Date.parse('2026-12-24T00:00:00Z');
    const asked: string[] = [];
    const k = { entries: new Map<string, string>() };
    const d: ServiceCommandDeps & { ask: (q: string) => Promise<string> } = {
      sys: () => fakeSys('linux'),
      spec: (profile, s) => buildSpec({ profile, os: s.os, home, nodePath: '/n/node', cliEntry: '/c/index.js', pathEnv: '', toolPaths: [] }),
      ask: async (q) => (asked.push(q), 'y'),
      keychain: async () => ({ get: async (a) => k.entries.get(a) ?? null, set: async (a, v) => void k.entries.set(a, v), delete: async (a) => k.entries.delete(a) }),
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        updateListenStatus(dir, { lastBeatAt: new Date(clock).toISOString() });
      },
    };
    try {
      const r = await runCli((p) => registerServiceCommands(p, d), ['service', 'install', '--profile', 'p1', '--yes']);
      expect(r.exitCode).toBeUndefined();
      expect(r.stdout).toContain('✓ 已上线：配置档 p1');
      expect(`${r.stdout}${r.stderr}`).not.toContain('钥匙串');
    } finally {
      process.env.GOOD7OB_CREDENTIAL_STORE = 'file';
    }
    expect(asked).toEqual([]);
    expect(k.entries.size).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8')).apiKey).toBe('g7k_TEST_KEY_0000');
  });
});

