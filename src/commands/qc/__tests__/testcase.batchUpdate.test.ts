/**
 * `qc testcase update <ids...>` (more than one id) and `qc testcase update-batch <file>` — good7ob 生产任务 #15.
 *
 * The command runs through the real ApiClient against a fake HTTP server on 127.0.0.1, so nothing here can reach
 * a real backend: beforeAll points the client at the fake server and every test asserts it.
 */

import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import { Command, CommanderError } from 'commander';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../../services/ApiClient';
import { registerQcCommands } from '../index';
import { MAX_BATCH, parseCaseIds, parseUpdateFile, timer } from '../testcaseBatch';

interface Recorded { method: string; url: string; body: any }
type Reply = { status?: number; headers?: Record<string, string>; body: unknown };
type Handler = (req: Recorded, n: number) => Reply;

const okEnvelope = (data: unknown): Reply => ({ body: { code: 200, msg: '操作成功', success: true, data } });
const okResult = (caseId: number) => ({ caseId, success: true, code: null, message: null });
const badResult = (caseId: number, code: number, message: string) => ({ caseId, success: false, code, message });
/** A batch response where every item succeeds, except the ids in `failures` (id → [code, message]). */
const batchReply = (items: { caseId: number }[], failures: Record<number, [number, string]> = {}): Reply => {
  const results = items.map((i) => (failures[i.caseId] ? badResult(i.caseId, ...failures[i.caseId]) : okResult(i.caseId)));
  const failed = results.filter((r) => !r.success).length;
  return okEnvelope({ total: results.length, succeeded: results.length - failed, failed, results });
};
const tooMany = (headers: Record<string, string> = {}, data: unknown = null): Reply => ({
  status: 429, headers, body: { code: 429, msg: 'Too many requests', data },
});

let server: http.Server;
let requests: Recorded[];
let handler: Handler;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      const rec: Recorded = { method: req.method ?? '', url: req.url ?? '', body: text ? JSON.parse(text) : undefined };
      requests.push(rec);
      const reply = handler(rec, requests.length);
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiClient.setBaseURL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  apiClient.setApiKey('test-key');
  apiClient['instance'].defaults.proxy = false;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let sleeps: number[];
beforeEach(() => {
  requests = [];
  sleeps = [];
  handler = () => okEnvelope(null);
  // never wait for real; the test reads what the command asked to wait
  vi.spyOn(timer, 'sleep').mockImplementation(async (ms: number) => void sleeps.push(ms));
});
afterEach(() => vi.restoreAllMocks());

class ExitSignal extends Error { constructor(public status: number) { super(`exit ${status}`); } }

async function run(args: string[]) {
  // the safety net of this whole file: only ever talk to the fake server
  expect(apiClient['baseURL']).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new ExitSignal(code ?? 0); }) as never);
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: (s) => void out.push(s), writeErr: (s) => void err.push(s) });
  registerQcCommands(program);
  let exitCode: number | undefined;
  try {
    await program.parseAsync(['node', 'good7ob', 'qc', 'testcase', ...args]);
  } catch (e) {
    if (e instanceof ExitSignal) exitCode = e.status;
    else if (e instanceof CommanderError) exitCode = e.exitCode;
    else throw e;
  }
  return { stdout: out.join('\n'), stderr: err.join('\n'), exitCode };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-tc-update-batch-'));
const writeFile = (name: string, content: string): string => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, content);
  return p;
};
const seq = (n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => String(from + i));
const batchPosts = () => requests.filter((r) => r.method === 'POST' && r.url === '/qc/test/cases/batch-update');

