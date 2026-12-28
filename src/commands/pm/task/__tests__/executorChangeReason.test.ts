import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerTaskCommands } from '../index';
import { bizError, noHttpCalls, ok, runCli } from '../../../../utils/__tests__/cliHarness';

const register = (program: Command) => registerTaskCommands(program.command('pm'));
const update = (args: string[], response = ok({ id: 7, status: 'in_progress' })) =>
  runCli(register, ['pm', 'task', 'update', '7', ...args], response);

afterEach(() => {
  vi.restoreAllMocks();
});

// backend #1960 (prd-0071 rp-pm-task-0110): a task that has left 未开始 and is turned from an AI over to a person needs
// executorChangeReason (1–500 characters); the server answers 1000 without it, 1001 over 500, 2000 for whoever may not.
describe('pm task update --executor-change-reason', () => {
  it('sends the trimmed reason with the executor change', async () => {
    const r = await update(['--executor-type', 'HUMAN', '--executor-id', '3', '--executor-change-reason', ' AI 员工停用，改由本人接手 ']);
    expect(r.exitCode).toBeUndefined();
    expect(r.http.put).toHaveBeenCalledWith('/progress/tasks/7', {
      executorType: 'HUMAN', executorId: '3', executorChangeReason: 'AI 员工停用，改由本人接手',
    });
  });

  it.each([
    [['--executor-change-reason', '接手'], '--executor-type'],
    [['--ai-employee', '5', '--executor-change-reason', '接手'], '--executor-type'],
    [['--executor-type', 'HUMAN', '--executor-change-reason', '   '], '--executor-change-reason'],
    [['--executor-type', 'HUMAN', '--executor-change-reason', 'x'.repeat(501)], '500'],
  ])('rejects %j before any request', async (args, message) => {
    const r = await update(args as string[]);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
    expect(r.stderr).toContain(message as string);
  });

  it('prints the server refusal as is when the reason is missing (1000)', async () => {
    const r = await update(['--executor-type', 'HUMAN'], bizError(1000, '把 AI 执行改为人工执行须填写理由'));
    expect(r.http.put).toHaveBeenCalledWith('/progress/tasks/7', { executorType: 'HUMAN' });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('把 AI 执行改为人工执行须填写理由');
  });

  it('lists the option in the update help', async () => {
    const r = await update(['--help']);
    expect(r.stdout).toContain('--executor-change-reason');
  });
});
