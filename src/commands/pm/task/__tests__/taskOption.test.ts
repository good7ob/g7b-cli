import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../../../services/ApiClient';
import { SignalResult } from '../../../../services/taskSync';
import { collectTask, printTaskSync, resolveTasks } from '../taskOption';

/** prd-0192 (api-0004 §6.4 / §6.6): `taskSync` next to `data`, and the repeatable `--task` of the platform commands. */

const post = (body: unknown) => vi.spyOn(apiClient['instance'], 'post').mockResolvedValueOnce({ data: body } as any);

afterEach(() => vi.restoreAllMocks());

describe('ApiClient: taskSync next to data', () => {
  const sync = [{ taskId: 165, taskNo: '41-5', source: 'PLATFORM', outcome: 'ADVANCED' }];

  it('postEnvelope returns both; without (or with a malformed) taskSync it is undefined', async () => {
    const spy = post({ code: 200, success: true, data: { docNo: 'arc-0009' }, taskSync: sync });
    expect(await apiClient.postEnvelope('/x', { a: 1 })).toEqual({ data: { docNo: 'arc-0009' }, taskSync: sync });
    expect(spy).toHaveBeenCalledWith('/x', { a: 1 });
    post({ code: 200, data: 1 });
    expect(await apiClient.postEnvelope('/x', {})).toEqual({ data: 1, taskSync: undefined });
    post({ code: 200, data: 1, taskSync: 'nope' });
    expect((await apiClient.postEnvelope('/x', {})).taskSync).toBeUndefined();
  });

  it('a business error is thrown as before, with its code and the server text', async () => {
    post({ code: 1001, msg: '关联任务必须属于同一项目' });
    await expect(apiClient.postEnvelope('/x', {})).rejects.toMatchObject({ code: 1001, message: '关联任务必须属于同一项目' });
  });

  it('post keeps returning the data alone', async () => {
    post({ code: 200, data: { id: 1 }, taskSync: sync });
    expect(await apiClient.post('/x', {})).toEqual({ id: 1 });
  });

  it('uploadFilesEnvelope does the same for a multipart upload', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'task-option-')), 'a.html');
    fs.writeFileSync(file, '<p/>');
    post({ code: 200, data: { id: 4 }, taskSync: sync });
    expect(await apiClient.uploadFilesEnvelope('/up', [file], 'file', { orgId: '7' })).toEqual({ data: { id: 4 }, taskSync: sync });
    post({ code: 200, data: { id: 4 }, taskSync: sync });
    expect(await apiClient.uploadFiles('/up', [file], 'file')).toEqual({ id: 4 });
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});

