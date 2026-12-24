import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../ConfigService';
import {
  API_KEY,
  CredentialError,
  CredentialVault,
  FORWARD_SECRET,
  HINT_FILE,
  Keychain,
  KeychainFactory,
  NO_KEYCHAIN_NOTICE,
  STORE_ENV,
  autoStore,
  envCredential,
  inContainer,
  nativeKeychain,
  plaintextHintDue,
  recordHasApiKey,
  withTimeout,
} from '../credentials';
import { fakeEntry } from '../../__tests__/fakeKeyring';
import { PROD_API_URL } from '../flavor';

const PROD = { name: 'prod', apiUrl: PROD_API_URL };
const KEY = 'g7k_TEST_EMPLOYEE_KEY_000000abcd';
const MODEL = 'sk-ant-TEST-MODEL-KEY-0000';

/**
 * An in-memory keychain; `failSet` throws on the n-th non-probe set (1-based); `works: false` = module missing;
 * `readsBack` changes what a non-probe entry reads back as.
 */
function memoryKeychain(o: { failSet?: number; works?: boolean; readsBack?: (v: string) => string } = {}) {
  const entries = new Map<string, string>();
  let sets = 0;
  const kc: Keychain = {
    get: async (a) => {
      const v = entries.get(a);
      return v === undefined ? null : o.readsBack && !a.startsWith('probe/') ? o.readsBack(v) : v;
    },
    set: async (a, v) => {
      if (!a.startsWith('probe/')) sets += 1;
      if (o.failSet && sets === o.failSet && !a.startsWith('probe/')) throw new CredentialError('写入失败（测试）');
      entries.set(a, v);
    },
    delete: async (a) => entries.delete(a),
  };
  const factory: KeychainFactory = async () => (o.works === false ? undefined : kc);
  return { entries, factory };
}

let home: string;
const cfgOf = (profile: string | null = 'org1-emp42') => new ConfigService({ homeDir: home, flavor: PROD, profile });
const dirOf = (profile = 'org1-emp42') => path.join(home, '.good7ob-profiles', profile);
const onDisk = (profile = 'org1-emp42') => JSON.parse(fs.readFileSync(path.join(dirOf(profile), 'config.json'), 'utf-8'));
const NO_FORCE = { [STORE_ENV]: '' };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-cred-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('choosing the store (arc-0015 §2.3)', () => {
  it('auto: the keychain when the probe works; the file in CI, in a container, without the module or a working probe', async () => {
    const ok = memoryKeychain();
    expect(await autoStore(ok.factory, {}, false)).toBe('keychain');
    expect(ok.entries.size).toBe(0); // the probe entry is deleted again
    expect(await autoStore(ok.factory, { CI: 'true' }, false)).toBe('file');
    expect(await autoStore(ok.factory, { CI: 'false' }, false)).toBe('keychain');
    expect(await autoStore(ok.factory, {}, true)).toBe('file');
    expect(await autoStore(memoryKeychain({ works: false }).factory, {}, false)).toBe('file');
    const broken: KeychainFactory = async () => ({ get: async () => 'other', set: async () => undefined, delete: async () => true });
    expect(await autoStore(broken, {}, false)).toBe('file');
  });

  it('a container is /.dockerenv or /run/.containerenv', () => {
    expect(inContainer((p) => p === '/.dockerenv')).toBe(true);
    expect(inContainer((p) => p === '/run/.containerenv')).toBe(true);
    expect(inContainer(() => false)).toBe(false);
  });

  it('a new data dir: auto picks the keychain and records it; no keychain = the file, one line of notice, recorded too', async () => {
    const kc = memoryKeychain();
    expect(await new CredentialVault(cfgOf(), { env: NO_FORCE, keychain: kc.factory, container: false }).write({ apiKey: KEY })).toBe('keychain');
    expect(onDisk().credentials.store).toBe('keychain');

    const notices: string[] = [];
    const none = new CredentialVault(cfgOf('p2'), { env: NO_FORCE, keychain: memoryKeychain({ works: false }).factory, container: false, notice: (l) => notices.push(l) });
    expect(await none.write({ apiKey: KEY })).toBe('file');
    expect(notices).toEqual([NO_KEYCHAIN_NOTICE]);
    expect(onDisk('p2')).toMatchObject({ apiKey: KEY, credentials: { store: 'file' } });
  });

  it('a data dir from before (plaintext, nothing recorded) stays on the file, without probing', async () => {
    const legacy = cfgOf();
    legacy.update({ apiKey: 'g7k_OLD_KEY_1111' });
    let probed = false;
    const spy: KeychainFactory = async (...a) => ((probed = true), memoryKeychain().factory(...a));
    const v = new CredentialVault(legacy, { env: NO_FORCE, keychain: spy, container: false });
    expect(await v.write({ apiKey: KEY })).toBe('file');
    expect(probed).toBe(false);
    expect(onDisk().apiKey).toBe(KEY);
    expect(onDisk().credentials).toBeUndefined(); // still a data dir from before: `migrate` / the daily hint apply
  });

  it('GOOD7OB_CREDENTIAL_STORE wins; keychain without a keychain is an error, not a silent file; other values are refused', async () => {
    const v = (env: NodeJS.ProcessEnv, f = memoryKeychain().factory) => new CredentialVault(cfgOf(), { env, keychain: f, container: false });
    expect(await v({ [STORE_ENV]: 'file' }).write({ apiKey: KEY })).toBe('file');
    await expect(v({ [STORE_ENV]: 'keychain' }, memoryKeychain({ works: false }).factory).write({ apiKey: KEY })).rejects.toThrow('不退回文件');
    expect(() => v({ [STORE_ENV]: 'vault' }).store()).toThrow(STORE_ENV);
  });

  it('a recorded store wins over auto', async () => {
    const cfg = cfgOf();
    cfg.update({ credentials: { store: 'file' } });
    expect(await new CredentialVault(cfg, { env: NO_FORCE, keychain: memoryKeychain().factory, container: false }).write({ apiKey: KEY })).toBe('file');
  });
});

