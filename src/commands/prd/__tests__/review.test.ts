import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerPrdCommands } from '../index';
import { collectTargets, outcomeUnknown, parseTarget, timing } from '../reviewBatch';
import { bizError, CliRun, Envelope, httpError, ok, runCli } from '../../../utils/__tests__/cliHarness';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Responder = (method: Method, url: string) => Envelope;

beforeEach(() => {
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => vi.restoreAllMocks());

const prd = (args: string[], responder: Responder) => runCli(registerPrdCommands, ['prd', ...args], responder);
const writes = (r: CliRun) => (['post', 'put', 'patch', 'delete'] as const).reduce((n, m) => n + r.http[m].mock.calls.length, 0);
const unexpected = (m: string, url: string): Envelope => {
  throw new Error(`unexpected ${m} ${url}`);
};

/** Library rows of product 2. */
const rows = [
  { prdId: '11', prdNo: 'prd-0001', status: 'draft' },
  { prdId: '12', prdNo: 'prd-0002', status: 'needs_clarification' },
  { prdId: '13', prdNo: 'prd-0003', status: 'ready_for_review' },
  { prdId: '14', prdNo: 'prd-0004', status: 'draft' },
  { prdId: '15', prdNo: 'prd-0005', status: 'approved' },
  { prdId: '17', prdNo: 'prd-0007', status: 'ready_for_review' },
  { prdId: '18', prdNo: 'prd-0008', status: 'reviewing' },
];
const list = ok({ list: rows, total: rows.length, page: 1, pageSize: 100 });
const evaluate = (o: Record<string, unknown> = {}) => ({ judged: false, gateFresh: false, blockerCount: 0, openQuestionCount: 0, currentVersion: '1.0.3', ...o });

describe('targets', () => {
  it('pads numbers, expands ranges, keeps bare ids', () => {
    expect(parseTarget('prd-5')).toEqual([{ raw: 'prd-5', kind: 'prdNo', prdNo: 'prd-0005', fromRange: false }]);
    expect(parseTarget('prd-0009..prd-0011').map((t) => t.raw)).toEqual(['prd-0009', 'prd-0010', 'prd-0011']);
    expect(parseTarget('PRD-0001..0002').map((t) => t.raw)).toEqual(['prd-0001', 'prd-0002']);
    expect(parseTarget('42')).toEqual([{ raw: '42', kind: 'id', id: '42' }]);
  });

  it('rejects bad tokens and reversed ranges', () => {
    expect(() => parseTarget('prd-0005..prd-0001')).toThrow('范围无效');
    expect(() => parseTarget('abc')).toThrow('正整数');
  });

  it('reads a list file (comments, commas) and de-duplicates in order', () => {
    const f = path.join(os.tmpdir(), `targets-${Date.now()}.txt`);
    fs.writeFileSync(f, '# migration\nprd-0003, prd-0001\n\nprd-0001..prd-0002  # dup\n7\n');
    expect(collectTargets(['prd-0003'], f).map((t) => t.raw)).toEqual(['prd-0003', 'prd-0001', 'prd-0002', '7']);
    fs.rmSync(f);
  });

  it('treats timeouts / gateway errors without a business code as unknown outcome', () => {
    expect(outcomeUnknown(new Error('timeout of 330000ms exceeded'))).toBe(true);
    expect(outcomeUnknown(Object.assign(new Error('Request failed with status code 504'), { status: 504 }))).toBe(true);
    expect(outcomeUnknown(Object.assign(new Error('仅草稿或待澄清的 PRD 可以触发 AI 分析'), { code: 1007 }))).toBe(false);
  });
});

describe('common batch rules', () => {
  it('prd numbers without --product-id: error before any HTTP call', async () => {
    const r = await prd(['analyze', 'prd-0001'], unexpected);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('--product-id');
  });

  it('help of all three commands says whether Credits are charged', async () => {
    for (const cmd of [['analyze'], ['gate-ignore'], ['proposal', 'submit']]) {
      const r = await prd([...cmd, '--help'], unexpected);
      expect(r.stdout).toMatch(/扣 Credits/);
    }
    expect((await prd(['--help'], unexpected)).stdout).toMatch(/analyze[\s\S]*gate-ignore[\s\S]*proposal/);
  });
});

// ── analyze ─────────────────────────────────────────────────────

/** Stateful backend: readiness of PRD 11 / 14 changes once its session was analyzed. */
function analyzeBackend(opts: { analyzeFails?: Record<string, Envelope>; afterAnalyze?: string; stale17?: Record<string, unknown> } = {}) {
  const analyzed = new Set<string>();
  const responder: Responder = (m, url) => {
    if (m === 'get' && url === '/forge/prd/prds') return list;
    const ready = /^\/forge\/prd\/prds\/(\d+)\/readiness$/.exec(url);
    if (m === 'get' && ready) {
      const id = ready[1];
      if (id === '12') return ok({ status: 'needs_clarification', evaluate: evaluate({ judged: true, gateFresh: true, blockerCount: 3 }) });
      if (id === '13') return ok({ status: 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: true, judgedDocumentId: '313', currentDocumentId: '313' }) });
      if (id === '18') return ok({ status: 'reviewing', evaluate: evaluate() });
      if (id === '17') {
        // ready_for_review, the newest judgement is of an older version (e.g. 1.0.1 imported after 1.0.0 was judged)
        return analyzed.has('107')
          ? ok({ status: opts.afterAnalyze ?? 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: true, judgedDocumentId: '317', currentDocumentId: '317' }) })
          : ok({ status: 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: false, staleReason: 'DOCUMENT_CHANGED', judgedDocumentId: '316', currentDocumentId: '317', ...opts.stale17 }) });
      }
      const sid = id === '11' ? '101' : '104';
      return analyzed.has(sid)
        ? ok({ status: opts.afterAnalyze ?? 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: true }) })
        : ok({ status: 'draft', evaluate: evaluate() });
    }
    const sessions = /^\/forge\/prd\/prds\/(\d+)\/sessions$/.exec(url);
    if (m === 'get' && sessions) {
      if (sessions[1] === '17') return ok([{ id: '107', mine: true, status: 'active' }]);
      return ok(sessions[1] === '14' ? [{ id: '104', mine: false, status: 'active' }] : [{ id: '101', mine: true, status: 'active' }]);
    }
    const an = /^\/forge\/prd\/sessions\/(\d+)\/analyze$/.exec(url);
    if (m === 'post' && an) {
      const fail = opts.analyzeFails?.[an[1]];
      if (fail) return fail;
      analyzed.add(an[1]);
      return ok({ completeness: { gate: { reportId: 900, verdict: 'PASS', blockerCount: 0 } } });
    }
    return unexpected(m, url);
  };
  return { responder, analyzed };
}

