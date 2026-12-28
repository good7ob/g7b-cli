import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gitProjectId, syncScope } from '../ref';

let dir: string;
let repo: string;
const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-scope-'));
  repo = path.join(dir, 'repo');
});
afterEach(() => {
  if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('syncScope / gitProjectId', () => {
  it('仓库的 good7ob.projectId 优先于 GOOD7OB_PROJECT_ID 与 pm project use', () => {
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'config', 'good7ob.projectId', '7']);
    expect(gitProjectId(repo)).toBe(7);
    expect(syncScope(7, { projectId: 3 }, { GOOD7OB_PROJECT_ID: '5' })).toEqual({ projectId: 7 });
    expect(syncScope(undefined, { projectId: 3 }, { GOOD7OB_PROJECT_ID: '5' })).toEqual({ projectId: 5 });
    expect(syncScope(undefined, { projectId: 3 }, {})).toEqual({ projectId: 3 });
    expect(syncScope(undefined, { orgId: 9 }, {})).toEqual({ orgId: 9 });
  });
  it('都没有 → null（TS-34）；非 git 目录 → undefined', () => {
    expect(syncScope(undefined, {}, {})).toBeNull();
    fs.mkdirSync(path.join(dir, 'plain'));
    expect(gitProjectId(path.join(dir, 'plain'))).toBeUndefined();
  });
  it('只认仓库本地配置：全局 good7ob.projectId 不算关联', () => {
    execFileSync('git', ['init', '-q', repo]);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig') };
    execFileSync('git', ['config', '--global', 'good7ob.projectId', '9'], { env });
    process.env.GIT_CONFIG_GLOBAL = env.GIT_CONFIG_GLOBAL;
    expect(gitProjectId(repo)).toBeUndefined();
  });
  it('值不是数字 → undefined', () => {
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'config', 'good7ob.projectId', 'abc']);
    expect(gitProjectId(repo)).toBeUndefined();
  });
});
