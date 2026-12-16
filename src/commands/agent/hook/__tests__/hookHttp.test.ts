import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import { createBudget } from '../budget';
import { createHookHttp } from '../hookHttp';

let server: http.Server;
let base: string;
let seen: http.IncomingHttpHeaders = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen = req.headers;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url?.startsWith('/hang')) return; // never answers
    if (req.url === '/426') return send(426, { code: 426, data: { minVersion: '9.9.9' } });
    if (req.url === '/401') return send(401, { code: 401, msg: 'unauthorized' });
    if (req.url === '/500') return send(500, { code: 500, msg: 'boom' });
    if (req.url === '/biz') return send(200, { code: 1001, msg: '参数错误' });
    if (req.url?.startsWith('/ok')) {
      // a raw body: JSON.stringify of a JS number would already have lost the last digit
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(`{"code":200,"data":{"id":9007199254740993,"echo":${JSON.stringify(req.url)}}}`);
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});
afterEach(() => vi.restoreAllMocks());

describe('hookHttp', () => {
  it('平台不响应：在截止时间放弃，错误类型 timeout，不退出进程', async () => {
    const exit = vi.spyOn(process, 'exit');
    const h = createHookHttp({ apiUrl: base, apiKey: 'k' });
    const t = Date.now();
    await expect(h.post('/hang', {}, createBudget({ deadlineMs: 300 }))).rejects.toMatchObject({ kind: 'timeout' });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(exit).not.toHaveBeenCalled();
  });
  it('426 → upgrade、401 → auth、500 → http、HTTP 200 + code 1001 → biz，都不打印', async () => {
    const err = vi.spyOn(console, 'error');
    const log = vi.spyOn(console, 'log');
    const exit = vi.spyOn(process, 'exit');
    const h = createHookHttp({ apiUrl: base, apiKey: 'k' });
    const b = createBudget();
    await expect(h.post('/426', {}, b)).rejects.toMatchObject({ kind: 'upgrade', status: 426 });
    await expect(h.post('/401', {}, b)).rejects.toMatchObject({ kind: 'auth', status: 401 });
    await expect(h.post('/500', {}, b)).rejects.toMatchObject({ kind: 'http', status: 500 });
    await expect(h.post('/biz', {}, b)).rejects.toMatchObject({ kind: 'biz', code: 1001 });
    expect(err).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    b.dispose();
  });
  it('连不上 → network', async () => {
    const h = createHookHttp({ apiUrl: 'http://127.0.0.1:1', apiKey: 'k' });
    const b = createBudget();
    await expect(h.get('/x', {}, b)).rejects.toMatchObject({ kind: 'network' });
    b.dispose();
  });
  it('成功返回 data；请求头与 ApiClient 一致（Bearer、UA、epoch-ms、会话头），大数不丢精度', async () => {
    const h = createHookHttp({ apiUrl: base, apiKey: 'kk', env: { G7B_SESSION_ID: 'aaaaaaaaaa-bbbb' } });
    const b = createBudget();
    const data = await h.get('/ok', { no: '41-5' }, b, 1200);
    expect(data.echo).toBe('/ok?no=41-5');
    expect(String(data.id)).toBe('9007199254740993');
    expect(seen.authorization).toBe('Bearer kk');
    expect(seen['user-agent']).toMatch(/^good7ob-cli\//);
    expect(seen['x-time-format']).toBe('epoch-ms');
    expect(seen['x-g7b-session']).toBe('aaaaaaaaaa');
    b.dispose();
  });
  it('预算已用完时不发请求，报 budget exhausted（M2）', async () => {
    let now = 0;
    const b = createBudget({ t0Ms: 0, now: () => now });
    now = 5000;
    await expect(createHookHttp({ apiUrl: base, apiKey: 'k' }).post('/ok', {}, b)).rejects.toMatchObject({ kind: 'exhausted', message: 'budget exhausted' });
    b.dispose();
  });
  it('没有 Key 时 hasKey() 为 false', () => {
    expect(createHookHttp({ apiUrl: 'http://x', apiKey: '' }).hasKey()).toBe(false);
    expect(createHookHttp({ apiUrl: 'http://x', apiKey: 'k' }).hasKey()).toBe(true);
  });
});
