import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../ApiClient';

/** Real ApiClient + interceptors; the adapter fails the request with the given HTTP answer. */
async function failWith(status: number, data: unknown): Promise<string[]> {
  const client = new ApiClient();
  (client as any).instance.defaults.adapter = async (cfg: any) => {
    throw Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, config: cfg, response: { status, data, headers: {}, config: cfg } });
  };
  const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await client.post('/x', {}).catch(() => undefined);
  return err.mock.calls.map((c) => String(c[0]));
}

describe('L2 403 printed once', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('a seat 403 (SEAT_PERMISSION_DENIED) leaves the explanation to the command: no generic "Permission denied."', async () => {
    expect(await failWith(403, { code: 'SEAT_PERMISSION_DENIED', msg: '席位不允许' })).not.toContain('Permission denied.');
  });
  it('any other 403 still says "Permission denied."', async () => {
    expect(await failWith(403, { code: 403, msg: 'no' })).toContain('Permission denied.');
  });
});
