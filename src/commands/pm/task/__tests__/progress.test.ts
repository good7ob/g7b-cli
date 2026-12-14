import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerTaskCommands } from '../index';
import { fmtProgress, progressFields } from '../progress';
import { noHttpCalls, ok, runCli } from '../../../../utils/__tests__/cliHarness';

const register = (program: Command) => registerTaskCommands(program.command('pm'));
const run = (args: string[], response = ok({ id: 5 })) => runCli(register, ['pm', 'task', ...args], response);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('progressFields (rp-pm-task-0094, 0095)', () => {
  it.each([['0', 0], ['60', 60], ['100', 100], [' 7 ', 7]])('number %s is a manual progress', (raw, n) => {
    expect(progressFields({ progress: raw }, true)).toEqual({ progress: n });
  });

  it('auto clears the manual progress on update', () => {
    expect(progressFields({ progress: 'auto' }, true)).toEqual({ clearProgress: true });
  });

  it('sends nothing without --progress', () => {
    expect(progressFields({}, true)).toEqual({});
    expect(progressFields({}, false)).toEqual({});
  });

  it.each(['101', '-1', '60.5', 'abc', '', '1e1', 'auto auto'])('rejects %j', (raw) => {
    expect(() => progressFields({ progress: raw }, true)).toThrow('--progress');
  });

  it('create does not take auto', () => {
    expect(() => progressFields({ progress: 'auto' }, false)).toThrow('--progress');
  });
});

describe('pm task update --progress', () => {
  it('writes a manual progress, 0 included', async () => {
    expect((await run(['update', '5', '--progress', '60'])).http.put).toHaveBeenCalledWith('/progress/tasks/5', { progress: 60 });
    expect((await run(['update', '5', '--progress', '0'])).http.put).toHaveBeenCalledWith('/progress/tasks/5', { progress: 0 });
  });

  it('auto sends clearProgress and no progress', async () => {
    const r = await run(['update', '5', '--progress', 'auto']);
    expect(r.http.put).toHaveBeenCalledWith('/progress/tasks/5', { clearProgress: true });
  });

  it('leaves progress alone when the flag is absent', async () => {
    const r = await run(['update', '5', '--priority', 'high']);
    const body = r.http.put.mock.calls[0][1];
    expect(body).not.toHaveProperty('progress');
    expect(body).not.toHaveProperty('clearProgress');
  });

  it.each(['120', '-5', '1.5', 'abc'])('rejects %s without any request', async (value) => {
    const r = await run(['update', '5', '--progress', value]);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
    expect(r.stderr).toContain('--progress');
  });
});

describe('pm task create --progress', () => {
  const create = (args: string[], response = ok({ id: 9 })) =>
    run(['create', '--project-id', '4', '--name', 'T', ...args], response);

  it('sends the manual progress', async () => {
    const r = await create(['--progress', '10']);
    expect(r.http.post).toHaveBeenCalledWith('/progress/tasks', expect.objectContaining({ progress: 10 }));
  });

  it('sends no progress by default', async () => {
    const r = await create([]);
    expect(r.http.post.mock.calls[0][1]).not.toHaveProperty('progress');
  });

  it.each(['auto', '101', 'x'])('rejects %s without any request', async (value) => {
    const r = await create(['--progress', value]);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
    expect(r.stderr).toContain('--progress');
  });
});

describe('fmtProgress (rp-pm-task-0099)', () => {
  it.each([
    [{ progress: 30, progressSource: 'ESTIMATED' }, '30%（估）'],
    [{ progress: 60, progressSource: 'MANUAL' }, '60%'],
    [{ progress: 0, progressSource: 'MANUAL' }, '0%'],
    [{ progress: 100, progressSource: 'COMPLETED' }, '100%'],
    [{ progress: 45, progressSource: 'ROLLUP' }, '45%（汇总）'],
    [{ progress: 30 }, '30%'], // old backend: no source
    [{ progress: 30, progressSource: 'SOMETHING_NEW' }, '30%'],
    [{}, '-'],
    [{ progress: null }, '-'],
  ])('%j → %s', (task, text) => {
    expect(fmtProgress(task, '-')).toBe(text);
  });
});

