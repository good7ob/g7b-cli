import { describe, expect, it } from 'vitest';
import { resolveApiKey } from '../ApiClient';

const cfg = (profile: string | undefined, key: string) => ({ profileName: () => profile, get: (k: string) => (k === 'apiKey' ? key : undefined) });

describe('resolveApiKey', () => {
  it('配置档的 Key 优先于 GOOD7OB_API_KEY，其次环境变量，再次默认配置', () => {
    expect(resolveApiKey(cfg('p1', 'kp'), { GOOD7OB_API_KEY: 'ke' })).toBe('kp');
    expect(resolveApiKey(cfg(undefined, 'kc'), { GOOD7OB_API_KEY: 'ke' })).toBe('ke');
    expect(resolveApiKey(cfg(undefined, 'kc'), {})).toBe('kc');
    expect(resolveApiKey(cfg(undefined, ''), {})).toBe('');
  });
});
