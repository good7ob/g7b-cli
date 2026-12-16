import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LEASE_RENEW_INTERVAL_MS, createLeaseRenewer, runnerSessionId } from '../leaseRenew';
import { AgentStateStore, IDLE, busyState } from '../state';
import { SESSION_SHAPE, session10Of } from '../../../services/session';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-renew-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('leaseRenew', () => {
  it('runnerSessionId', () => {
    expect(runnerSessionId(12, 165)).toBe('rct4l');
    expect(runnerSessionId(undefined, 165)).toBeUndefined();
  });
  it('M3 会话号放得进 10 位（session10Of 不截断），不同的 (runner, task) 截出来不同', () => {
    const seen = new Map<string, string>();
    const add = (r: number, t: number | string) => {
      const sid = runnerSessionId(r, t as number)!;
      expect(sid.length).toBeLessThanOrEqual(10);
      expect(SESSION_SHAPE.test(sid)).toBe(true);
      expect(session10Of(sid)).toBe(sid);
      const key = `${r}:${t}`;
      expect(seen.get(sid) ?? key).toBe(key);
      seen.set(sid, key);
    };
    for (let r = 1; r <= 40; r++) for (let t = 1; t <= 1500; t += 7) add(r, t);
    // the old rnr<runner>t<task> collided here: rnr12t1650 / rnr12t1651 both cut to rnr12t1650 … rnr12t165
    for (const t of [1650, 1651, 16500, 165000, 1650000]) add(12, t);
    // ids past the compact form fall back to a short hash, still distinct
    for (const t of ['2125770647364034562', '2125770647364034563', '2125770647364034564']) add(123456, t);
    add(99999999, 99999999);
    add(99999999, 99999998);
    expect(seen.size).toBeGreaterThan(8000);
    expect(LEASE_RENEW_INTERVAL_MS).toBe(20 * 60_000);
  });
  it('工作槽忙时每 20 分钟以 SKILL 续期一次；空闲或没有会话号不续期', async () => {
    let now = Date.parse('2026-12-16T00:00:00Z');
    const store = new AgentStateStore(dir);
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rct4l' });
    const api = { post: vi.fn().mockResolvedValue({}) };
    const renew = createLeaseRenewer({ api, store, log: () => undefined, now: () => now, client: { cliVersion: '0.6.0', rulesVersion: null } });
    await renew();
    expect(api.post).not.toHaveBeenCalled();
    now += 20 * 60_000;
    await renew();
    expect(api.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', { sessionId: 'rct4l', source: 'SKILL', client: { cliVersion: '0.6.0', rulesVersion: null } });
    now += 60_000;
    await renew();
    expect(api.post).toHaveBeenCalledTimes(1);
    store.write(IDLE);
    now += 20 * 60_000;
    await renew();
    expect(api.post).toHaveBeenCalledTimes(1);
    store.write(busyState({ id: 166 } as any, now - 30 * 60_000, 120));
    await renew();
    expect(api.post).toHaveBeenCalledTimes(1);
  });
  it('续期失败只记日志，同一错误只记一次，不抛', async () => {
    let now = Date.parse('2026-12-16T00:00:00Z');
    const store = new AgentStateStore(dir);
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rct4l' });
    const api = { post: vi.fn().mockRejectedValue(new Error('network down')) };
    const log = vi.fn();
    const renew = createLeaseRenewer({ api, store, log, now: () => now });
    now += 21 * 60_000;
    await expect(renew()).resolves.toBeUndefined();
    now += 60_000;
    await expect(renew()).resolves.toBeUndefined();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('network down');
  });
});