describe('pm task get / list show progress', () => {
  const task = { id: 5, name: 'N', status: 'in_progress', progress: 30, progressSource: 'ESTIMATED', manualProgress: null };

  it('get prints the effective progress with its source', async () => {
    expect((await run(['get', '5'], ok(task))).stdout).toMatch(/进度:\s+30%（估）/);
  });

  it('get against an old backend shows the plain number', async () => {
    const { progressSource, ...old } = task;
    const r = await run(['get', '5'], ok(old));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toMatch(/进度:\s+30%\n/);
  });

  it('get --json passes the source fields through', async () => {
    const r = await run(['get', '5', '--json'], ok(task));
    expect(JSON.parse(r.stdout)).toMatchObject({ progress: 30, progressSource: 'ESTIMATED', manualProgress: null });
  });

  it('list prints a progress column', async () => {
    const r = await run(['list', '4'], ok([task, { ...task, id: 6, progress: 60, progressSource: 'MANUAL' }]));
    expect(r.stdout).toContain('进度');
    expect(r.stdout).toContain('30%（估）');
    expect(r.stdout).toContain('60%');
  });

  it('list against an old backend does not fail', async () => {
    const r = await run(['list', '4'], ok([{ id: 7, name: 'Old', status: 'in_progress' }]));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('Old');
  });

  it('list --json is the raw response', async () => {
    const r = await run(['list', '4', '--json'], ok([task]));
    expect(JSON.parse(r.stdout)[0].progressSource).toBe('ESTIMATED');
  });

  it('list --csv appends progress and its source', async () => {
    const r = await run(['list', '4', '--csv'], ok([task]));
    const [head, row] = r.stdout.split('\n');
    expect(head).toBe('ID,Name,Status,Priority,Owner,Deadline,Progress,ProgressSource');
    expect(row).toMatch(/,30,ESTIMATED$/);
  });
});

describe('pm task create hints (rp-pm-task-0104)', () => {
  const hints = [
    { field: 'estimatedHours', code: 'ESTIMATED_HOURS_MISSING', message: '未填预估工时，项目进度暂按任务数计算' },
    { field: 'deadline', code: 'DEADLINE_MISSING', message: '未填截止日期，设置后可按期提醒' },
  ];
  const create = (args: string[], response: ReturnType<typeof ok>) =>
    run(['create', '--project-id', '4', '--name', 'T', ...args], response);

  it('prints one hint line per backend hint, after the created line, with how to fix it', async () => {
    const r = await create([], ok({ id: 9, hints }));
    const lines = r.stdout.split('\n');
    expect(lines[0]).toContain('任务已创建');
    expect(lines[1]).toBe('提示：未填预估工时，项目进度暂按任务数计算；可用 pm task update 9 --estimated-hours N 补填');
    expect(lines[2]).toBe('提示：未填截止日期，设置后可按期提醒；可用 pm task update 9 --deadline YYYY-MM-DD 补填');
    expect(r.exitCode).toBeUndefined();
  });

  it('prints only what the backend reports', async () => {
    const r = await create(['--estimated-hours', '2'], ok({ id: 9, hints: [hints[1]] }));
    expect(r.stdout).not.toContain('预估工时');
    expect(r.stdout).toContain('未填截止日期');
  });

  it('invents nothing when the backend sent no hints (old backend)', async () => {
    const r = await create([], ok({ id: 9 }));
    expect(r.stdout).not.toContain('提示');
  });

  it('shows an unknown hint code as the backend worded it', async () => {
    const r = await create([], ok({ id: 9, hints: [{ code: 'FUTURE', message: '新提示' }] }));
    expect(r.stdout).toContain('提示：新提示');
    expect(r.stdout).not.toContain('补填');
  });

  it('--json prints no hint text, the hints array is in the JSON', async () => {
    const r = await create(['--json'], ok({ id: 9, hints }));
    expect(r.stdout).not.toContain('提示：');
    expect(JSON.parse(r.stdout).hints).toEqual(hints);
  });
});

describe('help text (rp-pm-task-0093)', () => {
  it.each(['create', 'update'])('%s documents --progress, --deadline and --planned-*-date formats', async (cmd) => {
    // commander wraps long option text; compare on one line
    const help = (await run([cmd, '--help'])).stdout.replace(/\s+/g, ' ');
    expect(help).toMatch(cmd === 'update' ? /--progress <0-100\|auto>/ : /--progress <0-100>/);
    expect(help).toMatch(/--deadline <date> Deadline: YYYY-MM-DD \(date only = 23:59\) or "YYYY-MM-DD HH:mm:ss"/);
    expect(help).toMatch(/--planned-start-date <date> Planned start date: YYYY-MM-DD only/);
    expect(help).toMatch(/--planned-end-date <date> .*YYYY-MM-DD only/);
  });
});
