import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDesignCommands } from '../index';
import { Envelope, Responder, bizError, noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';

/** prd-0192 (api-0004 §6.4 / §6.6, TS-76): `design create / submit-review --task`. */

const BODY = '# 总体架构\n';
const SYNC = [
  { taskId: 165, taskNo: '41-5', source: 'PLATFORM', outcome: 'ADVANCED', message: '已开始 #41-5《信号统一处理》' },
  { taskId: 166, taskNo: '41-6', source: 'PLATFORM', outcome: 'IGNORED', reason: 'NO_PERMISSION', message: '未能更新任务 #41-6 的状态：无编辑权限' },
];
const withSync = (data: unknown, taskSync: unknown = SYNC) => ({ ...ok(data), taskSync } as Envelope);

/** by-no answers task 165, a write answers `written`, the read-back answers `stored`. */
const server = (written: Envelope, stored = BODY): Responder => (method, url) =>
  url.includes('by-no') ? ok({ id: 165, name: '信号统一处理', projectId: 1 })
    : method === 'post' ? written
      : ok({ docNo: 'arc-0009', draftVersion: { contentMd: stored } });

let dir: string;
let md: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-task-'));
  md = path.join(dir, 'arc.md');
  fs.writeFileSync(md, BODY);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { process.env.GOOD7OB_PROJECT_ID = '1'; });
afterEach(() => {
  delete process.env.GOOD7OB_PROJECT_ID;
  vi.restoreAllMocks();
});

const create = (args: string[], response: Responder) =>
  runCli(registerDesignCommands, ['design', 'create', '--product', '2', '--type', 'arc', '--title', 't', '--file', md, ...args], response);
const review = (args: string[], response: Responder) =>
  runCli(registerDesignCommands, ['design', 'submit-review', 'arc-0009', '--product', '2', ...args], response);

describe('design create --task', () => {
  it('TS-76: resolves the display number, sends taskIds and prints one result per task to stderr', async () => {
    const r = await create(['--task', '41-5', '--task', '166'], server(withSync({ docNo: 'arc-0009', title: 't' })));
    expect(r.http.post).toHaveBeenCalledWith('/forge/products/2/designs', { docType: 'arc', title: 't', contentMd: BODY, taskIds: [165, 166] });
    expect(r.stdout).toContain('已创建设计文档草稿 arc-0009');
    expect(r.stdout).not.toContain('#41-5');
    expect(r.stderr).toContain('✓ 已开始 #41-5《信号统一处理》');
    expect(r.stderr).toContain('⚠ 未能更新任务 #41-6 的状态：无编辑权限');
    expect(r.exitCode).toBeUndefined();
  });

  it('without --task the body has no taskIds, and a server that answers nothing prints nothing', async () => {
    const r = await create([], server(ok({ docNo: 'arc-0009', title: 't' })));
    expect(r.http.post.mock.calls[0]).toEqual(['/forge/products/2/designs', { docType: 'arc', title: 't', contentMd: BODY }]);
    expect(Object.keys(r.http.post.mock.calls[0][1] as object)).toEqual(['docType', 'title', 'contentMd']);
    expect(r.stderr).toBe('');
  });

  it('--json: stdout stays the created document alone', async () => {
    const r = await create(['--task', '166', '--json'], server(withSync({ docNo: 'arc-0009', title: 't' }, [SYNC[1]])));
    expect(JSON.parse(r.stdout)).toEqual({ docNo: 'arc-0009', title: 't', verified: true });
    expect(r.stderr).toContain('⚠ 未能更新任务 #41-6');
  });

  it('an old server that ignores taskIds: the document is created, the tasks are reported as unconfirmed', async () => {
    const r = await create(['--task', '166'], server(ok({ docNo: 'arc-0009', title: 't' })));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('已创建设计文档草稿 arc-0009');
    expect(r.stderr).toContain('不能确认这些任务已关联或已开始：内部 id 166');
    expect(r.stderr).not.toContain('✓');
  });

  it('the task results are still shown when the read-back fails: the document and the started task exist', async () => {
    const r = await create(['--task', '41-5'], server(withSync({ docNo: 'arc-0009', title: 't' }, [SYNC[0]]), 'other'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('✓ 已开始 #41-5');
    expect(r.stderr).toContain('文档 arc-0009 已保存，但读回校验失败');
  });

  it('a number that cannot be resolved stops before the document is created, without a design-document text', async () => {
    const r = await create(['--task', '99-1'], (_m, url) => (url.includes('by-no') ? bizError(1002, '任务不存在') : ok({})));
    expect(r.http.post).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--task 99-1 查不到任务：任务不存在');
    expect(r.stderr).not.toContain('设计文档（或版本）不存在');
  });

  it('a malformed ref is refused with no request at all', async () => {
    const r = await create(['--task', 'abc'], ok(null));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('✗ 参数错误: 任务号格式');
    expect(noHttpCalls(r)).toBe(true);
  });

  it('the server refusing the tasks (1001) shows its text', async () => {
    const r = await create(['--task', '166'], server(bizError(1001, '关联任务必须属于同一项目')));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('关联任务必须属于同一项目');
  });
});

describe('design submit-review --task', () => {
  const submitted = { docNo: 'arc-0009', status: 'reviewing', approvalId: 55 };

  it('adds taskIds to the body, with and without a note, and prints the results', async () => {
    const r = await review(['--task', '41-5', '--note', '请评审'], server(withSync(submitted)));
    expect(r.http.post).toHaveBeenCalledWith('/forge/products/2/designs/arc-0009/submit-review', { note: '请评审', taskIds: [165] });
    expect(r.stdout).toBe('✓ 已提交评审 arc-0009（状态 reviewing）\n  审批 ID: 55');
    expect(r.stderr).toContain('✓ 已开始 #41-5');
    const bare = await review(['--task', '166'], server(withSync(submitted)));
    expect(bare.http.post).toHaveBeenLastCalledWith('/forge/products/2/designs/arc-0009/submit-review', { taskIds: [166] });
  });

  it('no taskSync in the answer: submitted, the task is reported as unconfirmed', async () => {
    const r = await review(['--task', '165'], server(ok(submitted)));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('已提交评审 arc-0009');
    expect(r.stderr).toContain('不能确认这些任务已关联或已开始：内部 id 165');
    expect(r.stderr).not.toContain('✓');
  });

  it('without --task: the body is unchanged; tasks linked before that were started are told on stderr only', async () => {
    const r = await review([], server(withSync(submitted, [SYNC[0]])));
    expect(r.http.post).toHaveBeenCalledWith('/forge/products/2/designs/arc-0009/submit-review', {});
    expect(r.stdout).toBe('✓ 已提交评审 arc-0009（状态 reviewing）\n  审批 ID: 55');
    expect(r.stderr).toBe('关联任务：\n  ✓ 已开始 #41-5《信号统一处理》（内部 id 165）');
  });
});
