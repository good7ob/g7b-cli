/**
 * Which task an agent session occupies (arc-0008 §8.3): `<dataDir>/task-sync/sessions/<session10>.json`.
 * Written by the hook and by `agent start / end`, so the hook and the skill see the same state (rp-pm-sync-0011).
 */

import * as fs from 'fs';
import * as path from 'path';
import { dataDir } from '../../../services/flavor';

export interface SessionTask {
  taskId: number;
  displayNo: string | null;
  startedAt: string;
  renewedAt: string;
}

export const SESSION_MAX_AGE_MS = 7 * 24 * 3600_000;
const NAME = /^[A-Za-z0-9_]{1,64}$/;

export function taskSyncDir(): string {
  return path.join(dataDir(), 'task-sync');
}

export class SessionStateStore {
  constructor(private readonly dir: string = path.join(taskSyncDir(), 'sessions')) {}

  private file(session10: string): string | undefined {
    return NAME.test(session10) ? path.join(this.dir, `${session10}.json`) : undefined;
  }

  read(session10: string): SessionTask | undefined {
    const f = this.file(session10);
    if (!f) return undefined;
    try {
      const v = JSON.parse(fs.readFileSync(f, 'utf-8'));
      return v && typeof v.taskId === 'number' ? (v as SessionTask) : undefined;
    } catch {
      return undefined;
    }
  }

  write(session10: string, t: SessionTask): void {
    const f = this.file(session10);
    if (!f) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(t), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  remove(session10: string): void {
    const f = this.file(session10);
    if (f) fs.rmSync(f, { force: true });
  }

  /** Deletes state files not touched for `maxAgeMs` (by mtime); returns how many. */
  prune(nowMs: number, maxAgeMs: number = SESSION_MAX_AGE_MS): number {
    let removed = 0;
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const f = path.join(this.dir, name);
      try {
        if (nowMs - fs.statSync(f).mtimeMs > maxAgeMs) {
          fs.rmSync(f, { force: true });
          removed++;
        }
      } catch {
        /* gone meanwhile */
      }
    }
    return removed;
  }
}