describe('prd analyze', () => {
  it('--dry-run: only reads, one line per PRD with the reason, exit 1 for the unresolvable one', async () => {
    const r = await prd(['analyze', 'prd-0001..prd-0004', 'prd-0006..prd-0006', '--product-id', '2', '--dry-run'], analyzeBackend().responder);
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/→ prd-0001 {2}将 AI 分析（草稿，会话 101/);
    expect(r.stdout).toMatch(/- prd-0002 {2}当前版本已分析过（阻塞项 3 个/);
    expect(r.stdout).toMatch(/- prd-0003 {2}待评审，当前版本已有有效的 AI 分析结论（阻塞项 0 个.*不重复扣费/);
    expect(r.stdout).toMatch(/✗ prd-0004 {2}你不是这份 PRD 任何会话的所有者/);
    expect(r.stdout).toMatch(/- prd-0006 {2}产品 2 下没有这个编号/);
    expect(r.stdout).toContain('合计 5 份：将执行 1，跳过 3，失败 1（--dry-run，未调用任何写接口）');
    expect(r.exitCode).toBe(1);
  });

  it('runs serially with a long timeout, reports the new status, skips the rest', async () => {
    const r = await prd(['analyze', 'prd-0001', 'prd-0003', '--product-id', '2'], analyzeBackend().responder);
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/sessions/101/analyze', undefined, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ prd-0001 {2}AI 分析完成 → 待评审（ready_for_review）.*判定 #900；下一步 prd request-approval/);
    expect(r.stdout).toContain('合计 2 份：成功 1，跳过 1，失败 0');
    expect(r.exitCode).toBeUndefined();
  });

  it('a bare number is a session id', async () => {
    const backend = analyzeBackend();
    const responder: Responder = (m, url) => {
      if (url === '/forge/prd/session/101') return ok({ id: 101, prdId: 11 });
      if (url === '/forge/prd/prds/11') return ok({ prdId: '11', prdNo: 'prd-0001', status: 'draft' });
      return backend.responder(m, url);
    };
    const r = await prd(['analyze', '101'], responder);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/sessions/101/analyze', undefined, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ 101（prd-0001）/);
  });

  it('keeps going after a failure by default and exits 1; --stop-on-error stops', async () => {
    const twoDrafts = () => {
      const b = analyzeBackend({ analyzeFails: { '101': bizError(1007, '放行判定失败：模型返回的结果无法解析，请重试') } });
      return (m: Method, url: string) => (url === '/forge/prd/prds/14/sessions' ? ok([{ id: '104', mine: true }]) : b.responder(m, url));
    };
    const r = await prd(['analyze', 'prd-0001', 'prd-0004', '--product-id', '2'], twoDrafts());
    expect(r.stdout).toMatch(/✗ prd-0001 {2}.*模型返回的结果无法解析/);
    expect(r.stdout).toMatch(/✓ prd-0004/);
    expect(r.stdout).toContain('重跑同一条命令即可从断点继续');
    expect(r.exitCode).toBe(1);

    const s = await prd(['analyze', 'prd-0001', 'prd-0004', '--product-id', '2', '--stop-on-error'], twoDrafts());
    expect(s.http.post).toHaveBeenCalledTimes(1);
    expect(s.stdout).toMatch(/· prd-0004 {2}未执行（--stop-on-error/);
    expect(s.exitCode).toBe(1);
  });

  it('stops the batch on a Credits / quota failure (every later item would fail the same way)', async () => {
    const b = analyzeBackend({ analyzeFails: { '101': bizError(4015, 'Credits 余额不足') } });
    const responder: Responder = (m, url) => (url === '/forge/prd/prds/14/sessions' ? ok([{ id: '104', mine: true }]) : b.responder(m, url));
    const r = await prd(['analyze', 'prd-0001', 'prd-0004', '--product-id', '2'], responder);
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(r.stdout).toMatch(/· prd-0004 {2}未执行（前面的失败对其余各份同样成立/);
  });

  it('client timeout: polls readiness until the analysis shows up, no second POST', async () => {
    let clock = 0;
    vi.spyOn(timing, 'now').mockImplementation(() => clock);
    vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
    const backend = analyzeBackend();
    let polls = 0;
    const responder: Responder = (m, url) => {
      if (m === 'post') {
        backend.analyzed.add('101'); // the server finishes while the client gave up
        throw Object.assign(new Error('timeout of 330000ms exceeded'), { code: 'ECONNABORTED' });
      }
      if (url === '/forge/prd/prds/11/readiness' && backend.analyzed.has('101') && ++polls < 2) {
        return ok({ status: 'draft', evaluate: evaluate() }); // first poll: transaction not committed yet
      }
      return backend.responder(m, url);
    };
    const r = await prd(['analyze', 'prd-0001', '--product-id', '2'], responder);
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(r.stdout).toMatch(/✓ prd-0001 {2}AI 分析完成（轮询确认）/);
    expect(r.exitCode).toBeUndefined();
  });

  it('client timeout and nothing shows up before the deadline: failed with a rerun hint', async () => {
    let clock = 0;
    vi.spyOn(timing, 'now').mockImplementation(() => clock);
    vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
    const b = analyzeBackend();
    const responder: Responder = (m, url) => {
      if (m === 'post') throw new Error('Request failed with status code 504');
      return b.responder(m, url);
    };
    const r = await prd(['analyze', 'prd-0001', '--product-id', '2', '--timeout', '60'], responder);
    expect(r.stdout).toMatch(/✗ prd-0001 {2}结果未知.*180 秒内也没看到结果.*重跑/);
    expect(r.exitCode).toBe(1);
  });

  it('--json: per-item results and summary', async () => {
    const r = await prd(['analyze', 'prd-0001', 'prd-0003', '--product-id', '2', '--json', '--dry-run'], analyzeBackend().responder);
    const out = JSON.parse(r.stdout);
    expect(out.dryRun).toBe(true);
    expect(out.results.map((x: { outcome: string }) => x.outcome)).toEqual(['planned', 'skipped']);
    expect(out.results[0]).toMatchObject({ target: 'prd-0001', prdId: '11', detail: { sessionId: '101' } });
    expect(out.summary).toEqual({ total: 2, ok: 0, planned: 1, skipped: 1, failed: 0, notRun: 0 });
  });

  it('ready_for_review without a judgement of the current version: analysed (judgement of an older version does not count)', async () => {
    const dry = await prd(['analyze', 'prd-0007', '--product-id', '2', '--dry-run'], analyzeBackend().responder);
    expect(writes(dry)).toBe(0);
    expect(dry.stdout).toMatch(/→ prd-0007 {2}将 AI 分析（待评审，当前版本没有有效判定：文档在判定之后又改过，会话 107，版本 1\.0\.3）：调用一次模型，扣 Credits；不进 AI 分析中，无阻塞留在待评审，有阻塞退回待澄清/);

    const r = await prd(['analyze', 'prd-0007', '--product-id', '2'], analyzeBackend().responder);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/sessions/107/analyze', undefined, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ prd-0007 {2}AI 分析完成 → 待评审（ready_for_review）/);

    const back = await prd(['analyze', 'prd-0007', '--product-id', '2'], analyzeBackend({ afterAnalyze: 'needs_clarification' }).responder);
    expect(back.stdout).toMatch(/✓ prd-0007 {2}AI 分析完成 → 待澄清（needs_clarification）.*下一步 prd gate-ignore/);
  });

  it('judged meanwhile (another analysis won the race): the backend reused it, says so instead of "AI 分析完成"', async () => {
    // stateful: a fresh backend per run
    const reusing = (): Responder => {
      const b = analyzeBackend();
      return (m, url) => {
        const res = b.responder(m, url);
        return m === 'post' ? ok({ completeness: { alreadyJudged: true, gate: { reportId: 899, verdict: 'PASS', blockerCount: 0 } } }) : res;
      };
    };
    const r = await prd(['analyze', 'prd-0001', '--product-id', '2'], reusing());
    expect(r.stdout).toMatch(/✓ prd-0001 {2}已有本版本的 AI 分析，没有重复扣费 → 待评审（ready_for_review）.*判定 #899；下一步 prd request-approval/);
    expect(r.stdout).not.toContain('AI 分析完成');

    const json = await prd(['analyze', 'prd-0001', '--product-id', '2', '--json'], reusing());
    expect(JSON.parse(json.stdout).results[0].detail).toMatchObject({ gateReportId: 899, alreadyJudged: true });
  });

  it('ready_for_review whose current version is judged: skipped, no second charge', async () => {
    const r = await prd(['analyze', 'prd-0003', '--product-id', '2'], analyzeBackend().responder);
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/- prd-0003 {2}待评审，当前版本已有有效的 AI 分析结论.*不重复扣费；下一步 prd request-approval/);
  });

  it('ready_for_review whose judgement of this version went stale by a send-back: analysed again (prd-0020 1.0.28 rp-0190)', async () => {
    const stale17 = { staleReason: 'SENT_BACK', judgedDocumentId: '317', blockerCount: 1 };
    const dry = await prd(['analyze', 'prd-0007', '--product-id', '2', '--dry-run'], analyzeBackend({ stale17 }).responder);
    expect(dry.stdout).toMatch(/→ prd-0007 {2}将 AI 分析（待评审，当前版本没有有效判定：评审打回后还没重新分析，会话 107/);
    const r = await prd(['analyze', 'prd-0007', '--product-id', '2'], analyzeBackend({ stale17 }).responder);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/sessions/107/analyze', undefined, { timeout: 330_000 });
  });

  it('a stale reason the CLI does not know yet (e.g. a delivery level change) is shown as is, not as "no judgement"', async () => {
    const stale17 = { staleReason: 'LEVEL_CHANGED', judgedDocumentId: '317' };
    const dry = await prd(['analyze', 'prd-0007', '--product-id', '2', '--dry-run'], analyzeBackend({ stale17 }).responder);
    expect(dry.stdout).toMatch(/当前版本没有有效判定：判定已过期（LEVEL_CHANGED）/);
  });

  it('a judgement stale by a delivery level change (backend B3, rp-forge-prd-0092): named, analysed again', async () => {
    const stale17 = { staleReason: 'DELIVERY_LEVEL_CHANGED', judgedDocumentId: '317', blockerCount: 1 };
    const dry = await prd(['analyze', 'prd-0007', '--product-id', '2', '--dry-run'], analyzeBackend({ stale17 }).responder);
    expect(dry.stdout).toMatch(/→ prd-0007 {2}将 AI 分析（待评审，当前版本没有有效判定：交付等级在判定之后改过，会话 107/);
  });

  it('reviewing: skipped, points at supplement-analyze', async () => {
    const r = await prd(['analyze', 'prd-0008', '--product-id', '2'], analyzeBackend().responder);
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/- prd-0008 {2}已是评审中（reviewing）.*prd supplement-analyze <审批 id>/);
  });
});

