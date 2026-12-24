/**
 * Credential storage (arc-0015): the key (`apiKey`, a person's or an AI employee's), the webhook secret
 * (`agent.forward.secret`) and a profile's model keys (its `env` file) live in one of three stores:
 *
 *   keychain  macOS Keychain / Windows Credential Manager / Linux Secret Service, via @napi-rs/keyring. Service
 *             `good7ob-cli`, one entry per credential, account `<scope>/<name>` (scope: see flavor.ts
 *             credentialScope; name: `api-key`, `forward-secret`, `env/<NAME>`). config.json keeps only
 *             `credentials: { store, apiKeyHint, names, updatedAt }`, and the env file only what was added by hand.
 *   file      the 0600 config.json / env file, as before: data dirs from before, CI, containers, no keychain.
 *   env       read-only GOOD7OB_API_KEY / GOOD7OB_MCP_KEY, see ApiClient resolveApiKey.
 *
 * Which one (§2.3): GOOD7OB_CREDENTIAL_STORE=keychain|file, else what config.json records, else (a data dir with
 * plaintext from before) the file. A new credential in a data dir with neither goes to the keychain when it
 * works (`auto`), else to the file with one line of notice. Nothing moves by itself: `credentials migrate`.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ConfigService, CredentialsRecord } from './ConfigService';
import { ENV_FILE, PROFILE_LOCK_ENV, readEnvFile, writeEnvFile } from './profile';

export type StoreKind = 'keychain' | 'file';

export const KEYCHAIN_SERVICE = 'good7ob-cli';
export const STORE_ENV = 'GOOD7OB_CREDENTIAL_STORE';
/** Another keychain service name, for tests and manual checks only: they never touch the real entries. */
export const KEYCHAIN_SERVICE_ENV = 'GOOD7OB_KEYCHAIN_SERVICE';

export const API_KEY = 'api-key';
export const FORWARD_SECRET = 'forward-secret';
const ENV_PREFIX = 'env/';
export const envCredential = (name: string) => `${ENV_PREFIX}${name}`;

/** The probe entry is written, read back and deleted within this to decide `auto` (§2.3). */
export const PROBE_TIMEOUT_MS = 2_000;
/** `agent listen` gives up on the keychain after this and exits 7 (§5.2). */
export const LISTEN_TIMEOUT_MS = 10_000;
/** Everything else: long enough for a person to answer the authorization prompt. */
export const DEFAULT_TIMEOUT_MS = 60_000;

export const NO_KEYCHAIN = '本机没有可用的钥匙串';
export const NO_KEYCHAIN_NOTICE = `${NO_KEYCHAIN}，凭据存在 0600 文件里`;
export const REPAIR_HINT = '运行 good7ob credentials repair';

/** A credential that should be there cannot be read: keychain locked, a prompt nobody answers, an entry gone. */
export class CredentialError extends Error {}

/** A `rewrite` that failed after the old entry left the keychain (or may have): the value read before is the only copy. */
export class EntryLost extends CredentialError {}

/** A keychain call that did not answer in time. It may still go through: a prompt answered late, while this process runs. */
export class KeychainTimeout extends CredentialError {}

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- keychain backend

export interface Keychain {
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<boolean>;
}

