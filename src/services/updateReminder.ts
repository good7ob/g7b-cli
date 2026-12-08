/**
 * The soft "a newer CLI exists" reminder (good7ob 生产任务 #8).
 *
 * The backend adds `X-Latest-CLI-Version: <x.y.z>` (no `v`) to its responses when it knows the latest release.
 * ApiClient feeds every response's header to noteLatestVersion(); when the process exits, index.ts prints one line
 * to stderr if this CLI is behind. It never blocks a command and never touches stdout or the exit code
 * (the forced upgrade is separate: HTTP 426, see version.ts).
 */

import * as fs from 'fs';
import { CLI_VERSION, upgradeSteps } from './version';

export const LATEST_VERSION_HEADER = 'x-latest-cli-version';

interface Parsed {
  core: [number, number, number];
  pre: boolean;
}

// x.y.z with an optional -prerelease; build metadata and a `v` prefix are not part of the contract
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(-[0-9A-Za-z.-]+)?$/;

function parse(raw: string): Parsed | null {
  const m = VERSION.exec(raw);
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] !== undefined } : null;
}

function compareCore(a: Parsed, b: Parsed): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  return 0;
}

/**
 * Whether `latest` is a newer release than `current`. Pre-release handling (kept minimal): a pre-release `latest` is
 * never advertised, and a pre-release `current` is older than the same x.y.z release; pre-release tags are not
 * ordered among themselves. Anything unparsable is "not behind".
 */
export function isBehind(current: string, latest: string): boolean {
  const cur = parse(current);
  const lat = parse(latest);
  if (!cur || !lat || lat.pre) return false;
  const diff = compareCore(cur, lat);
  return diff < 0 || (diff === 0 && cur.pre);
}

// the highest valid release version the backend reported during this run
let seen: string | null = null;

/** Records a header value; only a valid release version higher than the one already seen is kept. */
export function noteLatestVersion(raw: unknown): void {
  if (typeof raw !== 'string') return;
  const value = raw.trim();
  const candidate = parse(value);
  if (!candidate || candidate.pre) return;
  if (seen === null || isBehind(seen, value)) seen = value;
}

export function resetLatestVersion(): void {
  seen = null;
}

/** The one-line reminder, or null when nothing was seen or this CLI is not behind. */
export function pendingReminder(current: string, upgrade: string): string | null {
  if (seen === null || !isBehind(current, seen)) return null;
  return `提示：good7ob CLI 有新版本 ${seen}（当前 ${current}），升级：${upgrade}`;
}

/** Called once from the process 'exit' handler; the write is synchronous because nothing runs after it. */
export function printPendingReminder(): void {
  const text = pendingReminder(CLI_VERSION, upgradeSteps());
  if (!text) return;
  try {
    fs.writeSync(2, `${text}\n`);
  } catch {
    // stderr closed or full: a reminder is never worth failing a command
  }
}