// ── gate-ignore ─────────────────────────────────────────────────

function gateBackend(opts: { questions?: number; ignoreResult?: Record<string, unknown> } = {}): Responder {
  const q = opts.questions ?? 0;
  return (m, url) => {
    if (m === 'get' && url === '/forge/prd/prds') return list;
    if (url === '/forge/prd/prds/12/readiness') return ok({ status: 'needs_clarification', evaluate: evaluate({ judged: true, gateFresh: true, blockerCount: 2, openQuestionCount: q }) });
    if (url === '/forge/prd/prds/11/readiness') return ok({ status: 'draft', evaluate: evaluate() });
    if (url === '/forge/prd/prds/14/readiness') return ok({ status: 'needs_clarification', evaluate: evaluate({ judged: true, gateFresh: false, staleReason: 'DOCUMENT_CHANGED', blockerCount: 1 }) });
    if (url === '/forge/prd/prds/12/gate-runs') {
      return ok([{ issues: [
        { severity: 'BLOCKER', itemCode: 'MVP-03', itemName: '非功能需求', ignored: false },
        { severity: 'BLOCKER', itemCode: 'MVP-07', itemName: '验收标准', ignored: false },
        { severity: 'BLOCKER', itemCode: 'MVP-01', itemName: '已忽略的', ignored: true },
        { severity: 'WARNING', itemCode: 'Q-1', itemName: '质量提示' },
      ] }, { issues: [{ severity: 'BLOCKER', itemCode: 'OLD', ignored: false }] }]);
    }
    if (url === '/forge/prd/prds/12/sessions') return ok([{ id: '201', mine: true, status: 'active' }, { id: '202', mine: false, status: 'active' }]);
    if (url === '/forge/prd/session/201') return ok({ id: 201, prdId: 12, openQuestions: JSON.stringify([{ question: '目标用户是谁？', waived: false }, { question: '早已放行的', waived: true }]) });
    if (m === 'post' && url === '/forge/prd/prds/12/gate/ignore') {
      return ok(opts.ignoreResult ?? { status: 'ready_for_review', advanced: true, remainingBlockers: 0, remainingOpenQuestions: 0, openQuestionsWaived: q });
    }
    return unexpected(m, url);
  };
}

