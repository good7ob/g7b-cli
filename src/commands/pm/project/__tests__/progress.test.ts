import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerProjectCommands } from '../index';
import { ok, runCli } from '../../../../utils/__tests__/cliHarness';

const register = (program: Command) => registerProjectCommands(program.command('pm'));
const run = (args: string[], response = ok(null)) => runCli(register, ['pm', 'project', ...args], response);

afterEach(() => vi.restoreAllMocks());

// api-0071 §6.2: the counts behind the progress; taskCount / completedTaskCount keep their old meaning
const BREAKDOWN = {
  basis: 'TASK_COUNT',
  countedTaskCount: 63,
  completedTaskCount: 15,
  awaitingAcceptanceTaskCount: 5,
  estimatedTaskCount: 40,
  manualTaskCount: 8,
  missingEstimateTaskCount: 63,
  statusDefaults: { in_progress: 30.0, awaiting_completion_approval: 90.0 },
  statusDefaultsSource: 'SYSTEM_DEFAULT',
};
const PROJECT = { id: 1, name: 'P', status: 'in_progress', progress: 30, taskCount: 160, completedTaskCount: 19 };

describe('pm project get — progress breakdown', () => {
  it('prints the breakdown next to the progress', async () => {
    const r = await run(['get', '1'], ok({ ...PROJECT, progressBreakdown: BREAKDOWN }));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toMatch(/进度:\s+30%\n进度口径: 按任务数\n进度明细: 已完成 15 \/ 计入 63，待验收 5，按状态估算 40，人工填写 8，缺工时 63\n/);
  });

  it('labels the old counts by what they include', async () => {
    const out = (await run(['get', '1'], ok({ ...PROJECT, progressBreakdown: BREAKDOWN }))).stdout;
    expect(out).toContain('全部任务（含已取消、已保留、父任务）: 160');
    expect(out).toContain('已完成（含父任务）: 19');
    expect(out).not.toContain('任务总数');
  });

  it('shows the hours basis and leaves out counts the backend did not send', async () => {
    const r = await run(['get', '1'], ok({ ...PROJECT, progressBreakdown: { basis: 'ESTIMATED_HOURS', countedTaskCount: 4, completedTaskCount: 1 } }));
    expect(r.stdout).toContain('进度口径: 按预估工时\n进度明细: 已完成 1 / 计入 4\n');
  });

  it('prints no breakdown lines against a backend without progressBreakdown', async () => {
    const r = await run(['get', '1'], ok(PROJECT));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toMatch(/进度:\s+30%\n描述:/);
    expect(r.stdout).not.toContain('进度口径');
    expect(r.stdout).not.toContain('进度明细');
    expect(r.stdout).toContain('全部任务（含已取消、已保留、父任务）: 160');
  });

  it('a null breakdown is the same as none', async () => {
    const r = await run(['get', '1'], ok({ ...PROJECT, progressBreakdown: null }));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).not.toContain('进度明细');
  });

  it('no counted task: progress —, no basis line (rp-pm-project-0023)', async () => {
    const r = await run(['get', '1'], ok({
      ...PROJECT, progress: null, progressBreakdown: { ...BREAKDOWN, basis: null, countedTaskCount: 0, completedTaskCount: 0 },
    }));
    expect(r.stdout).toMatch(/进度:\s+—\n/);
    expect(r.stdout).not.toContain('进度口径');
    expect(r.stdout).toContain('进度明细: 已完成 0 / 计入 0');
  });

  it('--json keeps the response as it came, breakdown included', async () => {
    const body = { ...PROJECT, progressBreakdown: BREAKDOWN };
    const r = await run(['get', '1', '--json'], ok(body));
    expect(JSON.parse(r.stdout)).toEqual(body);
  });
});

describe('pm project recalculate', () => {
  const RESULT = { projectId: 1, previousProgress: 18, progress: 22, progressBreakdown: BREAKDOWN };

  it('POSTs and prints before → after with the basis', async () => {
    const r = await run(['recalculate', '1'], ok(RESULT));
    expect(r.http.post.mock.calls[0][0]).toBe('/progress/projects/1/recalculate');
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('✓ 项目进度已重新计算: 1');
    expect(r.stdout).toContain('  进度: 18% → 22%（按任务数）');
  });

  it('hours basis', async () => {
    const r = await run(['recalculate', '1'], ok({ ...RESULT, progressBreakdown: { basis: 'ESTIMATED_HOURS' } }));
    expect(r.stdout).toContain('  进度: 18% → 22%（按预估工时）');
  });

  it('without previousProgress or breakdown prints the current progress alone', async () => {
    const r = await run(['recalculate', '1'], ok({ progress: 22 }));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toMatch(/ {2}进度: 22%$/m);
    expect(r.stdout).not.toContain('→');
  });

  it('a null previous or current progress shows —', async () => {
    expect((await run(['recalculate', '1'], ok({ ...RESULT, previousProgress: null }))).stdout).toContain('  进度: — → 22%（按任务数）');
    const none = await run(['recalculate', '1'], ok({ ...RESULT, progress: null, progressBreakdown: { ...BREAKDOWN, basis: null } }));
    expect(none.stdout).toMatch(/ {2}进度: 18% → —$/m);
  });

  it('an empty response prints only the confirmation', async () => {
    const r = await run(['recalculate', '1'], ok(null));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('✓ 项目进度已重新计算: 1');
  });

  it('help says it uses the tasks\' effective progress', async () => {
    const r = await run(['recalculate', '--help']);
    expect(r.stdout).toContain("Recalculate project progress from the tasks' effective progress");
  });
});
