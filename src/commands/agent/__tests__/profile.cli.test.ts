import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EXIT_CREDENTIAL_UNREADABLE, EXIT_KEY_INVALID, registerAgentCommands } from '../index';
import { bizError, httpError, ok, runCli } from '../../../utils/__tests__/cliHarness';
import configService from '../../../services/ConfigService';
import { ConfigService } from '../../../services/ConfigService';
import { dataDir } from '../../../services/flavor';
import { PROFILE_ENV, PROFILE_LOCK_ENV, writeEnvFile } from '../../../services/profile';
import { AgentStateStore } from '../state';
import { readListenStatus } from '../listenStatus';
import { runRound } from '../round';
import { KEY_INVALID_MESSAGE } from '../runner';
import { CLAUDE_MISSING, DEFAULT_PROMPT, INVALID_TOKEN, REDEEM_PATH, describeEnroll, enroll, forwardCommandFor } from '../enroll';
import { forwardCommand, validateCommandTemplate } from '../forward';
import { STORE_ENV } from '../../../services/credentials';
import { AsyncEntry, fakeFaults, resetFakeKeyring } from '../../../__tests__/fakeKeyring';
import { Readable } from 'stream';

// Same isolation as agent.cli.test.ts: os.homedir() is mocked so nothing touches the real ~/.good7ob*.
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let tmpHome: string;
const profileRoot = (name: string) => path.join(tmpHome, '.good7ob-profiles', name);
const defaultRoot = () => path.join(tmpHome, '.good7ob');