describe('update <ids...> with several ids', () => {
  it('sends 450 ids as three requests of 200, 200 and 50, in order, and prints one line per case', async () => {
    handler = (req) => batchReply(req.body.items);
    const r = await run(['update', ...seq(450), '--status', 'Active']);

    const posts = batchPosts();
    expect(posts.map((p) => p.body.items.length)).toEqual([200, 200, 50]);
    expect(requests).toHaveLength(3); // no per-case GET / PUT
    expect(posts[0].body.items[0]).toEqual({ caseId: 1, status: 'Active' });
    expect(posts[2].body.items[49]).toEqual({ caseId: 450, status: 'Active' });
    expect(r.stdout.split('\n').filter((l) => l.startsWith('✓ '))).toHaveLength(450);
    expect(r.stdout).toContain('✓ 1 已更新');
    expect(r.stdout).toContain('成功 450');
    expect(r.exitCode).toBeUndefined();
    expect(MAX_BATCH).toBe(200);
  });

  it('maps every option to its patch field', async () => {
    handler = (req) => batchReply(req.body.items);
    await run([
      'update', '5', '6', '--precondition', '', '--suite', '9', '--type', 'API', '--priority', 'P0', '--mode', 'Manual',
      '--status', 'Active', '--add-tag', 'a,b', '--add-tag', 'c', '--remove-tag', 'old', '--automation', 'READY',
      '--automation-note', 'n',
    ]);
    expect(batchPosts()[0].body.items[0]).toEqual({
      caseId: 5, precondition: '', suiteId: 9, caseType: 'API', priority: 'P0', execMode: 'Manual', status: 'Active',
      addTags: ['a', 'b', 'c'], removeTags: ['old'], automationFeasibility: 'READY', automationNote: 'n',
    });
    await run(['update', '5', '6', '--tags', 'x, y']);
    expect(batchPosts()[1].body.items[1]).toEqual({ caseId: 6, tags: ['x', 'y'] });
  });

  it('shows failed cases with code and message, keeps going, and exits non-zero', async () => {
    handler = (req) => batchReply(req.body.items, { 2: [1007, '用例状态不能从 Draft 变更为 Deprecated'], 3: [1002, '用例不存在或无权访问: 3'] });
    const r = await run(['update', '1', '2', '3', '--status', 'Deprecated']);
    expect(r.stdout).toContain('✓ 1 已更新');
    expect(r.stderr).toContain('✗ 2 更新失败: [1007] 用例状态不能从 Draft 变更为 Deprecated');
    expect(r.stderr).toContain('✗ 3 更新失败: [1002] 用例不存在或无权访问: 3');
    expect(r.stdout).toContain('成功 1');
    expect(r.stdout).toContain('失败 2');
    expect(r.exitCode).toBe(1);
  });

  it('--json writes only a parseable result array to stdout', async () => {
    handler = (req) => batchReply(req.body.items, { 2: [1007, '不允许'] });
    const r = await run(['update', '1', '2', '--status', 'Active', '--json']);
    expect(JSON.parse(r.stdout)).toEqual([
      { id: '1', ok: true },
      { id: '2', ok: false, code: 1007, error: '不允许' },
    ]);
    expect(r.exitCode).toBe(1);
  });

  it('keeps the old one-by-one read-and-write path for a single id', async () => {
    handler = (req) => req.method === 'GET'
      ? okEnvelope({ id: 7, caseNo: 'TC-7', productId: 1, title: 't', steps: [], caseType: 'Functional', priority: 'P2', execMode: 'Manual', status: 'Draft', tags: [] })
      : okEnvelope({ caseNo: 'TC-7' });
    const r = await run(['update', '7', '--status', 'Active']);
    expect(requests.map((q) => `${q.method} ${q.url}`)).toEqual(['GET /qc/test/cases/7', 'PUT /qc/test/cases/7']);
    expect(r.stdout).toContain('✓ TC-7 已更新');
  });

  it('rejects a non-numeric id before sending anything', async () => {
    const r = await run(['update', '1', 'TC-5', '--status', 'Active']);
    expect(requests).toHaveLength(0);
    expect(r.stderr).toContain('TC-5');
    expect(r.exitCode).toBe(1);
  });

  it('sends a repeated id once', async () => {
    handler = (req) => batchReply(req.body.items);
    await run(['update', '1', '1', '2', '--status', 'Active']);
    expect(batchPosts()[0].body.items.map((i: any) => i.caseId)).toEqual([1, 2]);
  });

  it('--dry-run sends nothing and shows the patch', async () => {
    const r = await run(['update', '1', '2', '--priority', 'P0', '--dry-run']);
    expect(requests).toHaveLength(0);
    expect(r.stdout).toContain('2 条');
    expect(r.stdout).toContain('"priority":"P0"');
  });

  it('still refuses single-case options with several ids', async () => {
    const r = await run(['update', '1', '2', '--title', 'x']);
    expect(requests).toHaveLength(0);
    expect(r.exitCode).toBe(1);
  });
});

