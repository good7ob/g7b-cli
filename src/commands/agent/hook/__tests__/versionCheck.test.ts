import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createBudget } from '../budget';
import { RULES_TTL_MS, compareSemver, installedSkillVersion, loadRules, versionNotice } from '../versionCheck';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'version-check-'));
  file = path.join(dir, 'task-sync', 'rules.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const writeSkill = (f: string, versionLine: string) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `---\nname: good7ob-task-sync\n${versionLine}\n---\n\n# x\n`);
};

describe('versionCheck', () => {
  it('compareSemver', () => {
    expect(compareSemver('0.3.0', '0.5.0')).toBe(-1);
    expect(compareSemver('0.6.0', '0.5.0')).toBe(1);
    expect(compareSemver('0.5.0', '0.5.0')).toBe(0);
    expect(compareSemver('0.10.0', '0.9.9')).toBe(1);
  });
  it('CLI 低于 hookMinCliVersion 或 skill 落后时给提示，原文同 arc §8.6（TS-40）', () => {
    const rules = { rulesVersion: 1, hookMinCliVersion: '0.5.0' };
    expect(versionNotice(rules, '0.3.0', 1, 'npm i -g x'))
      .toBe('good7ob CLI / 任务同步 skill 版本过低，请运行：npm i -g x，然后 good7ob agent hooks install');
    expect(versionNotice({ ...rules, rulesVersion: 2 }, '0.6.0', 1, 'u')).toContain('版本过低');
    expect(versionNotice(rules, '0.6.0', 1, 'u')).toBeNull();
    expect(versionNotice(rules, '0.6.0', null, 'u')).toBeNull();
    expect(versionNotice(null, '0.3.0', 1, 'u')).toBeNull();
  });
  it('rules 缓存 24 小时，过期后在预算内刷新', async () => {
    const http = { get: vi.fn().mockResolvedValue({ rulesVersion: 1, hookMinCliVersion: '0.5.0' }) } as any;
    const b = createBudget();
    await loadRules(http, b, file, 0);
    await loadRules(http, b, file, RULES_TTL_MS - 1);
    expect(http.get).toHaveBeenCalledTimes(1);
    await loadRules(http, b, file, RULES_TTL_MS + 1);
    expect(http.get).toHaveBeenCalledTimes(2);
    expect(http.get).toHaveBeenCalledWith('/progress/task-sync/rules', {}, b, 700);   // M2: rules never take the whole budget
    b.dispose();
  });
  it('刷新失败时退回旧缓存；没有缓存返回 null', async () => {
    const ok = { get: vi.fn().mockResolvedValue({ rulesVersion: 1, hookMinCliVersion: '0.5.0' }) } as any;
    const bad = { get: vi.fn().mockRejectedValue(new Error('timeout')) } as any;
    const b = createBudget();
    expect(await loadRules(bad, b, path.join(dir, 'none.json'), 0)).toBeNull();
    await loadRules(ok, b, file, 0);
    expect(await loadRules(bad, b, file, RULES_TTL_MS * 2)).toEqual({ rulesVersion: 1, hookMinCliVersion: '0.5.0' });
    const seen: unknown[] = [];
    await loadRules(bad, b, file, RULES_TTL_MS * 3, (e) => seen.push(e));
    expect(seen).toHaveLength(1);
    b.dispose();
  });
  it('installedSkillVersion 读 front matter：项目级优先，其次用户级，都没有 null', () => {
    const home = path.join(dir, 'home');
    const cwd = path.join(dir, 'cwd');
    expect(installedSkillVersion(cwd, home)).toBeNull();
    writeSkill(path.join(home, '.claude/skills/good7ob-task-sync/SKILL.md'), 'version: 1');
    expect(installedSkillVersion(cwd, home)).toBe(1);
    writeSkill(path.join(cwd, '.claude/skills/good7ob-task-sync/SKILL.md'), 'version: 2');
    expect(installedSkillVersion(cwd, home)).toBe(2);
  });
});