beforeEach(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-profile-'));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = tmpHome;
  delete process.env[PROFILE_ENV];
});
afterEach(() => {
  delete process.env[PROFILE_ENV];
  fs.rmSync(tmpHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const TOKEN = 'g7e_' + 'A'.repeat(43);
const EMPLOYEE_KEY = 'g7k_SECRET_EMPLOYEE_KEY_0123456789';
const MODEL_KEY = 'sk-ant-SECRET-MODEL-KEY-abcdef';
const answer = (over: Record<string, unknown> = {}) => ({
  orgId: 115,
  orgName: '远见科技',
  aiEmployeeId: 41,
  aiEmployeeName: '开发助理',
  profile: 'org115-emp41',
  key: EMPLOYEE_KEY,
  modelKeys: [{ provider: 'anthropic', env: 'ANTHROPIC_API_KEY', key: MODEL_KEY }],
  ...over,
});
const httpOk = (data: unknown) => ({ status: 200, data: { code: 200, msg: '操作成功', data } });

describe('dataDir follows the active profile', () => {
  it('work slot, heartbeat and runner.log of a profile stay out of the default root', () => {
    expect(dataDir()).toBe(defaultRoot());
    process.env[PROFILE_ENV] = 'p1';
    expect(dataDir()).toBe(profileRoot('p1'));
    expect(new AgentStateStore().file).toBe(path.join(profileRoot('p1'), 'agent-state.json'));
  });
});

describe('two profiles on one machine run agent listen side by side', () => {
  beforeEach(() => {
    vi.spyOn(configService, 'saveConfig').mockImplementation(() => undefined);
    configService.set('agent', { forward: { command: 'true' } });
  });
  afterEach(() => configService.set('agent', undefined));

  const listenAs = (profile: string, taskId: number, runnerId: number) => {
    process.env[PROFILE_ENV] = profile;
    return runCli(registerAgentCommands, ['agent', 'listen', '--once', '--host-id', `h-${profile}`], (m, url) => {
      if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: runnerId, hostKey: `h-${profile}` });
      if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({ stopStepIds: [] });
      if (m === 'get') return ok([{ id: taskId, taskNo: `T${taskId}`, name: `task ${taskId}` }]);
      return ok({ id: taskId, status: 'in_progress' });
    });
  };

  it('each claims into its own slot and registration; a busy profile does not block the other', async () => {
    const a = await listenAs('org1-emp1', 101, 11);
    expect(a.exitCode).toBeUndefined();
    // profile a now holds task 101; b still claims its own task instead of reporting "busy"
    const b = await listenAs('org2-emp2', 202, 22);
    expect(b.exitCode).toBeUndefined();
    expect(b.stdout).toContain('已领取任务 #202');

    const slotA = new AgentStateStore(profileRoot('org1-emp1'));
    const slotB = new AgentStateStore(profileRoot('org2-emp2'));
    expect(slotA.read()).toMatchObject({ status: 'busy', taskId: 101 });
    expect(slotB.read()).toMatchObject({ status: 'busy', taskId: 202 });
    expect(slotA.readRunner()).toMatchObject({ runnerId: 11, runnerKey: 'h-org1-emp1' });
    expect(slotB.readRunner()).toMatchObject({ runnerId: 22, runnerKey: 'h-org2-emp2' });
    expect(fs.existsSync(path.join(defaultRoot(), 'agent-state.json'))).toBe(false);

    // each profile keeps its own runner.log
    expect(fs.readFileSync(path.join(profileRoot('org1-emp1'), 'runner.log'), 'utf-8')).toContain('已领取任务 #101');
    expect(fs.readFileSync(path.join(profileRoot('org2-emp2'), 'runner.log'), 'utf-8')).not.toContain('#101');
  });

  it('rounds of two profiles run concurrently: the lock of one never waits on the other', async () => {
    const storeA = new AgentStateStore(dataDir(undefined, undefined, 'a'));
    const storeB = new AgentStateStore(dataDir(undefined, undefined, 'b'));
    const api = (taskId: number) => ({
      get: async () => [{ id: taskId }],
      post: async () => ({ id: taskId, status: 'in_progress' }),
    });
    const cfg = { intervalSeconds: 15, expectedMinutes: 60, graceMinutes: 30, forward: {} };
    let releaseA!: () => void;
    const heldA = storeA.withLock(() => new Promise<void>((r) => (releaseA = r)));
    // A's lock is held for as long as B's whole round takes: B must not wait for it
    const b = await runRound({ api: api(2), store: storeB, cfg });
    expect(b.kind).toBe('claimed');
    releaseA();
    await heldA;
    const [ra, rb] = await Promise.all([runRound({ api: api(1), store: storeA, cfg }), runRound({ api: api(3), store: storeB, cfg })]);
    expect(ra.kind).toBe('claimed');
    expect(rb.kind).toBe('busy');
    expect(storeA.read()).toMatchObject({ taskId: 1 });
    expect(storeB.read()).toMatchObject({ taskId: 2 });
  });
});

describe('agent listen with a profile', () => {
  beforeEach(() => {
    vi.spyOn(configService, 'saveConfig').mockImplementation(() => undefined);
    // in the CLI the shared config is built after --profile is applied, so its directory is the profile's
    vi.spyOn(configService, 'directory').mockImplementation(() => dataDir());
  });
  afterEach(() => configService.set('agent', undefined));

  it("hands the profile's env file (model key) and the profile name to the forward command", async () => {
    process.env[PROFILE_ENV] = 'org115-emp41';
    writeEnvFile(profileRoot('org115-emp41'), { ANTHROPIC_API_KEY: MODEL_KEY });
    const out = path.join(tmpHome, 'child-env.txt');
    configService.set('agent', { forward: { command: `printf '%s|%s' "$ANTHROPIC_API_KEY" "$${PROFILE_ENV}" > '${out}'` } });
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
      if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 5 });
      if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({});
      if (m === 'get') return ok([{ id: 9 }]);
      return ok({ id: 9, status: 'in_progress' });
    });
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('任务 #9 已转交本机 agent');
    expect(fs.readFileSync(out, 'utf-8')).toBe(`${MODEL_KEY}|org115-emp41`);
    // the variable name is shown, the value never
    expect(r.stdout).toContain('转交命令附带环境变量: ANTHROPIC_API_KEY');
    expect(r.stdout + r.stderr).not.toContain(MODEL_KEY);
    expect(fs.readFileSync(path.join(profileRoot('org115-emp41'), 'runner.log'), 'utf-8')).not.toContain(MODEL_KEY);
  });

  // fix: #160 https://github.com/good7ob/g7b-cli/issues/160
  it.each([['with a profile', 'org115-emp41'], ['without a profile', undefined]])(
    'locks the forward command to its profile (%s): GOOD7OB_PROFILE_LOCK=<name>, - without one',
    async (_label, profile) => {
      if (profile) process.env[PROFILE_ENV] = profile;
      const out = path.join(tmpHome, 'lock-env.txt');
      configService.set('agent', { forward: { command: `printf '%s|%s' "$${PROFILE_LOCK_ENV}" "$${PROFILE_ENV}" > '${out}'` } });
      const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
        if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 5 });
        if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({});
        if (m === 'get') return ok([{ id: 9 }]);
        return ok({ id: 9, status: 'in_progress' });
      });
      expect(r.exitCode).toBeUndefined();
      expect(fs.readFileSync(out, 'utf-8')).toBe(`${profile ?? '-'}|${profile ?? ''}`);
      expect(process.env[PROFILE_LOCK_ENV]).toBeUndefined(); // the lock is for the child, not this process
    }
  );

  // fix: #160 https://github.com/good7ob/g7b-cli/issues/160 — review N1 of #161
  it('without a profile the forward command gets listen\'s own key as GOOD7OB_MCP_KEY, not one inherited from the shell', async () => {
    const out = path.join(tmpHome, 'mcp-default.txt');
    process.env.GOOD7OB_MCP_KEY = 'g7k_INHERITED_FROM_THE_SHELL';
    configService.set('apiKey', EMPLOYEE_KEY);
    configService.set('agent', { forward: { command: `printf '%s' "$GOOD7OB_MCP_KEY" > '${out}'` } });
    try {
      const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
        if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 5 });
        if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({});
        if (m === 'get') return ok([{ id: 9 }]);
        return ok({ id: 9, status: 'in_progress' });
      });
      expect(r.exitCode).toBeUndefined();
      expect(fs.readFileSync(out, 'utf-8')).toBe(EMPLOYEE_KEY);
      expect(r.stdout + r.stderr).not.toContain(EMPLOYEE_KEY);
    } finally {
      delete process.env.GOOD7OB_MCP_KEY;
      configService.set('apiKey', '');
    }
  });

  it('gives the forward command GOOD7OB_MCP_KEY (the MCP entry refers to it) and records the heartbeat for setup / service status', async () => {
    process.env[PROFILE_ENV] = 'mcp1';
    const out = path.join(tmpHome, 'mcp-env.txt');
    configService.set('apiKey', EMPLOYEE_KEY);
    configService.set('agent', { forward: { command: `printf '%s' "$GOOD7OB_MCP_KEY" > '${out}'` } });
    try {
      const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
        if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 5 });
        if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({});
        if (m === 'get') return ok([{ id: 9 }]);
        return ok({ id: 9, status: 'in_progress' });
      });
      expect(r.exitCode).toBeUndefined();
      expect(fs.readFileSync(out, 'utf-8')).toBe(EMPLOYEE_KEY);
      expect(r.stdout + r.stderr).not.toContain(EMPLOYEE_KEY);
      const st = readListenStatus(profileRoot('mcp1'));
      expect(st.runnerId).toBe(5);
      expect(Date.parse(st.lastBeatAt as string)).toBeGreaterThan(Date.now() - 60_000);
      expect(st.keyInvalidAt).toBeUndefined();
    } finally {
      configService.set('apiKey', '');
    }
  });

  describe('credentials in the system keychain (arc-0015)', () => {
    const seed = (names: string[]) => {
      process.env[STORE_ENV] = 'keychain';
      configService.set('credentials', { store: 'keychain', apiKeyHint: '…6789', names });
    };
    afterEach(() => {
      process.env[STORE_ENV] = 'file';
      configService.set('credentials', undefined);
      resetFakeKeyring();
    });
    const listenOnce = () =>
      runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) => {
        if (m === 'post' && url === '/api/v1/me/runners') return ok({ id: 5 });
        if (m === 'post' && url === '/api/v1/me/heartbeat') return ok({});
        if (m === 'get') return ok([{ id: 9 }]);
        return ok({ id: 9, status: 'in_progress' });
      });

    it('reads the key and the model keys from the keychain once and hands them to the forward command', async () => {
      process.env[PROFILE_ENV] = 'kc1';
      seed(['api-key', 'env/ANTHROPIC_API_KEY']);
      const scope = configService.credentialScope();
      await new AsyncEntry('good7ob-cli', `${scope}/api-key`).setPassword(EMPLOYEE_KEY);
      await new AsyncEntry('good7ob-cli', `${scope}/env/ANTHROPIC_API_KEY`).setPassword(MODEL_KEY);
      const out = path.join(tmpHome, 'kc-env.txt');
      configService.set('agent', { forward: { command: `printf '%s|%s' "$GOOD7OB_MCP_KEY" "$ANTHROPIC_API_KEY" > '${out}'` } });
      const r = await listenOnce();
      expect(r.exitCode).toBeUndefined();
      expect(fs.readFileSync(out, 'utf-8')).toBe(`${EMPLOYEE_KEY}|${MODEL_KEY}`);
      expect(r.stdout + r.stderr).not.toContain(EMPLOYEE_KEY);
      expect(fs.existsSync(path.join(profileRoot('kc1'), 'env'))).toBe(false);
    });

    it('an entry it cannot read: exit 7 before any request, the reason in listen-status.json for service status', async () => {
      process.env[PROFILE_ENV] = 'kc2';
      seed(['api-key']); // recorded, but not in the keychain
      configService.set('agent', { forward: { command: 'true' } });
      const r = await listenOnce();
      expect(r.exitCode).toBe(EXIT_CREDENTIAL_UNREADABLE);
      expect(r.stderr).toContain('Runner 读不到钥匙串里的 Key');
      expect(r.stderr).toContain('credentials repair');
      expect(r.http.post).not.toHaveBeenCalled();
      const st = readListenStatus(profileRoot('kc2'));
      expect(st.credentialErrorAt).toBeTruthy();
      expect(st.credentialError).toContain('找不到');
      expect(fs.readFileSync(path.join(profileRoot('kc2'), 'runner.log'), 'utf-8')).toContain('读不到钥匙串里的 Key');
    });

    it('a keychain that never answers: listen gives up after 10 seconds with exit 7, before any request', async () => {
      process.env[PROFILE_ENV] = 'kc3';
      seed(['api-key']);
      fakeFaults.hang.add(`${configService.credentialScope()}/api-key`);
      configService.set('agent', { forward: { command: 'true' } });
      // the timers armed are recorded and fire at once, so the test does not wait the 10 s itself
      const realSetTimeout = global.setTimeout;
      const armed: number[] = [];
      vi.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
        armed.push(ms ?? 0);
        return realSetTimeout(fn, 0);
      }) as never);
      const r = await listenOnce();
      expect(r.exitCode).toBe(EXIT_CREDENTIAL_UNREADABLE);
      expect(armed).toContain(10_000);
      expect(Math.max(...armed)).toBe(10_000);
      expect(r.stderr).toContain('超时（10 秒）');
      expect(r.http.post).not.toHaveBeenCalled();
      expect(readListenStatus(profileRoot('kc3')).credentialError).toContain('超时（10 秒）');
    });
  });

  const unauthorized = httpError(401, { code: 401, msg: '未授权' });

  it('uses the contract wording verbatim', () => {
    expect(KEY_INVALID_MESSAGE).toBe('这台设备的 Key 已失效，请重新接入');
  });

  it.each([
    ['registering', (m: string, url: string) => (m === 'post' && url === '/api/v1/me/runners' ? unauthorized : ok([]))],
    ['polling the queue', (m: string, url: string) => (url === '/api/v1/me/runners' ? ok({ id: 5 }) : m === 'get' ? unauthorized : ok({}))],
    ['claiming', (m: string, url: string) => (url === '/api/v1/me/runners' ? ok({ id: 5 }) : m === 'get' ? ok([{ id: 9 }]) : url.includes('/claim') ? unauthorized : ok({}))],
    ['the heartbeat', (m: string, url: string) => (url === '/api/v1/me/runners' ? ok({ id: 5 }) : url === '/api/v1/me/heartbeat' && m === 'post' ? unauthorized : ok([]))],
  ])('a 401 while %s stops claiming, prints and logs the contract message, exits non-zero', async (_label, responder) => {
    process.env[PROFILE_ENV] = 'p401';
    configService.set('agent', { forward: { command: 'true' } });
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], responder as never);
    expect(r.exitCode).toBe(EXIT_KEY_INVALID);
    expect(r.stderr).toContain(KEY_INVALID_MESSAGE);
    expect(fs.readFileSync(path.join(profileRoot('p401'), 'runner.log'), 'utf-8')).toContain(KEY_INVALID_MESSAGE);
    // `service status` and `setup` read this mark
    expect(readListenStatus(profileRoot('p401')).keyInvalidAt).toBeTruthy();
    // nothing was claimed after the 401
    expect(new AgentStateStore(profileRoot('p401')).read()).toEqual({ status: 'idle' });
  });

  it('a 401 without a profile also exits non-zero, and writes no runner.log', async () => {
    configService.set('agent', { forward: { command: 'true' } });
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) =>
      url === '/api/v1/me/runners' ? ok({ id: 5 }) : m === 'get' ? unauthorized : ok({})
    );
    expect(r.exitCode).toBe(EXIT_KEY_INVALID);
    expect(r.stderr).toContain(KEY_INVALID_MESSAGE);
    expect(fs.existsSync(path.join(defaultRoot(), 'runner.log'))).toBe(false);
  });

  it('a human key (403) keeps the old message and exit 1', async () => {
    configService.set('agent', { forward: { command: 'true' } });
    const r = await runCli(registerAgentCommands, ['agent', 'listen', '--once'], (m, url) =>
      url === '/api/v1/me/runners' ? bizError(403, '仅 AI 员工 Key 可注册 Runner') : ok([])
    );
    expect(r.exitCode).toBe(1);
    expect(r.stderr).not.toContain(KEY_INVALID_MESSAGE);
  });
});

