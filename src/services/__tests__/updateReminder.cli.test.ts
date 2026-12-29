import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Acceptance of the soft reminder against the built CLI: a copy of dist/ in a temp install whose dev-env.json points at
 * a local fake backend (never the real API), with a package.json version older than what the fake reports.
 */
const repoRoot = path.resolve(__dirname, '../../../');
const OLD = '0.0.1';
const ACTOR = { code: 200, data: { actorType: 'USER', userId: 7, channel: 'api-key' } };

let tmp: string;
let server: http.Server;
let latest: string | undefined;
let status = 200;

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], { cwd: repoRoot, encoding: 'utf-8' });
  server = http.createServer((_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...(latest ? { 'X-Latest-CLI-Version': latest } : {}) });
    res.end(JSON.stringify(status === 200 ? ACTOR : { code: status, msg: 'boom' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-reminder-'));
  fs.cpSync(path.join(repoRoot, 'dist'), path.join(tmp, 'install', 'dist'), { recursive: true });
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmp, 'install', 'node_modules'));
  fs.writeFileSync(path.join(tmp, 'install', 'package.json'), JSON.stringify({ name: 'x', version: OLD }));
  fs.writeFileSync(
    path.join(tmp, 'install', 'dev-env.json'),
    JSON.stringify({ name: 'fake', apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  );
  fs.mkdirSync(path.join(tmp, 'install', '.git')); // a git-clone install: the reminder points at `good7ob update`
  fs.mkdirSync(path.join(tmp, 'home'));
});
// the dev flavor `fake` keeps its data in ~/.good7ob-fake; every test starts with no reminder shown yet
const stateFile = () => path.join(tmp, 'home', '.good7ob-fake', 'update-reminder.json');
beforeEach(() => fs.rmSync(stateFile(), { force: true }));
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Run {
  stdout: string;
  stderr: string;
  code: number | null;
}
function run(args: string[], header: string | undefined, httpStatus = 200, env: NodeJS.ProcessEnv = {}): Promise<Run> {
  latest = header;
  status = httpStatus;
  return new Promise((resolve) => {
    const child = spawn('node', [path.join(tmp, 'install', 'dist', 'index.js'), ...args], {
      env: { ...process.env, HOME: path.join(tmp, 'home'), GOOD7OB_API_KEY: 'fake', GOOD7OB_PROFILE: '', CI: '', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    // a dev install announces its environment on stderr; that line is not what is under test
    child.on('close', (code) => resolve({ stdout, stderr: stderr.replace(/^\[good7ob\] 使用 .*\n/m, ''), code }));
  });
}

describe('soft upgrade reminder (built CLI vs a fake backend)', () => {
  it('runs the command normally and reminds on stderr when the CLI is behind', async () => {
    const r = await run(['whoami', '--json'], '9.9.9');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(ACTOR.data); // stdout is untouched and parses as-is
    expect(r.stdout).not.toContain('9.9.9');
    const lines = r.stderr.trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('9.9.9');
    expect(lines[0]).toContain(OLD);
    expect(lines[0]).toContain('good7ob update');
  });

  it('keeps stdout identical with and without the reminder', async () => {
    const withHeader = await run(['whoami'], '9.9.9');
    const without = await run(['whoami'], undefined);
    expect(withHeader.stdout).toBe(without.stdout);
    expect(without.stderr).toBe('');
  });

  it('prints nothing extra when the versions match or the CLI is newer', async () => {
    expect((await run(['whoami', '--json'], OLD)).stderr).toBe('');
    expect((await run(['whoami', '--json'], '0.0.0')).stderr).toBe('');
  });

  it('prints nothing for a malformed header', async () => {
    expect((await run(['whoami', '--json'], 'latest')).stderr).toBe('');
    expect((await run(['whoami', '--json'], 'v9.9.9')).stderr).toBe('');
  });

  it('does not change the exit code of a failing command, and still reminds once', async () => {
    const r = await run(['whoami', '--json'], '9.9.9', 500);
    expect(r.code).toBe(1);
    expect(r.stderr.match(/新版本 9\.9\.9/g)).toHaveLength(1);
  });

  it('stays silent for --version and --help', async () => {
    const v = await run(['--version'], '9.9.9');
    expect(v.stdout.trim()).toBe(OLD);
    expect(v.stderr).toBe('');
    expect((await run(['--help'], '9.9.9')).stderr).toBe('');
  });

  // g7b-cli #176
  it('reminds of the same version only once in 24 h, recorded in a 0600 file in the data dir', async () => {
    expect((await run(['whoami', '--json'], '9.9.9')).stderr).toContain('9.9.9');
    const again = await run(['whoami', '--json'], '9.9.9');
    expect(again.code).toBe(0);
    expect(again.stderr).toBe('');
    expect(JSON.parse(fs.readFileSync(stateFile(), 'utf-8')).version).toBe('9.9.9');
    expect(fs.statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect((await run(['whoami', '--json'], '9.9.10')).stderr).toContain('9.9.10'); // a newer one: at once
  });

  it('stays silent under CI=true and leaves no state behind', async () => {
    const r = await run(['whoami', '--json'], '9.9.9', 200, { CI: 'true' });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(fs.existsSync(stateFile())).toBe(false);
  });

  it('keeps the forced-upgrade notice under CI=true and after a recent reminder', async () => {
    await run(['whoami', '--json'], '9.9.9');
    for (const env of [{}, { CI: 'true' }]) {
      const r = await run(['whoami', '--json'], '9.9.9', 426, env);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('good7ob CLI 版本过低');
      expect(r.stderr).not.toContain('新版本');
    }
  });
});
