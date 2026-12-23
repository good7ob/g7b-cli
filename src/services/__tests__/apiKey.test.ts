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

  // fix: #160 https://github.com/good7ob/g7b-cli/issues/160
  it('in a Runner child (GOOD7OB_PROFILE_LOCK) the key listen handed down (GOOD7OB_MCP_KEY) wins, with or without a profile (arc-0015 §5.3)', () => {
    expect(resolveApiKey(cfg('p1', 'kp'), { GOOD7OB_PROFILE_LOCK: 'p1', GOOD7OB_MCP_KEY: 'km', GOOD7OB_API_KEY: 'ke' })).toBe('km');
    expect(resolveApiKey(cfg(undefined, 'kc'), { GOOD7OB_PROFILE_LOCK: '-', GOOD7OB_MCP_KEY: 'km', GOOD7OB_API_KEY: 'ke' })).toBe('km');
    // GOOD7OB_MCP_KEY alone (no lock) changes nothing, nor a lock without the key
    expect(resolveApiKey(cfg('p1', 'kp'), { GOOD7OB_MCP_KEY: 'km' })).toBe('kp');
    expect(resolveApiKey(cfg('p1', 'kp'), { GOOD7OB_PROFILE_LOCK: 'p1' })).toBe('kp');
  });
});