describe('prd gate-ignore', () => {
  it('requires a reason before any HTTP call', async () => {
    const missing = await prd(['gate-ignore', 'prd-0002', '--product-id', '2'], unexpected);
    expect(missing.exitCode).toBe(1);
    const blank = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', '   '], unexpected);
    expect(blank.exitCode).toBe(1);
    expect(blank.stderr).toContain('--reason 不能为空');
    const long = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', 'x'.repeat(201)], unexpected);
    expect(long.stderr).toContain('最多 200');
  });

  it('--dry-run lists the blockers and open questions to be ignored, sends no write', async () => {
    const r = await prd(['gate-ignore', 'prd-0001', 'prd-0002', 'prd-0004', '--product-id', '2', '--reason', '迁移基线', '--include-open-questions', '--dry-run'], gateBackend({ questions: 2 }));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/- prd-0001 {2}还没做 AI 分析/);
    expect(r.stdout).toMatch(/→ prd-0002 {2}将忽略阻塞项 2 个、待确认问题 2 个（理由「迁移基线」）.*不扣 Credits/);
    expect(r.stdout).toContain('    阻塞项 MVP-03 非功能需求');
    expect(r.stdout).toContain('    阻塞项 MVP-07 验收标准');
    expect(r.stdout).not.toContain('已忽略的');
    expect(r.stdout).toContain('    待确认问题 目标用户是谁？');
    expect(r.stdout).toContain('另有 1 个待确认问题在别人的会话里');
    expect(r.stdout).toMatch(/- prd-0004 {2}最新判定不是当前版本（文档在判定之后又改过）/);
  });

  it('open questions without --include-open-questions: skipped, nothing written', async () => {
    const r = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', '迁移基线'], gateBackend({ questions: 1 }));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/- prd-0002 {2}还有 1 个待确认问题.*--include-open-questions/);
  });

  it('posts reason (+ includeOpenQuestions) and reports the move to ready_for_review', async () => {
    const r = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', ' 迁移基线 ', '--include-open-questions'], gateBackend({ questions: 1 }));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/prds/12/gate/ignore', { reason: '迁移基线', includeOpenQuestions: true });
    expect(r.stdout).toMatch(/✓ prd-0002 {2}已忽略阻塞项 2 个、待确认问题 1 个 → 待评审/);
  });

  it('a bare number is a PRD id', async () => {
    const responder: Responder = (m, url) => (url === '/forge/prd/prds/12' ? ok({ prdId: '12', prdNo: 'prd-0002', status: 'needs_clarification' }) : gateBackend()(m, url));
    const r = await prd(['gate-ignore', '12', '--reason', '迁移基线'], responder);
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/prds/12/gate/ignore', { reason: '迁移基线' });
  });

  it('ignore recorded but the PRD did not reach review: failed, exit 1', async () => {
    const r = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', '迁移基线'], gateBackend({ ignoreResult: { status: 'needs_clarification', remainingBlockers: 0, remainingOpenQuestions: 1 } }));
    expect(r.stdout).toMatch(/✗ prd-0002 {2}忽略已记录，但仍是 待澄清.*待确认问题 1 个/);
    expect(r.exitCode).toBe(1);
  });

  it('shows the backend reason of a refusal (AI employee key)', async () => {
    const responder: Responder = (m, url) => (m === 'post' ? bizError(2000, 'PRD 归档、恢复、删除只能由人在页面上操作') : gateBackend()(m, url));
    const r = await prd(['gate-ignore', 'prd-0002', '--product-id', '2', '--reason', '迁移基线'], responder);
    expect(r.stdout).toMatch(/✗ prd-0002 {2}.*只能由人在页面上操作/);
  });
});

