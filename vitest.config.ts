import * as path from 'path';
import { defineConfig } from 'vitest/config';

// arc-0015: no test may touch the real system keychain. @napi-rs/keyring is replaced by an in-memory fake for every
// test file, and the setup file makes the 0600 files the default store (tests of the keychain opt in).
export default defineConfig({
  resolve: { alias: { '@napi-rs/keyring': path.resolve(__dirname, 'src/__tests__/fakeKeyring.ts') } },
  test: { setupFiles: ['src/__tests__/setup.ts'] },
});
