/**
 * DNS for the hooks, in a child process that can be killed. `dns.lookup` runs getaddrinfo on the libuv thread pool; it
 * cannot be cancelled, and `process.exit()` joins that pool, so a resolver that hangs kept the hook (and a `git push`)
 * waiting long after the 3-second budget. The child asks the same system resolver (hosts file, VPN, mDNS); at the
 * deadline, or when this process exits, it is killed. An IP address never gets here (net connects directly).
 */

import { execFile } from 'child_process';

export interface LookupEntry {
  address: string;
  family: 4 | 6;
}

type LookupCallback = (err: Error | null, addresses: LookupEntry[]) => void;
export type Lookup = (hostname: string, options: object, cb: LookupCallback) => void;

const SCRIPT =
  "require('dns').lookup(process.argv[1],{all:true},(e,a)=>process.stdout.write(JSON.stringify(e?{code:e.code}:{addresses:a})))";

function failure(code: string, hostname: string, childPid?: number): Error {
  return Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code, hostname, childPid });
}

/** A `lookup` for axios / net that gives up after `timeoutMs`. */
export function childLookup(timeoutMs: number, script: string = SCRIPT): Lookup {
  return (hostname, options, cb) => {
    const started = Date.now();
    const child = execFile(
      process.execPath,
      ['-e', script, '--', hostname],
      // without the user's NODE_OPTIONS: a preload or --inspect there would slow this process down or break it
      { timeout: Math.max(1, timeoutMs), killSignal: 'SIGKILL', encoding: 'utf-8', windowsHide: true, env: { ...process.env, NODE_OPTIONS: undefined } },
      (err, stdout) => {
        process.removeListener('exit', kill);
        if (err && Date.now() - started >= timeoutMs) return cb(failure('ETIMEDOUT', hostname, child.pid), []);
        let r: { code?: string; addresses?: LookupEntry[] } = {};
        try {
          r = JSON.parse(stdout);
        } catch {
          /* the child failed: reported below */
        }
        const family = Number((options as { family?: unknown })?.family) || 0;
        const addresses = (r.addresses ?? []).filter((a) => !family || a.family === family);
        if (!addresses.length) return cb(failure(r.code ?? 'ENOTFOUND', hostname, child.pid), []);
        cb(null, addresses);
      }
    );
    const kill = () => {
      child.kill('SIGKILL');
    };
    process.once('exit', kill);
  };
}
