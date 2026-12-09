import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDesignCommands } from '../index';
import { Envelope, Responder, bizError, httpError, noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';

const design = (args: string[], response: Responder = ok(null)) => runCli(registerDesignCommands, ['design', ...args], response);

const BASE = '/forge/products/10/designs';
const ver = (contentMd: string, extra = {}) => ({ versionNo: null, versionLabel: null, title: 'T', contentMd, publishedAt: null, ...extra });
const detail = (over: Record<string, unknown> = {}) => ({
  docNo: 'arc-0003', docType: 'arc', title: '总体架构', status: 'draft', productId: 10,
  publishedVersion: null, draftVersion: ver(''), pendingReviewApprovalId: null, pendingProposalCount: 0, canEdit: true, ...over,
});

let dir: string;
const file = (name: string, content: string | Buffer) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
};

beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-cli-')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { delete process.env.GOOD7OB_PRODUCT_ID; });
afterEach(() => vi.restoreAllMocks());

async function expectRejected(args: string[], needle: string) {
  const r = await design(args);
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('参数错误');
  expect(r.stderr).toContain(needle);
  expect(noHttpCalls(r)).toBe(true);
}

/** Server stand-in: create / update answer `write`, a GET of the document answers `stored`. */
const echoing = (stored: string, writeAnswer: Envelope = ok(detail())): Responder => (method) =>
  method === 'get' ? ok(detail({ draftVersion: ver(stored) })) : writeAnswer;

describe('design: shared input rules', () => {
  it('needs a product (--product or GOOD7OB_PRODUCT_ID) and a well-formed docNo, before any HTTP call', async () => {
    await expectRejected(['list'], '--product');
    await expectRejected(['list', '--product', 'x'], '--product');
    await expectRejected(['get', 'arc-3', '--product', '10'], 'docNo');
    await expectRejected(['get', 'ui-0001', '--product', '10'], 'docNo');
    await expectRejected(['get', '../x', '--product', '10'], 'docNo');
  });

  it('takes the product from GOOD7OB_PRODUCT_ID', async () => {
    process.env.GOOD7OB_PRODUCT_ID = '10';
    const r = await design(['list'], ok({ records: [], total: 0 }));
    expect(r.http.get).toHaveBeenCalledWith(BASE, { params: {} });
  });

  it('has no delete command', async () => {
    const r = await design(['delete', 'arc-0001', '--product', '10']);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });
});

