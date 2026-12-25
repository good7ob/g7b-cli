import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../../../services/ConfigService';
import { CredentialVault } from '../../../services/credentials';
import { PROFILE_LOCK_ENV } from '../../../services/profile';
import { readStdinLine, tokenArg } from '../../../utils/secretInput';
import { runCli } from '../../../utils/__tests__/cliHarness';
import { AsyncEntry, fakeEntries, fakeEntry, fakeFaults, fakeOps, keyOf, resetFakeKeyring } from '../../../__tests__/fakeKeyring';
import { allTargets, describeMigrate, describeRow, migrateTargets, registerCredentialsCommands, repair, statusRows } from '../index';

// the shared ConfigService (via the commands) must never read the real ~/.good7ob*
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

const KEY = 'g7k_TEST_EMPLOYEE_KEY_000000abcd';

let home: string;
const profileDir = (p: string) => path.join(home, '.good7ob-profiles', p);
const writeProfile = (p: string, cfg: Record<string, unknown>) => {
  fs.mkdirSync(profileDir(p), { recursive: true });
  fs.writeFileSync(path.join(profileDir(p), 'config.json'), JSON.stringify(cfg));
};
const onDisk = (p: string) => JSON.parse(fs.readFileSync(path.join(profileDir(p), 'config.json'), 'utf-8'));

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-credcmd-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  resetFakeKeyring();
  vi.restoreAllMocks();
});

describe('credentials status (0.6.0)', () => {
  it('a data dir on the 0600 files is fine as it is: no warning, no hint to move into the keychain', async () => {
    writeProfile('org1-emp1', { apiKey: KEY });
    const [row] = await statusRows(allTargets(home, {}).filter((t) => t.profile));
    expect(row).toMatchObject({ profile: 'org1-emp1', credentialStore: 'file', credentialReadable: true, plaintext: true });
    const text = describeRow(row);
    expect(text).toContain('存在: 文件 …abcd，能读到');
    expect(text).not.toContain('!');
    expect(text).not.toContain('钥匙串');
  });
});

describe('credentials migrate --all', () => {
  it('this install and every profile (not the host-id file); in a Runner child only the locked one', () => {
    writeProfile('org1-emp1', { apiKey: KEY });
    writeProfile('org1-emp2', { apiKey: KEY });
    fs.writeFileSync(path.join(home, '.good7ob-profiles', 'host-id'), 'h-1\n');
    expect(allTargets(home, {}).map((t) => t.profile)).toEqual([undefined, 'org1-emp1', 'org1-emp2']);
    expect(allTargets(home, { GOOD7OB_PROFILE_LOCK: 'org1-emp1', GOOD7OB_PROFILE: 'org1-emp1' })).toHaveLength(1);
  });

  it('dry run names what would move and touches nothing; the real run moves each data dir and says what next', async () => {
    writeProfile('org1-emp1', { apiKey: KEY });
    fs.writeFileSync(path.join(profileDir('org1-emp1'), 'env'), 'ANTHROPIC_API_KEY=sk-ant-TEST\n', { mode: 0o600 });
    const targets = allTargets(home, {}).filter((t) => t.profile);

    const dry = await migrateTargets(targets, 'keychain', true);
    expect(dry).toEqual([expect.objectContaining({ profile: 'org1-emp1', ok: true, moved: ['api-key', 'env/ANTHROPIC_API_KEY'], apiKeyHint: '…abcd' })]);
    expect(describeMigrate(dry, 'keychain', true)).toContain('演练');
    expect(fakeEntries.size).toBe(0);
    expect(onDisk('org1-emp1').apiKey).toBe(KEY);

    const rows = await migrateTargets(targets, 'keychain', false);
    expect(rows[0]).toMatchObject({ ok: true, moved: ['api-key', 'env/ANTHROPIC_API_KEY'] });
    expect(fakeEntry('good7ob-cli', 'profile:org1-emp1/api-key')).toBe(KEY);
    expect(onDisk('org1-emp1').apiKey).toBeUndefined();
    const text = describeMigrate(rows, 'keychain', false);
    expect(text).toContain('搬完 1 个，失败 0 个');
    expect(text).toContain('good7ob service install --profile org1-emp1');
    expect(text).toContain('credentials migrate --to file');
    expect(text).not.toContain(KEY);
  });

  it('inside a Runner child (GOOD7OB_PROFILE_LOCK) --all is refused before anything is read or written', async () => {
    writeProfile('org1-emp1', { apiKey: KEY });
    process.env[PROFILE_LOCK_ENV] = 'org1-emp1';
    try {
      const r = await runCli(registerCredentialsCommands, ['credentials', 'migrate', '--all']);
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(`agent listen 启动（${PROFILE_LOCK_ENV}）`);
    } finally {
      delete process.env[PROFILE_LOCK_ENV];
    }
    expect(fakeOps).toEqual([]);
    expect(onDisk('org1-emp1').apiKey).toBe(KEY);
  });
});

