import { describe, expect, it, vi } from 'vitest';
import { createHookHttp } from '../hookHttp';

// the shared ConfigService behind hasKey must never read the real ~/.good7ob*: no key stored there
vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

describe('hook hasKey (arc-0015 §5.3)', () => {
  it('a Runner child (GOOD7OB_PROFILE_LOCK and GOOD7OB_MCP_KEY) has a key without reading the store', () => {
    const env = { GOOD7OB_CREDENTIAL_STORE: 'file' };
    expect(createHookHttp({ apiUrl: 'http://127.0.0.1:9', env }).hasKey()).toBe(false); // nothing stored
    expect(createHookHttp({ apiUrl: 'http://127.0.0.1:9', env: { ...env, GOOD7OB_PROFILE_LOCK: 'org1-emp1', GOOD7OB_MCP_KEY: 'k' } }).hasKey()).toBe(true);
    // GOOD7OB_MCP_KEY alone (not a Runner child) does not count
    expect(createHookHttp({ apiUrl: 'http://127.0.0.1:9', env: { ...env, GOOD7OB_MCP_KEY: 'k' } }).hasKey()).toBe(false);
  });
});
