import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LEASE_RENEW_INTERVAL_MS, createChildTracker, createLeaseRenewer, runnerSessionId } from '../leaseRenew';
import { AgentStateStore, IDLE, busyState } from '../state';
import { SessionStateStore } from '../hook/sessionState';
import { SESSION_SHAPE, session10Of } from '../../../services/session';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-renew-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('leaseRenew', () => {
  it('runnerSessionId', () => {
    expect(runnerSessionId(12, 165)).toBe('rc_4l');
    expect(runnerSessionId(undefined, 165)).toBeUndefined();
  });
  it('N2 分隔符是 _（base36 里本来就有 t）：(2342,3) 与 (1,3639) 不再都是 r1t2t3', () => {
    expect(runnerSessionId(2342, 3)).toBe('r1t2_3');
    expect(runnerSessionId(1, 3639)).toBe('r1_2t3');
    expect(runnerSessionId(2342, 3)).not.toBe(runnerSessionId(1, 3639));
    for (const sid of [runnerSessionId(2342, 3)!, runnerSessionId(1, 3639)!]) {
      expect(SESSION_SHAPE.test(sid)).toBe(true);
      expect(session10Of(sid)).toBe(sid); // the server drops only '-', '_' stays
      const st = new SessionStateStore(path.join(dir, 'sessions'));
      st.write(sid, { taskId: 3, displayNo: null, startedAt: 'a', renewedAt: 'a' });
      expect(st.read(sid)?.taskId).toBe(3); // a legal session-state file name
    }
  });
  it('N2 随机大区间（runner ≤ 1e6、task ≤ 1e12）唯一', () => {
    let seed = 20261216;
    const rnd = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max) + 1;
    };
    const seen = new Map<string, string>();
    for (let i = 0; i < 20000; i++) {
      const r = rnd(1e6);
      const t = rnd(1e6) * 1e6 + rnd(1e6);
      const sid = runnerSessionId(r, t)!;
      expect(sid.length).toBeLessThanOrEqual(10);
      expect(session10Of(sid)).toBe(sid);
      const key = `${r}:${t}`;
      expect(seen.get(sid) ?? key).toBe(key);
      seen.set(sid, key);
    }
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
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rc_4l' });
    const api = { post: vi.fn().mockResolvedValue({}) };
    const renew = createLeaseRenewer({ api, store, log: () => undefined, now: () => now, client: { cliVersion: '0.6.0', rulesVersion: null } });
    await renew();
    expect(api.post).not.toHaveBeenCalled();
    now += 20 * 60_000;
    await renew();
    expect(api.post).toHaveBeenCalledWith('/progress/tasks/165/agent-exec/start', { sessionId: 'rc_4l', source: 'SKILL', client: { cliVersion: '0.6.0', rulesVersion: null } }, { timeout: 3000 });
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
    store.write({ ...busyState({ id: 165 } as any, now, 120), sessionId: 'rc_4l' });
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

  describe('M4 子进程结束、会话已结束就停止续期', () => {
    const T0 = Date.parse('2026-12-16T00:00:00Z');
    const setup = (slot: Record<string, unknown> = {}) => {
      let now = T0;
      const store = new AgentStateStore(dir);
      store.write({ ...busyState({ id: 165 } as any, now, 600), sessionId: 'rc_4l', ...slot });
      const sessions = new SessionStateStore(path.join(dir, 'sessions'));
      const api = { post: vi.fn().mockResolvedValue({ signal: { outcome: 'RENEWED' } }) };
      const alive = vi.fn(() => true);
      const log = vi.fn();
      const renew = createLeaseRenewer({ api, store, log, now: () => now, sessions, alive });
      const tick = async (min = 21) => {
        now += min * 60_000;
        await renew();
      };
      return { store, sessions, api, alive, log, tick, renew };
    };
    it('槽里记的子进程 pid 不在了：不再续期', async () => {
      const t = setup({ childPid: 4242 });
      await t.tick();
      expect(t.api.post).toHaveBeenCalledTimes(1);
      expect(t.alive).toHaveBeenCalledWith(4242);
      t.alive.mockReturnValue(false);
      await t.tick();
      await t.tick();
      expect(t.api.post).toHaveBeenCalledTimes(1);
      expect(t.log).toHaveBeenCalledTimes(1);
      expect(t.log.mock.calls[0][0]).toContain('子进程');
    });
    it('N8 槽里标了子进程已退出（childExitedAt）：不再续期，也不看 pid', async () => {
      const t = setup({ childPid: 4242, childExitedAt: '2026-12-16T00:01:00.000Z' });
      await t.tick();
      expect(t.api.post).not.toHaveBeenCalled();
      expect(t.alive).not.toHaveBeenCalled();
      expect(t.log.mock.calls[0][0]).toContain('子进程');
    });
    it('N9 续期的 client 每次现读（listen 运行期间 skill 升级后 rulesVersion 跟着变）', async () => {
      let now = T0;
      const store = new AgentStateStore(dir);
      store.write({ ...busyState({ id: 165 } as any, now, 600), sessionId: 'rc_4l' });
      let rulesVersion: number | null = null;
      const api = { post: vi.fn().mockResolvedValue({ signal: { outcome: 'RENEWED' } }) };
      const renew = createLeaseRenewer({
        api, store, log: vi.fn(), now: () => now, sessions: new SessionStateStore(path.join(dir, 's2')),
        get client() {
          return { cliVersion: '0.6.0', rulesVersion };
        },
      });
      now += 21 * 60_000;
      await renew();
      rulesVersion = 3;
      now += 21 * 60_000;
      await renew();
      expect(api.post.mock.calls.map((c) => (c[1] as any).client.rulesVersion)).toEqual([null, 3]);
    });
    it('N8 childTracker：本进程转交的按 exit 事件判断；不认识的 pid（listen 重启后）才查进程', () => {
      const probe = vi.fn(() => true);
      const c = createChildTracker(probe);
      c.started(11);
      expect(c.alive(11)).toBe(true);
      c.exited(11);
      expect(c.alive(11)).toBe(false);
      expect(probe).not.toHaveBeenCalled();
      expect(c.alive(22)).toBe(true);
      expect(probe).toHaveBeenCalledWith(22);
    });
    it('会话状态文件出现过、后来被删（agent end / session-end）：不再续期', async () => {
      const t = setup();
      t.sessions.write('rc_4l', { taskId: 165, displayNo: null, startedAt: 'a', renewedAt: 'a' });
      await t.tick();
      expect(t.api.post).toHaveBeenCalledTimes(1);
      t.sessions.remove('rc_4l');
      await t.tick();
      expect(t.api.post).toHaveBeenCalledTimes(1);
    });
    it('续期回 FAILED：临时故障，不停止，下次心跳就重试，同一错误只记一次', async () => {
      const t = setup();
      t.api.post.mockResolvedValue({ signal: { outcome: 'FAILED' } });
      await t.tick();
      await t.tick(1);
      expect(t.api.post).toHaveBeenCalledTimes(2);
      expect(t.log).toHaveBeenCalledTimes(1);
      expect(t.log.mock.calls[0][0]).toContain('续期失败');
      t.api.post.mockResolvedValue({ signal: { outcome: 'RENEWED' } });
      await t.tick(1);
      await t.tick(1); // renewed: back to the 20-minute interval
      expect(t.api.post).toHaveBeenCalledTimes(3);
    });
    it('续期回 RELEASED / IGNORED：停止，不再发', async () => {
      for (const outcome of ['RELEASED', 'IGNORED']) {
        const t = setup();
        t.api.post.mockResolvedValue({ signal: { outcome } });
        await t.tick();
        await t.tick();
        expect(t.api.post).toHaveBeenCalledTimes(1);
      }
    });
    it('续期进行中再被调用不叠加请求（心跳不等续期）', async () => {
      const t = setup();
      let release!: () => void;
      t.api.post.mockImplementation(() => new Promise((r) => (release = () => r({}))));
      const first = t.tick();
      await new Promise((r) => setTimeout(r, 0));
      await t.renew();
      expect(t.api.post).toHaveBeenCalledTimes(1);
      release();
      await first;
    });
  });
});

