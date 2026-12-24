/**
 * `good7ob credentials status | migrate | repair` (arc-0015 §3, §4, §5.2): where each data dir keeps its
 * credentials, moving them between the system keychain and the 0600 files, and re-writing keychain entries a
 * Runner can no longer read. Never prints a credential, only `…abcd`.
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import configService, { ConfigService } from '../../services/ConfigService';
import { API_KEY, CredentialState, CredentialVault, EntryLost, KeychainTimeout, REPAIR_HINT, STORE_ENV, StoreKind, credentialState } from '../../services/credentials';
import { PROFILES_DIR, PROFILE_LOCK_ENV, activeProfile, normalizeProfile, profileOption } from '../../services/profile';
import { updateListenStatus } from '../agent/listenStatus';
import { readSecret } from '../setup/index';

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fail(prefix: string, e: unknown): never {
  console.error(`✗ ${prefix}: ${msgOf(e)}`);
  process.exit(1);
}

export interface Target {
  /** Profile name; undefined = this install's own data dir. */
  profile?: string;
  cfg: ConfigService;
}

/** This install's own data dir and every profile under ~/.good7ob-profiles (only the locked one in a Runner child). */
export function allTargets(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): Target[] {
  if (env[PROFILE_LOCK_ENV]?.trim()) return [{ profile: activeProfile(env), cfg: configService }];
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.join(home, PROFILES_DIR)).sort();
  } catch {
    /* no profiles */
  }
  const profiles = names.flatMap((n) => {
    try {
      const name = normalizeProfile(n);
      return fs.existsSync(path.join(home, PROFILES_DIR, name, 'config.json')) ? [name] : [];
    } catch {
      return []; // host-id and other files
    }
  });
  return [
    { cfg: new ConfigService({ profile: null, homeDir: home }) },
    ...profiles.map((profile) => ({ profile, cfg: new ConfigService({ profile, homeDir: home }) })),
  ];
}

/** `--all`, `--profile <name>` or (neither) the active data dir. */
function targetsOf(opts: { all?: boolean; profile?: string }): Target[] {
  if (opts.all && opts.profile !== undefined) throw new Error('--all 和 --profile 只能用一个');
  if (opts.all) {
    if (process.env[PROFILE_LOCK_ENV]?.trim()) throw new Error(`这个进程由 agent listen 启动（${PROFILE_LOCK_ENV}），不能处理别的配置档`);
    return allTargets();
  }
  if (opts.profile !== undefined) {
    const profile = profileOption(opts.profile);
    return [{ profile, cfg: new ConfigService({ profile: profile ?? null }) }];
  }
  return [{ profile: activeProfile(), cfg: configService }];
}

const label = (t: { profile?: string }) => (t.profile ? `配置档 ${t.profile}` : '默认数据目录');
const storeLabel = (s: StoreKind) => (s === 'keychain' ? '钥匙串' : '文件');
const profileFlag = (t: { profile?: string }) => (t.profile ? ` --profile ${t.profile}` : '');

// ---------------------------------------------------------------- status

export interface StatusRow extends CredentialState {
  profile?: string;
  dataDir: string;
  scope: string;
  plaintext: boolean;
}

export async function statusRows(targets: Target[]): Promise<StatusRow[]> {
  const rows: StatusRow[] = [];
  for (const t of targets) {
    const v = new CredentialVault(t.cfg);
    rows.push({ profile: t.profile, dataDir: t.cfg.directory(), scope: t.cfg.credentialScope(), plaintext: v.hasPlaintext(), ...(await credentialState(v)) });
  }
  return rows;
}