describe('rate limiting (429)', () => {
  it('waits as long as Retry-After says, then resends the same batch', async () => {
    handler = (req, n) => (n === 1 ? tooMany({ 'Retry-After': '7' }) : batchReply(req.body.items));
    const r = await run(['update', '1', '2', '--status', 'Active']);
    expect(sleeps).toEqual([7000]);
    expect(batchPosts()).toHaveLength(2);
    expect(batchPosts()[1].body).toEqual(batchPosts()[0].body);
    expect(r.stdout).toContain('成功 2');
    expect(r.stderr).toContain('7');
    expect(r.exitCode).toBeUndefined();
  });

  it('falls back to data.retryAfterSeconds when there is no header', async () => {
    handler = (req, n) => (n === 1 ? tooMany({}, { retryAfterSeconds: 9 }) : batchReply(req.body.items));
    await run(['update', '1', '2', '--status', 'Active']);
    expect(sleeps).toEqual([9000]);
  });

  it('gives up after 3 retries, marks only that batch failed and still sends the next batch', async () => {
    handler = (req) => (req.body.items[0].caseId === 1 ? tooMany({ 'Retry-After': '1' }) : batchReply(req.body.items));
    const r = await run(['update', ...seq(250), '--status', 'Active', '--json']);
    expect(batchPosts().map((p) => p.body.items[0].caseId)).toEqual([1, 1, 1, 1, 201]);
    expect(sleeps).toEqual([1000, 1000, 1000]);
    const rows = JSON.parse(r.stdout);
    expect(rows).toHaveLength(250);
    expect(rows.filter((x: any) => !x.ok)).toHaveLength(200);
    expect(rows[0].error).toContain('限流');
    expect(rows[0].error).toContain('3');
    expect(rows[249].ok).toBe(true);
    expect(r.exitCode).toBe(1);
  });
});