// ── proposal submit ─────────────────────────────────────────────

const proposalVo = (id: number, o: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  proposal: { id, status: 'PENDING', requiresApproval: true, approvalId: null, baseVersion: '1.0.3', targetVersion: '1.0.4', stats: { linesAdded: 5, linesDeleted: 2 }, ...o },
  prdId: 15, conflict: false, gate: null, mergeable: true, ...extra,
});

const passed = ok(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 960, verdict: 'PASS', blockerCount: 0 }, analysis: 'SUBMIT' }));

function proposalBackend(proposals: unknown[], submitted: Envelope = ok(proposalVo(301, { approvalId: 77 }, { analysis: 'NONE' }))): Responder {
  return (m, url) => {
    if (m === 'get' && url === '/forge/prd/prds') return list;
    if (url === '/forge/prd/prds/15/proposals') return ok(proposals);
    if (url === '/forge/prd/prds/15') return ok(rows[4]);
    if (url === '/forge/prd/proposals/301' && m === 'get') return ok(proposals[0]);
    if (m === 'post' && url === '/forge/prd/proposals/301/submit') return submitted;
    return unexpected(m, url);
  };
}

describe('prd proposal submit', () => {
  it('--dry-run: picks the one unsubmitted proposal; by default no analysis and no charge; sends no write', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--dry-run'], proposalBackend([proposalVo(301), proposalVo(300, { status: 'CONFIRMED' })]));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/→ prd-0005 {2}将提交修改提议 #301（1\.0\.3 → 1\.0\.4，\+5\/-2 行）：不做 AI 分析，不扣 Credits/);
    expect(r.stdout).not.toMatch(/跑一次 AI 放行判定/);
  });

  it('--dry-run --analyze-first: warns about the charge and that blockers stop the merge', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--dry-run', '--analyze-first'], proposalBackend([proposalVo(301)]));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/→ prd-0005 {2}将提交修改提议 #301（.*）：提交时先对合并后的正文跑一次 AI 放行判定，扣 Credits；有阻塞项的提议不能合并/);
  });

  it('submits without analysis by default: no analyzeFirst, says no analysis and how to supplement', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--description', '修正错字'], proposalBackend([proposalVo(301)]));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/proposals/301/submit', { description: '修正错字' }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交：审批 #77，未做 AI 分析，没扣 Credits（审查页标「未做 AI 分析」，可以合并）；需要时审查人或你可以补做 prd supplement-analyze 77；下一步审批人 approval approve 77/);
    expect(r.stdout).not.toContain('扣 Credits）：');
  });

  it('--analyze-first sends analyzeFirst and reports the judgement', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first'], proposalBackend([proposalVo(301)], passed));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/proposals/301/submit', { analyzeFirst: true }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交：审批 #77，提交时做了 AI 放行判定 PASS（判定 #960，已扣 Credits）；下一步审批人 approval approve 77/);
  });

  it('a gate in the answer is reported as charged even without --analyze-first (a backend that still always analyses)', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(301)], passed));
    expect(r.stdout).toMatch(/提交时做了 AI 放行判定 PASS（判定 #960，已扣 Credits）/);
  });

  it('resubmitted without analysis on a version judged at an earlier submission: that judgement is shown, does not block (B2 6d5e515ce, rp-0121)', async () => {
    const resubmitted = ok(proposalVo(301, { approvalId: 77 }, { analysis: 'PREVIOUS_SUBMISSION', previousGate: { reportId: 930, verdict: 'BLOCKED', blockerCount: 1 } }));
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(301)], resubmitted));
    expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交：审批 #77，本次没做 AI 分析，没扣 Credits；审查页显示上次提交时做的判定（判定 #930，BLOCKED，阻塞 1 个），只作提醒，不拦合并；下一步审批人 approval approve 77/);
    expect(r.stdout).not.toContain('未做 AI 分析」');
    expect(r.stdout).not.toContain('supplement-analyze');
    expect(r.exitCode).toBeUndefined();
  });

  it('--analyze-first with gate blockers: failed (charged, but the proposal can not be merged)', async () => {
    const blocked = ok(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 961, verdict: 'BLOCKED', blockerCount: 2 }, analysis: 'SUBMIT', mergeable: false }));
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first'], proposalBackend([proposalVo(301)], blocked));
    expect(r.stdout).toMatch(/✗ prd-0005 {2}已提交（审批 #77），提交时做了 AI 放行判定（判定 #961，已扣 Credits），有 2 个阻塞项：这条提议不能批准合并.*重新 prd import-file.*重新提交时可以不做 AI 分析/);
    expect(r.exitCode).toBe(1);
  });

  /** prd-0020 1.0.35 rp-forge-prd-0190 / 0121 (backend #1794 S2): the proposed version's valid judgement reused, no charge. */
  it('--analyze-first, judgement reused: says it was not charged again; --json keeps the flag', async () => {
    const reused = ok(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 960, verdict: 'PASS', blockerCount: 0 }, analysis: 'SUBMIT', alreadyJudged: true }));
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first'], proposalBackend([proposalVo(301)], reused));
    expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交：审批 #77，已有本版本的 AI 分析，没有重复扣费（放行判定 PASS，判定 #960）；下一步审批人 approval approve 77/);
    expect(r.stdout).not.toContain('已扣 Credits');

    const json = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first', '--json'], proposalBackend([proposalVo(301)], reused));
    expect(JSON.parse(json.stdout).results[0].detail).toMatchObject({ approvalId: 77, alreadyJudged: true });
  });

  it('--analyze-first, reused judgement with blockers: failed as a fresh one, but not charged', async () => {
    const blocked = ok(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 961, verdict: 'BLOCKED', blockerCount: 2 }, analysis: 'SUBMIT', mergeable: false, alreadyJudged: true }));
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first'], proposalBackend([proposalVo(301)], blocked));
    expect(r.stdout).toMatch(/✗ prd-0005 {2}已提交（审批 #77），已有本版本的 AI 分析，没有重复扣费（判定 #961），有 2 个阻塞项：这条提议不能批准合并/);
    expect(r.stdout).not.toContain('已扣 Credits');
    expect(r.exitCode).toBe(1);
  });

  /** #158 review §4: GET /forge/prd/proposals/{id} never carries alreadyJudged, so the poll can not tell a reuse. */
  describe('client timeout, the submission confirmed by polling', () => {
    const polled = (vo: Record<string, unknown>) => {
      let clock = 0;
      vi.spyOn(timing, 'now').mockImplementation(() => clock);
      vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
      const base = proposalBackend([proposalVo(301)]);
      return (args: string[]) => prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--analyze-first', ...args], (m, url) => {
        if (m === 'post') throw Object.assign(new Error('timeout of 330000ms exceeded'), { code: 'ECONNABORTED' });
        if (m === 'get' && url === '/forge/prd/proposals/301') return ok(vo);
        return base(m, url);
      });
    };

    it('without blockers: the judgement, no claim about the charge, no alreadyJudged in the detail', async () => {
      const run = polled(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 960, verdict: 'PASS', blockerCount: 0 }, analysis: 'SUBMIT', alreadyJudged: false }));
      const r = await run([]);
      expect(r.http.post).toHaveBeenCalledTimes(1);
      expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交（轮询确认）：审批 #77，放行判定 PASS（判定 #960）；下一步审批人 approval approve 77/);
      expect(r.stdout).not.toContain('扣');
      const json = await run(['--json']);
      expect(JSON.parse(json.stdout).results[0].detail).not.toHaveProperty('alreadyJudged');
    });

    it('with blockers: not mergeable, still no claim about the charge', async () => {
      const run = polled(proposalVo(301, { approvalId: 77 }, { gate: { reportId: 961, verdict: 'BLOCKED', blockerCount: 2 }, analysis: 'SUBMIT', mergeable: false, alreadyJudged: false }));
      const r = await run([]);
      expect(r.stdout).toMatch(/✗ prd-0005 {2}已提交（审批 #77，轮询确认），放行判定有 2 个阻塞项（判定 #961）：这条提议不能批准合并（本版本的 AI 分析结论为阻塞/);
      expect(r.stdout).not.toContain('扣 Credits');
      expect(r.exitCode).toBe(1);
    });
  });

  it('help: default is no analysis, --analyze-first charges', async () => {
    const r = await prd(['proposal', 'submit', '--help'], unexpected);
    expect(r.stdout).toContain('--analyze-first');
    expect(r.stdout).toMatch(/默认不做 AI 分析/);
    const parent = await prd(['proposal', '--help'], unexpected);
    expect(parent.stdout).not.toMatch(/【扣 Credits】提交时跑一次/);
  });

  it('several unsubmitted proposals: failed, lists the ids, no write', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(302), proposalVo(301)]));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/✗ prd-0005 {2}有 2 条待提交的修改提议（#302、#301），请用提议 id 指定/);
  });

  it('none pending / already submitted: skipped, no write (safe to rerun)', async () => {
    const none = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(300, { status: 'CONFIRMED' })]));
    expect(none.stdout).toMatch(/- prd-0005 {2}没有待处理的修改提议/);
    const done = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(301, { approvalId: 77 }, { gate: { verdict: 'PASS', blockerCount: 0 } })]));
    expect(done.stdout).toMatch(/- prd-0005 {2}修改提议 #301 已提交（审批 #77）/);
    expect(writes(none) + writes(done)).toBe(0);
  });

  it('a bare number is a proposal id; conflicts fail without a write', async () => {
    const r = await prd(['proposal', 'submit', '301'], proposalBackend([proposalVo(301, {}, { conflict: true, conflictMessage: '该提议基于版本 1.0.3，但 PRD 的正式版本已变化' })]));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/✗ 301（prd-0005） {2}该提议基于版本 1\.0\.3/);
  });

  it('submit refused by the backend: the business reason is shown', async () => {
    const r = await prd(['proposal', 'submit', '301'], proposalBackend([proposalVo(301)], httpError(500, { code: 4015, msg: 'Credits 余额不足，无法做放行判定' })));
    expect(r.stdout).toMatch(/✗ 301（prd-0005） {2}.*Credits 余额不足/);
  });
});