describe('design list', () => {
  const page = ok({ records: [{ docNo: 'arc-0003', docType: 'arc', title: '总体架构', status: 'published', publishedVersionLabel: '1.0.2', pendingProposalCount: 1, updatedAt: 1765000000000 }], total: 41, current: 2, size: 20 });

  it('GETs the list with no filters by default and prints the rows and the total', async () => {
    const r = await design(['list', '--product', '10'], page);
    expect(r.http.get).toHaveBeenCalledWith(BASE, { params: {} });
    expect(r.stdout).toContain('arc-0003');
    expect(r.stdout).toContain('总体架构');
    expect(r.stdout).toContain('1.0.2');
    expect(r.stdout).toContain('41');
  });

  it('maps --type / --status / -k / --page / --limit to docType / status / keyword / pageNum / pageSize', async () => {
    const r = await design(['list', '--product', '10', '--type', 'api', '--status', 'draft', '-k', '登录', '--page', '2', '--limit', '50'], page);
    expect(r.http.get).toHaveBeenCalledWith(BASE, { params: { docType: 'api', status: 'draft', keyword: '登录', pageNum: 2, pageSize: 50 } });
  });

  it('prints the raw page with --json', async () => {
    const r = await design(['list', '--product', '10', '--json'], page);
    expect(JSON.parse(r.stdout).total).toBe(41);
  });

  it('rejects bad --type / --status / --limit locally (ui is not a design doc type)', async () => {
    await expectRejected(['list', '--product', '10', '--type', 'ui'], '--type');
    await expectRejected(['list', '--product', '10', '--status', 'done'], '--status');
    await expectRejected(['list', '--product', '10', '--limit', '101'], '--limit');
    await expectRejected(['list', '--product', '10', '--page', '0'], '--page');
  });

  it('shows the business error and exits 1 (2000 = not a member)', async () => {
    const r = await design(['list', '--product', '10'], bizError(2000, '无权访问'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('2000');
    expect(r.stderr).toContain('无权访问');
  });
});

describe('design get', () => {
  const published = detail({
    docNo: 'api-0001', docType: 'api', status: 'published',
    publishedVersion: ver('# 已发布\r\n正文\n', { versionNo: 2, versionLabel: '1.0.2' }), draftVersion: null,
  });

  it('GETs the detail of the document and prints the body', async () => {
    const r = await design(['get', 'arc-0003', '--product', '10'], ok(detail({ draftVersion: ver('# 草稿正文') })));
    expect(r.http.get).toHaveBeenCalledWith(`${BASE}/arc-0003`, { params: undefined });
    expect(r.stdout).toContain('arc-0003');
    expect(r.stdout).toContain('# 草稿正文');
  });

  it('shows the published body of a published document', async () => {
    const r = await design(['get', 'api-0001', '--product', '10'], ok(published));
    expect(r.stdout).toContain('1.0.2');
    expect(r.stdout).toContain('# 已发布');
  });

  it('--out writes the body byte for byte (CRLF, no extra trailing newline) and does not print it', async () => {
    const out = path.join(dir, 'out.md');
    const r = await design(['get', 'api-0001', '--product', '10', '--out', out], ok(published));
    expect(fs.readFileSync(out, 'utf8')).toBe('# 已发布\r\n正文\n');
    expect(r.stdout).toContain(out);
    expect(r.stdout).not.toContain('# 已发布');
  });

  it('--json prints the whole detail', async () => {
    const r = await design(['get', 'api-0001', '--product', '10', '--json'], ok(published));
    expect(JSON.parse(r.stdout).publishedVersion.contentMd).toBe('# 已发布\r\n正文\n');
  });

  it('exits 1 with the server message when the document does not exist (1002)', async () => {
    const r = await design(['get', 'arc-0099', '--product', '10'], bizError(1002, '设计文档不存在: arc-0099'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('不存在');
  });
});

describe('design create', () => {
  it('POSTs docType / title / contentMd verbatim, reads it back and prints the assigned number', async () => {
    const f = file('c1.md', '# 架构\n\n正文\n');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', '总体架构', '--file', f], echoing('# 架构\n\n正文\n'));
    expect(r.http.post).toHaveBeenCalledWith(BASE, { docType: 'arc', title: '总体架构', contentMd: '# 架构\n\n正文\n' });
    expect(r.http.get).toHaveBeenCalledWith(`${BASE}/arc-0003`, { params: undefined });
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('arc-0003');
    expect(r.stdout).toContain('读回校验');
  });

  it('sends the file untouched: CRLF, BOM, trailing and leading whitespace, no final newline', async () => {
    const text = '﻿  \r\n# 标题\r\n\r\n  正文  \r\n\t';
    const f = file('c2.md', Buffer.from(text, 'utf8'));
    const r = await design(['create', '--product', '10', '--type', 'db', '--title', 't', '--file', f], echoing(text));
    expect(r.http.post.mock.calls[0][1].contentMd).toBe(text);
    expect(r.exitCode).toBeUndefined();
  });

  it('--json prints the created document and verified: true', async () => {
    const f = file('c3.md', 'x');
    const r = await design(['create', '--product', '10', '--type', 'other', '--title', 't', '--file', f, '--json'], echoing('x'));
    const out = JSON.parse(r.stdout);
    expect(out.docNo).toBe('arc-0003');
    expect(out.verified).toBe(true);
  });

  it('fails with a non-zero exit when the read-back body differs, and says the document exists', async () => {
    const f = file('c4.md', '# a\r\nb\r\n');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], echoing('# a\nb\n'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('读回校验');
    expect(r.stderr).toContain('arc-0003');
  });

  it('a trailing-whitespace-only difference is still a mismatch (no trim, no newline normalisation)', async () => {
    const f = file('c5.md', 'abc\n');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], echoing('abc'));
    expect(r.exitCode).toBe(1);
  });

  it('fails when the read-back has no body at all', async () => {
    const f = file('c6.md', 'abc');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], (m) => (m === 'get' ? ok(detail({ draftVersion: null })) : ok(detail())));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('读回校验');
  });

  it('fails when the read-back request itself fails', async () => {
    const f = file('c7.md', 'abc');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], (m) => (m === 'get' ? bizError(2000, '无权') : ok(detail())));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('arc-0003');
  });

  it('does not read back when the POST itself fails', async () => {
    const f = file('c8.md', 'abc');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], bizError(1007, '产品已归档，设计文档只读'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('1007');
    expect(r.http.get).not.toHaveBeenCalled();
  });

  describe('when the POST may have reached the server', () => {
    // A transport failure as axios rejects it: no response body, only a message (and a string code the ApiClient drops).
    const transport = (message: string, code?: string): Envelope =>
      ({ __httpError: { message, code } } as unknown as Envelope);
    const create = (name: string, response: Responder) =>
      design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', file(name, 'abc')], response);

    it.each([
      ['client timeout', 'timeout of 30000ms exceeded', 'ECONNABORTED'],
      ['gateway timeout', 'Request failed with status code 504'],
      ['bad gateway', 'Request failed with status code 502'],
      ['connection reset after sending', 'read ECONNRESET', 'ECONNRESET'],
    ])('%s: tells the user to run design list before retrying, keeps the cause, exits 1', async (_n, message, code) => {
      const r = await create(`t-${_n.replace(/ /g, '-')}.md`, (m) => (m === 'post' ? transport(message, code) : ok(detail())));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('创建设计文档失败');
      expect(r.stderr).toContain(message);
      expect(r.stderr).toContain('good7ob design list --product 10');
      expect(r.stderr).toContain('重复的草稿');
      expect(r.http.get).not.toHaveBeenCalled();
    });

    // The gateway answers 502 / 503 / 504 with a JSON body: ApiClient turns it into a numeric `code` (= the HTTP status).
    it.each([
      [502, { message: 'Bad Gateway' }],
      [503, { msg: 'Service Unavailable' }],
      [504, { message: 'Endpoint request timed out' }],
    ])('HTTP %i with a JSON body: still tells the user to run design list, keeps the cause, exits 1', async (status, body) => {
      const r = await create(`t-json-${status}.md`, (m) => (m === 'post' ? httpError(status, body) : ok(detail())));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('创建设计文档失败');
      expect(r.stderr).toContain(Object.values(body)[0]);
      expect(r.stderr).toContain('good7ob design list --product 10');
      expect(r.stderr).toContain('重复的草稿');
      expect(r.stderr).toContain(`HTTP ${status}`);
      expect(r.http.get).not.toHaveBeenCalled();
    });

    it('a client error (HTTP 400 with a JSON body) or a business error 1001 gets no list hint', async () => {
      const bad = await create('n-400.md', (m) => (m === 'post' ? httpError(400, { message: '参数错误' }) : ok(detail())));
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr).toContain('参数错误');
      expect(bad.stderr).not.toContain('design list');
      const biz = await create('n-1001.md', bizError(1001, '标题不能为空'));
      expect(biz.exitCode).toBe(1);
      expect(biz.stderr).toContain('标题不能为空');
      expect(biz.stderr).not.toContain('design list');
    });

    it.each([
      ['DNS failure', 'getaddrinfo ENOTFOUND api.example.invalid', 'ENOTFOUND'],
      ['connection refused', 'connect ECONNREFUSED 127.0.0.1:443', 'ECONNREFUSED'],
      ['connect timeout', 'connect ETIMEDOUT 10.0.0.1:443', 'ETIMEDOUT'],
    ])('%s (request never reached the server): no list hint', async (_n, message, code) => {
      const r = await create(`n-${_n.replace(/ /g, '-')}.md`, (m) => (m === 'post' ? transport(message, code) : ok(detail())));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(message);
      expect(r.stderr).not.toContain('design list');
    });

    it('a business error from the server gets no list hint', async () => {
      const r = await create('n-biz.md', bizError(1007, '产品已归档，设计文档只读'));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).not.toContain('design list');
    });

    it('a timeout of the read-back keeps its own message (document saved, numbered), without the list hint', async () => {
      const r = await create('n-readback.md', (m) => (m === 'get' ? transport('timeout of 30000ms exceeded', 'ECONNABORTED') : ok(detail())));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('arc-0003 已保存');
      expect(r.stderr).not.toContain('design list');
    });
  });

  it('shows 1001 (bad type / title) from the server', async () => {
    const f = file('c9.md', 'abc');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f], bizError(1001, '标题不能为空'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('标题不能为空');
  });

  it('prints the template warnings the server returns, still verifying', async () => {
    const f = file('c10.md', 'abc');
    const r = await design(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', f],
      echoing('abc', ok(detail({ warnings: [{ message: '缺少「背景」章节' }] }))));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('缺少「背景」章节');
  });

  it('validates locally, with no HTTP call', async () => {
    const good = file('c11.md', 'abc');
    await expectRejected(['create', '--product', '10', '--type', 'ui', '--title', 't', '--file', good], '--type');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', ' ', '--file', good], '--title');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 'x'.repeat(201), '--file', good], '--title');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', path.join(dir, 'nope.md')], '不存在');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', file('empty.md', '')], '为空');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', dir], '--file');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', file('bad.md', Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]))], 'UTF-8');
    await expectRejected(['create', '--product', '10', '--type', 'arc', '--title', 't', '--file', file('nul.md', 'a\u0000b')], 'NUL');
  });

  it('requires --type, --title and --file', async () => {
    const r = await design(['create', '--product', '10']);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });
});

