import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ManifestStore, defaultManifestPaths } from '../manifest';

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
  it('N1 固定位置 ~/.good7ob/task-sync，与 profile、flavor 无关（和 ~/.claude/settings.json 一样只有一份）', () => {
    const saved = process.env.GOOD7OB_PROFILE;
    process.env.GOOD7OB_PROFILE = 'some-profile';
    try {
      expect(defaultManifestPaths().file).toBe(path.join(os.homedir(), '.good7ob', 'task-sync', 'install-manifest.json'));
      expect(defaultManifestPaths().legacy).toContain(path.join(os.homedir(), '.good7ob-profiles', 'some-profile', 'task-sync', 'install-manifest.json'));
    } finally {
      if (saved === undefined) delete process.env.GOOD7OB_PROFILE;
      else process.env.GOOD7OB_PROFILE = saved;
    }
  });
  it('N1 新位置没有时读旧位置；写入新位置后旧文件删掉', () => {
    const file = path.join(dir, 'fixed', 'install-manifest.json');
    const legacy = path.join(dir, 'old', 'task-sync', 'install-manifest.json');
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, JSON.stringify({ version: 1, created: ['/x'], agentsSep: {} }));
    const m = new ManifestStore(file, [legacy]);
    expect(m.read().created).toEqual(['/x']);
    m.write(m.read());
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).created).toEqual(['/x']);
    expect(fs.existsSync(legacy)).toBe(false);
    expect(m.read().created).toEqual(['/x']);
  });
});
