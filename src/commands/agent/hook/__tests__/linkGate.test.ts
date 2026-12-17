import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { UNLINKED_HINT, UnlinkedHintStore, linkState } from '../linkGate';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-gate-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('linkGate', () => {
  it('TS-113 关联判断：未关联仓库 unlinked；GOOD7OB_TASK_ID → env；有 projectId → linked；project 级有 projectId → project-scope', () => {
    expect(linkState('user', {}, undefined)).toBe('unlinked');
    expect(linkState('user', { GOOD7OB_TASK_ID: '165' }, undefined)).toBe('env');
    expect(linkState('user', { GOOD7OB_TASK_ID: '' }, undefined)).toBe('unlinked');
    expect(linkState('user', {}, 7)).toBe('linked');
    expect(linkState('project', {}, 7)).toBe('project-scope');
  });
  it('N6 project 级也只在已关联仓库（git config --local）发信号；GOOD7OB_TASK_ID 例外照旧；全局 GOOD7OB_PROJECT_ID 不算', () => {
    expect(linkState('project', {}, undefined)).toBe('unlinked');
    expect(linkState('project', { GOOD7OB_PROJECT_ID: '7' }, undefined)).toBe('unlinked');
    expect(linkState('user', { GOOD7OB_PROJECT_ID: '7' }, undefined)).toBe('unlinked');
    expect(linkState('project', { GOOD7OB_TASK_ID: '165' }, undefined)).toBe('env');
  });
  it('TS-113 未关联提示：同一仓库同一天只一次，第二天再提示，不同仓库各自计', () => {
    const h = new UnlinkedHintStore(path.join(dir, 'unlinked-hints.json'));
    const day1 = new Date(2026, 11, 16, 9).getTime();
    expect(h.shouldHint('/r1', day1)).toBe(true);
    expect(h.shouldHint('/r1', day1 + 3600_000)).toBe(false);
    expect(new UnlinkedHintStore(path.join(dir, 'unlinked-hints.json')).shouldHint('/r1', day1 + 7200_000)).toBe(false);
    expect(h.shouldHint('/r2', day1)).toBe(true);
    expect(h.shouldHint('/r1', day1 + 24 * 3600_000)).toBe(true);
  });
  it('坏文件当空；写不了当已提示（不刷屏）', () => {
    const file = path.join(dir, 'unlinked-hints.json');
    fs.writeFileSync(file, 'not json');
    expect(new UnlinkedHintStore(file).shouldHint('/r1', Date.now())).toBe(true);
    fs.writeFileSync(path.join(dir, 'blocker'), 'x');
    expect(new UnlinkedHintStore(path.join(dir, 'blocker', 'hints.json')).shouldHint('/r1', Date.now())).toBe(false);
  });
  it('最多记 200 个仓库', () => {
    const file = path.join(dir, 'unlinked-hints.json');
    const h = new UnlinkedHintStore(file);
    for (let i = 0; i < 205; i++) h.shouldHint(`/r${i}`, Date.now());
    const kept = Object.keys(JSON.parse(fs.readFileSync(file, 'utf-8')));
    expect(kept).toHaveLength(200);
    expect(kept).toContain('/r204');
    expect(kept).not.toContain('/r0');
  });
  it('提示文案固定', () => {
    expect(UNLINKED_HINT).toBe('本仓库未关联 Good7ob 项目，任务同步未启用：good7ob pm project use <id> 后在本仓库运行 good7ob agent hooks install（或 good7ob agent hooks install --project <id>）');
  });
});
