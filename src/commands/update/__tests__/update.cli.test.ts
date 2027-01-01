import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REINSTALL_COMMAND } from '../../../services/version';

/** The built CLI in a temp non-git install whose fake backend always announces a newer version. */
const repoRoot = path.resolve(__dirname, '../../../../');
let tmp: string;
let server: http.Server;
let requests = 0;

beforeAll(async () => {
  execFileSync('npm', ['run', 'build'], { cwd: repoRoot, encoding: 'utf-8' });
  server = http.createServer((_req, res) => {
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Latest-CLI-Version': '9.9.9' });
    res.end('{"code":200,"data":{}}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-update-cli-'));
  fs.cpSync(path.join(repoRoot, 'dist'), path.join(tmp, 'dist'), { recursive: true });
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(tmp, 'node_modules'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.1' }));
  fs.writeFileSync(
    path.join(tmp, 'dev-env.json'),
    JSON.stringify({ name: 'fake', apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  );
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('good7ob update (built CLI)', () => {
  it('gives reinstall instructions for a non-git install, changes nothing and makes no request', () => {
    const r = spawnSync('node', [path.join(tmp, 'dist', 'index.js'), 'update'], {
      encoding: 'utf-8',
      env: { ...process.env, HOME: tmp, GOOD7OB_API_KEY: 'fake', GOOD7OB_PROFILE: '' },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(REINSTALL_COMMAND);
    expect(r.stderr).not.toContain('有新版本');
    expect(requests).toBe(0);
    expect(fs.readFileSync(path.join(tmp, 'package.json'), 'utf-8')).toContain('0.0.1');
  });

  it('is listed in --help', () => {
    const r = spawnSync('node', [path.join(tmp, 'dist', 'index.js'), '--help'], { encoding: 'utf-8', env: { ...process.env, HOME: tmp } });
    expect(r.stdout).toMatch(/^\s+update\s/m);
  });
});