describe('the keychain store', () => {
  it('one entry per credential under <scope>/<name>; config.json keeps names and …abcd, no env file, no plaintext', async () => {
    const kc = memoryKeychain();
    const v = new CredentialVault(cfgOf(), { env: { [STORE_ENV]: 'keychain' }, keychain: kc.factory });
    await v.write({ apiKey: KEY, forwardSecret: 'whsec_TEST', env: { ANTHROPIC_API_KEY: MODEL } });
    expect([...kc.entries.keys()].sort()).toEqual([
      'profile:org1-emp42/api-key',
      'profile:org1-emp42/env/ANTHROPIC_API_KEY',
      'profile:org1-emp42/forward-secret',
    ]);
    const raw = fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8');
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain(MODEL);
    expect(raw).not.toContain('whsec_TEST');
    expect(onDisk().credentials).toMatchObject({ store: 'keychain', apiKeyHint: '…abcd', names: [API_KEY, envCredential('ANTHROPIC_API_KEY'), FORWARD_SECRET] });
    expect(fs.existsSync(path.join(dirOf(), 'env'))).toBe(false);
    expect(await v.readAll()).toEqual({ apiKey: KEY, forwardSecret: 'whsec_TEST', env: { ANTHROPIC_API_KEY: MODEL } });
    expect(v.hasApiKey()).toBe(true);
    expect(v.apiKeyHint()).toBe('…abcd');
    expect(recordHasApiKey(onDisk())).toBe(true);
  });

  it('the scope names the data dir: default, flavor:<name>, profile:<name>', () => {
    expect(new ConfigService({ homeDir: home, flavor: PROD, profile: null }).credentialScope()).toBe('default');
    expect(new ConfigService({ homeDir: home, flavor: { name: 'net', apiUrl: 'https://x.test' }, profile: null }).credentialScope()).toBe('flavor:net');
    expect(cfgOf('a.b').credentialScope()).toBe('profile:a.b');
  });

  it('an entry recorded but gone from the keychain is an error naming repair, not an empty key', async () => {
    const kc = memoryKeychain();
    const v = new CredentialVault(cfgOf(), { env: { [STORE_ENV]: 'keychain' }, keychain: kc.factory });
    await v.write({ apiKey: KEY });
    kc.entries.clear();
    await expect(v.get(API_KEY)).rejects.toThrow('credentials repair');
    await expect(v.readAll()).rejects.toBeInstanceOf(CredentialError);
  });

  it('clear deletes every entry of this data dir and the record', async () => {
    const kc = memoryKeychain();
    const v = new CredentialVault(cfgOf(), { env: { [STORE_ENV]: 'keychain' }, keychain: kc.factory });
    await v.write({ apiKey: KEY, env: { ANTHROPIC_API_KEY: MODEL } });
    await v.clear();
    expect(kc.entries.size).toBe(0);
    expect(onDisk().credentials).toBeUndefined();
  });

  it('goes through @napi-rs/keyring (the test fake) with the service name override', async () => {
    const kc = await nativeKeychain(1000, { GOOD7OB_KEYCHAIN_SERVICE: 'good7ob-cli-test' });
    await kc!.set('default/api-key', KEY);
    expect(fakeEntry('good7ob-cli-test', 'default/api-key')).toBe(KEY);
    expect(await kc!.delete('default/api-key')).toBe(true);
  });
});