function describeRow(r: StatusRow): string {
  const readable = r.credentialReadable ? '能读到' : `读不到（${r.credentialError}）`;
  const lines = [`${label(r)}（${r.dataDir}）`, `  存在: ${storeLabel(r.credentialStore)}${r.apiKeyHint ? ` ${r.apiKeyHint}` : ''}，${readable}`];
  if (r.credentialStore === 'file' && r.plaintext) lines.push(`  ! 明文：运行 good7ob credentials migrate${profileFlag(r)} 改存钥匙串`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- migrate

export interface MigrateRow {
  profile?: string;
  dataDir: string;
  ok: boolean;
  moved: string[];
  apiKeyHint: string;
  error?: string;
}

/** One data dir after another; a failure is reported and the next one still runs (§3 step 4). */
export async function migrateTargets(targets: Target[], to: StoreKind, dryRun: boolean): Promise<MigrateRow[]> {
  const rows: MigrateRow[] = [];
  for (const t of targets) {
    const v = new CredentialVault(t.cfg);
    const base = { profile: t.profile, dataDir: t.cfg.directory(), apiKeyHint: v.apiKeyHint() };
    if (dryRun) {
      rows.push({ ...base, ok: true, moved: v.movable(to) });
      continue;
    }
    try {
      rows.push({ ...base, ok: true, moved: await v.migrate(to) });
    } catch (e) {
      rows.push({ ...base, ok: false, moved: [], error: msgOf(e) });
    }
  }
  return rows;
}

export function describeMigrate(rows: MigrateRow[], to: StoreKind, dryRun: boolean): string {
  const lines = rows.map((r) => {
    const hint = r.apiKeyHint ? `（Key ${r.apiKeyHint}）` : '';
    if (!r.ok) return `✗ ${label(r)}：${r.error}（原样不动）`;
    if (!r.moved.length) return `- ${label(r)}：没有要搬的（已经在${storeLabel(to)}里，或没有凭据）`;
    return dryRun ? `· ${label(r)}：会搬 ${r.moved.join(', ')}${hint}` : `✓ ${label(r)}：已搬到${storeLabel(to)} ${r.moved.join(', ')}${hint}`;
  });
  if (dryRun) return [...lines, '（演练：没有读写钥匙串，没有改文件）'].join('\n');
  const moved = rows.filter((r) => r.ok && r.moved.length);
  lines.push(`搬完 ${moved.length} 个，失败 ${rows.filter((r) => !r.ok).length} 个`);
  if (moved.length) {
    lines.push(`正在跑的 Runner 不受影响；重新运行 ${moved.map((r) => `good7ob service install${profileFlag(r)}`).join('、')}，让服务用新存储启动一次`);
    if (to === 'keychain') lines.push('降级到不认钥匙串的旧版命令行之前，先运行 good7ob credentials migrate --to file');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- repair

/**
 * Re-writes every keychain entry of the data dir with the node running now; a key that cannot be read is asked for.
 * Everything is read first, so a write that fails after its delete still has the value: what was read then goes to
 * the 0600 files (the data dir moves to the file), after the other entries have been tried. Any other failure (a
 * delete refused, say) left that entry in the keychain: nothing goes to the files for it, except a delete that timed
 * out and, looked at again at the end, went through after all (its prompt answered late). Returns the failures.
 */
export async function repair(t: Target, ask: (q: string) => Promise<string>, log: (m: string) => void): Promise<number> {
  // the entries config.json records, whatever GOOD7OB_CREDENTIAL_STORE says
  const v = new CredentialVault(t.cfg, { env: { ...process.env, [STORE_ENV]: '' } });
  if (v.store() !== 'keychain') {
    log(`${label(t)}的凭据存在文件里，不需要修复`);
    return 0;
  }
  let failed = 0;
  // fix: #162 https://github.com/good7ob/g7b-cli/pull/162#issuecomment-8010684452 (S1: read all first, nothing lost)
  const read: Array<[string, string]> = [];
  for (const name of v.keychainNames()) {
    let value: string | undefined;
    try {
      value = await v.get(name);
    } catch (e) {
      log(`! 读不到 ${v.account(name)}：${msgOf(e)}`);
    }
    if (value === undefined && name === API_KEY) value = (await ask(`粘贴${label(t)}的 Key（输入不显示，回车跳过）: `)) || undefined;
    if (value === undefined) {
      failed += 1;
      log(`✗ ${v.account(name)}：没有值可写${t.profile ? `，重新运行 good7ob setup <令牌> --profile ${t.profile}` : ''}`);
      continue;
    }
    read.push([name, value]);
  }
  const broken: string[] = [];
  const timedOut: Array<[string, string]> = [];
  for (const [name, value] of read) {
    try {
      await v.rewrite(name, value);
      log(`✓ 已重写 ${v.account(name)}`);
    } catch (e) {
      // fix: #163 https://github.com/good7ob/g7b-cli/pull/163 (R1: only an entry that left the keychain needs the files)
      if (e instanceof EntryLost) {
        broken.push(name);
        log(`✗ ${msgOf(e)}`);
      } else {
        failed += 1;
        if (e instanceof KeychainTimeout) {
          timedOut.push([name, value]);
          log(`✗ ${msgOf(e)}；授权框要是还开着，先点「拒绝」关掉`);
        } else {
          log(`✗ ${msgOf(e)}；处理好后重新运行 good7ob credentials repair${profileFlag(t)}`);
        }
      }
    }
  }
  // fix: #165 https://github.com/good7ob/g7b-cli/pull/165#issuecomment-8016351459 (a timed-out delete answered late still deletes: look again)
  const late = await goneSince(v, timedOut, log);
  failed -= late.length;
  broken.push(...late);
  if (broken.length) return failed + broken.length + (await fallBack(t, v, read, broken, log));
  // fix: #165 https://github.com/good7ob/g7b-cli/pull/165#issuecomment-8016351459 (an entry not fixed: no "service install" next, the error kept)
  if (failed) {
    log(`还有 ${failed} 条没修好，Runner 重启后多半还是读不到：处理好上面的 ✗ 再重新运行 good7ob credentials repair${profileFlag(t)}`);
    return failed;
  }
  updateListenStatus(t.cfg.directory(), { credentialErrorAt: undefined, credentialError: undefined });
  log(`下一步: good7ob service install${profileFlag(t)}（让服务重新启动并读一次）`);
  return 0;
}

/** The entries whose delete timed out, looked at again before leaving: those gone (or unreadable) since. */
async function goneSince(v: CredentialVault, timedOut: Array<[string, string]>, log: (m: string) => void): Promise<string[]> {
  const gone: string[] = [];
  for (const [name, value] of timedOut) {
    if ((await v.get(name).catch(() => undefined)) === value) continue;
    gone.push(name);
    log(`✗ ${v.account(name)} 删除超时之后已不在钥匙串里或读不到（授权框可能后来被点了「允许」）`);
  }
  return gone;
}

/** After a rewrite lost an entry: the credentials read go to the 0600 files; 1 when even that fails (said, not thrown). */
async function fallBack(t: Target, v: CredentialVault, read: Array<[string, string]>, broken: string[], log: (m: string) => void): Promise<number> {
  const names = read.map(([n]) => n).join(', ');
  try {
    await v.fallBackToFile(read);
  } catch (e) {
    const lost = broken.map((n) => v.account(n)).join(', ');
    log(`✗ 写回 0600 文件也失败了（${msgOf(e)}）：${lost} 可能已经不在钥匙串里，重新运行 good7ob setup <令牌>${profileFlag(t)}`);
    return 1;
  }
  updateListenStatus(t.cfg.directory(), { credentialErrorAt: undefined, credentialError: undefined });
  log(
    [
      `! 为了不丢凭据，已把读到的 ${names} 写回 0600 文件（${t.cfg.directory()}），${label(t)} 改用文件，钥匙串里的这些条目不再使用`,
      `下一步: good7ob service install${profileFlag(t)}（让服务重新启动并读一次）；钥匙串好了以后可以运行 good7ob credentials migrate${profileFlag(t)} 再搬回去`,
    ].join('\n')
  );
  return 0;
}

// ---------------------------------------------------------------- commands

function parseStore(raw: string): StoreKind {
  if (raw === 'keychain' || raw === 'file') return raw;
  throw new Error(`--to 只能是 keychain 或 file，收到: ${raw}`);
}

export function registerCredentialsCommands(program: Command) {
  const credentials = program
    .command('credentials')
    .description('Where the key, webhook secret and model keys are stored (system keychain or 0600 files), and moving them (arc-0015)');

  credentials
    .command('status')
    .description("Each data dir (this install's and every profile): store, readable now, last 4 characters of the key")
    .option('--json', 'Output as JSON (never a credential)')
    .action(async (opts) => {
      let rows: StatusRow[];
      try {
        rows = await statusRows(allTargets());
      } catch (e) {
        return fail('查询凭据失败', e);
      }
      console.log(opts.json ? JSON.stringify(rows, null, 2) : rows.map(describeRow).join('\n'));
    });

  credentials
    .command('migrate')
    .description('Move credentials into the system keychain (or back with --to file): each entry written and read back before the plaintext goes; a failure leaves that data dir as it was')
    .option('--all', "This install's data dir and every profile")
    .option('--profile <name>', 'Only this profile (default: the active data dir)')
    .option('--to <store>', 'keychain (default) or file', 'keychain')
    .option('--dry-run', 'List what would move (names and last 4 characters only), read and write nothing')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      let rows: MigrateRow[];
      let to: StoreKind;
      try {
        to = parseStore(opts.to);
        rows = await migrateTargets(targetsOf(opts), to, !!opts.dryRun);
      } catch (e) {
        return fail('迁移失败', e);
      }
      console.log(opts.json ? JSON.stringify(rows, null, 2) : describeMigrate(rows, to, !!opts.dryRun));
      if (rows.some((r) => !r.ok)) process.exit(1);
    });

  credentials
    .command('repair')
    .description(`Re-write the keychain entries of a data dir with the node running now (a Runner that exits 7: "${REPAIR_HINT}"); run it in a terminal`)
    .option('--profile <name>', 'Profile to repair (default: the active data dir)')
    .action(async (opts) => {
      try {
        if (!process.stdin.isTTY) throw new Error('要在终端里运行：读取时系统可能弹出授权框，需要有人点「始终允许」');
        const [t] = targetsOf({ profile: opts.profile });
        if (await repair(t, readSecret, (m) => console.log(m))) process.exit(1);
      } catch (e) {
        fail('修复失败', e);
      }
    });

  return credentials;
}
