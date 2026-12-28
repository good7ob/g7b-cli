import * as http from 'http';
import { AddressInfo } from 'net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiClient } from '../ApiClient';
import { noteLatestVersion, pendingReminder, resetLatestVersion } from '../updateReminder';

// a local fake backend: never the real API
let server: http.Server;
let base: string;
let respond: (req: http.IncomingMessage, res: http.ServerResponse) => void;

beforeAll(async () => {
  server = http.createServer((req, res) => respond(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(resetLatestVersion);
afterEach(resetLatestVersion);

function client(): ApiClient {
  const c = new ApiClient();
  c.setBaseURL(base);
  c.setApiKey('test-key');
  return c;
}

const ok = (headers: Record<string, string>) => (_req: http.IncomingMessage, res: http.ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ code: 200, data: { hello: 'world' } }));
};
const behind = () => pendingReminder('0.0.1', 'good7ob update');

describe('ApiClient records X-Latest-CLI-Version', () => {
  it('reads it from a normal response and still returns the data', async () => {
    respond = ok({ 'X-Latest-CLI-Version': '9.9.9' });
    expect(await client().get('/x')).toEqual({ hello: 'world' });
    expect(behind()).toContain('9.9.9');
  });

  it('keeps the highest version across several responses', async () => {
    const c = client();
    for (const v of ['9.1.0', '9.3.0', '9.2.0']) {
      respond = ok({ 'X-Latest-CLI-Version': v });
      await c.get('/x');
    }
    expect(behind()).toContain('9.3.0');
  });

  it('reads it from an error response too, and the error still reaches the caller', async () => {
    respond = (_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json', 'X-Latest-CLI-Version': '9.9.9' });
      res.end(JSON.stringify({ code: 500, msg: 'boom' }));
    };
    await expect(client().get('/x')).rejects.toThrow('boom');
    expect(behind()).toContain('9.9.9');
  });

  it('records nothing when the header is absent', async () => {
    respond = ok({});
    await client().get('/x');
    expect(behind()).toBeNull();
  });

  it('does not change the 426 forced-upgrade behaviour', async () => {
    // a version noted from an earlier response of the same run must not come back as a second notice on exit
    noteLatestVersion('9.9.9');
    respond = (_req, res) => {
      res.writeHead(426, { 'Content-Type': 'application/json', 'X-Latest-CLI-Version': '9.9.9' });
      res.end(JSON.stringify({ code: 426, data: { currentVersion: '0.0.1', minVersion: '9.0.0' } }));
    };
    const exit = process.exit;
    const err = console.error;
    const printed: string[] = [];
    let code: number | undefined;
    process.exit = ((c?: number) => {
      code = c;
      throw new Error('exit');
    }) as never;
    console.error = (...a: unknown[]) => printed.push(a.join(' '));
    try {
      await expect(client().get('/x')).rejects.toThrow();
    } finally {
      process.exit = exit;
      console.error = err;
    }
    expect(code).toBe(1);
    expect(printed.join('\n')).toContain('版本过低');
    // the forced-upgrade notice already told the user: no second reminder on exit
    expect(behind()).toBeNull();
  });

  it('noteLatestVersion survives being fed unrelated values', () => {
    noteLatestVersion(undefined);
    expect(behind()).toBeNull();
  });
});
