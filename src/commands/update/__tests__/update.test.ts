import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REINSTALL_COMMAND } from '../../../services/version';
import { Exec, ExecResult, runUpdate } from '../update';

/**
 * The remote is a bare repo in a temp dir, the install a clone of it: no network. git is real; npm is a recording
 * stub (an install of the real dependencies is not what is under test).
 */
let tmp: string;
let origin: string;
let seed: string;
let root: string;
let npmCalls: string[];
let npmFail: string | null;
let npmRewritesLock: boolean;
let out: string[];
let err: string[];

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}
const write = (dir: string, file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
const pkg = (version: string) => JSON.stringify({ name: '@good7ob/cli', version });

/** a new commit on the remote's main, from the seed checkout */
function publish(version: string): void {
  write(seed, 'package.json', pkg(version));
  git(seed, 'commit', '-qam', `v${version}`);
  git(seed, 'push', '-q', 'origin', 'main');
}

const exec: Exec = (cmd, args, opts): ExecResult => {
  if (cmd !== 'git') {
    npmCalls.push(`${cmd} ${args.join(' ')} @${opts.cwd}`);
    // a real `npm install` rewrites the lockfile (e.g. its own version field)
    if (args[0] === 'install' && npmRewritesLock) fs.appendFileSync(path.join(opts.cwd, 'package-lock.json'), ' \n');
    const failed = npmFail !== null && `${cmd} ${args.join(' ')}` === npmFail;
    return { status: failed ? 1 : 0, stdout: '', stderr: '' };
  }
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: GIT_ENV, encoding: 'utf-8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const io = { log: (m: string) => out.push(m), error: (m: string) => err.push(m) };
const run = () => runUpdate(root, exec, io);
const all = () => [...out, ...err].join('\n');
const head = (dir = root) => git(dir, 'rev-parse', 'HEAD');
const version = () => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')).version;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-update-'));
  origin = path.join(tmp, 'origin.git');
  seed = path.join(tmp, 'seed');
  root = path.join(tmp, 'install');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, seed);
  git(seed, 'checkout', '-q', '-b', 'main');
  write(seed, 'package.json', pkg('0.3.0'));
  write(seed, 'package-lock.json', '{"lockfileVersion":3}\n');
  write(seed, '.gitignore', 'dev-env.json\nnode_modules\ndist/\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'v0.3.0');
  git(seed, 'push', '-q', '-u', 'origin', 'main');
  git(tmp, 'clone', '-q', origin, root);
  npmCalls = [];
  npmFail = null;
  npmRewritesLock = false;
  out = [];
  err = [];
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('good7ob update: git clone install', () => {
  it('pulls, installs, builds in the install dir and prints the version before and after', async () => {
    const before = head();
    publish('0.4.0');
    expect(await run()).toBe(0);
    expect(version()).toBe('0.4.0');
    expect(head()).not.toBe(before);
    expect(npmCalls).toEqual([`npm install @${root}`, `npm run build @${root}`]);
    expect(all()).toMatch(/0\.3\.0.*→.*0\.4\.0/);
  });

  it('leaves the tree clean after npm install rewrote package-lock.json, so the next update is not refused', async () => {
    publish('0.4.0');
    npmRewritesLock = true;
    expect(await run()).toBe(0);
    expect(git(root, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    publish('0.5.0');
    npmRewritesLock = false;
    expect(await run()).toBe(0);
    expect(version()).toBe('0.5.0');
  });

  it('suggests discarding package-lock.json when that is the only change', async () => {
    publish('0.4.0');
    fs.appendFileSync(path.join(root, 'package-lock.json'), ' \n');
    expect(await run()).toBe(1);
    expect(all()).toContain('git checkout -- package-lock.json');
    expect(npmCalls).toEqual([]);
  });

  it('is a no-op that says so when already up to date', async () => {
    const before = head();
    expect(await run()).toBe(0);
    expect(head()).toBe(before);
    expect(npmCalls).toEqual([]);
    expect(all()).toContain('已是最新');
    expect(all()).toContain('0.3.0');
  });

  it('counts a clone with unpushed local commits (nothing new upstream) as up to date', async () => {
    write(root, 'local.txt', 'mine');
    git(root, 'add', 'local.txt');
    git(root, 'commit', '-qm', 'local');
    const before = head();
    expect(await run()).toBe(0);
    expect(head()).toBe(before);
    expect(all()).toContain('已是最新');
  });

  it('refuses a dirty working tree, says which file, and changes nothing', async () => {
    publish('0.4.0');
    write(root, 'package.json', pkg('0.3.0') + '\n// my edit');
    const before = head();
    expect(await run()).toBe(1);
    expect(all()).toContain('未提交');
    expect(all()).toContain('package.json');
    expect(head()).toBe(before);
    expect(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')).toContain('// my edit');
    expect(npmCalls).toEqual([]);
    // not even a fetch: the remote-tracking ref is where it was
    expect(git(root, 'rev-parse', 'origin/main')).toBe(before);
  });

  it('refuses staged changes too', async () => {
    publish('0.4.0');
    write(root, 'new.txt', 'x');
    git(root, 'add', 'new.txt');
    expect(await run()).toBe(1);
    expect(all()).toContain('new.txt');
    expect(npmCalls).toEqual([]);
  });

  it('keeps dev-env.json and is not stopped by untracked or ignored files', async () => {
    const flavor = JSON.stringify({ name: 'dev', apiUrl: 'https://api-dev.example.net' });
    write(root, 'dev-env.json', flavor);
    write(root, 'scratch.log', 'untracked');
    fs.mkdirSync(path.join(root, 'dist'));
    publish('0.4.0');
    expect(await run()).toBe(0);
    expect(version()).toBe('0.4.0');
    expect(fs.readFileSync(path.join(root, 'dev-env.json'), 'utf-8')).toBe(flavor);
    expect(fs.existsSync(path.join(root, 'scratch.log'))).toBe(true);
  });

  it('stops at git pull when the branches diverged: tree untouched, npm never run, says how to recover', async () => {
    write(root, 'local.txt', 'mine');
    git(root, 'add', 'local.txt');
    git(root, 'commit', '-qm', 'local');
    const before = head();
    publish('0.4.0');
    expect(await run()).toBe(1);
    expect(head()).toBe(before);
    expect(version()).toBe('0.3.0');
    expect(npmCalls).toEqual([]);
    expect(all()).toContain('git pull');
    expect(all()).toMatch(/代码没有改变|未改动/);
    expect(all()).toMatch(/rebase|merge/);
  });

  it.each([
    ['npm install', 'npm install', 'npm run build'],
    ['npm run build', 'npm run build', null],
  ])('reports a failed `%s`: where it stopped, the state, and how to recover', async (_n, failing, notRun) => {
    const before = head();
    publish('0.4.0');
    npmFail = failing;
    expect(await run()).toBe(1);
    const text = all();
    expect(text).toContain(failing);
    expect(text).toContain('停在');
    expect(version()).toBe('0.4.0'); // the code was updated ...
    expect(text).toContain(head().slice(0, 7)); // ... and the message says to what
    expect(text).toContain(before.slice(0, 7));
    expect(text).toContain(`cd ${JSON.stringify(root)} && npm install && npm run build`); // retry by hand
    expect(text).toContain(`git reset --hard ${before}`); // or go back
    if (notRun) expect(npmCalls.join('\n')).not.toContain(notRun);
  });

  it('refuses a branch without an upstream and changes nothing', async () => {
    git(root, 'checkout', '-q', '-b', 'topic');
    const before = head();
    expect(await run()).toBe(1);
    expect(all()).toContain('上游');
    expect(head()).toBe(before);
    expect(npmCalls).toEqual([]);
  });

  it('stops before changing anything when the remote cannot be reached', async () => {
    fs.rmSync(origin, { recursive: true, force: true });
    const before = head();
    expect(await run()).toBe(1);
    expect(all()).toContain('git fetch');
    expect(head()).toBe(before);
    expect(npmCalls).toEqual([]);
  });
});

describe('good7ob update: other installs', () => {
  it('does nothing for a non-git install and says how to reinstall', async () => {
    const plain = path.join(tmp, 'global');
    fs.mkdirSync(plain);
    write(plain, 'package.json', pkg('0.3.0'));
    expect(await runUpdate(plain, exec, io)).toBe(1);
    expect(all()).toContain(REINSTALL_COMMAND);
    expect(all()).toContain('0.3.0');
    expect(npmCalls).toEqual([]);
  });
});