// ── supplement-analyze ──────────────────────────────────────────

const reviewView = (o: Record<string, unknown> = {}) => ({
  approvalId: 55, documentId: 500, prdId: 15, title: 'Demo', version: '1.0.4', analysis: 'NONE', gate: null, running: null, canSupplement: true, ...o,
});
const supplemented = (o: Record<string, unknown> = {}, versionChanged = false) => ok({
  gate: { reportId: 950, verdict: 'PASS', blockerCount: 0, triggerKind: 'SUPPLEMENT', approvalId: 55, judgedBy: '佐藤', ...o },
  versionChanged,
});

function supplementBackend(opts: { type?: string; view?: Record<string, unknown>; result?: Envelope; actor?: Record<string, unknown>; approval?: Record<string, unknown> } = {}): Responder {
  return (m, url) => {
    if (m === 'get' && url === '/approvals/55') return ok({ id: 55, targetType: opts.type ?? 'PRD', status: 'pending', title: 'PRD 审批：Demo', requestedBy: 9, ...opts.approval });
    if (m === 'get' && (url === '/forge/prd/approvals/55/document' || url === '/forge/prd/approvals/55/proposal')) {
      const want = (opts.type ?? 'PRD') === 'PRD_PROPOSAL' ? '/proposal' : '/document';
      if (!url.endsWith(want)) return unexpected(m, url);
      return ok(opts.view ?? reviewView());
    }
    if (m === 'get' && url === '/api/v1/me/actor') return ok(opts.actor ?? { actorType: 'USER', userId: 7 });
    if (m === 'post' && url === '/forge/prd/approvals/55/supplement-analysis') return opts.result ?? supplemented();
    return unexpected(m, url);
  };
}

