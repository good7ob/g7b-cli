/**
 * Stand-in for @napi-rs/keyring in every test (vitest.config.ts alias): entries live in this Map, never in the
 * system keychain. Same AsyncEntry surface credentials.ts uses.
 */

export const fakeEntries = new Map<string, string>();

const keyOf = (service: string, account: string) => `${service}\u0000${account}`;

export class AsyncEntry {
  private readonly key: string;

  constructor(service: string, account: string, _options?: unknown) {
    this.key = keyOf(service, account);
  }

  async getPassword(): Promise<string | null> {
    return fakeEntries.get(this.key) ?? null;
  }

  async setPassword(password: string): Promise<void> {
    fakeEntries.set(this.key, password);
  }

  async deletePassword(): Promise<boolean> {
    return fakeEntries.delete(this.key);
  }
}

/** The value stored for `service` / `account`, for assertions. */
export const fakeEntry = (service: string, account: string) => fakeEntries.get(keyOf(service, account));
