import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LATEST_VERSION_HEADER,
  REMINDER_INTERVAL_MS,
  isBehind,
  isCI,
  noteLatestVersion,
  pendingReminder,
  remindOnce,
  resetLatestVersion,
} from '../updateReminder';

beforeEach(resetLatestVersion);
afterEach(resetLatestVersion);

describe('isBehind', () => {
  it('is true only when the latest stable version is newer than the current one', () => {
    expect(isBehind('0.3.0', '0.4.0')).toBe(true);
    expect(isBehind('0.3.9', '0.3.10')).toBe(true); // numeric, not string, comparison
    expect(isBehind('0.9.0', '0.10.0')).toBe(true);
    expect(isBehind('0.3.0', '1.0.0')).toBe(true);
    expect(isBehind('0.4.0', '0.4.0')).toBe(false);
    expect(isBehind('0.5.0', '0.4.0')).toBe(false);
    expect(isBehind('1.0.0', '0.9.9')).toBe(false);
  });

  it('treats a pre-release current version as older than its release', () => {
    expect(isBehind('0.4.0-rc.1', '0.4.0')).toBe(true);
    expect(isBehind('0.4.0-rc.1', '0.4.1')).toBe(true);
    expect(isBehind('0.4.0-rc.1', '0.3.9')).toBe(false);
  });

  it('never points at a pre-release or an unparsable version', () => {
    expect(isBehind('0.3.0', '0.4.0-rc.1')).toBe(false);
    expect(isBehind('0.3.0', 'v0.4.0')).toBe(false);
    expect(isBehind('0.3.0', '0.4')).toBe(false);
    expect(isBehind('0.3.0', 'latest')).toBe(false);
    expect(isBehind('0.3.0', '')).toBe(false);
    expect(isBehind('garbage', '0.4.0')).toBe(false);
  });
});

describe('pendingReminder', () => {
  it('is null until a version was seen', () => {
    expect(pendingReminder('0.3.0', 'good7ob update')).toBeNull();
  });

  it('names the new version, the current one and the upgrade command, on one line', () => {
    noteLatestVersion('0.4.0');
    const text = pendingReminder('0.3.0', 'good7ob update') as string;
    expect(text).toContain('0.4.0');
    expect(text).toContain('0.3.0');
    expect(text).toContain('good7ob update');
    expect(text).not.toMatch(/\n./); // a single line (a trailing newline is fine)
  });

  it('keeps only the highest version seen during the run', () => {
    noteLatestVersion('0.4.0');
    noteLatestVersion('0.5.0');
    noteLatestVersion('0.4.5');
    const text = pendingReminder('0.3.0', 'good7ob update') as string;
    expect(text).toContain('0.5.0');
    expect(text).not.toContain('0.4.5');
  });

  it('stays quiet for a missing, malformed, equal or older version', () => {
    for (const value of [undefined, null, '', 'abc', '0.4', 'v0.4.0', '0.4.0-rc.1', ['0.4.0', '0.5.0'], 4]) {
      noteLatestVersion(value);
    }
    expect(pendingReminder('0.3.0', 'good7ob update')).toBeNull();
    noteLatestVersion('0.3.0');
    expect(pendingReminder('0.3.0', 'good7ob update')).toBeNull();
    resetLatestVersion();
    noteLatestVersion('0.2.0');
    expect(pendingReminder('0.3.0', 'good7ob update')).toBeNull();
  });

  it('exposes the header the backend sends', () => {
    expect(LATEST_VERSION_HEADER).toBe('x-latest-cli-version');
  });
});

describe('isCI', () => {
  it('is on for a set CI variable, off when it is unset, empty, false or 0', () => {
    expect(isCI({ CI: 'true' })).toBe(true);
    expect(isCI({ CI: '1' })).toBe(true);
    expect(isCI({ CI: 'TRUE' })).toBe(true);
    expect(isCI({})).toBe(false);
    expect(isCI({ CI: '' })).toBe(false);
    expect(isCI({ CI: 'false' })).toBe(false);
    expect(isCI({ CI: '0' })).toBe(false);
  });
});

// g7b-cli #176: one reminder per latest version per 24 h, none under CI
describe('remindOnce', () => {
  const T0 = Date.UTC(2026, 11, 29, 3, 0, 0);
  let dir: string;
  let file: string;
  let printed: string[];
  const write = (line: string) => void printed.push(line);
  const remind = (now: number, env: NodeJS.ProcessEnv = {}) => remindOnce(file, now, env, write);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-remind-once-'));
    file = path.join(dir, 'data', 'update-reminder.json');
    printed = [];
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('prints the reminder and records the version in a 0600 file', () => {
    noteLatestVersion('9.9.9');
    remind(T0);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain('9.9.9');
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ version: '9.9.9', shownAt: T0 });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it('stays quiet for the same version within 24 h, and reminds again after', () => {
    noteLatestVersion('9.9.9');
    remind(T0);
    remind(T0 + 1);
    remind(T0 + REMINDER_INTERVAL_MS - 1);
    expect(printed).toHaveLength(1);
    remind(T0 + REMINDER_INTERVAL_MS);
    expect(printed).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).shownAt).toBe(T0 + REMINDER_INTERVAL_MS);
  });

  it('reminds at once when a newer version shows up within the 24 h', () => {
    noteLatestVersion('9.9.8');
    remind(T0);
    resetLatestVersion();
    noteLatestVersion('9.9.9');
    remind(T0 + 60_000);
    expect(printed).toHaveLength(2);
    expect(printed[1]).toContain('9.9.9');
  });

  it('does not trust a timestamp from the future (a clock set back)', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: '9.9.9', shownAt: T0 + 10 * REMINDER_INTERVAL_MS }));
    noteLatestVersion('9.9.9');
    remind(T0);
    expect(printed).toHaveLength(1);
  });

  it('prints for a missing or unreadable state file', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json');
    noteLatestVersion('9.9.9');
    remind(T0);
    expect(printed).toHaveLength(1);
  });

  it('under CI prints nothing and writes nothing', () => {
    noteLatestVersion('9.9.9');
    remind(T0, { CI: 'true' });
    expect(printed).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('writes nothing when there is nothing to remind of', () => {
    remind(T0);
    noteLatestVersion('0.0.1');
    remind(T0);
    expect(printed).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('still prints, and never throws, when the state cannot be saved', () => {
    fs.writeFileSync(path.join(dir, 'data'), 'a file where the directory should be');
    noteLatestVersion('9.9.9');
    expect(() => remind(T0)).not.toThrow();
    expect(printed).toHaveLength(1);
  });

  it('records nothing when the line could not be written', () => {
    noteLatestVersion('9.9.9');
    expect(() =>
      remindOnce(file, T0, {}, () => {
        throw new Error('EPIPE');
      })
    ).not.toThrow();
    expect(fs.existsSync(file)).toBe(false);
  });
});
