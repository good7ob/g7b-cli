/**
 * What `agent hooks install` itself created (files / directories) and the separator it put in front of an AGENTS.md
 * block, so `uninstall` leaves the machine byte for byte as before: `<dataDir>/task-sync/install-manifest.json`.
 * A manifest rather than backups, because the user may edit the settings after the install.
 */

import * as fs from 'fs';
import * as path from 'path';
import { dataDir } from '../../../services/flavor';

export interface InstallManifest {
  version: 1;
  created: string[];
  agentsSep: Record<string, string>;
  /** file → its text before the first install; uninstall writes it back when the result means the same (M5) */
  original?: Record<string, string>;
  /** settings file → managed events that were there before the first install (e.g. install-hook's Stop): kept (M5) */
  keptEvents?: Record<string, string[]>;
  /** repository root → good7ob.projectId before the first install that wrote it (null = none): restored (M5) */
  projectMap?: Record<string, { prev: string | null }>;
}

const empty = (): InstallManifest => ({ version: 1, created: [], agentsSep: {} });

export class ManifestStore {
  constructor(private readonly file: string = path.join(dataDir(), 'task-sync', 'install-manifest.json')) {}

  read(): InstallManifest {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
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
      return m;
    } catch {
      return empty();
    }
  }

  write(m: InstallManifest): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file, `${JSON.stringify(m, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  }
}
