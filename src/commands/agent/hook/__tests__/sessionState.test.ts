import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SessionStateStore } from '../sessionState';

let dir: string;
beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-state-')), 'sessions');
});
afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

describe('SessionStateStore', () => {
  it('会话状态读写删，文件名是 session10', () => {
    const s = new SessionStateStore(dir);
    s.write('aaaaaaaaaa', { taskId: 165, displayNo: '41-5', startedAt: 't1', renewedAt: 't1' });
    expect(fs.existsSync(path.join(dir, 'aaaaaaaaaa.json'))).toBe(true);
    expect(fs.statSync(path.join(dir, 'aaaaaaaaaa.json')).mode & 0o777).toBe(0o600);
    expect(s.read('aaaaaaaaaa')).toEqual({ taskId: 165, displayNo: '41-5', startedAt: 't1', renewedAt: 't1' });
    s.remove('aaaaaaaaaa');
    expect(s.read('aaaaaaaaaa')).toBeUndefined();
  });
  it('超过 7 天的状态文件被清理', () => {
    const s = new SessionStateStore(dir);
    s.write('old', { taskId: 1, displayNo: null, startedAt: 'x', renewedAt: 'x' });
    s.write('new', { taskId: 2, displayNo: null, startedAt: 'x', renewedAt: 'x' });
    const eightDaysAgo = (Date.now() - 8 * 24 * 3600_000) / 1000;
    fs.utimesSync(path.join(dir, 'old.json'), eightDaysAgo, eightDaysAgo);
    expect(s.prune(Date.now())).toBe(1);
    expect(s.read('new')?.taskId).toBe(2);
    expect(s.read('old')).toBeUndefined();
  });
  it('坏文件、不存在的目录、非法会话号 → undefined，不抛', () => {
    const s = new SessionStateStore(dir);
    expect(s.read('none')).toBeUndefined();
    expect(s.prune(Date.now())).toBe(0);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'bad.json'), '{oops');
    expect(s.read('bad')).toBeUndefined();
    expect(s.read('../x')).toBeUndefined();
  });
});
