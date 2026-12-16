import { describe, expect, it } from 'vitest';
import { clientInfo, describeSignal, isSuccessOutcome, taskLabel } from '../taskSync';

describe('describeSignal', () => {
  it('优先用服务端给的 message', () => {
    expect(describeSignal({ taskId: 165, taskNo: '41-5', source: 'HOOK', outcome: 'ADVANCED', message: '已开始 #41-5《信号统一处理》' }))
      .toBe('已开始 #41-5《信号统一处理》');
  });
  it('没有 message 时按 reason 兜底：非开发席位写明原因，NOT_FOUND 用 ref 且不泄露是否存在', () => {
    expect(describeSignal({ taskId: 166, taskNo: '41-6', source: 'PLATFORM', outcome: 'IGNORED', reason: 'NO_PERMISSION', reasonDetail: 'SEAT' }))
      .toBe('未能更新任务 #41-6 的状态：无编辑权限（非开发席位）');
    expect(describeSignal({ taskId: null, taskNo: null, ref: '#99-1', source: 'CODE', outcome: 'IGNORED', reason: 'NOT_FOUND' }))
      .toBe('任务 #99-1 不存在或无权编辑');
    expect(describeSignal({ taskId: 170, taskNo: '41-9', source: 'PLATFORM', outcome: 'IGNORED', reason: 'DELETED' }))
      .toBe('任务 #41-9 已删除，未更新');
  });
  it('其他 outcome / reason 的兜底文案', () => {
    const base = { taskId: 165, taskNo: '41-5', source: 'HOOK' as const };
    expect(describeSignal({ ...base, outcome: 'ADVANCED' })).toBe('已开始 #41-5');
    expect(describeSignal({ ...base, outcome: 'ALREADY' })).toBe('#41-5 已在进行中');
    expect(describeSignal({ ...base, outcome: 'RENEWED' })).toBe('#41-5 执行占用已续期');
    expect(describeSignal({ ...base, outcome: 'RELEASED' })).toBe('#41-5 已释放执行占用');
    expect(describeSignal({ ...base, outcome: 'IGNORED', reason: 'STATUS_NOT_ALLOWED', fromStatus: 'completed' })).toBe('任务 #41-5 当前状态（completed）不能开始');
    expect(describeSignal({ ...base, outcome: 'IGNORED', reason: 'LEASE_HELD', lease: { holder: { display: '张三' } } })).toBe('任务 #41-5 正由 张三 执行');
    expect(describeSignal({ ...base, outcome: 'IGNORED', reason: 'PAUSED_PLAN' })).toBe('未能更新任务 #41-5 的状态（PAUSED_PLAN）');
  });
  it('taskLabel：显示号 → 内部 id → ref', () => {
    expect(taskLabel({ taskNo: '41-5', taskId: 165 })).toBe('#41-5');
    expect(taskLabel({ taskNo: null, taskId: 165 })).toBe('#165');
    expect(taskLabel({ taskNo: null, taskId: null, ref: 'feat/x' })).toBe('feat/x');
  });
  it('isSuccessOutcome 只把 IGNORED / FAILED 当失败', () => {
    for (const o of ['ADVANCED', 'ALREADY', 'RENEWED', 'DUPLICATE', 'RELEASED', 'DONE', 'BLOCKED'] as const) expect(isSuccessOutcome(o)).toBe(true);
    expect(isSuccessOutcome('IGNORED')).toBe(false);
    expect(isSuccessOutcome('FAILED')).toBe(false);
  });
  it('clientInfo', () => expect(clientInfo('0.6.0', 1)).toEqual({ cliVersion: '0.6.0', rulesVersion: 1 }));
});