export type KeychainFactory = (timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<Keychain | undefined>;

type KeyringModule = typeof import('@napi-rs/keyring');
let keyring: Promise<KeyringModule | undefined> | undefined;

/** The native module; `undefined` when it does not load (no prebuilt binary here): the file is used instead. */
function loadKeyring(): Promise<KeyringModule | undefined> {
  return (keyring ??= import('@napi-rs/keyring').then(
    (m) => m,
    () => undefined
  ));
}

/** `run` within `ms`, else a CredentialError; the signal aborts the keychain call. */
export async function withTimeout<T>(ms: number, what: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new KeychainTimeout(`${what}超时（${ms / 1000} 秒）：钥匙串可能锁着，或在等一个没人点的授权框`));
    }, ms);
  });
  try {
    return await Promise.race([run(ac.signal), timeout]);
  } catch (e) {
    throw e instanceof CredentialError ? e : new CredentialError(`${what}失败：${msgOf(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The system keychain through @napi-rs/keyring; Linux is pinned to Secret Service (keyutils loses it on reboot). */
export const nativeKeychain: KeychainFactory = async (timeoutMs, env) => {
  const m = await loadKeyring();
  if (!m) return undefined;
  const service = env[KEYCHAIN_SERVICE_ENV]?.trim() || KEYCHAIN_SERVICE;
  const entry = (account: string) => new m.AsyncEntry(service, account, { linux: { store: 'secret-service' } });
  return {
    get: (a) => withTimeout(timeoutMs, `读取钥匙串条目 ${a} `, (signal) => entry(a).getPassword(signal)),
    set: (a, v) => withTimeout(timeoutMs, `写入钥匙串条目 ${a} `, (signal) => entry(a).setPassword(v, signal)),
    delete: (a) => withTimeout(timeoutMs, `删除钥匙串条目 ${a} `, (signal) => entry(a).deletePassword(signal)),
  };
};

const truthy = (v: string | undefined) => !!v && !/^(0|false|no)$/i.test(v.trim());

/** Docker / Podman: no keychain there, the file it is (the runner image reads it, docker/runner/entrypoint.sh). */
export function inContainer(exists: (p: string) => boolean = fs.existsSync): boolean {
  return exists('/.dockerenv') || exists('/run/.containerenv');
}

/** GOOD7OB_CREDENTIAL_STORE; a value other than keychain / file is an error, never ignored. */
export function forcedStore(env: NodeJS.ProcessEnv): StoreKind | undefined {
  const v = env[STORE_ENV]?.trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'keychain' || v === 'file') return v;
  throw new Error(`${STORE_ENV} 只能是 keychain 或 file，收到: ${env[STORE_ENV]}`);
}

/** Writes, reads back and deletes a probe entry, each step within PROBE_TIMEOUT_MS. */
export async function keychainWorks(factory: KeychainFactory, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const kc = await factory(PROBE_TIMEOUT_MS, env);
    if (!kc) return false;
    const account = `probe/${process.pid}-${Date.now()}`;
    await kc.set(account, 'probe');
    const ok = (await kc.get(account)) === 'probe';
    await kc.delete(account);
    return ok;
  } catch {
    return false;
  }
}

/** `auto` (§2.3 rows 3–4): not in CI, not in a container, the module loads and the probe passes. */
export async function autoStore(factory: KeychainFactory, env: NodeJS.ProcessEnv, container = inContainer()): Promise<StoreKind> {
  if (truthy(env.CI) || container) return 'file';
  return (await keychainWorks(factory, env)) ? 'keychain' : 'file';
}

// ---------------------------------------------------------------- one data dir

export interface Secrets {
  apiKey?: string;
  forwardSecret?: string;
  /** The profile's env file: model keys (every entry counts as a secret). */
  env: Record<string, string>;
}

export interface VaultOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  keychain?: KeychainFactory;
  /** Where the one-line notice goes when `auto` picks the file; default stderr. */
  notice?: (line: string) => void;
  /** Container check for `auto` (tests). */
  container?: boolean;
}

export const hintOf = (key: string | undefined) => (key ? `…${key.slice(-4)}` : '');

const toEntries = (s: Partial<Secrets>): Array<[string, string]> => [
  ...(s.apiKey ? ([[API_KEY, s.apiKey]] as Array<[string, string]>) : []),
  ...(s.forwardSecret ? ([[FORWARD_SECRET, s.forwardSecret]] as Array<[string, string]>) : []),
  ...Object.entries(s.env ?? {}).map(([k, v]) => [envCredential(k), v] as [string, string]),
];

/** The inverse of toEntries, on top of `env` (env entries added to the file by hand). */
const toSecrets = (entries: Array<[string, string]>, env: Record<string, string>): Secrets =>
  entries.reduce<Secrets>((out, [name, v]) => {
    if (name === API_KEY) return { ...out, apiKey: v };
    if (name === FORWARD_SECRET) return { ...out, forwardSecret: v };
    if (name.startsWith(ENV_PREFIX)) return { ...out, env: { ...out.env, [name.slice(ENV_PREFIX.length)]: v } };
    return out;
  }, { env: { ...env } });

/** The credentials of one data dir (a ConfigService: the default one, a dev clone's or a profile's). */
export class CredentialVault {
  constructor(readonly cfg: ConfigService, private readonly o: VaultOptions = {}) {}

  private get env(): NodeJS.ProcessEnv {
    return this.o.env ?? process.env;
  }

  private get factory(): KeychainFactory {
    return this.o.keychain ?? nativeKeychain;
  }

  private record(): CredentialsRecord | undefined {
    const r = this.cfg.get('credentials');
    return r && typeof r === 'object' ? r : undefined;
  }

  /** `<scope>/<name>`, the keychain account of a credential. */
  account(name: string): string {
    return `${this.cfg.credentialScope()}/${name}`;
  }

  private async keychain(timeoutMs = this.o.timeoutMs ?? DEFAULT_TIMEOUT_MS): Promise<Keychain> {
    const kc = await this.factory(timeoutMs, this.env);
    if (!kc) throw new CredentialError('钥匙串不可用：@napi-rs/keyring 在这台机器上加载不了');
    return kc;
  }

  /** What config.json records, `file` for a data dir from before. */
  recordedStore(): StoreKind {
    return this.record()?.store ?? 'file';
  }

  /** Where credentials are read from: GOOD7OB_CREDENTIAL_STORE, else recorded, else the file. */
  store(): StoreKind {
    return forcedStore(this.env) ?? this.recordedStore();
  }

  /** Credentials in the keychain (from config.json, nothing read). */
  keychainNames(): string[] {
    return this.recordedStore() === 'keychain' ? [...(this.record()?.names ?? [])] : [];
  }

  private fileSecrets(): Secrets {
    const agent = this.cfg.get('agent') ?? {};
    return {
      apiKey: String(this.cfg.get('apiKey') ?? '') || undefined,
      forwardSecret: agent.forward?.secret ? String(agent.forward.secret) : undefined,
      env: readEnvFile(this.cfg.directory()),
    };
  }

  /** Plaintext in config.json / the env file (what `migrate` moves). */
  hasPlaintext(): boolean {
    return toEntries(this.fileSecrets()).length > 0;
  }

  /** Is there a key, without reading the keychain (setup / service readiness checks). */
  hasApiKey(): boolean {
    return this.store() === 'keychain' ? this.keychainNames().includes(API_KEY) : !!this.fileSecrets().apiKey;
  }

  /** `…abcd`, without reading the keychain. */
  apiKeyHint(): string {
    return this.store() === 'keychain' ? this.record()?.apiKeyHint ?? '' : hintOf(this.fileSecrets().apiKey);
  }

  /** One credential, `undefined` when there is none; a recorded keychain entry that cannot be read throws. */
  async get(name: string): Promise<string | undefined> {
    if (this.store() === 'file') return toEntries(this.fileSecrets()).find(([n]) => n === name)?.[1];
    if (!this.keychainNames().includes(name)) return undefined;
    const v = await (await this.keychain()).get(this.account(name));
    if (v == null) throw new CredentialError(`钥匙串里找不到 ${this.account(name)}（条目被删了？）：${REPAIR_HINT}`);
    return v;
  }

  /** Everything this data dir holds; with the keychain, env entries added to the file by hand come too. */
  async readAll(): Promise<Secrets> {
    if (this.store() === 'file') return this.fileSecrets();
    const entries: Array<[string, string]> = [];
    for (const name of this.keychainNames()) {
      const v = await this.get(name);
      if (v !== undefined) entries.push([name, v]);
    }
    return toSecrets(entries, readEnvFile(this.cfg.directory()));
  }

  /** The store a new credential goes to (§2.3), and whether to record that choice. */
  private async targetStore(): Promise<{ store: StoreKind; pin: boolean }> {
    const forced = forcedStore(this.env);
    if (forced === 'keychain' && !(await keychainWorks(this.factory, this.env))) {
      throw new CredentialError(`${STORE_ENV}=keychain，但${NO_KEYCHAIN}（或探测失败），不退回文件`);
    }
    if (forced) return { store: forced, pin: !this.record() && !this.hasPlaintext() };
    const recorded = this.record()?.store;
    if (recorded) return { store: recorded, pin: false };
    if (this.hasPlaintext()) return { store: 'file', pin: false };
    const store = await autoStore(this.factory, this.env, this.o.container);
    if (store === 'file') (this.o.notice ?? ((l) => console.error(l)))(NO_KEYCHAIN_NOTICE);
    return { store, pin: true };
  }

  /**
   * Stores credentials (the others kept) and returns where. Keychain: every entry written and read back before
   * config.json records it; a failure leaves config.json as it was.
   */
  async write(patch: Partial<Secrets>): Promise<StoreKind> {
    const { store, pin } = await this.targetStore();
    if (store === 'file') {
      this.writeFile(patch, pin);
      return 'file';
    }
    const entries = toEntries(patch);
    await this.copyToKeychain(entries, false);
    this.recordKeychain(entries.map(([n]) => n), patch.apiKey);
    this.dropFromEnvFile(Object.keys(patch.env ?? {}));
    return 'keychain';
  }

  private writeFile(patch: Partial<Secrets>, pin: boolean): void {
    const agent = this.cfg.get('agent') ?? {};
    this.cfg.update({
      ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
      ...(patch.forwardSecret !== undefined ? { agent: { ...agent, forward: { ...(agent.forward ?? {}), secret: patch.forwardSecret } } } : {}),
      ...(pin ? { credentials: { store: 'file' as const, updatedAt: new Date().toISOString() } } : {}),
    });
    if (patch.env && Object.keys(patch.env).length) writeEnvFile(this.cfg.directory(), patch.env);
  }

  /** Writes and reads back each entry; with `rollback`, a failure deletes the ones written in this call. */
  private async copyToKeychain(entries: Array<[string, string]>, rollback: boolean): Promise<void> {
    const kc = await this.keychain();
    const written: string[] = [];
    try {
      for (const [name, value] of entries) {
        await kc.set(this.account(name), value);
        written.push(name);
        if ((await kc.get(this.account(name))) !== value) throw new CredentialError(`写入钥匙串后读回不一致：${this.account(name)}`);
      }
    } catch (e) {
      if (rollback) for (const name of written) await kc.delete(this.account(name)).catch(() => undefined);
      throw e;
    }
  }

  /** config.json after a keychain write: names and hint recorded, no plaintext of those credentials left. */
  private recordKeychain(added: string[], apiKey: string | undefined): void {
    const before = this.record();
    const agent = this.cfg.get('agent') ?? {};
    const names = [...new Set([...this.keychainNames(), ...added])].sort();
    const dropForward = names.includes(FORWARD_SECRET) && agent.forward?.secret !== undefined;
    this.cfg.update({
      apiKey: names.includes(API_KEY) ? undefined : this.cfg.get('apiKey'),
      ...(dropForward ? { agent: { ...agent, forward: { ...agent.forward, secret: undefined } } } : {}),
      credentials: {
        store: 'keychain',
        apiKeyHint: apiKey !== undefined ? hintOf(apiKey) : before?.apiKeyHint,
        names,
        updatedAt: new Date().toISOString(),
      },
    });
  }

  /** Removes these names from the env file; deletes the file when nothing is left. */
  private dropFromEnvFile(names: string[]): void {
    if (!names.length) return;
    const dir = this.cfg.directory();
    const rest = Object.fromEntries(Object.entries(readEnvFile(dir)).filter(([k]) => !names.includes(k)));
    fs.rmSync(path.join(dir, ENV_FILE), { force: true });
    if (Object.keys(rest).length) writeEnvFile(dir, rest);
  }

  /** `config clear-credentials` / `reset`: the key in the file, and every keychain entry of this data dir. */
  async clear(): Promise<void> {
    const names = this.keychainNames();
    if (names.length) {
      const kc = await this.keychain();
      for (const name of names) await kc.delete(this.account(name));
    }
    this.cfg.update({ apiKey: '', credentials: undefined });
  }

  /** What `migrate(to)` would move, names only, nothing read from the keychain (`--dry-run`). */
  movable(to: StoreKind): string[] {
    if (this.recordedStore() === to) return [];
    return to === 'keychain' ? toEntries(this.fileSecrets()).map(([n]) => n) : this.keychainNames();
  }

  /**
   * `credentials repair` (§5.2): deletes and writes the entry again, so the keychain trusts the node running now
   * (an entry made by another node build asks for permission on every read). `EntryLost` once the old entry is (or
   * may be) gone; any other failure left the entry in the keychain as it was. `KeychainTimeout`: the delete timed
   * out with the entry still there, for now (its prompt may be answered later: look again before leaving).
   */
  async rewrite(name: string, value: string): Promise<void> {
    const kc = await this.keychain();
    const account = this.account(name);
    try {
      await kc.delete(account);
    } catch (e) {
      // fix: #163 https://github.com/good7ob/g7b-cli/pull/163 (R1: a failed delete changed nothing; read back to be sure)
      if ((await kc.get(account).catch(() => undefined)) === value) {
        // fix: #165 https://github.com/good7ob/g7b-cli/pull/165#issuecomment-8016351459 (a delete that timed out may still go through later)
        if (e instanceof KeychainTimeout) throw new KeychainTimeout(`删除 ${account} 超时，条目眼下还在钥匙串里（${msgOf(e)}）`);
        throw new CredentialError(`删除 ${account} 失败，条目仍在钥匙串里，没有改动（${msgOf(e)}）`);
      }
      throw new EntryLost(`删除 ${account} 报错，读回时已不在钥匙串里或读不到（${msgOf(e)}）`);
    }
    try {
      await this.copyToKeychain([[name, value]], false);
    } catch (e) {
      // fix: #162 https://github.com/good7ob/g7b-cli/pull/162#issuecomment-8010684452 (S1: say the old entry is gone)
      throw new EntryLost(`旧条目 ${account} 已删，新条目没写进去：${msgOf(e)}`);
    }
    this.recordKeychain([name], name === API_KEY ? value : undefined);
  }

  /**
   * `credentials repair` after a rewrite lost an entry (`EntryLost`): the credentials it read go to the 0600
   * files as `migrate --to file` does (written and read back first), and only those entries leave the keychain.
   */
  async fallBackToFile(read: Array<[string, string]>): Promise<void> {
    await this.toFile(toSecrets(read, readEnvFile(this.cfg.directory())), read, read.map(([n]) => n));
  }

  /**
   * `credentials migrate` for this data dir (§3): every credential copied and read back, then config.json and the
   * env file rewritten. A failure before that removes what was written and leaves the data dir as it was.
   * Returns the credentials moved (empty: already there, or nothing to move).
   */
  async migrate(to: StoreKind): Promise<string[]> {
    if (this.recordedStore() === to) return [];
    // read where they really are, whatever GOOD7OB_CREDENTIAL_STORE says
    const secrets = await new CredentialVault(this.cfg, { ...this.o, env: { ...this.env, [STORE_ENV]: '' } }).readAll();
    const entries = toEntries(secrets);
    if (to === 'keychain') {
      if (!(await keychainWorks(this.factory, this.env))) throw new CredentialError(`${NO_KEYCHAIN}（或探测失败）`);
      await this.copyToKeychain(entries, true);
      this.recordKeychain(entries.map(([n]) => n), secrets.apiKey);
      if (this.onDisk().credentials?.store !== 'keychain') {
        // ConfigService.saveConfig only warns: the plaintext is still there, so the copies go
        const kc = await this.keychain();
        for (const [name] of entries) await kc.delete(this.account(name)).catch(() => undefined);
        throw new CredentialError(`${this.cfg.directory()}/config.json 没写进去，已删掉刚写入钥匙串的条目，原样不动`);
      }
      this.dropFromEnvFile(Object.keys(secrets.env));
      return entries.map(([n]) => n);
    }
    return this.toFile(secrets, entries);
  }

  private onDisk(): Record<string, any> {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.cfg.directory(), 'config.json'), 'utf-8'));
    } catch {
      return {};
    }
  }

  /** Keychain → file: the file written and read back first; the keychain entries (`drop`) are deleted last. */
  private async toFile(secrets: Secrets, entries: Array<[string, string]>, drop = this.keychainNames()): Promise<string[]> {
    const agent = this.cfg.get('agent') ?? {};
    if (Object.keys(secrets.env).length) writeEnvFile(this.cfg.directory(), secrets.env);
    this.cfg.update({
      apiKey: secrets.apiKey ?? '',
      ...(secrets.forwardSecret ? { agent: { ...agent, forward: { ...(agent.forward ?? {}), secret: secrets.forwardSecret } } } : {}),
      credentials: { store: 'file', updatedAt: new Date().toISOString() },
    });
    const onDisk = this.onDisk();
    if ((onDisk.apiKey || undefined) !== secrets.apiKey || onDisk.credentials?.store !== 'file') {
      throw new CredentialError(`${this.cfg.directory()}/config.json 写入后读回不一致，钥匙串里的条目保留`);
    }
    const kc = await this.keychain();
    for (const name of drop) await kc.delete(this.account(name)).catch(() => undefined);
    return entries.map(([n]) => n);
  }
}

export interface CredentialState {
  credentialStore: StoreKind;
  credentialReadable: boolean;
  credentialError?: string;
  apiKeyHint: string;
}

/** For `agent status` / `service status` / `credentials status --json` (arc-0015 §4): can the key be read now. */
export async function credentialState(v: CredentialVault, timeoutMs = LISTEN_TIMEOUT_MS): Promise<CredentialState> {
  const base = { credentialStore: v.store(), apiKeyHint: v.apiKeyHint() };
  try {
    const key = await withTimeout(timeoutMs, '读取 Key', () => v.get(API_KEY));
    return key ? { ...base, credentialReadable: true } : { ...base, credentialReadable: false, credentialError: '没有 Key' };
  } catch (e) {
    return { ...base, credentialReadable: false, credentialError: msgOf(e) };
  }
}

/** A raw config.json (read without ConfigService) holds a key: plaintext, or recorded in the keychain. */
export function recordHasApiKey(raw: Record<string, any>): boolean {
  return !!raw.apiKey || (raw.credentials?.store === 'keychain' && Array.isArray(raw.credentials.names) && raw.credentials.names.includes(API_KEY));
}

// ---------------------------------------------------------------- the daily hint (§3)

export const PLAINTEXT_HINT = '[good7ob] 凭据还是明文，运行 good7ob credentials migrate 改存钥匙串';
export const HINT_FILE = 'credentials-hint-at';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether to say PLAINTEXT_HINT now: a person at a terminal (not CI, not a container, not a Runner child), on a
 * machine that can have a keychain, a data dir from before with plaintext, and not said in the last day. Records
 * the time when it says yes. Best effort: never throws.
 */
export function plaintextHintDue(
  cfg: ConfigService,
  o: { env?: NodeJS.ProcessEnv; isTTY?: boolean; now?: number; platform?: NodeJS.Platform } = {}
): boolean {
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now();
  try {
    if (!(o.isTTY ?? process.stderr.isTTY) || truthy(env.CI) || env[PROFILE_LOCK_ENV]?.trim() || inContainer()) return false;
    if ((o.platform ?? process.platform) === 'linux' && !env.DBUS_SESSION_BUS_ADDRESS) return false; // no Secret Service
    if (cfg.get('credentials') || !new CredentialVault(cfg, { env }).hasPlaintext()) return false;
    const file = path.join(cfg.directory(), HINT_FILE);
    const last = fs.existsSync(file) ? Date.parse(fs.readFileSync(file, 'utf-8').trim()) : NaN;
    if (now - last < DAY_MS) return false;
    fs.writeFileSync(file, `${new Date(now).toISOString()}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

