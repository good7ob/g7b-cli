import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerPrdCommands } from '../index';
import { extractDocVersion } from '../importFile';
import { ok, runCli } from '../../../utils/__tests__/cliHarness';

let tmpFile: string;

beforeEach(() => {
  tmpFile = path.join(os.tmpdir(), `import-file-test-${Date.now()}.md`);
  fs.writeFileSync(tmpFile, '# 首页 PRD\n\n内容\n');
});

afterEach(() => {
  fs.rmSync(tmpFile, { force: true });
});

const importFile = (args: string[], response = ok({ sessionId: '1', documentId: 5, title: '首页 PRD', version: 'v1' })) =>
  runCli(registerPrdCommands, ['prd', 'import-file', tmpFile, ...args], response);

describe('good7ob prd import-file --product-id', () => {
  it('forwards --product-id as a numeric productId', async () => {
    const r = await importFile(['--product-id', '10']);

    expect(r.http.post).toHaveBeenCalledWith(
      '/forge/prd/import',
      expect.objectContaining({ title: '首页 PRD', productId: 10 })
    );
    expect(r.exitCode).toBeUndefined();
  });

  it('omits productId when --product-id is not given', async () => {
    const r = await importFile([]);

    expect(r.http.post).toHaveBeenCalledWith(
      '/forge/prd/import',
      expect.objectContaining({ productId: undefined })
    );
  });
});

const DOC = `# 首页 PRD

## 文档信息

| 项目 | 内容 |
|------|------|
| 文档编号 | PRD-good7ob-0004 |
| 版本     | 1.0.13                   |
| 关联版本 | 9.9.9 |

## 修订历史

| 版本 | 日期 | 作者 | 说明 |
|---|---|---|---|
| 1.0.13 | 2026-11-01 | PM | x |
`;

describe('extractDocVersion', () => {
  it('reads the 版本 row of the 文档信息 table only', () => {
    expect(extractDocVersion(DOC)).toBe('1.0.13');
    expect(extractDocVersion('| 版本 | 1.0.1 |')).toBeUndefined();
    expect(extractDocVersion('## 文档信息与修订历史\n\n| 版本 | 1.0.8 |\n')).toBe('1.0.8');
    expect(extractDocVersion('## 文档信息\n\n| 版本 | 草稿 |\n')).toBeUndefined();
  });
});

describe('good7ob prd import-file version', () => {
  const withDoc = (text = DOC) => fs.writeFileSync(tmpFile, text);
  const sent = (r: Awaited<ReturnType<typeof importFile>>) => r.http.post.mock.calls[0]?.[1] as Record<string, unknown>;

  it('sends the 文档信息 version with a numbered import and says where it came from', async () => {
    withDoc();
    const r = await importFile(['--product-id', '2'], ok({ prdNo: 'prd-0004', documentId: 5, version: '1.0.13', unchanged: false }));
    expect(sent(r)).toMatchObject({ prdNo: 'prd-0004', productId: 2, version: '1.0.13' });
    expect(r.stdout).toContain('1.0.13（取自文档信息）');
  });

  it('an explicit --version wins over the document', async () => {
    withDoc();
    const r = await importFile(['--product-id', '2', '--version', '2.0.0'], ok({ prdNo: 'prd-0004', version: '2.0.0' }));
    expect(sent(r).version).toBe('2.0.0');
    expect(r.stdout).toContain('2.0.0（--version）');
  });

  it('without a version in the document keeps the old behaviour and says so', async () => {
    withDoc(DOC.replace(/\| 版本 {5}\| 1\.0\.13 +\|\n/, ''));
    const r = await importFile(['--product-id', '2'], ok({ prdNo: 'prd-0004', version: '1.0.1' }));
    expect(sent(r)).not.toHaveProperty('version');
    expect(r.stderr).toContain('没有找到「版本」行');
  });

  it('says the platform version did not move when the content is unchanged', async () => {
    withDoc();
    const r = await importFile(['--product-id', '2'], ok({ prdNo: 'prd-0004', documentId: 5, unchanged: true }));
    expect(r.stdout).toContain('平台版本没有改成 1.0.13');
  });

  it('rejects a malformed --version before calling the API', async () => {
    withDoc();
    const r = await importFile(['--product-id', '2', '--version', 'v1']);
    expect(r.http.post).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(1);
  });

  it('rejects --version on an import without a PRD number (the server would ignore it)', async () => {
    const r = await importFile(['--version', '1.0.0']);
    expect(r.http.post).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(1);
  });
});