describe('design update', () => {
  it('PUTs contentMd (and --title) verbatim, then reads it back', async () => {
    const f = file('u1.md', '新正文\r\n');
    const r = await design(['update', 'arc-0003', '--product', '10', '--file', f, '--title', '新标题'], echoing('新正文\r\n'));
    expect(r.http.put).toHaveBeenCalledWith(`${BASE}/arc-0003`, { contentMd: '新正文\r\n', title: '新标题' });
    expect(r.http.get).toHaveBeenCalledWith(`${BASE}/arc-0003`, { params: undefined });
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toContain('arc-0003');
  });

  it('omits title when --title is not given', async () => {
    const f = file('u2.md', 'x');
    const r = await design(['update', 'arc-0003', '--product', '10', '--file', f], echoing('x'));
    expect(r.http.put).toHaveBeenCalledWith(`${BASE}/arc-0003`, { contentMd: 'x' });
  });

  it('exits 1 when the read-back body differs', async () => {
    const f = file('u3.md', 'abc  ');
    const r = await design(['update', 'arc-0003', '--product', '10', '--file', f], echoing('abc'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('读回校验');
  });

  it('on a non-draft document (1007) points to `design propose` and does not read back', async () => {
    const f = file('u4.md', 'x');
    const r = await design(['update', 'api-0001', '--product', '10', '--file', f], bizError(1007, '只有草稿可以直接编辑，已发布的修改请提交修改提议'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('design propose');
    expect(r.stderr).toContain('只有草稿可以直接编辑');
    expect(r.http.get).not.toHaveBeenCalled();
  });

  it('shows 1002 (no such document) and validates the file locally', async () => {
    const f = file('u5.md', 'x');
    const r = await design(['update', 'arc-0099', '--product', '10', '--file', f], bizError(1002, '设计文档不存在: arc-0099'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('不存在');
    await expectRejected(['update', 'arc-0003', '--product', '10', '--file', file('u-empty.md', '')], '为空');
    await expectRejected(['update', 'arc-0003', '--product', '10', '--file', f, '--title', ' '], '--title');
  });
});

describe('design submit-review', () => {
  it('POSTs to submit-review and prints the approval id', async () => {
    const r = await design(['submit-review', 'arc-0003', '--product', '10'], ok({ docNo: 'arc-0003', status: 'reviewing', approvalId: 77 }));
    expect(r.http.post).toHaveBeenCalledWith(`${BASE}/arc-0003/submit-review`, {});
    expect(r.stdout).toContain('77');
    expect(r.stdout).toContain('reviewing');
  });

  it('sends --note and prints JSON with --json', async () => {
    const r = await design(['submit-review', 'arc-0003', '--product', '10', '--note', '请评审', '--json'], ok({ docNo: 'arc-0003', status: 'reviewing', approvalId: '2119699347172331521' }));
    expect(r.http.post).toHaveBeenCalledWith(`${BASE}/arc-0003/submit-review`, { note: '请评审' });
    expect(JSON.parse(r.stdout).approvalId).toBe('2119699347172331521');
  });

  it('maps 1006 (review already pending) and 1007 (not a draft / empty body) to readable errors', async () => {
    const a = await design(['submit-review', 'arc-0003', '--product', '10'], bizError(1006, '该文档已有进行中的评审审批单'));
    expect(a.exitCode).toBe(1);
    expect(a.stderr).toContain('1006');
    expect(a.stderr).toContain('评审');
    const b = await design(['submit-review', 'arc-0003', '--product', '10'], bizError(1007, '只有草稿可以提交评审'));
    expect(b.exitCode).toBe(1);
    expect(b.stderr).toContain('1007');
  });

  it('rejects a --note over 2000 characters locally', async () => {
    await expectRejected(['submit-review', 'arc-0003', '--product', '10', '--note', 'x'.repeat(2001)], '--note');
  });
});

describe('design propose', () => {
  it('POSTs contentMd and --note as summary, prints proposal and approval ids', async () => {
    const f = file('p1.md', '改后\n');
    const r = await design(['propose', 'api-0001', '--product', '10', '--file', f, '--note', '补充错误码'],
      ok({ id: 5, docNo: 'api-0001', baseVersionLabel: '1.0.2', status: 'pending', approvalId: 88, stale: false }));
    expect(r.http.post).toHaveBeenCalledWith(`${BASE}/api-0001/proposals`, { contentMd: '改后\n', summary: '补充错误码' });
    expect(r.stdout).toContain('5');
    expect(r.stdout).toContain('88');
    expect(r.stdout).toContain('1.0.2');
  });

  it('omits summary without --note', async () => {
    const f = file('p2.md', 'x');
    const r = await design(['propose', 'api-0001', '--product', '10', '--file', f], ok({ id: 5, status: 'pending', approvalId: 88 }));
    expect(r.http.post).toHaveBeenCalledWith(`${BASE}/api-0001/proposals`, { contentMd: 'x' });
  });

  it('maps 1001 (unchanged) and 1007 (not published / in review) to readable errors', async () => {
    const f = file('p3.md', 'x');
    const a = await design(['propose', 'api-0001', '--product', '10', '--file', f], bizError(1001, '修改提议的内容与基准版本相同'));
    expect(a.exitCode).toBe(1);
    expect(a.stderr).toContain('相同');
    const b = await design(['propose', 'arc-0003', '--product', '10', '--file', f], bizError(1007, '只有已发布的文档可以提交修改提议'));
    expect(b.exitCode).toBe(1);
    expect(b.stderr).toContain('1007');
    expect(b.stderr).toContain('design update');
  });

  it('validates locally: --note over 500 characters, missing / empty file', async () => {
    const f = file('p4.md', 'x');
    await expectRejected(['propose', 'api-0001', '--product', '10', '--file', f, '--note', 'x'.repeat(501)], '--note');
    await expectRejected(['propose', 'api-0001', '--product', '10', '--file', file('p-empty.md', '')], '为空');
  });
});

describe('design versions', () => {
  it('GETs the published versions and prints them', async () => {
    const r = await design(['versions', 'api-0001', '--product', '10'], ok([
      { versionNo: 2, versionLabel: '1.0.2', publishedAt: 1765000000000, publishedBy: 9, source: 'PROPOSAL_MERGE' },
      { versionNo: 1, versionLabel: '1.0.1', publishedAt: 1764000000000, publishedBy: 9, source: 'EDIT' },
    ]));
    expect(r.http.get).toHaveBeenCalledWith(`${BASE}/api-0001/versions`, { params: undefined });
    expect(r.stdout).toContain('1.0.2');
    expect(r.stdout).toContain('PROPOSAL_MERGE');
  });

  it('says so when nothing is published, and prints JSON with --json', async () => {
    const empty = await design(['versions', 'arc-0003', '--product', '10'], ok([]));
    expect(empty.stdout).toContain('没有');
    const j = await design(['versions', 'arc-0003', '--product', '10', '--json'], ok([]));
    expect(JSON.parse(j.stdout)).toEqual([]);
  });

  it('exits 1 on 1002', async () => {
    const r = await design(['versions', 'arc-0099', '--product', '10'], bizError(1002, '设计文档不存在'));
    expect(r.exitCode).toBe(1);
  });
});
