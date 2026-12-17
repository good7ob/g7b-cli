import { describe, expect, it } from 'vitest';
import { readBundledSkill, skillBody, skillVersionOf } from '../commands/agent/hooks/skill';

/** 快照：后端 progress.sync.SyncRules.RULES_VERSION（arc-0008 §7）。后端规则一改就改这里和 SKILL.md。 */
const BACKEND_RULES_VERSION = 1;

describe('bundled task-sync skill', () => {
  it('包内 SKILL.md 的 version 与后端 RULES_VERSION 一致（TS-22）', () => {
    expect(skillVersionOf(readBundledSkill())).toBe(BACKEND_RULES_VERSION);
  });
  it('SKILL.md 写明开工、完成、受阻、只做一部分、切换、不知道先问（rp-0010～0012）', () => {
    const s = readBundledSkill();
    for (const part of ['good7ob agent start <任务号> --estimate <小时>', 'good7ob agent end <任务号> --done --summary',
      'good7ob agent end <任务号> --blocked "<原因>"', '代码已推送或已发起代码评审', '不带结果的 `good7ob agent end <任务号>`',
      '先对上一个任务运行', '不知道任务号时先问人，不要猜']) expect(s).toContain(part);
    expect(s).toMatch(/^---\nname: good7ob-task-sync\n/);
    expect(s).not.toContain('\r');
  });
  it('skillBody 去掉 front matter', () => {
    expect(skillBody(readBundledSkill()).startsWith('# Good7ob 任务状态同步（规则 v1）\n')).toBe(true);
    expect(skillVersionOf('no front matter')).toBeNull();
  });
  it('package.json 的 files 带上 assets', () => expect(require('../../package.json').files).toContain('assets'));
});
