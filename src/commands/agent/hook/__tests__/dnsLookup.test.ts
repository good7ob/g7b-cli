import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import { createBudget, processStartMs } from '../budget';
import { childLookup } from '../dnsLookup';
import { createHookHttp } from '../hookHttp';

const lookup = (host: string, timeoutMs: number, script?: string, options: object = {}) =>
  new Promise<any>((resolve, reject) => childLookup(timeoutMs, script)(host, options, (err, addresses) => (err ? reject(err) : resolve(addresses))));

const HANGS = 'setInterval(() => undefined, 1000)';
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let server: http.Server;
let port: number;
beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"code":200,"data":"pong"}');
  });
  await new Promise<void>((r) => server.listen(0, () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
});

describe('childLookup：DNS 在可杀掉的子进程里解析（getaddrinfo 挂住时 process.exit 会等 libuv 线程池）', () => {
  it('解析 localhost，返回地址列表', async () => {
    const r = await lookup('localhost', 5000);
    expect(r.length).toBeGreaterThan(0);
    expect(['127.0.0.1', '::1']).toContain(r[0].address);
  });
  it('指定 family 时只返回该族', async () => {
    const r = await lookup('localhost', 5000, undefined, { family: 4 });
    expect(r.map((a: any) => a.family)).toEqual([4]);
  });
  it('挂住：到时放弃（ETIMEDOUT），子进程也被杀掉', async () => {
    const t = Date.now();
    const e: any = await lookup('h', 300, HANGS).catch((x) => x);
    expect(e.code).toBe('ETIMEDOUT');
    expect(Date.now() - t).toBeLessThan(2000);
    const pid = Number(e.childPid);
    expect(pid).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 100));
    expect(alive(pid)).toBe(false);
  });
  it('用户环境里的 NODE_OPTIONS（预加载、inspect）不带进子进程', async () => {
    const saved = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--require /nonexistent/preload.js';
    try {
      expect((await lookup('localhost', 5000)).length).toBeGreaterThan(0);
    } finally {
      if (saved === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = saved;
    }
  });
  it('解析失败：带上系统的错误码', async () => {
    const script = 'process.stdout.write(JSON.stringify({code:"ENOTFOUND"}))';
    await expect(lookup('nope', 5000, script)).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });
  it('hookHttp 用它解析域名，预算从进程启动算（小数毫秒）也能通', async () => {
    const h = createHookHttp({ apiUrl: `http://localhost:${port}`, apiKey: 'k' });
    expect(await h.get('/x', {}, createBudget({ t0Ms: processStartMs(Date.now(), 0.0123456), deadlineMs: 10_000 }))).toBe('pong');
  });
});
