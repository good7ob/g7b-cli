import { describe, expect, it } from 'vitest';
import { AGENTS_BEGIN, AGENTS_END, AGENTS_INTRO, removeAgentsBlock, renderAgentsBlock, upsertAgentsBlock } from '../agentsMdBlock';
import { readBundledSkill, skillBody } from '../skill';

const block = renderAgentsBlock('1. 开工前…', 1);

describe('AGENTS.md block (TS-29)', () => {
  it('区块首尾是标记，开头一行说明，结尾版本号', () => {
    expect(block.startsWith(`${AGENTS_BEGIN}\n${AGENTS_INTRO}\n`)).toBe(true);
    expect(block.endsWith(`规则版本：1\n${AGENTS_END}\n`)).toBe(true);
  });
  it('由 skill 正文生成：去掉首行标题', () => {
    const b = renderAgentsBlock(skillBody(readBundledSkill()), 1);
    expect(b).not.toContain('# Good7ob 任务状态同步');
    expect(b).toContain('1. 开工前：运行 `good7ob agent start <任务号> --estimate <小时>`');
  });
  it('没有区块 → 追加到末尾；有 → 整块替换；区块外不动', () => {
    const a = upsertAgentsBlock('# 我的规则\n', block);
    expect(a.content).toBe(`# 我的规则\n\n${block}`);
    const b = upsertAgentsBlock(a.content.replace('开工前', '旧文'), block);
    expect(b.content).toBe(a.content);
    expect(upsertAgentsBlock(a.content, block).changed).toBe(false);
    const middle = upsertAgentsBlock(`top\n${block}bottom\n`, renderAgentsBlock('new', 1));
    expect(middle.content).toBe(`top\n${renderAgentsBlock('new', 1)}bottom\n`);
  });
  it('卸载后逐字节还原（含原文件没有结尾换行的情况）', () => {
    for (const original of ['# 我的规则\n', '# 我的规则', '']) {
      const up = upsertAgentsBlock(original, block);
      expect(removeAgentsBlock(up.content, up.sepAdded).content).toBe(original);
    }
    expect(removeAgentsBlock('# x\n', '\n')).toEqual({ content: '# x\n', changed: false });
  });
  it('L4 卸载后不多留换行：区块后只剩空白行也一并去掉', () => {
    const up = upsertAgentsBlock('# 我的规则\n', block);
    expect(removeAgentsBlock(`${up.content}\n\n`, up.sepAdded).content).toBe('# 我的规则\n');
  });
  it('L4 区块后又被加了内容：安装时加的空行也去掉', () => {
    const up = upsertAgentsBlock('# 我的规则\n', block);
    expect(removeAgentsBlock(`${up.content}## 后来加的\n`, up.sepAdded).content).toBe('# 我的规则\n## 后来加的\n');
  });
  it('L4 不是我们加在中间的区块：前后两行照旧连着，不粘成一行', () => {
    expect(removeAgentsBlock(`top\n${block}bottom\n`, '\n').content).toBe('top\nbottom\n');
  });
});
