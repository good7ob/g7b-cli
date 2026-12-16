import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LEASE_RENEW_INTERVAL_MS, createLeaseRenewer, runnerSessionId } from '../leaseRenew';
import { AgentStateStore, IDLE, busyState } from '../state';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-renew-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('leaseRenew', () => {
  it('runnerSessionId', () => {
    expect(runnerSessionId(12, 165)).toBe('rnr12t165');
    expect(runnerSessionId(undefined, 165)).toBeUndefined();
    expect(LEASE_RENEW_INTERVAL_MS).toBe(20 * 60_000);
  });
  it('工作槽忙时每 20 分钟以 SKILL 续期一次；空闲或没有会话号不续期', async () => {
    let now = Date.parse('2026-12-16T00:00:00Z');
    const store = new AgentStateStore(dir);
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rnr12t165' });
    const api = { post: vi.fn().mockResolvedValue({}) };
    const renew = createLeaseRenewer({ api, store, log: () => undefined, now: () => now, client: { cliVersion: '0.6.0', rulesVersion: null } });
    await renew();
    expect(api.post).not.toHaveBeenCalled();
    now += 20 * 60_000;
    await renew();
    expect(api.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', { sessionId: 'rnr12t165', source: 'SKILL', client: { cliVersion: '0.6.0', rulesVersion: null } });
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
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rnr12t165' });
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