describe('good7ob agent enroll', () => {
  const secretsIn = (text: string) => [TOKEN, EMPLOYEE_KEY, MODEL_KEY].filter((s) => text.includes(s));

  it('hostProvidesModel=true: says the machine brings its own model login; the profile keeps it and the token fingerprint, never the token', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer({ modelKeys: [], hostProvidesModel: true })) as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--api-url', 'https://api-dev.good7ob.net']);
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('本机需自备模型凭证');
    const raw = fs.readFileSync(path.join(profileRoot('org115-emp41'), 'config.json'), 'utf-8');
    expect(JSON.parse(raw).enrollment).toMatchObject({ hostProvidesModel: true, tokenSha256: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(raw).not.toContain(TOKEN);
  });

  it('redeems, writes key + apiUrl + hostId into the profile from the answer, model keys into env (600), never prints a key', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer()) as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--api-url', 'https://api-dev.good7ob.net/']);
    expect(r.exitCode).toBeUndefined();

    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, cfg] = post.mock.calls[0] as [string, any, any];
    expect(url).toBe(`https://api-dev.good7ob.net${REDEEM_PATH}`);
    expect(body).toEqual({ token: TOKEN, hostId: expect.stringMatching(/^[A-Za-z0-9._-]+-[0-9a-f]{8}$/), hostName: os.hostname(), agentKind: 'CLAUDE_CODE' });
    expect(cfg.headers.Authorization).toBeUndefined();

    const dir = profileRoot('org115-emp41');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf-8'));
    expect(saved).toMatchObject({ apiUrl: 'https://api-dev.good7ob.net', apiKey: EMPLOYEE_KEY, orgId: 115, agent: { hostId: body.hostId } });
    expect(fs.statSync(path.join(dir, 'config.json')).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(path.join(dir, 'env'), 'utf-8')).toBe(`ANTHROPIC_API_KEY=${MODEL_KEY}\n`);
    expect(fs.statSync(path.join(dir, 'env')).mode & 0o777).toBe(0o600);
    // the default root got no key
    expect(fs.existsSync(path.join(defaultRoot(), 'config.json'))).toBe(false);

    expect(r.stdout).toContain('✓ 已接入：开发助理（组织 远见科技）');
    expect(r.stdout).toContain('配置档: org115-emp41');
    expect(r.stdout).toContain('下一步: good7ob --profile org115-emp41 agent listen');
    expect(secretsIn(r.stdout + r.stderr)).toEqual([]);

    const j = await (async () => {
      post.mockResolvedValue(httpOk(answer()) as never);
      return runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--json']);
    })();
    expect(JSON.parse(j.stdout)).toMatchObject({ profile: 'org115-emp41', modelKeyEnvs: ['ANTHROPIC_API_KEY'], aiEmployeeName: '开发助理' });
    expect(secretsIn(j.stdout + j.stderr)).toEqual([]);
  });

  it('--token-stdin reads the token from stdin (not the arguments) and redeems it', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer()) as never);
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from([`${TOKEN}\n`]) });
    let r;
    try {
      r = await runCli(registerAgentCommands, ['agent', 'enroll', '--token-stdin', '--api-url', 'http://127.0.0.1:9']);
    } finally {
      Object.defineProperty(process, 'stdin', stdin);
    }
    expect(r.exitCode).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0] as [string, any];
    expect(url).toBe(`http://127.0.0.1:9${REDEEM_PATH}`);
    expect(body.token).toBe(TOKEN);
    expect(secretsIn(r.stdout + r.stderr)).toEqual([]);
  });

  it('a retry sends the same hostId (re-redeem within 15 minutes), and listen registers under it', async () => {
    const post = vi
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', config: { data: JSON.stringify({ token: TOKEN }) } }))
      .mockResolvedValueOnce(httpOk(answer()) as never);
    const lost = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN]);
    expect(lost.exitCode).toBe(1);
    expect(lost.stderr).toContain('无法连接');
    expect(secretsIn(lost.stdout + lost.stderr)).toEqual([]);
    const retry = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN]);
    expect(retry.exitCode).toBeUndefined();
    const [first, second] = post.mock.calls.map((c) => (c[1] as any).hostId);
    expect(second).toBe(first);
    expect(new ConfigService({ profile: 'org115-emp41', homeDir: tmpHome }).get('agent').hostId).toBe(first);
  });

  it('--profile names the profile; the apiUrl falls back to the install default; an empty modelKeys keeps the env file', async () => {
    writeEnvFile(profileRoot('mine'), { CLAUDE_CODE_OAUTH_TOKEN: 'kept' });
    vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer({ modelKeys: [] })) as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--profile', 'mine']);
    expect(r.exitCode).toBeUndefined();
    const p = new ConfigService({ profile: 'mine', homeDir: tmpHome });
    expect(p.get('apiKey')).toBe(EMPLOYEE_KEY);
    expect(p.get('apiUrl')).toBe(configService.get('apiUrl'));
    expect(fs.readFileSync(path.join(profileRoot('mine'), 'env'), 'utf-8')).toBe('CLAUDE_CODE_OAUTH_TOKEN=kept\n');
    expect(fs.existsSync(profileRoot('org115-emp41'))).toBe(false);
    expect(r.stdout).toContain('good7ob --profile mine agent listen');
  });

  it('the global --profile (GOOD7OB_PROFILE) is honoured too', async () => {
    process.env[PROFILE_ENV] = 'from-global';
    vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer()) as never);
    await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN]);
    expect(new ConfigService({ profile: 'from-global', homeDir: tmpHome }).get('apiKey')).toBe(EMPLOYEE_KEY);
  });

  it.each([
    ['the uniform invalid-token answer', { status: 200, data: { code: 1007, msg: INVALID_TOKEN } }, INVALID_TOKEN],
    ['an HTTP error without a body', { status: 400, data: '' }, INVALID_TOKEN],
    ['rate limiting', { status: 429, data: '' }, '每分钟最多 10 次'],
  ])('fails cleanly on %s, writing nothing', async (_label, res, message) => {
    vi.spyOn(axios, 'post').mockResolvedValue(res as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(message);
    expect(secretsIn(r.stdout + r.stderr)).toEqual([]);
    expect(fs.existsSync(profileRoot('org115-emp41'))).toBe(false);
  });

  // fix: #160 https://github.com/good7ob/g7b-cli/issues/160
  it('inside a Runner child (GOOD7OB_PROFILE_LOCK) refuses another profile before any request', async () => {
    process.env[PROFILE_ENV] = 'org115-emp41';
    process.env[PROFILE_LOCK_ENV] = 'org115-emp41';
    const http = vi.fn(async () => httpOk(answer({ profile: 'org115-emp42' })));
    try {
      await expect(enroll({ token: TOKEN, profile: 'org115-emp42', apiUrl: 'https://x.test', http })).rejects.toThrow(PROFILE_LOCK_ENV);
      expect(http).not.toHaveBeenCalled();
      expect(fs.existsSync(profileRoot('org115-emp42'))).toBe(false);
    } finally {
      delete process.env[PROFILE_LOCK_ENV];
    }
  });

  it('rejects a malformed token or profile before any request', async () => {
    const post = vi.spyOn(axios, 'post');
    expect((await runCli(registerAgentCommands, ['agent', 'enroll', 'not-a-token'])).stderr).toContain('g7e_');
    expect((await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--profile', '../x'])).stderr).toContain('--profile');
    expect(post).not.toHaveBeenCalled();
  });

  it('an unusable profile name in the answer falls back to org<id>-emp<id> instead of losing the key', async () => {
    const r = await enroll({ token: TOKEN, apiUrl: 'https://x.test', http: async () => httpOk(answer({ profile: '../evil' })) });
    expect(r.profile).toBe('org115-emp41');
    expect(new ConfigService({ profile: 'org115-emp41', homeDir: tmpHome }).get('apiKey')).toBe(EMPLOYEE_KEY);
  });

  it('accepts the design-doc answer shape (employeeId, modelKeys without env)', async () => {
    const r = await enroll({
      token: TOKEN,
      profile: 'd',
      apiUrl: 'https://x.test',
      http: async () => httpOk({ orgId: 7, orgName: 'o', employeeId: 8, employeeName: 'e', key: EMPLOYEE_KEY, modelKeys: [{ provider: 'anthropic', key: MODEL_KEY }, { provider: 'mystery', key: 'x' }] }),
    });
    expect(r).toMatchObject({ aiEmployeeId: 8, aiEmployeeName: 'e', modelKeyEnvs: ['ANTHROPIC_API_KEY'], skippedModelKeys: ['mystery'] });
  });
});

describe('agent enroll: default Claude Code forward command', () => {
  const fakeBin = () => {
    const bin = path.join(tmpHome, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    // records what the forward command hands to claude: cwd, HOME, profile, the prompt
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "%s|%s|%s|%s" "$PWD" "$HOME" "$GOOD7OB_PROFILE" "$2"\n', { mode: 0o755 });
    return bin;
  };
  const savedAgent = (profile = 'org115-emp41') => new ConfigService({ profile, homeDir: tmpHome }).get('agent') ?? {};

  it('writes the default command when the profile has no forward; it passes validateCommandTemplate and only uses {taskId}', async () => {
    const r = await enroll({ token: TOKEN, apiUrl: 'https://x.test', pathEnv: fakeBin(), http: async () => httpOk(answer()) });
    expect(r).toMatchObject({ forwardDefaulted: true, forwardConfigured: true, claudeMissing: false, agentKind: 'CLAUDE_CODE' });
    const command: string = savedAgent().forward.command;
    expect(() => validateCommandTemplate(command)).not.toThrow();
    expect(Array.from(command.matchAll(/\{([^{}]*)\}/g)).map((m) => m[1])).toEqual(expect.arrayContaining(['taskId']));
    expect(Array.from(command.matchAll(/\{([^{}]*)\}/g)).every((m) => m[1] === 'taskId' || m[1] === 'taskNo')).toBe(true);
    expect(command).toContain(`cd '${path.join(profileRoot('org115-emp41'), 'work')}'`);
    expect(command).toContain(`> '${path.join(profileRoot('org115-emp41'), 'runs', 'task-{taskId}.log')}' 2>&1`);
    expect(command).toContain('--allowedTools "Bash(good7ob *)" "Bash(git *)" "Bash(gh *)" "Bash(npm *)" "Bash(npx *)" "Bash(mkdir *)" Read Edit Write Glob Grep');
    expect(command).not.toMatch(/Bash\((node|python3) \*\)/);
    for (const part of ['good7ob pm task get {taskId} --json', 'g7b #{taskId}', '只运行一次 good7ob agent end {taskId} --done --summary']) {
      expect(DEFAULT_PROMPT).toContain(part);
    }
    expect(DEFAULT_PROMPT).toContain('good7ob agent end {taskId} --blocked');
    expect(DEFAULT_PROMPT).not.toContain('agent done');
    expect(DEFAULT_PROMPT).not.toMatch(/["$`\\]/);
    expect(describeEnroll(r)).toContain('已配置默认的 Claude Code 转发命令（可用 good7ob --profile org115-emp41 config set agent.forward.command 修改）');
    expect(describeEnroll(r)).not.toContain('未配置转发命令');
  });

  it('the default prompt asks the task owner a Question and stops instead of deciding itself (rp-pm-wf-0058 / 0059, TC-3374)', () => {
    expect(DEFAULT_PROMPT).toContain('good7ob question create --type choice --source ai --task {taskId}');
    expect(DEFAULT_PROMPT).toContain('good7ob agent end {taskId} --blocked');
    expect(DEFAULT_PROMPT).not.toContain('--assignee-employee self');
    expect(DEFAULT_PROMPT).not.toContain('question answer');
    expect(DEFAULT_PROMPT).not.toContain('不要停下来等人');
    expect(DEFAULT_PROMPT).toMatch(/任务负责人/);
    // the prompt is double-quoted in a shell line
    expect(DEFAULT_PROMPT).not.toMatch(/["$`\\]/);
  });

  it('the default prompt follows the run step hand-off rules of the 1-27 templates (backend #2291 / #2300)', () => {
    // reads the step brief pm task get returns (currentStep since backend #2300)
    expect(DEFAULT_PROMPT).toContain('currentStep');
    expect(DEFAULT_PROMPT).toContain('不要提前做');
    // a branch and a PR only for a step that writes code
    expect(DEFAULT_PROMPT).not.toContain('【仓库】以任务或项目开发信息里写的仓库为准');
    expect(DEFAULT_PROMPT).toContain('【仓库】只有写代码的步骤才建分支、开 PR：');
    expect(DEFAULT_PROMPT).toContain('不写代码时不建分支、不开 PR');
    // progress goes to the run log; step done / agent end end the step, once
    expect(DEFAULT_PROMPT).toContain("good7ob run log append --text '<进度>'");
    expect(DEFAULT_PROMPT).not.toContain('每完成一小步用 good7ob run 相关命令上报');
    expect(DEFAULT_PROMPT).toContain('good7ob run step done 和 good7ob agent end 都会结束本步骤');
    expect(DEFAULT_PROMPT).toContain('git -C <仓库目录>');
  });

  it('the Gemini CLI forward command gets the same whitelist, mkdir included', () => {
    const command = forwardCommandFor('gemini', profileRoot('p'));
    expect(command).toContain('"run_shell_command(mkdir)"');
    expect(command).not.toMatch(/run_shell_command\((node|python3)\)/);
  });

  it('the default command runs claude in <profile>/work with the real HOME and the same profile, logging to runs/', async () => {
    const bin = fakeBin();
    await enroll({ token: TOKEN, apiUrl: 'https://x.test', pathEnv: bin, http: async () => httpOk(answer()) });
    process.env[PROFILE_ENV] = 'org115-emp41';
    const task = { id: 9, taskNo: 'T9', name: 'n', projectId: null, claimedAtMs: Date.now() };
    await forwardCommand(savedAgent().forward.command, task, 5000, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    const log = fs.readFileSync(path.join(profileRoot('org115-emp41'), 'runs', 'task-9.log'), 'utf-8');
    const [cwd, home, profile, prompt] = log.split('|');
    expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(path.join(profileRoot('org115-emp41'), 'work')));
    expect(home).toBe(process.env.HOME);
    expect(profile).toBe('org115-emp41');
    expect(prompt).toContain('good7ob pm task get 9 --json');
    expect(prompt).toContain('good7ob agent end 9 --done --summary');
  });

  it('warns when claude is not on PATH, but still writes the command', async () => {
    const r = await enroll({ token: TOKEN, apiUrl: 'https://x.test', pathEnv: path.join(tmpHome, 'empty'), http: async () => httpOk(answer()) });
    expect(r).toMatchObject({ forwardDefaulted: true, claudeMissing: true });
    expect(savedAgent().forward.command).toContain('claude -p');
    expect(describeEnroll(r)).toContain(CLAUDE_MISSING);
    expect(CLAUDE_MISSING).toBe('未找到 claude 命令，请先安装 Claude Code（curl -fsSL https://claude.ai/install.sh | bash）并登录');
  });

  it('keeps an existing forward (command or url)', async () => {
    new ConfigService({ profile: 'p-cmd', homeDir: tmpHome }).set('agent', { forward: { command: 'my-agent {taskId}' } });
    new ConfigService({ profile: 'p-url', homeDir: tmpHome }).set('agent', { forward: { url: 'http://127.0.0.1:1/hook', secret: 's' } });
    const a = await enroll({ token: TOKEN, profile: 'p-cmd', apiUrl: 'https://x.test', pathEnv: fakeBin(), http: async () => httpOk(answer()) });
    const b = await enroll({ token: TOKEN, profile: 'p-url', apiUrl: 'https://x.test', pathEnv: fakeBin(), http: async () => httpOk(answer()) });
    expect(a.forwardDefaulted).toBe(false);
    expect(b.forwardDefaulted).toBe(false);
    expect(savedAgent('p-cmd').forward).toEqual({ command: 'my-agent {taskId}' });
    expect(savedAgent('p-url').forward).toEqual({ url: 'http://127.0.0.1:1/hook', secret: 's' });
    expect(describeEnroll(a)).not.toContain('转发命令（');
    expect(describeEnroll(a)).not.toContain('未配置转发命令');
  });

  it('--no-forward writes nothing and says how to configure it', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer()) as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--no-forward']);
    expect(r.exitCode).toBeUndefined();
    expect(savedAgent().forward).toBeUndefined();
    expect(r.stdout).toContain('未配置转发命令');
    expect(r.stdout).not.toContain('已配置默认的 Claude Code 转发命令');
  });

  it('a non-CLAUDE_CODE agent kind gets no default, with a hint', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue(httpOk(answer()) as never);
    const r = await runCli(registerAgentCommands, ['agent', 'enroll', TOKEN, '--agent-kind', 'codex']);
    expect(r.exitCode).toBeUndefined();
    expect(savedAgent()).toMatchObject({ agentKind: 'CODEX' });
    expect(savedAgent().forward).toBeUndefined();
    expect(r.stdout).toContain('agentKind 为 CODEX，只有 CLAUDE_CODE 会自动配置转发命令');
    expect(r.stdout).toContain('config set agent.forward.command');
  });
});
