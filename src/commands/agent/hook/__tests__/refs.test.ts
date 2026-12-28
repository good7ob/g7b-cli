import { describe, expect, it } from 'vitest';
import { mightHaveTaskRef, pickTaskRef, refKey, refsFromBranch, refsFromEnv, refsFromPrompt, stripCode, subjectRefs } from '../refs';

describe('refsFromPrompt', () => {
  it('#41 与 #41-1 是显示号', () => {
    expect(refsFromPrompt('开始做 #41-5')).toEqual([{ kind: 'no', no: '41-5', raw: '#41-5', idSource: 'PROMPT' }]);
    expect(refsFromPrompt('看下 #41')).toEqual([{ kind: 'no', no: '41', raw: '#41', idSource: 'PROMPT' }]);
  });
  it('任务链接是内部 id', () => {
    expect(refsFromPrompt('https://good7ob.com/project-management/detail/1?taskId=165 这个'))
      .toEqual([{ kind: 'id', id: 165, raw: 'taskId=165', idSource: 'LINK' }]);
  });
  it('链接与 # 按出现顺序返回', () => {
    expect(refsFromPrompt('#41-5 参考 https://x/project-management/detail/1?tab=a&taskId=166').map(refKey)).toEqual(['no:41-5', 'id:166']);
  });
  it('backend#1638、PR#12、/#3、代码块和行内代码里的不算', () => {
    expect(refsFromPrompt('参考 backend#1638 和 PR#12 以及 a/#3')).toEqual([]);
    expect(refsFromPrompt('```\n#41-5\n```\n以及 `#41-6`')).toEqual([]);
  });
  it('中文紧挨着也算', () => expect(refsFromPrompt('做#41-5。')[0]).toMatchObject({ no: '41-5' }));
  it('M7 # 前是 PR/MR/issue（不分大小写，可有空格）的不算', () => {
    expect(refsFromPrompt('看下 PR #12、pr #13、MR #3、mr#4、Issue #5、ISSUE  #6')).toEqual([]);
    expect(refsFromPrompt('合了 PR #12 之后做 #41-5').map(refKey)).toEqual(['no:41-5']);
  });
  it('M7 有前导 0 的、6 位及以上纯数字的不算', () => {
    expect(refsFromPrompt('#041 #0 #07-1 #41-05 #123456 #1234567')).toEqual([]);
    expect(refsFromPrompt('#12345')).toMatchObject([{ no: '12345' }]);
    expect(refsFromPrompt('#41-10')).toMatchObject([{ no: '41-10' }]);
  });
  it('M7 列表编号 #1. 不算', () => {
    expect(refsFromPrompt('#1. 先做这个\n#2. 再做那个')).toEqual([]);
    expect(refsFromPrompt('#41-5. 这个')).toMatchObject([{ no: '41-5' }]);
  });
  it('N3 只有行首的列表编号不算：句末的 #3213. 照样识别', () => {
    expect(refsFromPrompt('请做 #3213.')).toMatchObject([{ no: '3213', raw: '#3213' }]);
    expect(refsFromPrompt('说明：\n  #3. 缩进的列表项\n#4.\n然后做 #41-5')).toMatchObject([{ no: '41-5' }]);
    expect(refsFromPrompt('列表\n#3. 第三项，顺便看下 #7.').map(refKey)).toEqual(['no:7']);
  });
  it('N3 # 前是 issues / PR: / MR: 的也不算', () => {
    expect(refsFromPrompt('参考 issues #7、Issues#8、PR: #9、MR:#10、pr : #11')).toEqual([]);
  });
  it('stripCode 去掉代码块（含未闭合的）与行内代码', () => {
    expect(stripCode('a `b` c ```\nd')).not.toMatch(/b|d/);
  });
});

