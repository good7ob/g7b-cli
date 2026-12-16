/**
 * `<dataDir>/task-sync/hook.log` (arc-0008 §8.4): one line per hook run,
 * `[ISO time] <event> task=<id|-> outcome=<…> ms=<n> err=<summary>`. Never the key, the prompt or a commit message —
 * the entry type has no field for them. Rolls over to hook.log.1 past 1 MB. Logging never throws.
 */

import * as fs from 'fs';
import * as path from 'path';
import { taskSyncDir } from './sessionState';

export type HookEvent = 'session-start' | 'prompt' | 'session-end' | 'git-pre-push';

export interface HookLogEntry {
  event: HookEvent;
  taskId?: number | null;
  outcome?: string;
  ms: number;
  err?: string;
}

export const HOOK_LOG_MAX_BYTES = 1024 * 1024;
const MAX_ERR = 200;

export function sanitizeErr(msg: string): string {
  return String(msg ?? '')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/g7[a-z]_[A-Za-z0-9_-]+/g, '***')
    .replace(/(api[-_]?key["'=:\s]+)\S+/gi, '$1***')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, MAX_ERR);
}

export function formatHookLogLine(e: HookLogEntry, at: Date = new Date()): string {
  const err = e.err ? sanitizeErr(e.err) || '-' : '-';
  return `[${at.toISOString()}] ${e.event} task=${e.taskId ?? '-'} outcome=${e.outcome || '-'} ms=${Math.round(e.ms)} err=${err}`;
}

export function appendHookLog(e: HookLogEntry, dir: string = taskSyncDir()): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'hook.log');
    try {
      if (fs.statSync(file).size > HOOK_LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(file, `${formatHookLogLine(e)}\n`, { encoding: 'utf-8', mode: 0o600 });
  } catch {
    /* a log failure never affects the hook */
  }
}