describe('credentials repair', () => {
  it('re-writes the entries it can read; asks for a key it cannot; the listen error is cleared', async () => {
    writeProfile('org1-emp1', { credentials: { store: 'keychain', apiKeyHint: '…0000', names: ['api-key', 'env/ANTHROPIC_API_KEY'] } });
    await new AsyncEntry('good7ob-cli', 'profile:org1-emp1/env/ANTHROPIC_API_KEY').setPassword('sk-ant-TEST');
    fs.writeFileSync(path.join(profileDir('org1-emp1'), 'listen-status.json'), JSON.stringify({ credentialErrorAt: '2026-12-24T01:00:00Z' }));
    fakeOps.length = 0;
    const asked: string[] = [];
    const logs: string[] = [];
    const t = { profile: 'org1-emp1', cfg: new ConfigService({ profile: 'org1-emp1', homeDir: home }) };
    const failed = await repair(t, async (q) => (asked.push(q), KEY), (m) => logs.push(m));
    expect(failed).toBe(0);
    expect(asked).toHaveLength(1); // the key was gone: asked once
    // each entry deleted, then written again by the node running now (§5.2: a re-write alone keeps the old trust)
    expect(fakeOps).toEqual([
      'delete profile:org1-emp1/api-key',
      'set profile:org1-emp1/api-key',
      'delete profile:org1-emp1/env/ANTHROPIC_API_KEY',
      'set profile:org1-emp1/env/ANTHROPIC_API_KEY',
    ]);
    expect(fakeEntry('good7ob-cli', 'profile:org1-emp1/api-key')).toBe(KEY);
    expect(onDisk('org1-emp1').credentials.apiKeyHint).toBe('…abcd');
    expect(JSON.parse(fs.readFileSync(path.join(profileDir('org1-emp1'), 'listen-status.json'), 'utf-8')).credentialErrorAt).toBeUndefined();
    expect(logs.join('\n')).toContain('service install --profile org1-emp1');
    expect(logs.join('\n')).not.toContain(KEY);
    const vault = new CredentialVault(new ConfigService({ profile: 'org1-emp1', homeDir: home }), { env: { GOOD7OB_CREDENTIAL_STORE: '' } });
    expect(await vault.get('env/ANTHROPIC_API_KEY')).toBe('sk-ant-TEST');
  });

  it('a write failing right after its delete loses nothing: what was read goes to the 0600 files, the rest still runs, and it says so', async () => {
    const acct = (n: string) => `profile:org1-emp1/${n}`;
    writeProfile('org1-emp1', {
      agent: { forward: { url: 'https://hook.test' } },
      credentials: { store: 'keychain', apiKeyHint: '…abcd', names: ['api-key', 'env/ANTHROPIC_API_KEY', 'forward-secret'] },
    });
    await new AsyncEntry('good7ob-cli', acct('api-key')).setPassword(KEY);
    await new AsyncEntry('good7ob-cli', acct('env/ANTHROPIC_API_KEY')).setPassword('sk-ant-TEST');
    await new AsyncEntry('good7ob-cli', acct('forward-secret')).setPassword('whsec_TEST');
    fakeFaults.failSet.add(acct('api-key')); // its delete works, the new write does not
    const logs: string[] = [];
    const t = { profile: 'org1-emp1', cfg: new ConfigService({ profile: 'org1-emp1', homeDir: home }) };
    const failed = await repair(t, async () => '', (m) => logs.push(m));
    expect(failed).toBe(1);
    const text = logs.join('\n');
    expect(text).toContain(`旧条目 ${acct('api-key')} 已删`);
    expect(text).toContain(`✓ 已重写 ${acct('forward-secret')}`); // the entries after it still ran
    expect(text).toContain('0600 文件');
    expect(text).toContain('credentials migrate --profile org1-emp1');
    expect(text).not.toContain(KEY);
    // nothing lost: everything read is in the files, the data dir recorded as file, its entries out of the keychain
    expect(onDisk('org1-emp1')).toMatchObject({ apiKey: KEY, agent: { forward: { url: 'https://hook.test', secret: 'whsec_TEST' } }, credentials: { store: 'file' } });
    expect(fs.readFileSync(path.join(profileDir('org1-emp1'), 'env'), 'utf-8')).toBe('ANTHROPIC_API_KEY=sk-ant-TEST\n');
    expect(fs.statSync(path.join(profileDir('org1-emp1'), 'config.json')).mode & 0o777).toBe(0o600);
    expect([...fakeEntries.keys()].filter((k) => k.includes('org1-emp1'))).toEqual([]);
    const vault = new CredentialVault(new ConfigService({ profile: 'org1-emp1', homeDir: home }), { env: { GOOD7OB_CREDENTIAL_STORE: '' } });
    expect(await vault.readAll()).toEqual({ apiKey: KEY, forwardSecret: 'whsec_TEST', env: { ANTHROPIC_API_KEY: 'sk-ant-TEST' } });
  });

  // fix: #163 https://github.com/good7ob/g7b-cli/pull/163 (R1: a failed delete changed nothing, so nothing goes to the files)
  describe('when a delete or a read fails', () => {
    const acct = (n: string) => `profile:org1-emp1/${n}`;
    const target = () => ({ profile: 'org1-emp1', cfg: new ConfigService({ profile: 'org1-emp1', homeDir: home }) });
    const seed = async () => {
      writeProfile('org1-emp1', {
        agent: { forward: { url: 'https://hook.test' } },
        credentials: { store: 'keychain', apiKeyHint: '…abcd', names: ['api-key', 'forward-secret'] },
      });
      await new AsyncEntry('good7ob-cli', acct('api-key')).setPassword(KEY);
      await new AsyncEntry('good7ob-cli', acct('forward-secret')).setPassword('whsec_TEST');
      fs.writeFileSync(path.join(profileDir('org1-emp1'), 'listen-status.json'), JSON.stringify({ credentialErrorAt: '2026-12-24T01:00:00Z' }));
      fakeOps.length = 0;
    };
    const listenErrorAt = () => JSON.parse(fs.readFileSync(path.join(profileDir('org1-emp1'), 'listen-status.json'), 'utf-8')).credentialErrorAt;
    // a prompt nobody answers in time: the 60 s timers fire at once (and are recorded), so the test does not wait
    const timersFireAtOnce = () => {
      const realSetTimeout = global.setTimeout;
      const armed: number[] = [];
      vi.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => (armed.push(ms ?? 0), realSetTimeout(fn, 0))) as never);
      return armed;
    };
    /** The first api-key delete never answers (its prompt left open); `later` runs when the next delete starts, repair still going. */
    const deleteTimesOut = (later: () => void) => {
      const realDelete = AsyncEntry.prototype.deletePassword;
      let open = true;
      vi.spyOn(AsyncEntry.prototype, 'deletePassword').mockImplementation(async function (this: AsyncEntry) {
        if (open && (this as unknown as { account: string }).account === acct('api-key')) {
          open = false;
          return new Promise<boolean>(() => undefined);
        }
        later();
        return realDelete.call(this);
      });
    };

    it('a delete that fails leaves that entry in the keychain, writes no plaintext, says so, and the next entry still runs', async () => {
      await seed();
      fakeFaults.failDelete.add(acct('api-key'));
      const logs: string[] = [];
      expect(await repair(target(), async () => '', (m) => logs.push(m))).toBe(1);
      const text = logs.join('\n');
      expect(text).toContain(`删除 ${acct('api-key')} 失败，条目仍在钥匙串里`);
      expect(text).toContain(`✓ 已重写 ${acct('forward-secret')}`);
      expect(text).not.toContain('0600');
      expect(text).not.toContain('已删');
      expect(fakeEntry('good7ob-cli', acct('api-key'))).toBe(KEY);
      expect(fakeEntry('good7ob-cli', acct('forward-secret'))).toBe('whsec_TEST');
      const disk = onDisk('org1-emp1');
      expect(disk.apiKey).toBeUndefined();
      expect(disk.agent.forward.secret).toBeUndefined();
      expect(disk.credentials).toMatchObject({ store: 'keychain', names: ['api-key', 'forward-secret'] });
      expect(fs.existsSync(path.join(profileDir('org1-emp1'), 'env'))).toBe(false);
      // that entry is not fixed: no "service install" next, the listen error stays
      expect(text).not.toContain('service install');
      expect(logs[logs.length - 1]).toContain('重新运行 good7ob credentials repair --profile org1-emp1');
      expect(listenErrorAt()).toBe('2026-12-24T01:00:00Z');
    });

    // fix: #165 https://github.com/good7ob/g7b-cli/pull/165#issuecomment-8016351459 (a delete prompt answered after the timeout still deletes)
    it.each([
      ['is gone', () => void fakeEntries.delete(keyOf('good7ob-cli', acct('api-key')))],
      ['cannot be read', () => void fakeFaults.failGet.add(acct('api-key'))],
    ])('a delete that timed out but went through later (the entry %s when looked at again) loses nothing: the data dir goes to the 0600 files', async (_, later) => {
      await seed();
      const armed = timersFireAtOnce();
      deleteTimesOut(later);
      const logs: string[] = [];
      expect(await repair(target(), async () => '', (m) => logs.push(m))).toBe(1);
      expect(armed).toContain(60_000);
      const text = logs.join('\n');
      expect(text).toContain(`删除 ${acct('api-key')} 超时，条目眼下还在钥匙串里`);
      expect(text).toContain(`✓ 已重写 ${acct('forward-secret')}`);
      expect(text).toContain(`${acct('api-key')} 删除超时之后已不在钥匙串里或读不到`);
      expect(text).toContain('0600 文件');
      expect(text).not.toContain(KEY);
      expect(onDisk('org1-emp1')).toMatchObject({ apiKey: KEY, agent: { forward: { secret: 'whsec_TEST' } }, credentials: { store: 'file' } });
      const vault = new CredentialVault(new ConfigService({ profile: 'org1-emp1', homeDir: home }), { env: { GOOD7OB_CREDENTIAL_STORE: '' } });
      expect(await vault.readAll()).toEqual({ apiKey: KEY, forwardSecret: 'whsec_TEST', env: {} });
    });

    it('a delete that timed out and stays unanswered leaves the entry in the keychain, writes no plaintext, and says to close the prompt', async () => {
      await seed();
      timersFireAtOnce();
      deleteTimesOut(() => undefined);
      const logs: string[] = [];
      expect(await repair(target(), async () => '', (m) => logs.push(m))).toBe(1);
      const text = logs.join('\n');
      expect(text).toContain(`删除 ${acct('api-key')} 超时，条目眼下还在钥匙串里`);
      expect(text).toContain('先点「拒绝」');
      expect(text).not.toContain('0600');
      expect(text).not.toContain('service install');
      expect(logs[logs.length - 1]).toContain('重新运行 good7ob credentials repair --profile org1-emp1');
      expect(fakeEntry('good7ob-cli', acct('api-key'))).toBe(KEY);
      expect(fakeEntry('good7ob-cli', acct('forward-secret'))).toBe('whsec_TEST');
      const disk = onDisk('org1-emp1');
      expect(disk.apiKey).toBeUndefined();
      expect(disk.agent.forward.secret).toBeUndefined();
      expect(disk.credentials).toMatchObject({ store: 'keychain', names: ['api-key', 'forward-secret'] });
      expect(listenErrorAt()).toBe('2026-12-24T01:00:00Z');
    });

    it('a delete that errors but did remove the entry counts as lost: what was read goes to the 0600 files', async () => {
      await seed();
      const realDelete = AsyncEntry.prototype.deletePassword;
      vi.spyOn(AsyncEntry.prototype, 'deletePassword').mockImplementation(async function (this: AsyncEntry) {
        await realDelete.call(this);
        throw new Error('timed out (test)');
      });
      const logs: string[] = [];
      expect(await repair(target(), async () => '', (m) => logs.push(m))).toBe(2);
      const text = logs.join('\n');
      expect(text).toContain('0600 文件');
      expect(text).toContain('钥匙串里的这些条目不再使用');
      expect(text).not.toContain('钥匙串写入失败'); // nothing failed to write here
      expect(listenErrorAt()).toBeUndefined();
      expect(onDisk('org1-emp1')).toMatchObject({ apiKey: KEY, agent: { forward: { secret: 'whsec_TEST' } }, credentials: { store: 'file' } });
    });

    it('an entry it cannot read stays in the keychain when the rest goes to the 0600 files', async () => {
      await seed();
      fakeFaults.failGet.add(acct('api-key'));
      fakeFaults.failSet.add(acct('forward-secret')); // deleted, then not written: the dir moves to the files
      const logs: string[] = [];
      expect(await repair(target(), async () => '', (m) => logs.push(m))).toBe(2);
      expect(onDisk('org1-emp1')).toMatchObject({ agent: { forward: { secret: 'whsec_TEST' } }, credentials: { store: 'file' } });
      expect(fakeEntry('good7ob-cli', acct('api-key'))).toBe(KEY);
      expect(fakeOps).not.toContain(`delete ${acct('api-key')}`);
      expect(fakeEntry('good7ob-cli', acct('forward-secret'))).toBeUndefined();
    });
  });

  it('a data dir on the file needs nothing', async () => {
    writeProfile('org1-emp1', { apiKey: KEY });
    const logs: string[] = [];
    expect(await repair({ profile: 'org1-emp1', cfg: new ConfigService({ profile: 'org1-emp1', homeDir: home }) }, async () => '', (m) => logs.push(m))).toBe(0);
    expect(logs[0]).toContain('不需要修复');
  });
});

describe('secrets off the command line (arc-0015 §4)', () => {
  it('--token-stdin reads the first non-empty line; exactly one of argument and stdin', async () => {
    expect(await tokenArg(undefined, true, Readable.from(['\n  g7e_TOKEN \nmore\n']))).toBe('g7e_TOKEN');
    expect(await tokenArg('g7e_ARG', undefined)).toBe('g7e_ARG');
    await expect(tokenArg('g7e_ARG', true, Readable.from(['x']))).rejects.toThrow('二选一');
    await expect(tokenArg(undefined, undefined)).rejects.toThrow('缺少令牌');
    expect(await readStdinLine(Readable.from([]))).toBe('');
  });
});