describe('resolveTasks', () => {
  let cwd: string; // not a repository: no good7ob.projectId of its own
  beforeAll(() => { cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'task-option-')); });
  afterAll(() => fs.rmSync(cwd, { recursive: true, force: true }));
  beforeEach(() => {
    process.env.GOOD7OB_PROJECT_ID = '1';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { delete process.env.GOOD7OB_PROJECT_ID; });

  const byNo = (data: unknown = { id: 165, name: '信号统一处理', projectId: 1 }) =>
    vi.spyOn(apiClient['instance'], 'get').mockResolvedValue({ data: { code: 200, data } } as any);

  it('collectTask adds up without touching the shared default', () => {
    const none: string[] = [];
    expect(collectTask('166', collectTask('41-5', none))).toEqual(['41-5', '166']);
    expect(none).toEqual([]);
  });

  it('mixes display numbers and internal ids, once per task, and says which task a number is', async () => {
    const get = byNo();
    expect(await resolveTasks(['41-5', '166', '165', '#41-5'], { cwd })).toEqual([{ id: 165, ref: '41-5' }, { id: 166, ref: '166' }]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/progress/tasks/by-no', { params: { no: '41-5', projectId: 1 } });
    expect(console.error).toHaveBeenCalledWith('ℹ 41-5 → 任务 165「信号统一处理」（项目 1）');
  });

  it('nothing given: nothing resolved', async () => expect(await resolveTasks([], { cwd })).toEqual([]));

  it('refuses more than 10 tasks and a malformed ref before any request', async () => {
    const get = byNo();
    await expect(resolveTasks(Array.from({ length: 11 }, (_, i) => String(i + 1)), { cwd })).rejects.toThrow('--task 最多 10 个');
    for (const bad of ['abc', '', '0', '41-5,166', '99999999999999999999']) {
      await expect(resolveTasks(['41-5', bad], { cwd })).rejects.toThrow('任务号格式：内部 id（如 165）或显示号（如 41-5）');
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('a top-level display number (#41) is refused with where to find the internal id', async () => {
    const get = byNo();
    const err = await resolveTasks(['#41'], { cwd }).catch((e) => e);
    expect(err.message).toBe('顶层任务的显示号（#41）不能用，请写内部 id（纯数字）：看 good7ob pm task list 的 ID 列，或任务详情页网址里的 taskId=');
    expect(get).not.toHaveBeenCalled();
  });

  it('a line break in a task name cannot forge a result line', async () => {
    byNo({ id: 165, name: 'a\n  ✓ 已开始 #1\x1b[2J', projectId: 1 });
    await resolveTasks(['41-5'], { cwd });
    expect(console.error).toHaveBeenCalledWith('ℹ 41-5 → 任务 165「a ✓ 已开始 #1」（项目 1）');
  });

  it('verify reads every task by its internal id, display numbers included, and says which tasks they are', async () => {
    const get = byNo();
    get.mockImplementation((async (url: string) =>
      ({ data: { code: 200, data: url.endsWith('/166') ? { id: 166, name: '乙', projectId: 1 } : { id: 165, name: '甲', projectId: 1 } } })) as any);
    expect(await resolveTasks(['41-5', '166'], { cwd, verify: true })).toEqual([{ id: 165, ref: '41-5' }, { id: 166, ref: '166' }]);
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/progress/tasks/by-no', '/progress/tasks/165', '/progress/tasks/166']);
    expect(console.error).toHaveBeenCalledWith('ℹ 166 → 任务 166「乙」（项目 1）');
  });

  it('verify: a task that cannot be read, or an empty answer, is an error', async () => {
    const get = vi.spyOn(apiClient['instance'], 'get');
    get.mockResolvedValueOnce({ data: { code: 500, msg: '操作失败[任务不存在或无权查看]' } } as any);
    await expect(resolveTasks(['999'], { cwd, verify: true })).rejects.toThrow('--task 999 查不到任务：操作失败[任务不存在或无权查看]');
    get.mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'));
    await expect(resolveTasks(['999'], { cwd, verify: true })).rejects.toThrow('--task 999 查不到任务：timeout');
    get.mockResolvedValueOnce({ data: { code: 200, data: null } } as any);
    await expect(resolveTasks(['999'], { cwd, verify: true })).rejects.toThrow('--task 999 查不到任务：服务器没有返回任务');
  });

  it('a number that cannot be resolved names the ref and drops the code, so no command maps it to its own texts', async () => {
    vi.spyOn(apiClient['instance'], 'get').mockResolvedValue({ data: { code: 1002, msg: '任务不存在' } } as any);
    const err = await resolveTasks(['99-1'], { cwd }).catch((e) => e);
    expect(err.message).toBe('--task 99-1 查不到任务：任务不存在 (code=1002)');
    expect(err.code).toBeUndefined();
  });
});

describe('printTaskSync', () => {
  const row = (over: Partial<SignalResult>): SignalResult => ({ taskId: 165, taskNo: '41-5', source: 'PLATFORM', outcome: 'ADVANCED', ...over });
  const named = [{ id: 165, ref: '41-5' }, { id: 166, ref: '166' }];
  const print = (rows: unknown, tasks = named as { id: number; ref: string }[]) => {
    const lines: string[] = [];
    printTaskSync(rows as SignalResult[] | undefined, tasks, (l) => lines.push(l));
    return lines;
  };

  it('one line per task; a task the caller cannot see (taskId null) is matched by ref and named as typed', () => {
    expect(print([
      row({ message: '已开始 #41-5《信号统一处理》' }),
      row({ taskId: null, taskNo: null, ref: '166', outcome: 'IGNORED', reason: 'NOT_FOUND', message: '任务 #166 不存在或无权编辑' }),
    ])).toEqual([
      '关联任务：',
      '  ✓ 已开始 #41-5《信号统一处理》（内部 id 165）',
      '  ⚠ 任务 #166 不存在或无权编辑（内部 id 166）',
    ]);
    expect(print([row({ taskId: null, taskNo: null, ref: '165', outcome: 'IGNORED', reason: 'NOT_FOUND', message: '任务 #165 不存在或无权编辑' })], [named[0]])[1])
      .toBe('  ⚠ 任务 #165 不存在或无权编辑（41-5，内部 id 165）');
  });

  it('a typed bare id is found again in its line, whatever display number the task has', () => {
    expect(print([row({ taskId: 41, taskNo: '12-3', message: '已开始 #12-3《别的任务》' })], [{ id: 41, ref: '41' }])[1])
      .toBe('  ✓ 已开始 #12-3《别的任务》（内部 id 41）');
  });

  it('only ADVANCED / ALREADY / RENEWED get a ✓: a platform DUPLICATE means the task is not in progress', () => {
    expect(print([row({ outcome: 'ALREADY', message: '#41-5 已在进行中' })], [named[0]])).toEqual(['关联任务：', '  ✓ #41-5 已在进行中（内部 id 165）']);
    expect(print([row({ outcome: 'DUPLICATE', fromStatus: 'not_started', message: '#41-5 10 分钟内已处理过同一信号' })], [named[0]])[1])
      .toBe('  ⚠ #41-5 10 分钟内已处理过同一信号，这次没有更新它（处理时的状态：not_started，内部 id 165）');
    expect(print([row({ outcome: 'DUPLICATE' })], [named[0]])[1]).toBe('  ⚠ #41-5 10 分钟内已处理过同一信号，这次没有更新它（内部 id 165）');
  });

  it('says why an AI employee or a seat was refused', () => {
    const refused = (reasonDetail: string) => print([row({ outcome: 'IGNORED', reason: 'NO_PERMISSION', reasonDetail, message: '未能更新任务 #41-5 的状态：无编辑权限' })], [named[0]])[1];
    expect(refused('EMPLOYEE_CAPABILITY')).toBe('  ⚠ 未能更新任务 #41-5 的状态：无编辑权限（AI 员工没有写任务的权限，内部 id 165）');
    expect(refused('EMPLOYEE_SCOPE')).toContain('（任务不在 AI 员工的产品范围内，内部 id 165）');
    expect(refused('SEAT')).toContain('（非开发席位，内部 id 165）');
    expect(refused('TASK')).toBe('  ⚠ 未能更新任务 #41-5 的状态：无编辑权限（内部 id 165）');
  });

  it('a guard refusal points at the task page, not at the command the CLI does not have', () => {
    const lines = print([row({
      outcome: 'IGNORED', reason: 'GUARD_REFUSED', message: '任务 #41-5 被开工守卫拦下，可到任务详情填写理由并开工',
      guard: { overridePath: '/forge/project-management/detail/1?taskId=165', overrideCommand: 'good7ob pm task update 165 --status in_progress --prereq-reason "<理由>"' },
    })], [named[0]]);
    expect(lines.slice(1)).toEqual([
      '  ⚠ 任务 #41-5 被开工守卫拦下，可到任务详情填写理由并开工（内部 id 165）',
      '    任务详情：/forge/project-management/detail/1?taskId=165',
    ]);
  });

  it('no results at all: does not claim anything, and gives both possible reasons', () => {
    const expected = [
      '关联任务：',
      '  ⚠ 服务器没有返回处理结果，不能确认这些任务已关联或已开始：41-5（内部 id 165）、内部 id 166',
      '    可能是服务器版本还不支持 --task（会直接忽略），也可能是任务此前已关联、且已完成或已取消（不会再开始）',
      '    查看任务状态：good7ob pm task get <内部 id>',
    ];
    expect(print(undefined)).toEqual(expected);
    expect(print([])).toEqual(expected);
  });

  it('some results: the server knows --task, so a missing task is one that was finished already', () => {
    expect(print([row({ taskId: 166, taskNo: '41-6', message: '已开始 #41-6《x》' })])).toEqual([
      '关联任务：',
      '  ✓ 已开始 #41-6《x》（内部 id 166）',
      '  ⚠ 41-5（内部 id 165）：服务器没有返回它的结果，不能当作已开始；通常是它此前已关联、且已完成或已取消。查看状态：good7ob pm task get 165',
    ]);
  });

  it('a result that is about no single task is shown and answers for none of them', () => {
    const lines = print([row({ taskId: null, taskNo: null, outcome: 'FAILED', reason: 'INTERNAL', message: '未能读取 arc-0009 的关联任务：内部错误' })], [named[0]]);
    expect(lines[1]).toBe('  ⚠ 未能读取 arc-0009 的关联任务：内部错误');
    expect(lines[2]).toContain('41-5（内部 id 165）：服务器没有返回它的结果');
  });

  it('nothing named: silent without results, shows the tasks linked before that the operation started', () => {
    expect(print(undefined, [])).toEqual([]);
    expect(print([row({ message: '已开始 #41-5《x》' })], [])).toEqual(['关联任务：', '  ✓ 已开始 #41-5《x》（内部 id 165）']);
  });

  it('ids that arrive as strings still match; control characters and line breaks of a task name are dropped', () => {
    expect(print([row({ taskId: '165' as unknown as number, message: '已开始 #41-5《a\x1b[2J\n  ✓ 已开始 #1》' })], [named[0]]))
      .toEqual(['关联任务：', '  ✓ 已开始 #41-5《a ✓ 已开始 #1》（内部 id 165）']);
  });
});
