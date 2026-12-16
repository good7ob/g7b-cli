import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HOOK_LOG_MAX_BYTES, appendHookLog, formatHookLogLine, sanitizeErr } from '../hookLog';

let dir: string;
beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-log-')), 'task-sync');
});
afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

describe('hook.log', () => {
  it('日志行格式（arc §8.4）', () => {
    expect(formatHookLogLine({ event: 'prompt', taskId: 165, outcome: 'ADVANCED', ms: 412 }, new Date('2026-12-16T01:02:03.000Z')))
      .toBe('[2026-12-16T01:02:03.000Z] prompt task=165 outcome=ADVANCED ms=412 err=-');
    expect(formatHookLogLine({ event: 'session-start', ms: 2801, err: 'timeout' }, new Date('2026-12-16T01:02:03.000Z')))
      .toBe('[2026-12-16T01:02:03.000Z] session-start task=- outcome=- ms=2801 err=timeout');
  });
  it('错误摘要里不留 Key（TS-45）', () => {
    expect(sanitizeErr('Request failed: Authorization: Bearer g7k_secret123\nline2')).not.toMatch(/g7k_secret123|\n/);
    expect(sanitizeErr('key g7k_abcDEF-1 leaked')).not.toContain('g7k_abcDEF');
    expect(sanitizeErr('x'.repeat(500))).toHaveLength(200);
  });
  it('追加一行；目录 700、文件 600', () => {
    appendHookLog({ event: 'session-end', taskId: 7, outcome: 'RELEASED', ms: 3 }, dir);
    appendHookLog({ event: 'prompt', ms: 1 }, dir);
    const lines = fs.readFileSync(path.join(dir, 'hook.log'), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/\] session-end task=7 outcome=RELEASED ms=3 err=-$/);
    expect(fs.statSync(path.join(dir, 'hook.log')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });
  it('超过 1 MB 滚动为 hook.log.1', () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hook.log'), 'x'.repeat(HOOK_LOG_MAX_BYTES + 1));
    appendHookLog({ event: 'prompt', ms: 1 }, dir);
    expect(fs.statSync(path.join(dir, 'hook.log.1')).size).toBe(HOOK_LOG_MAX_BYTES + 1);
    expect(fs.readFileSync(path.join(dir, 'hook.log'), 'utf-8')).toMatch(/^\[.*\] prompt task=- /);
  });
  it('写不了也不抛', () => {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, 'a file where the dir should be');
    expect(() => appendHookLog({ event: 'prompt', ms: 1 }, dir)).not.toThrow();
  });
});
