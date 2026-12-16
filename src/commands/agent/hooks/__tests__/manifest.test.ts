import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ManifestStore } from '../manifest';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('ManifestStore', () => {
  it('清单读写；缺文件或坏文件 → 空清单', () => {
    const file = path.join(dir, 'task-sync', 'install-manifest.json');
    const m = new ManifestStore(file);
    expect(m.read()).toEqual({ version: 1, created: [], agentsSep: {} });
    m.write({ version: 1, created: ['/h/.claude/settings.json'], agentsSep: { '/r/AGENTS.md': '\n' } });
    expect(m.read().created).toEqual(['/h/.claude/settings.json']);
    expect(m.read().agentsSep).toEqual({ '/r/AGENTS.md': '\n' });
    fs.writeFileSync(file, '{bad');
    expect(m.read()).toEqual({ version: 1, created: [], agentsSep: {} });
  });
});