describe('refsFromBranch', () => {
  it('feat/83-sync → 内部 id 83；只看最后一段', () => {
    expect(refsFromBranch('feat/83-sync')).toEqual([{ kind: 'id', id: 83, raw: 'feat/83-sync', idSource: 'BRANCH' }]);
    expect(refsFromBranch('165')).toMatchObject([{ kind: 'id', id: 165 }]);
    expect(refsFromBranch('feat/83/x')).toEqual([]);
  });
  it('最后一段开头是「数字-数字」按显示号（arc R1）', () => {
    expect(refsFromBranch('feat/41-5-signal')).toMatchObject([{ kind: 'no', no: '41-5' }]);
  });
  it('形如日期的段不算（12-16 审查修正，与后端 #20 一致）', () => {
    expect(refsFromBranch('release/2026-12')).toEqual([]);
    expect(refsFromBranch('hotfix/2026-12-16')).toEqual([]);
    expect(refsFromBranch('release/2026-01_x')).toEqual([]);
    expect(refsFromBranch('2026-12')).toEqual([]);
    // N3: the month needs two digits; a one-digit one is a display number (task 2015, child 3)
    expect(refsFromBranch('feat/2015-3-fix')).toMatchObject([{ kind: 'no', no: '2015-3' }]);
    expect(refsFromBranch('feat/2001-1')).toMatchObject([{ kind: 'no', no: '2001-1' }]);
    // not a month / not a 19xx–20xx year: still a display number
    expect(refsFromBranch('feat/2026-13')).toMatchObject([{ kind: 'no', no: '2026-13' }]);
    expect(refsFromBranch('feat/1999-0')).toMatchObject([{ kind: 'no', no: '1999-0' }]);
  });
  it('没有数字开头、或数字后面不是 - _ 结尾的不算', () => {
    expect(refsFromBranch('main')).toEqual([]);
    expect(refsFromBranch('feat/v2-x')).toEqual([]);
    expect(refsFromBranch('feat/83abc')).toEqual([]);
    expect(refsFromBranch(undefined)).toEqual([]);
  });
});

describe('refsFromEnv', () => {
  it('纯数字 = 内部 id，N-M = 显示号，其他忽略', () => {
    expect(refsFromEnv('165')).toEqual([{ kind: 'id', id: 165, raw: '165', idSource: 'ENV' }]);
    expect(refsFromEnv('41-5')).toEqual([{ kind: 'no', no: '41-5', raw: '41-5', idSource: 'ENV' }]);
    expect(refsFromEnv('#41')).toEqual([]);
    expect(refsFromEnv(' ')).toEqual([]);
  });
});

describe('pickTaskRef', () => {
  it('取第一个有结果的来源，不往下找', () => {
    const p = pickTaskRef([refsFromEnv('165'), refsFromPrompt('#41-6'), refsFromBranch('feat/83-x')]);
    expect(p).toEqual({ status: 'one', ref: refsFromEnv('165')[0] });
  });
  it('同一来源两个不同任务 → many，停下', () => {
    const p = pickTaskRef([[], refsFromPrompt('#41-5 和 #41-6'), refsFromBranch('feat/83-x')]);
    expect(p.status).toBe('many');
    expect((p as any).refs.map(refKey)).toEqual(['no:41-5', 'no:41-6']);
  });
  it('同一任务写两次不算多个；都没有 → none', () => {
    expect(pickTaskRef([refsFromPrompt('#41-5 再说 #41-5')]).status).toBe('one');
    expect(pickTaskRef([[], [], []])).toEqual({ status: 'none' });
  });
});

describe('subjectRefs', () => {
  it.each([
    ['feat: x g7b #165', ['#165']],
    ['G7B#41-5、#42 与 #41-5', ['#41-5', '#42']],
    ['PR #12 后的修改 g7b #7', ['#7']],
    ['fix #12', []],
    ['chore: tidy', []],
  ])('%s', (s, refs) => expect(subjectRefs(s)).toEqual(refs));
});

describe('mightHaveTaskRef', () => {
  it('分支或提交标题可能带任务号', () => {
    expect(mightHaveTaskRef('feat/165-signal', [])).toBe(true);
    expect(mightHaveTaskRef('main', ['feat: x g7b #165'])).toBe(true);
    expect(mightHaveTaskRef('main', ['feat: x G7B#41-5'])).toBe(true);
    expect(mightHaveTaskRef('chore/cleanup', ['chore: tidy'])).toBe(false);
  });
});
