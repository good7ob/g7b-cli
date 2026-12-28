import { describe, expect, it } from 'vitest';
import { resolveApiKey } from '../ApiClient';
import { ConfigService } from '../ConfigService';

// the stored key comes from the credential store (keychain or file); `stored` stands in for it, and records reads
const reads: string[] = [];
const cfg = (profile: string | undefined) => ({ profileName: () => profile } as unknown as ConfigService);
const key = (k: string, profile: string | undefined, env: NodeJS.ProcessEnv) =>
  resolveApiKey(cfg(profile), env, { stored: async () => (reads.push(k), k || undefined) });

describe('resolveApiKey', () => {
  it('配置档的 Key 优先于 GOOD7OB_API_KEY，其次环境变量，再次默认配置', async () => {
    expect(await key('kp', 'p1', { GOOD7OB_API_KEY: 'ke' })).toBe('kp');
    expect(await key('kc', undefined, { GOOD7OB_API_KEY: 'ke' })).toBe('ke');
    expect(await key('kc', undefined, {})).toBe('kc');
    expect(await key('', undefined, {})).toBe('');
  });

  it('GOOD7OB_API_KEY without a profile never reads the store (CI: no keychain, nothing on disk; arc-0015 §2.3)', async () => {
    reads.length = 0;
    expect(await key('kc', undefined, { GOOD7OB_API_KEY: 'ke' })).toBe('ke');
    expect(reads).toEqual([]);
  });

  // fix: #160 https://github.com/good7ob/g7b-cli/issues/160
  it('in a Runner child (GOOD7OB_PROFILE_LOCK) the key listen handed down (GOOD7OB_MCP_KEY) wins, with or without a profile (arc-0015 §5.3)', async () => {
    reads.length = 0;
    expect(await key('kp', 'p1', { GOOD7OB_PROFILE_LOCK: 'p1', GOOD7OB_MCP_KEY: 'km', GOOD7OB_API_KEY: 'ke' })).toBe('km');
    expect(await key('kc', undefined, { GOOD7OB_PROFILE_LOCK: '-', GOOD7OB_MCP_KEY: 'km', GOOD7OB_API_KEY: 'ke' })).toBe('km');
    expect(reads).toEqual([]); // the keychain is not read in a Runner child
    // GOOD7OB_MCP_KEY alone (no lock) changes nothing, nor a lock without the key
    expect(await key('kp', 'p1', { GOOD7OB_MCP_KEY: 'km' })).toBe('kp');
    expect(await key('kp', 'p1', { GOOD7OB_PROFILE_LOCK: 'p1' })).toBe('kp');
  });
});
