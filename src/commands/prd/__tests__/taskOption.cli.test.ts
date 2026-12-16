import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerPrdCommands } from '../index';
import { Envelope, Responder, bizError, noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';

/** prd-0192 (api-0004 §6.4): `prd import-file --task` and `prd request-approval --task`. */

const prd = (args: string[], response: Responder = ok(null)) => runCli(registerPrdCommands, ['prd', ...args], response);
const SYNC = [{ taskId: 165, taskNo: '41-5', source: 'PLATFORM', outcome: 'ADVANCED', message: '已开始 #41-5《x》' }];
const withSync = (data: unknown) => ({ ...ok(data), taskSync: SYNC } as unknown as Envelope);

let dir: string;
let md: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prd-task-'));
  md = path.join(dir, 'prd.md');
  fs.writeFileSync(md, '# 首页 PRD\n\n内容\n');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe('prd import-file --task', () => {
  const imported = { sessionId: '1', documentId: 5, title: '首页 PRD', version: 'v1' };

  it('sends taskIds and prints the results after the import', async () => {
    const r = await prd(['import-file', md, '--product-id', '10', '--task', '165'], withSync(imported));
    expect(r.http.post.mock.calls[0][1]).toMatchObject({ productId: 10, taskIds: [165] });
    expect(r.stdout).toContain('✓ 导入成功');
    expect(r.stdout).not.toContain('#41-5');
    expect(r.stderr).toContain('✓ 已开始 #41-5《x》');
    expect(r.exitCode).toBeUndefined();
  });

  it('--json: stdout stays the result alone, the task results go to stderr', async () => {
    const r = await prd(['import-file', md, '--product-id', '10', '--task', '165', '--json'], withSync(imported));
    expect(JSON.parse(r.stdout)).toEqual(imported);
    expect(r.stderr).toContain('✓ 已开始 #41-5《x》');
  });

  it('no taskSync in the answer: imported, the task is reported as unconfirmed', async () => {
    const r = await prd(['import-file', md, '--product-id', '10', '--task', '165'], ok(imported));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('✓ 导入成功');
    expect(r.stderr).toContain('不能确认这些任务已关联或已开始：内部 id 165');
    expect(r.stderr).not.toContain('✓');
  });

  it('without --task the body is the one it always was', async () => {
    const r = await prd(['import-file', md, '--product-id', '10'], ok(imported));
    expect(r.http.post.mock.calls[0]).toEqual(['/forge/prd/import',
      { title: '首页 PRD', content: '# 首页 PRD\n\n内容\n', language: 'zh', productId: 10, prdNo: undefined }]);
    expect(Object.keys(r.http.post.mock.calls[0][1] as object)).toEqual(['title', 'content', 'language', 'productId', 'prdNo']);
    expect(r.stderr).toBe('');
  });

  it('a malformed ref is a parameter error with no request; a refusal by the server shows its text', async () => {
    const bad = await prd(['import-file', md, '--task', 'abc']);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('✗ 参数错误: 任务号格式');
    expect(noHttpCalls(bad)).toBe(true);
    const refused = await prd(['import-file', md, '--product-id', '10', '--task', '165'], bizError(1001, '关联任务最多 10 个'));
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('✗ 导入失败: 关联任务最多 10 个');
  });
});

describe('prd request-approval --task', () => {
  it('sends taskIds next to the description and prints the results', async () => {
    const r = await prd(['request-approval', '500', '--description', 'please', '--task', '165'], withSync({ id: 55 }));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/500/request-approval', { description: 'please', taskIds: [165] });
    expect(r.stdout).toBe('✓ 文档 #500 已提交审批，审批 #55（good7ob approval get 55）');
    expect(r.stderr).toContain('✓ 已开始 #41-5《x》');
  });

  it('no taskSync in the answer: submitted, the task is reported as unconfirmed', async () => {
    const r = await prd(['request-approval', '500', '--task', '165'], ok({ id: 55 }));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('文档 #500 已提交审批');
    expect(r.stderr).toContain('不能确认这些任务已关联或已开始：内部 id 165');
    expect(r.stderr).not.toContain('✓');
  });

  it('a 1001 about the tasks is not explained as a note that is too long', async () => {
    const r = await prd(['request-approval', '500', '--task', '165'], bizError(1001, '关联任务必须属于同一项目'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('关联任务必须属于同一项目');
    expect(r.stderr).not.toContain('超过 2000 字');
  });
});