describe('server without the batch endpoint (404)', () => {
  const legacy: Handler = (req) => {
    if (req.url === '/qc/test/cases/batch-update') return { status: 404, body: { code: 404, msg: 'Not Found' } };
    return req.method === 'GET'
      ? okEnvelope({ id: Number(req.url.split('/').pop()), caseNo: `TC-${req.url.split('/').pop()}`, productId: 1, title: 't', steps: [], caseType: 'Functional', priority: 'P2', execMode: 'Manual', status: 'Draft', tags: [] })
      : okEnvelope({ caseNo: 'TC-x' });
  };

  it('update <ids...> falls back to one-by-one updates and says so once', async () => {
    handler = legacy;
    const r = await run(['update', '1', '2', '--status', 'Active']);
    expect(requests.map((q) => `${q.method} ${q.url}`)).toEqual([
      'POST /qc/test/cases/batch-update', 'GET /qc/test/cases/1', 'PUT /qc/test/cases/1', 'GET /qc/test/cases/2', 'PUT /qc/test/cases/2',
    ]);
    expect(r.stderr.match(/服务端还不支持批量更新/g)).toHaveLength(1);
    expect(r.exitCode).toBeUndefined();
  });

  it('update-batch reports it clearly, exits non-zero and writes every line to the failed file', async () => {
    handler = legacy;
    const file = writeFile('404.jsonl', '{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
    const failedFile = path.join(tmp, '404.failed.jsonl');
    const r = await run(['update-batch', file, '--failed-file', failedFile]);
    expect(r.stderr).toContain('服务端还不支持批量更新');
    expect(r.exitCode).toBe(1);
    expect(requests).toHaveLength(1);
    expect(fs.readFileSync(failedFile, 'utf-8')).toBe('{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
  });
});

describe('update-batch <file>', () => {
  it('accepts both spellings, sends caseId patches in 200-item batches and prints a result per line', async () => {
    handler = (req) => batchReply(req.body.items);
    const lines = [
      '{"id":101,"status":"Active"}',
      '{"caseId":102,"addTags":["x"],"removeTags":["y"]}',
      '{"id":103,"add_tags":["z"],"remove_tags":["w"],"precondition":"已登录","steps":[{"action":"点击","expected":"成功"}]}',
      '{"id":104,"steps":["打开::看到首页"],"case_type":"UI","suite_id":3}',
    ];
    const file = writeFile('ok.jsonl', lines.join('\n') + '\n');
    const r = await run(['update-batch', file]);
    expect(batchPosts()).toHaveLength(1);
    expect(batchPosts()[0].body.items).toEqual([
      { caseId: 101, status: 'Active' },
      { caseId: 102, addTags: ['x'], removeTags: ['y'] },
      { caseId: 103, addTags: ['z'], removeTags: ['w'], precondition: '已登录', steps: [{ action: '点击', expected: '成功' }] },
      { caseId: 104, steps: [{ action: '打开', expected: '看到首页' }], caseType: 'UI', suiteId: 3 },
    ]);
    expect(r.stdout).toContain('✓ 第 1 行 用例 101 已更新');
    expect(r.stdout).toContain('✓ 第 4 行 用例 104 已更新');
    expect(r.stdout).toContain('成功 4');
    expect(r.exitCode).toBeUndefined();
  });

  it('splits 450 lines into 200 + 200 + 50', async () => {
    handler = (req) => batchReply(req.body.items);
    const file = writeFile('450.jsonl', seq(450).map((id) => `{"id":${id},"status":"Active"}`).join('\n'));
    await run(['update-batch', file, '--json']);
    expect(batchPosts().map((p) => p.body.items.length)).toEqual([200, 200, 50]);
  });

  it('validates every line first: errors carry the line number and nothing is sent', async () => {
    const file = writeFile('bad.jsonl', [
      '{"id":1,"status":"Active"}',
      '',
      'not json',
      '{"status":"Active"}',
      '{"id":3}',
      '{"id":4,"statuss":"Active"}',
      '{"id":"TC-5","status":"Active"}',
      '{"id":6,"add_tags":"x"}',
      '[1,2]',
      '{"id":1,"priority":"P0"}',
    ].join('\n'));
    const failedFile = path.join(tmp, 'bad.failed.jsonl');
    const r = await run(['update-batch', file, '--failed-file', failedFile]);
    expect(requests).toHaveLength(0);
    expect(r.exitCode).toBe(1);
    for (const n of [3, 4, 5, 6, 7, 8, 9, 10]) expect(r.stderr).toContain(`第 ${n} 行`);
    expect(r.stderr).not.toContain('第 1 行:');
    expect(r.stderr).not.toContain('第 2 行');
    expect(r.stderr).toContain('statuss');
    expect(r.stderr).toContain('与第 1 行重复');
    expect(fs.existsSync(failedFile)).toBe(false);
  });

  it('--json keeps stdout parseable with a result per line, even with failures', async () => {
    handler = (req) => batchReply(req.body.items, { 2: [1002, '用例不存在或无权访问: 2'] });
    const file = writeFile('json.jsonl', '{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
    const r = await run(['update-batch', file, '--json']);
    expect(JSON.parse(r.stdout)).toEqual({
      total: 2, succeeded: 1, failed: 1,
      results: [
        { line: 1, caseId: 1, success: true },
        { line: 2, caseId: 2, success: false, code: 1002, message: '用例不存在或无权访问: 2' },
      ],
    });
    expect(r.exitCode).toBe(1);
  });

  it('writes the failed lines unchanged to --failed-file (a clean rerun leaves it empty)', async () => {
    handler = (req) => batchReply(req.body.items, { 2: [1007, 'x'], 4: [500, 'y'] });
    const raw = ['{"id":1,"status":"Active"}', '{ "id": 2,  "add_tags": ["a"] }', '{"caseId":3,"priority":"P1"}', '{"id":4,"status":"Draft"}'];
    const file = writeFile('fail.jsonl', raw.join('\n') + '\n');
    const failedFile = path.join(tmp, 'fail.failed.jsonl');
    const r = await run(['update-batch', file, '--failed-file', failedFile]);
    expect(fs.readFileSync(failedFile, 'utf-8')).toBe(`${raw[1]}\n${raw[3]}\n`);
    expect(r.stderr).toContain('✗ 第 2 行 用例 2 失败: [1007] x');
    expect(r.stdout).toContain('成功 2');
    expect(r.stdout).toContain(failedFile);
    expect(r.exitCode).toBe(1);

    // the retry file only has the failed ones; this time everything works
    handler = (req) => batchReply(req.body.items);
    const again = await run(['update-batch', failedFile, '--failed-file', failedFile]);
    expect(again.exitCode).toBeUndefined();
    expect(fs.readFileSync(failedFile, 'utf-8')).toBe('');
  });

  it('marks the whole batch failed when the 429 retries run out', async () => {
    handler = () => tooMany({ 'Retry-After': '2' });
    const file = writeFile('429.jsonl', '{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
    const failedFile = path.join(tmp, '429.failed.jsonl');
    const r = await run(['update-batch', file, '--failed-file', failedFile]);
    expect(batchPosts()).toHaveLength(4);
    expect(r.stderr).toContain('✗ 第 1 行 用例 1 失败');
    expect(r.stderr).toContain('限流');
    expect(fs.readFileSync(failedFile, 'utf-8')).toBe('{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
    expect(r.exitCode).toBe(1);
  });

  it('treats a response that does not match the request as a failed batch', async () => {
    handler = () => okEnvelope({ total: 1, succeeded: 1, failed: 0, results: [okResult(1)] });
    const file = writeFile('short.jsonl', '{"id":1,"status":"Active"}\n{"id":2,"status":"Active"}\n');
    const r = await run(['update-batch', file]);
    expect(r.stderr).toContain('不符');
    expect(r.exitCode).toBe(1);
  });

  it('fails clearly on a missing or empty file without sending', async () => {
    const missing = await run(['update-batch', path.join(tmp, 'nope.jsonl')]);
    expect(missing.exitCode).toBe(1);
    const empty = await run(['update-batch', writeFile('empty.jsonl', '\n\n')]);
    expect(empty.exitCode).toBe(1);
    expect(empty.stderr).toContain('没有');
    expect(requests).toHaveLength(0);
  });

  it('--dry-run validates and counts batches without sending', async () => {
    const file = writeFile('dry.jsonl', seq(201).map((id) => `{"id":${id},"status":"Active"}`).join('\n'));
    const r = await run(['update-batch', file, '--dry-run']);
    expect(requests).toHaveLength(0);
    expect(r.stdout).toContain('201 条');
    expect(r.stdout).toContain('2 批');
  });
});

describe('parseUpdateFile / parseCaseIds', () => {
  it('normalises aliases and drops null fields', () => {
    const { items, errors } = parseUpdateFile('{"id":1,"status":"Active","title":null,"add_tags":["a"]}');
    expect(errors).toEqual([]);
    expect(items[0].patch).toEqual({ caseId: 1, status: 'Active', addTags: ['a'] });
    expect(items[0]).toMatchObject({ line: 1, raw: '{"id":1,"status":"Active","title":null,"add_tags":["a"]}' });
  });

  it('accepts a numeric string id and rejects the same field written twice', () => {
    expect(parseUpdateFile('{"id":"12","status":"Active"}').items[0].patch.caseId).toBe(12);
    const twice = parseUpdateFile('{"id":1,"caseId":2,"status":"Active"}');
    expect(twice.errors[0]).toMatchObject({ line: 1 });
    expect(twice.items).toHaveLength(0);
  });

  it('tolerates CRLF line endings', () => {
    const { items, errors } = parseUpdateFile('{"id":1,"status":"Active"}\r\n{"id":2,"status":"Draft"}\r\n');
    expect(errors).toEqual([]);
    expect(items.map((i) => i.raw)).toEqual(['{"id":1,"status":"Active"}', '{"id":2,"status":"Draft"}']);
  });

  it('parseCaseIds de-duplicates and names every bad id', () => {
    expect(parseCaseIds(['3', '1', '3'])).toEqual([3, 1]);
    expect(() => parseCaseIds(['1', 'TC-5', 'abc'])).toThrow(/TC-5.*abc/);
  });
});
