/**
 * Stand-in for @napi-rs/keyring in every test (vitest.config.ts alias): entries live in this Map, never in the
 * system keychain. Same AsyncEntry surface credentials.ts uses.
 */

export const fakeEntries = new Map<string, string>();

/**
 * Faults by account, for tests: `failSet` / `failDelete` / `failGet` make setPassword / deletePassword / getPassword
 * throw (the entry left as it is), `hang` makes getPassword never answer.
 */
export const fakeFaults = { failSet: new Set<string>(), failDelete: new Set<string>(), failGet: new Set<string>(), hang: new Set<string>() };

/** Every write in order, `set <account>` / `delete <account>`, for tests of the order. */
export const fakeOps: string[] = [];

/** Entries, faults and the op log back to empty (afterEach). */
export function resetFakeKeyring(): void {
  fakeEntries.clear();
  Object.values(fakeFaults).forEach((f) => f.clear());
  fakeOps.length = 0;
}

/** The fakeEntries key of `service` / `account`. */
export const keyOf = (service: string, account: string) => `${service}\u0000${account}`;

export class AsyncEntry {
  private readonly key: string;

  constructor(service: string, private readonly account: string, _options?: unknown) {
    this.key = keyOf(service, account);
  }

  async getPassword(): Promise<string | null> {
    if (fakeFaults.hang.has(this.account)) return new Promise(() => undefined);
    if (fakeFaults.failGet.has(this.account)) throw new Error('User interaction is not allowed (test)');
    return fakeEntries.get(this.key) ?? null;
  }

  async setPassword(password: string): Promise<void> {
    fakeOps.push(`set ${this.account}`);
    if (fakeFaults.failSet.has(this.account)) throw new Error('Platform secure storage failure (test)');
    fakeEntries.set(this.key, password);
  }

  async deletePassword(): Promise<boolean> {
    fakeOps.push(`delete ${this.account}`);
    if (fakeFaults.failDelete.has(this.account)) throw new Error('The user name or passphrase you entered is not correct (test)');
    return fakeEntries.delete(this.key);
  }
}

/** The value stored for `service` / `account`, for assertions. */
export const fakeEntry = (service: string, account: string) => fakeEntries.get(keyOf(service, account));