describe('credentials migrate (arc-0015 §3)', () => {
  const legacy = () => {
    const cfg = cfgOf();
    cfg.update({ apiKey: KEY, agent: { forward: { url: 'https://hook.test', secret: 'whsec_TEST' } } });
    fs.writeFileSync(path.join(dirOf(), 'env'), `ANTHROPIC_API_KEY=${MODEL}\n`, { mode: 0o600 });
    return cfg;
  };
  const ALL = [API_KEY, FORWARD_SECRET, envCredential('ANTHROPIC_API_KEY')];

  it('file → keychain: everything copied and read back, then the plaintext is gone', async () => {
    const kc = memoryKeychain();
    const v = new CredentialVault(legacy(), { env: NO_FORCE, keychain: kc.factory });
    expect(v.movable('keychain')).toEqual(ALL);
    expect(await v.migrate('keychain')).toEqual(ALL);
    const raw = fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8');
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain('whsec_TEST');
    expect(onDisk().agent.forward.url).toBe('https://hook.test');
    expect(fs.existsSync(path.join(dirOf(), 'env'))).toBe(false);
    expect(await new CredentialVault(cfgOf(), { env: NO_FORCE, keychain: kc.factory }).readAll()).toEqual({
      apiKey: KEY,
      forwardSecret: 'whsec_TEST',
      env: { ANTHROPIC_API_KEY: MODEL },
    });
    expect(await v.migrate('keychain')).toEqual([]); // already there
  });

  it('a failure half way deletes what was written and leaves the data dir as it was', async () => {
    const kc = memoryKeychain({ failSet: 2 });
    const v = new CredentialVault(legacy(), { env: NO_FORCE, keychain: kc.factory });
    const before = fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8');
    await expect(v.migrate('keychain')).rejects.toThrow('写入失败');
    expect(kc.entries.size).toBe(0);
    expect(fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8')).toBe(before);
    expect(fs.readFileSync(path.join(dirOf(), 'env'), 'utf-8')).toBe(`ANTHROPIC_API_KEY=${MODEL}\n`);
  });

  it('an entry that reads back different is a failure: what was written is deleted, the data dir as it was', async () => {
    const kc = memoryKeychain({ readsBack: (v) => `${v}-changed` });
    const v = new CredentialVault(legacy(), { env: NO_FORCE, keychain: kc.factory });
    const before = fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8');
    await expect(v.migrate('keychain')).rejects.toThrow('读回不一致');
    expect(kc.entries.size).toBe(0);
    expect(fs.readFileSync(path.join(dirOf(), 'config.json'), 'utf-8')).toBe(before);
    expect(fs.readFileSync(path.join(dirOf(), 'env'), 'utf-8')).toBe(`ANTHROPIC_API_KEY=${MODEL}\n`);
  });

  it('config.json not written after the copy (saveConfig only warns): the copies are deleted, the plaintext stays', async () => {
    const kc = memoryKeychain();
    const cfg = legacy();
    const v = new CredentialVault(cfg, { env: NO_FORCE, keychain: kc.factory });
    vi.spyOn(cfg, 'saveConfig').mockImplementation(() => undefined);
    await expect(v.migrate('keychain')).rejects.toThrow('config.json 没写进去');
    expect(kc.entries.size).toBe(0);
    expect(onDisk()).toMatchObject({ apiKey: KEY, agent: { forward: { secret: 'whsec_TEST' } } });
    expect(onDisk().credentials).toBeUndefined();
    expect(fs.readFileSync(path.join(dirOf(), 'env'), 'utf-8')).toBe(`ANTHROPIC_API_KEY=${MODEL}\n`);
  });

  it('keychain → file: config.json not written (read back differs): every keychain entry stays, still recorded as keychain', async () => {
    const kc = memoryKeychain();
    const cfg = legacy();
    const v = new CredentialVault(cfg, { env: NO_FORCE, keychain: kc.factory });
    await v.migrate('keychain');
    const entries = new Map(kc.entries);
    vi.spyOn(cfg, 'saveConfig').mockImplementation(() => undefined);
    await expect(v.migrate('file')).rejects.toThrow('读回不一致，钥匙串里的条目保留');
    expect(kc.entries).toEqual(entries); // the file is written and checked before any entry is deleted
    expect(onDisk().credentials.store).toBe('keychain');
    expect(onDisk().apiKey).toBeUndefined();
  });

  it('no keychain: refused, nothing changed', async () => {
    const v = new CredentialVault(legacy(), { env: NO_FORCE, keychain: memoryKeychain({ works: false }).factory });
    await expect(v.migrate('keychain')).rejects.toThrow('没有可用的钥匙串');
    expect(onDisk().apiKey).toBe(KEY);
  });

  it('keychain → file (before a downgrade): plaintext back, entries deleted, recorded as file', async () => {
    const kc = memoryKeychain();
    const v = new CredentialVault(legacy(), { env: NO_FORCE, keychain: kc.factory });
    await v.migrate('keychain');
    expect(await v.migrate('file')).toEqual(ALL);
    expect(onDisk()).toMatchObject({ apiKey: KEY, agent: { forward: { secret: 'whsec_TEST' } }, credentials: { store: 'file' } });
    expect(fs.readFileSync(path.join(dirOf(), 'env'), 'utf-8')).toContain(MODEL);
    expect(kc.entries.size).toBe(0);
  });
});

describe('timeouts (arc-0015 §5.2)', () => {
  it('a keychain call that never answers ends as a CredentialError in time', async () => {
    const started = Date.now();
    await expect(withTimeout(50, '读取钥匙串', () => new Promise(() => undefined))).rejects.toThrow('超时');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('any other failure of the native call becomes a CredentialError too', async () => {
    await expect(withTimeout(1000, '读取钥匙串', async () => Promise.reject(new Error('Platform secure storage failure')))).rejects.toBeInstanceOf(CredentialError);
  });
});

describe('the daily plaintext hint (arc-0015 §3)', () => {
  const at = Date.parse('2026-12-24T00:00:00Z');
  const tty = { env: {}, isTTY: true, platform: 'darwin' as NodeJS.Platform };

  it('once a day, in a terminal, for a data dir from before with plaintext', () => {
    const cfg = cfgOf();
    cfg.update({ apiKey: KEY });
    expect(plaintextHintDue(cfg, { ...tty, now: at })).toBe(true);
    expect(fs.readFileSync(path.join(dirOf(), HINT_FILE), 'utf-8')).toContain('2026-12-24');
    expect(plaintextHintDue(cfg, { ...tty, now: at + 60_000 })).toBe(false);
    expect(plaintextHintDue(cfg, { ...tty, now: at + 25 * 3600_000 })).toBe(true);
  });

  it('never in CI, a Runner child, without a terminal, on Linux without a session bus, or once a store is recorded', () => {
    const cfg = cfgOf();
    cfg.update({ apiKey: KEY });
    expect(plaintextHintDue(cfg, { ...tty, now: at, env: { CI: 'true' } })).toBe(false);
    expect(plaintextHintDue(cfg, { ...tty, now: at, env: { GOOD7OB_PROFILE_LOCK: 'org1-emp42' } })).toBe(false);
    expect(plaintextHintDue(cfg, { ...tty, now: at, isTTY: false })).toBe(false);
    expect(plaintextHintDue(cfg, { ...tty, now: at, platform: 'linux' })).toBe(false);
    cfg.update({ credentials: { store: 'file' } });
    expect(plaintextHintDue(cfg, { ...tty, now: at })).toBe(false);
  });
});
