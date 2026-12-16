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
}

const empty = (): InstallManifest => ({ version: 1, created: [], agentsSep: {} });

export class ManifestStore {
  constructor(private readonly file: string = path.join(dataDir(), 'task-sync', 'install-manifest.json')) {}

  read(): InstallManifest {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      if (!v || typeof v !== 'object') return empty();
      return {
        version: 1,
        created: Array.isArray(v.created) ? v.created.filter((x: unknown) => typeof x === 'string') : [],
        agentsSep: v.agentsSep && typeof v.agentsSep === 'object' ? v.agentsSep : {},
      };
    } catch {
      return empty();
    }
  }

  write(m: InstallManifest): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file, `${JSON.stringify(m, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  }
}
