import { describe, expect, it } from 'vitest';
import { BY_NO_CAP_MS, createBudget, processStartMs } from '../budget';

describe('budget', () => {
  it('截止 = t0 + 2800，单个请求取剩余时间，by-no 最多 1200', () => {
    let now = 1_000;
    const b = createBudget({ t0Ms: 1_000, now: () => now });
    expect(b.remainingMs()).toBe(2800);
    expect(b.timeoutFor(BY_NO_CAP_MS)).toBe(1200);
    now = 3_000;
    expect(b.timeoutFor(BY_NO_CAP_MS)).toBe(800);
    expect(b.elapsedMs()).toBe(2000);
    now = 4_000;
    expect(b.remainingMs()).toBe(0);
    b.dispose();
  });
  it('剩余时间是整数毫秒：child_process 的 timeout 不接受小数（t0 由 uptime 回推，总是小数）', () => {
    const b = createBudget({ t0Ms: 999.4871, now: () => 1_000 });
    expect(b.remainingMs()).toBe(2799);
    expect(b.timeoutFor(5000)).toBe(2799);
    b.dispose();
  });
  it('进程启动时间按 uptime 回推（模块加载也算进预算）', () => expect(processStartMs(10_000, 0.5)).toBe(9_500));
  it('到截止时间 signal 被 abort', async () => {
    const b = createBudget({ deadlineMs: 30 });
    expect(b.signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 60));
    expect(b.signal.aborted).toBe(true);
    b.dispose();
  });
});