describe('prd supplement-analyze', () => {
  it('--dry-run: eligibility, no judgement yet, who pays (the caller, not the requester); no write', async () => {
    const r = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend());
    expect(writes(r)).toBe(0);
    expect(r.stdout).toContain('审批 #55（PRD 评审，版本 1.0.4）');
    expect(r.stdout).toContain('被审版本还没有 AI 分析结论');
    expect(r.stdout).toContain('你可以补做');
    expect(r.stdout).toContain('会扣：你（用户 #7）或你所在组织的 Credits 额度，不扣发起人');
    expect(r.stdout).toContain('--dry-run，未调用任何写接口');
    expect(r.exitCode).toBeUndefined();
  });

  it('--dry-run with an AI employee key: charged to the user who issued the key', async () => {
    const r = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ actor: { actorType: 'EMPLOYEE', userId: 7, employee: { id: 3, nickname: '小七' } } }));
    expect(r.stdout).toContain('会扣：签发这把 Key 的用户 #7（AI 员工「小七」按现有计费归属记在签发人名下）或其所在组织的 Credits 额度，不扣发起人');
  });

  it('--dry-run --json: the facts as JSON', async () => {
    const r = await prd(['supplement-analyze', '55', '--dry-run', '--json'], supplementBackend());
    expect(JSON.parse(r.stdout)).toMatchObject({ approvalId: 55, targetType: 'PRD', canSupplement: true, analysis: 'NONE', payer: { userId: 7 } });
  });

  it('the requester supplementing their own approval: they pay, so no "not the requester" (review S1)', async () => {
    const own = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ approval: { requestedBy: 7 } }));
    expect(own.stdout).toContain('会扣：你（用户 #7）或你所在组织的 Credits 额度（你就是这张审批的发起人）');
    expect(own.stdout).not.toContain('不扣发起人');

    const employee = { actorType: 'EMPLOYEE', userId: 7, employee: { id: 3, nickname: '小七' } };
    const emp = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ actor: employee, approval: { requestedBy: 7, submitterKind: 'EMPLOYEE', submitterEmployeeId: 3 } }));
    expect(emp.stdout).toContain('（你就是这张审批的发起人）');
    expect(emp.stdout).not.toContain('不扣发起人');

    // the issuer's own key on an approval its AI employee opened: requestedBy is the issuer, the money is the same
    const issuer = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ approval: { requestedBy: 7, submitterKind: 'EMPLOYEE', submitterEmployeeId: 3 } }));
    expect(issuer.stdout).toContain('（这张审批由你签发的 AI 员工发起，费用同样记在你名下）');
    expect(issuer.stdout).not.toContain('不扣发起人');
  });

  it('--json when already judged: the facts only, not the whole review page with the PRD text (review N1)', async () => {
    const view = reviewView({ analysis: 'SUBMIT', gate: { reportId: 940, verdict: 'PASS', blockerCount: 0 }, canSupplement: false, contentMd: '# whole PRD' });
    const r = await prd(['supplement-analyze', '55', '--json'], supplementBackend({ view }));
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ approvalId: 55, targetType: 'PRD', analysis: 'SUBMIT', gate: { reportId: 940 } });
    expect(out.contentMd).toBeUndefined();
  });

  it('names from the server are printed without terminal control sequences (review N2)', async () => {
    const view = reviewView({ running: { kind: 'SUPPLEMENT', startedBy: '佐藤\u001b[2J', startedAt: '2026-12-22T01:00:00' }, canSupplement: false });
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ view }));
    expect(r.stderr).toContain('佐藤 正在做 AI 分析');
    expect(r.stderr).not.toContain('\u001b');
  });

  it('the version already has a judgement: nothing to do, no write, exit 0', async () => {
    const view = reviewView({ analysis: 'SUBMIT', gate: { reportId: 940, verdict: 'BLOCKED', blockerCount: 1 }, canSupplement: false });
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ view }));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toContain('被审版本已有 AI 分析结论（判定 #940，BLOCKED，阻塞 1 个），不需要补做');
    expect(r.exitCode).toBeUndefined();
  });

  /** backend B3 (prd-0020 1.0.29 rp-forge-prd-0189 / 0193): stale by a delivery level change = no valid judgement. */
  it('the judgement went stale by a delivery level change: named, and it can be supplemented', async () => {
    const view = reviewView({ analysis: 'SUBMIT', gate: { reportId: 940, verdict: 'BLOCKED', blockerCount: 1, stale: true, staleReason: 'DELIVERY_LEVEL_CHANGED' } });
    const dry = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ view }));
    expect(writes(dry)).toBe(0);
    expect(dry.stdout).toContain('被审版本的判定 #940 已过期（交付等级在判定之后改过），等于没有有效判定；你可以补做');
    expect(dry.stdout).not.toContain('不需要补做');

    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ view }));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/approvals/55/supplement-analysis', { confirmCharge: true }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ 审批 #55 补做 AI 分析完成：判定 #950，PASS/);
  });

  it('someone is running it: no write, exit 1', async () => {
    const view = reviewView({ running: { kind: 'SUPPLEMENT', startedBy: '佐藤', startedAt: '2026-12-22T01:00:00' }, canSupplement: false });
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ view }));
    expect(writes(r)).toBe(0);
    expect(r.stderr).toContain('佐藤 正在做 AI 分析');
    expect(r.exitCode).toBe(1);
  });

  it('not allowed (not the requester nor an eligible reviewer, or not pending): no write, exit 1', async () => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ view: reviewView({ canSupplement: false }) }));
    expect(writes(r)).toBe(0);
    expect(r.stderr).toContain('你现在不能补做这张审批的 AI 分析');
    expect(r.exitCode).toBe(1);
  });

  it('not a PRD review or proposal approval: exit 1 before reading the PRD', async () => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ type: 'RELEASE' }));
    expect(writes(r)).toBe(0);
    expect(r.stderr).toContain('不是 PRD 评审或修改提议的审批');
    expect(r.exitCode).toBe(1);
  });

  it('without --yes outside a terminal: refused before any write', async () => {
    const r = await prd(['supplement-analyze', '55'], supplementBackend());
    expect(writes(r)).toBe(0);
    expect(r.stderr).toContain('非交互环境请加 --yes 确认');
    expect(r.exitCode).toBe(1);
  });

  it('--yes: POSTs confirmCharge with a long timeout and reports the judgement', async () => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend());
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/approvals/55/supplement-analysis', { confirmCharge: true }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ 审批 #55 补做 AI 分析完成：判定 #950，PASS，阻塞 0 个；费用记在你（用户 #7）或你所在组织的 Credits 额度上/);
    expect(r.exitCode).toBeUndefined();
  });

  it('blockers found: still a success; the reviewer may still approve or send back', async () => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ result: supplemented({ verdict: 'BLOCKED', blockerCount: 2 }) }));
    expect(r.stdout).toMatch(/判定 #950，BLOCKED，阻塞 2 个/);
    expect(r.stdout).toContain('评审人仍可批准（需确认已知晓这些阻塞项）或打回；评审进行中补做的结论不会把 PRD 退回待澄清');
    expect(r.stdout).toContain('但评审被撤回或打回后，不改内容再提交时这条阻塞照样拦（撤回后 PRD 会退回待澄清）；重新分析通过、或改出新版本才能再提交');
    expect(r.exitCode).toBeUndefined();
  });

  it('the version changed meanwhile: says the result stays on the old version', async () => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ result: supplemented({}, true) }));
    expect(r.stdout).toContain('⚠ 分析期间审批已结束或被审版本变了：结果已保存并扣费，挂在被判定的旧版本上，不显示在新版本上');
  });

  it('a proposal approval reads the proposal view', async () => {
    const view = { proposal: { id: 301, targetVersion: '1.0.4' }, analysis: 'NONE', gate: null, supplementGate: null, running: null, canSupplement: true };
    const r = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ type: 'PRD_PROPOSAL', view }));
    expect(r.stdout).toContain('审批 #55（PRD 修改提议 #301，版本 1.0.4）');
    expect(r.stdout).toContain('你可以补做');
  });

  it('a proposal judged at an earlier submission: nothing to do', async () => {
    const view = { proposal: { id: 301 }, analysis: 'PREVIOUS_SUBMISSION', previousGate: { reportId: 930, verdict: 'PASS', blockerCount: 0 }, canSupplement: false };
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ type: 'PRD_PROPOSAL', view }));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toContain('被审版本已有 AI 分析结论（判定 #930，PASS，阻塞 0 个），不需要补做');
  });

  it('a backend without supplement support (no canSupplement): --dry-run says so', async () => {
    const view = reviewView();
    delete (view as Record<string, unknown>).canSupplement;
    const r = await prd(['supplement-analyze', '55', '--dry-run'], supplementBackend({ view }));
    expect(r.stdout).toContain('服务端没有返回补做资格（补做接口可能还没上线），由服务端在提交时判断');
  });

  it('client timeout: polls the review page until the supplement shows up, no second POST', async () => {
    let clock = 0;
    vi.spyOn(timing, 'now').mockImplementation(() => clock);
    vi.spyOn(timing, 'sleep').mockImplementation(async (ms) => void (clock += ms));
    let posted = false;
    let polls = 0;
    const base = supplementBackend();
    const r = await prd(['supplement-analyze', '55', '--yes'], (m, url) => {
      if (m === 'post') {
        posted = true;
        throw Object.assign(new Error('timeout of 330000ms exceeded'), { code: 'ECONNABORTED' });
      }
      if (posted && url === '/forge/prd/approvals/55/document') {
        return ++polls < 2
          ? ok(reviewView({ running: { kind: 'SUPPLEMENT', startedBy: '你' }, canSupplement: false }))
          : ok(reviewView({ analysis: 'SUPPLEMENT', gate: { reportId: 951, verdict: 'PASS', blockerCount: 0, triggerKind: 'SUPPLEMENT' }, canSupplement: false }));
      }
      return base(m, url);
    });
    expect(r.http.post).toHaveBeenCalledTimes(1);
    expect(r.stdout).toMatch(/✓ 审批 #55 补做 AI 分析完成（轮询确认）：判定 #951，PASS/);
  });

  it.each([
    [4031, '额度不足，未能做 AI 分析，没有扣费；评审照常进行，发起人或其他评审人仍可补做'],
    [1006, '被审版本已有 AI 分析结论，或有人正在做 AI 分析'],
    [2000, '无权补做该审批的 AI 分析'],
    [7102, 'AI 调用超时，没有扣费'],
  ])('maps business code %i', async (code, needle) => {
    const r = await prd(['supplement-analyze', '55', '--yes'], supplementBackend({ result: bizError(code, 'server text') }));
    expect(r.stderr).toContain(needle);
    expect(r.exitCode).toBe(1);
  });

  it('rejects a non-numeric approval id before any HTTP call', async () => {
    const r = await prd(['supplement-analyze', 'abc', '--yes'], unexpected);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('approval-id');
  });

  it('help says who pays and that confirmation is required', async () => {
    const r = await prd(['supplement-analyze', '--help'], unexpected);
    expect(r.stdout).toMatch(/扣 Credits/);
    expect(r.stdout).toContain('--yes');
    expect(r.stdout).toContain('--dry-run');
  });
});
