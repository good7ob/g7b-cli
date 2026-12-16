/**
 * What `agent hooks install` itself created (files / directories) and the separator it put in front of an AGENTS.md
 * block, so `uninstall` leaves the machine byte for byte as before. A manifest rather than backups, because the user
 * may edit the settings after the install.
 *
 * N1: one manifest per machine user at `~/.good7ob/task-sync/install-manifest.json`, whatever the profile or flavor:
 * the files it describes (~/.claude/settings.json, ~/.codex/AGENTS.md, a repository's .claude) exist once too. The
 * old per-profile place (`<dataDir>/task-sync/`) is still read when the fixed one is missing, and dropped on write.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { dataDir } from '../../../services/flavor';

const NAME = path.join('task-sync', 'install-manifest.json');

export function defaultManifestPaths(home: string = os.homedir()): { file: string; legacy: string[] } {
  const file = path.join(home, '.good7ob', NAME);
  let legacy: string[] = [];
  try {
    legacy = [path.join(dataDir(), NAME)].filter((p) => p !== file);
  } catch {
    /* no data dir resolvable: nothing old to read */
  }
  return { file, legacy };
}

export interface InstallManifest {
  version: 1;
  created: string[];
  agentsSep: Record<string, string>;
  /** file → its text before the first install; uninstall writes it back when the result means the same (M5) */
  original?: Record<string, string>;
  /** settings file → managed events that were there before the first install (e.g. install-hook's Stop): kept (M5) */
  keptEvents?: Record<string, string[]>;
  /**
   * repository root → good7ob.projectId before the first install that wrote it (null = none; restored, M5) and the
   * value written (uninstall restores only while the mapping still has it, N7)
   */
  projectMap?: Record<string, { prev: string | null; wrote?: string }>;
  /** pre-push file → sha256 of the script written there: it stays recognisably ours after the script's text changes */
  gitHooks?: Record<string, string>;
  /** the global git config before --git-template wrote init.templateDir (null = no file); no text, it may hold tokens */
  gitConfig?: { file: string; size: number | null; sha256: string | null };
}

/** Creates `dir` and records each directory that did not exist yet. */
export function ensureDir(dir: string, m: InstallManifest): void {
  const missing: string[] = [];
  for (let p = dir; !fs.existsSync(p); p = path.dirname(p)) {
    missing.unshift(p);
    if (path.dirname(p) === p) break;
  }
  if (!missing.length) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const p of missing) if (!m.created.includes(p)) m.created.push(p);
}

const empty = (): InstallManifest => ({ version: 1, created: [], agentsSep: {} });

export class ManifestStore {
  private readonly file: string;
  private readonly legacy: string[];

  constructor(file?: string, legacy?: string[]) {
    const d = file == null ? defaultManifestPaths() : { file, legacy: [] };
    this.file = d.file;
    this.legacy = legacy ?? d.legacy;
  }

  private source(): string {
    if (fs.existsSync(this.file)) return this.file;
    return this.legacy.find((p) => fs.existsSync(p)) ?? this.file;
  }

  read(): InstallManifest {
    try {
      const v = JSON.parse(fs.readFileSync(this.source(), 'utf-8'));
      if (!v || typeof v !== 'object') return empty();
      const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, any>) : undefined);
      const m: InstallManifest = {
        version: 1,
        created: Array.isArray(v.created) ? v.created.filter((x: unknown) => typeof x === 'string') : [],
        agentsSep: obj(v.agentsSep) ?? {},
      };
      if (obj(v.original)) m.original = obj(v.original);
      if (obj(v.keptEvents)) m.keptEvents = obj(v.keptEvents);
      if (obj(v.projectMap)) m.projectMap = obj(v.projectMap);
      if (obj(v.gitHooks)) m.gitHooks = obj(v.gitHooks);
      if (typeof v.gitConfig?.file === 'string') m.gitConfig = v.gitConfig;
      return m;
    } catch {
      return empty();
    }
  }

  write(m: InstallManifest): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file, `${JSON.stringify(m, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    for (const p of this.legacy) {
      try {
        fs.rmSync(p, { force: true }); // migrated: never read the old copy again
      } catch {
        /* left behind; the fixed file wins anyway */
      }
    }
  }
}
