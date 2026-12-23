/**
 * Tests for the PRD approval commands (g7b #1061-D, good7ob/backend#282):
 * `prd request-approval`, `prd approval-status`, `prd approval-document`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerPrdCommands } from '../index';
import { timing } from '../reviewBatch';
import { bizError, Envelope, noHttpCalls, ok, Responder, runCli } from '../../../utils/__tests__/cliHarness';

const prd = (args: string[], response: Responder = ok(null)) => runCli(registerPrdCommands, ['prd', ...args], response);

afterEach(() => vi.restoreAllMocks());

async function expectRejected(args: string[], needle: string) {
  const r = await prd(args);
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('参数错误');
  expect(r.stderr).toContain(needle);
  expect(noHttpCalls(r)).toBe(true);
}

describe('prd request-approval', () => {
  const approval = ok({
    id: 55, orgId: 3, productId: 7, targetType: 'PRD', targetId: 500,
    title: 'PRD 审批：Demo - PRD (v3)', status: 'pending',
  });

  it('POSTs the description and points at the new approval; says no analysis ran', async () => {
    const r = await prd(['request-approval', '500', '--description', 'please review'], approval);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/500/request-approval', { description: 'please review' });
    expect(r.stdout).toContain('文档 #500 已提交审批');
    expect(r.stdout).toContain('这次提交没做 AI 分析，没扣 Credits');
    expect(r.stdout).toContain('审批 #55（good7ob approval get 55）');
  });

  it('sends an empty body without --description (no analyzeFirst: the backend default is no analysis)', async () => {
    const r = await prd(['request-approval', '500'], approval);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/500/request-approval', {});
  });

  it('help: default is no analysis, --analyze-first charges Credits', async () => {
    const r = await prd(['request-approval', '--help']);
    expect(r.stdout).toContain('--analyze-first');
    expect(r.stdout).toMatch(/默认不做 AI 分析/);
    expect(r.stdout).toMatch(/扣 Credits/);
  });
});

describe('prd request-approval --analyze-first', () => {
  const submitted = ok({
    submitted: true,
    approval: { id: 55, targetType: 'PRD', targetId: 500, status: 'pending' },
    gate: { reportId: 900, verdict: 'PASS', blockerCount: 0 },
    status: 'reviewing',
    message: null,
  });
  const blocked = ok({
    submitted: false,
    approval: null,
    gate: { reportId: 901, verdict: 'BLOCKED', blockerCount: 2 },
    status: 'needs_clarification',
    message: 'AI 分析有 2 个阻塞问题，未提交评审',
  });

  beforeEach(() => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  it('sends analyzeFirst with a long timeout and reports "analysed and submitted"', async () => {
    const r = await prd(['request-approval', '500', '--analyze-first', '--description', 'pls'], submitted);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/500/request-approval', { description: 'pls', analyzeFirst: true }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ 文档 #500 先做了 AI 分析（判定 #900，PASS，阻塞 0 个，已扣 Credits）并已提交审批，审批 #55（good7ob approval get 55）/);
    expect(r.exitCode).toBeUndefined();
  });

  it('analysed with blockers: not submitted, says it was charged and where the PRD is now, exit 1', async () => {
    const r = await prd(['request-approval', '500', '--analyze-first'], blocked);
    expect(r.stdout).toMatch(/✗ 文档 #500 已做 AI 分析（判定 #901，阻塞 2 个，已扣 Credits），有阻塞，未提交审批/);
    expect(r.stdout).toContain('PRD 现在是待澄清（needs_clarification）');
    expect(r.stdout).toContain('AI 分析有 2 个阻塞问题，未提交评审');
    expect(r.exitCode).toBe(1);
  });

  it('analysed without blockers but not submitted (e.g. a concurrent submit): the reason, exit 1', async () => {
    const r = await prd(['request-approval', '500', '--analyze-first'], ok({
      submitted: false, approval: null, gate: { reportId: 902, verdict: 'PASS', blockerCount: 0 }, status: 'ready_for_review', message: '该 PRD 已有待处理的审批申请',
    }));
    expect(r.stdout).toMatch(/✗ 文档 #500 已做 AI 分析（判定 #902，PASS，已扣 Credits），但没有提交审批：该 PRD 已有待处理的审批申请/);
    expect(r.exitCode).toBe(1);
  });

  /** prd-0020 1.0.35 rp-forge-prd-0190 (backend #1794): the version's valid judgement reused, no model call, no charge. */
  describe('alreadyJudged: the judgement was reused', () => {
    const REUSED = '已有本版本的 AI 分析，没有重复扣费';
    const reused = (vo: Record<string, unknown>) => ok({ alreadyJudged: true, ...vo });

    it('submitted: says it was not charged again, never "已扣 Credits"', async () => {
      const r = await prd(['request-approval', '500', '--analyze-first'], reused({
        submitted: true, approval: { id: 55 }, gate: { reportId: 900, verdict: 'PASS', blockerCount: 0 }, status: 'reviewing', message: null,
      }));
      expect(r.stdout).toMatch(/✓ 文档 #500 已有本版本的 AI 分析，没有重复扣费（判定 #900，PASS，阻塞 0 个）并已提交审批，审批 #55（good7ob approval get 55）/);
      expect(r.stdout).not.toContain('已扣 Credits');
      expect(r.exitCode).toBeUndefined();
    });

    it('blocked: the note once (the backend reason ends with it too), never "已扣 Credits"; --json keeps the flag', async () => {
      const vo = {
        submitted: false, approval: null, gate: { reportId: 901, verdict: 'BLOCKED', blockerCount: 2 }, status: 'needs_clarification',
        message: `AI 分析有 2 个阻塞问题，未提交评审（PRD 现在是待澄清）；请修改后再分析或提交（${REUSED}）`,
      };
      const r = await prd(['request-approval', '500', '--analyze-first'], reused(vo));
      expect(r.stdout).toMatch(/✗ 文档 #500 已有本版本的 AI 分析，没有重复扣费（判定 #901，阻塞 2 个），有阻塞，未提交审批；PRD 现在是待澄清（needs_clarification）：AI 分析有 2 个阻塞问题，未提交评审（PRD 现在是待澄清）；请修改后再分析或提交。改正文后重新分析/);
      expect(r.stdout.split(REUSED)).toHaveLength(2);
      expect(r.stdout).not.toContain('已扣 Credits');
      expect(r.exitCode).toBe(1);

      const json = await prd(['request-approval', '500', '--analyze-first', '--json'], reused(vo));
      expect(JSON.parse(json.stdout)).toEqual({ alreadyJudged: true, ...vo });
    });

    it('not submitted without blockers: the reason, the note once', async () => {
      const r = await prd(['request-approval', '500', '--analyze-first'], reused({
        submitted: false, approval: null, gate: { reportId: 902, verdict: 'PASS', blockerCount: 0 }, status: 'ready_for_review',
        message: `AI 分析已完成，但提交评审未成功：该 PRD 已有待处理的审批申请（${REUSED}）`,
      }));
      expect(r.stdout).toMatch(/✗ 文档 #500 已有本版本的 AI 分析，没有重复扣费（判定 #902，PASS），但没有提交审批：AI 分析已完成，但提交评审未成功：该 PRD 已有待处理的审批申请/);
      expect(r.stdout.split(REUSED)).toHaveLength(2);
      expect(r.stdout).not.toContain('已扣 Credits');
    });

    it('alreadyJudged=false (a fresh analysis): charged, as before', async () => {
      const r = await prd(['request-approval', '500', '--analyze-first'], ok({
        alreadyJudged: false, submitted: true, approval: { id: 55 }, gate: { reportId: 900, verdict: 'PASS', blockerCount: 0 }, status: 'reviewing', message: null,
      }));
      expect(r.stdout).toMatch(/✓ 文档 #500 先做了 AI 分析（判定 #900，PASS，阻塞 0 个，已扣 Credits）并已提交审批/);
      expect(r.stdout).not.toContain(REUSED);
    });
  });

  it.each([4015, 4031, 4032])('quota code %i: not analysed, not charged, hint to drop --analyze-first', async (code) => {
    const r = await prd(['request-approval', '500', '--analyze-first'], bizError(code, 'ORG_QUOTA_EXHAUSTED: 额度不足（未能做 AI 分析；可以不做分析直接提交评审）'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('额度不足，未能做 AI 分析（没有扣费，PRD 状态没变）');
    expect(r.stderr).toContain('去掉 --analyze-first 可以不做分析直接提交评审');
  });

  it('--json prints the backend answer as is', async () => {
    const r = await prd(['request-approval', '500', '--analyze-first', '--json'], blocked);
    expect(JSON.parse(r.stdout)).toMatchObject({ submitted: false, gate: { reportId: 901 } });
    expect(r.exitCode).toBe(1);
  });

  it('a backend without the option (plain approval back): says no analysis ran', async () => {
    const r = await prd(['request-approval', '500', '--analyze-first'], ok({ id: 55, targetType: 'PRD', status: 'pending' }));
    expect(r.stdout).toContain('服务端没有先做 AI 分析');
    expect(r.stdout).toContain('审批 #55');
  });

  it('client timeout: polls the approval state, no second POST', async () => {
    let clock = 0;
    vi.spyOn(timing, 'now').mockImplementation(() => clock);
    vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
    let polls = 0;
    const r = await prd(['request-approval', '500', '--analyze-first'], (m, url) => {
      if (m === 'post') throw Object.assign(new Error('timeout of 330000ms exceeded'), { code: 'ECONNABORTED' });
      if (url === '/forge/prd/500/approval') return ++polls < 2 ? ok({ status: 'none' }) : ok({ documentId: 500, status: 'pending', approvalId: 55 });
      throw new Error(`unexpected ${m} ${url}`);
    });
    expect(r.http.post).toHaveBeenCalledTimes(1);
    // the approval state does not say whether the judgement was reused (#158 review §4): no claim about the charge
    expect(r.stdout).toMatch(/✓ 文档 #500 已提交审批（轮询确认，AI 分析没有阻塞），审批 #55（good7ob approval get 55）/);
    expect(r.stdout).not.toContain('扣');
    expect(r.exitCode).toBeUndefined();
  });

  /**
   * Unknown outcome (no answer, no approval before the deadline): rerunning --analyze-first analyses and charges again
   * (the backend lets a new analysis replace the version's own judgement), so never say "rerun the same command"
   * (review M1); read the version's valid judgement and say what to do instead.
   */
  describe('client timeout and no approval before the deadline', () => {
    const unknownRun = (readiness: Envelope | null) => {
      let clock = 0;
      vi.spyOn(timing, 'now').mockImplementation(() => clock);
      vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
      return prd(['request-approval', '500', '--analyze-first'], (m, url) => {
        if (m === 'post') throw new Error('Request failed with status code 504');
        if (url === '/forge/prd/500/approval') return ok({ documentId: 500, status: 'none', approvalId: null });
        if (url === '/forge/prd/500') return readiness ? ok({ id: 500, prdId: 15 }) : bizError(2000, 'no');
        if (url === '/forge/prd/prds/15/readiness' && readiness) return readiness;
        throw new Error(`unexpected ${m} ${url}`);
      });
    };
    const evaluate = (o: Record<string, unknown>) => ({
      judged: true, gateFresh: true, staleReason: null, judgedDocumentId: '500', currentDocumentId: '500', blockerCount: 0, openQuestionCount: 0, ...o,
    });

    it('a valid blocked judgement on the version: analysed and charged, not submitted; do not rerun --analyze-first', async () => {
      const r = await unknownRun(ok({ status: 'needs_clarification', evaluate: evaluate({ blockerCount: 2 }) }));
      expect(r.http.post).toHaveBeenCalledTimes(1);
      expect(r.stdout).toMatch(/✗ 结果未知/);
      expect(r.stdout).toContain('当前版本已有有效的 AI 分析结论（阻塞项 2 个');
      // backend #1794: a rerun reuses the valid judgement, no model call and no charge (#158 review §4)
      expect(r.stdout).toContain('是这次分析做的就已扣 Credits');
      expect(r.stdout).toContain('有 2 个阻塞，不能提交（再加 --analyze-first 重跑只会复用这条结论、不扣费，照样不提交）');
      expect(r.stdout).not.toContain('再扣一次');
      expect(r.stdout).not.toContain('重跑同一条命令');
      expect(r.exitCode).toBe(1);
    });

    it('a valid judgement without blockers: submit without --analyze-first, no second charge', async () => {
      const r = await unknownRun(ok({ status: 'ready_for_review', evaluate: evaluate({}) }));
      // the last poll may have missed an approval opened just before the deadline (review N7)
      expect(r.stdout).toContain('没有阻塞：先用 good7ob prd approval-status 500 确认是否已经提交（最后一次轮询可能没赶上）；没提交就直接提交（good7ob prd request-approval 500），加不加 --analyze-first 都不会再扣费（加了会复用这条结论）');
      expect(r.stdout).not.toContain('再扣一次');
      expect(r.stdout).not.toContain('重跑同一条命令');
    });

    it('no judgement on the version: the analysis did not land, nothing charged; analyse again or submit directly', async () => {
      const r = await unknownRun(ok({ status: 'ready_for_review', evaluate: evaluate({ judged: false, gateFresh: false, judgedDocumentId: null }) }));
      expect(r.stdout).toContain('当前版本没有有效的 AI 分析结论：这次分析应当没有做成，没有扣费。可以再加 --analyze-first 提交（会分析一次、扣一次），或去掉 --analyze-first 直接提交');
      expect(r.stdout).not.toContain('重跑同一条命令');
    });

    it('only a blocked judgement from before a send-back: it still stops a direct submit, so analyse again (review S5, rp-0098 1.0.28)', async () => {
      const r = await unknownRun(ok({ status: 'needs_clarification', evaluate: evaluate({ gateFresh: false, staleReason: 'SENT_BACK', blockerCount: 1 }) }));
      expect(r.stdout).toContain('当前版本没有新的有效 AI 分析结论：这次分析应当没有做成，没有扣费');
      expect(r.stdout).toContain('打回前那条阻塞判定（阻塞 1 个）仍会拦直接提交：只能重新分析（再加 --analyze-first 提交，或 prd analyze）通过后提交，或改出新版本');
      expect(r.stdout).not.toContain('直接提交即可');
      expect(r.stdout).not.toContain('或去掉 --analyze-first 直接提交');
    });

    it('a judgement stale by a delivery level change (backend B3): no valid one, it stops nothing, a rerun analyses and charges', async () => {
      const r = await unknownRun(ok({ status: 'needs_clarification', evaluate: evaluate({ gateFresh: false, staleReason: 'DELIVERY_LEVEL_CHANGED', blockerCount: 2 }) }));
      expect(r.stdout).toContain('当前版本没有有效的 AI 分析结论（交付等级在判定之后改过）：这次分析应当没有做成，没有扣费。可以再加 --analyze-first 提交（会分析一次、扣一次），或去掉 --analyze-first 直接提交');
      expect(r.stdout).not.toContain('仍会拦直接提交');
    });

    it('a sent-back judgement without blockers does not stop a direct submit', async () => {
      const r = await unknownRun(ok({ status: 'ready_for_review', evaluate: evaluate({ gateFresh: false, staleReason: 'SENT_BACK', blockerCount: 0 }) }));
      expect(r.stdout).toContain('或去掉 --analyze-first 直接提交');
    });

    it('the PRD is still being analysed: not "nothing charged", look again later (review N6)', async () => {
      const r = await unknownRun(ok({ status: 'ai_analyzing', evaluate: evaluate({ gateFresh: false, staleReason: 'DOCUMENT_CHANGED', judgedDocumentId: '499' }) }));
      expect(r.stdout).toContain('PRD 还在 AI 分析中（这次分析还没结束）');
      expect(r.stdout).toContain('稍后用 good7ob prd approval-status 500 再看是否已提交，现在不要再加 --analyze-first 重跑');
      expect(r.stdout).not.toContain('没有扣费');
    });

    it('the judgement can not be read: check first, and do not rerun --analyze-first before that', async () => {
      const r = await unknownRun(null);
      expect(r.stdout).toContain('good7ob prd approval-status 500');
      // backend #1794: a judgement this run made is reused by a rerun; none made means none charged
      expect(r.stdout).toContain('没提交的，再加 --analyze-first 提交时，这次分析若已做成会复用那条结论、不再扣费，没做成则分析一次、扣一次');
      expect(r.stdout).not.toContain('再扣一次');
      expect(r.stdout).not.toContain('重跑同一条命令');
      expect(r.exitCode).toBe(1);
    });
  });

  it('rejects a note over 2000 chars before calling the API', () =>
    expectRejected(['request-approval', '500', '--description', 'x'.repeat(2001)], '--description'));

  it('rejects a non-numeric document id before calling the API', () =>
    expectRejected(['request-approval', 'abc'], 'document-id'));

  it.each([
    [1001, '超过 2000 字'],
    [1002, '不属于你'],
    [1006, '已有待处理的审批申请'],
    [1007, '当前无法提交审批'],
    [2000, '不是该产品所属组织的有效成员'],
  ])('maps business code %i to a clear message', async (code, needle) => {
    const r = await prd(['request-approval', '500'], bizError(code, 'server text'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(needle);
  });
});

describe('prd approval-status', () => {
  it('GETs the state and reports it', async () => {
    const r = await prd(['approval-status', '500'], ok({ documentId: 500, status: 'pending', approvalId: 55 }));
    expect(r.http.get).toHaveBeenCalledWith('/forge/prd/500/approval', { params: undefined });
    expect(r.stdout).toContain('文档 #500 审批状态: pending');
    expect(r.stdout).toContain('审批 #55');
  });

  it('reports "none" without an approval id', async () => {
    const r = await prd(['approval-status', '500'], ok({ documentId: 500, status: 'none', approvalId: null }));
    expect(r.stdout).toContain('尚未提交审批');
  });

  it('prints JSON with --json', async () => {
    const state = { documentId: 500, status: 'approved', approvalId: 55 };
    const r = await prd(['approval-status', '500', '--json'], ok(state));
    expect(JSON.parse(r.stdout)).toEqual(state);
  });

  it('maps 1002 (not found / not yours)', async () => {
    const r = await prd(['approval-status', '500'], bizError(1002, 'x'));
    expect(r.stderr).toContain('不属于你');
  });
});

describe('prd approval-document', () => {
  const DOC = {
    approvalId: 55, documentId: 500, sessionId: 90, title: 'Demo - PRD', version: 'v3',
    docType: 'full', language: 'zh', locked: false, contentMd: '# Demo heading',
  };

  it('GETs through the approval id and renders the metadata + content', async () => {
    const r = await prd(['approval-document', '55'], ok(DOC));
    expect(r.http.get).toHaveBeenCalledWith('/forge/prd/approvals/55/document', { params: undefined });
    expect(r.stdout).toContain('审批 ID:  55');
    expect(r.stdout).toContain('文档 ID:  500');
    expect(r.stdout).toContain('标题:     Demo - PRD');
    expect(r.stdout).toContain('已锁定:   否');
    expect(r.stdout).toContain('# Demo heading');
    expect(r.stdout).not.toContain('这不是最新版本');
  });

  it('warns when isLatest is false, and stays quiet when it is absent', async () => {
    const stale = await prd(['approval-document', '55'], ok({ ...DOC, isLatest: false }));
    expect(stale.stdout).toContain('⚠ 这不是最新版本');
    const unknown = await prd(['approval-document', '55'], ok({ ...DOC }));
    expect(unknown.stdout).not.toContain('这不是最新版本');
  });

  it('prints JSON with --json', async () => {
    const r = await prd(['approval-document', '55', '--json'], ok(DOC));
    expect(JSON.parse(r.stdout)).toEqual(DOC);
  });

  it.each([
    [1002, '找不到该审批对应的 PRD'],
    [2000, '只有申请人或该组织的所有者/管理员'],
  ])('maps business code %i to a clear message', async (code, needle) => {
    const r = await prd(['approval-document', '55'], bizError(code, 'server text'));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(needle);
  });

  it('rejects a non-numeric approval id before calling the API', () =>
    expectRejected(['approval-document', 'abc'], 'approval-id'));
});
