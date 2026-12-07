import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LATEST_VERSION_HEADER,
  isBehind,
  noteLatestVersion,
  pendingReminder,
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
