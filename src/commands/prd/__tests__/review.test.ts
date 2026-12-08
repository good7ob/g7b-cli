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
function analyzeBackend(opts: { analyzeFails?: Record<string, Envelope>; afterAnalyze?: string } = {}) {
  const analyzed = new Set<string>();
  const responder: Responder = (m, url) => {
    if (m === 'get' && url === '/forge/prd/prds') return list;
    const ready = /^\/forge\/prd\/prds\/(\d+)\/readiness$/.exec(url);
    if (m === 'get' && ready) {
      const id = ready[1];
      if (id === '12') return ok({ status: 'needs_clarification', evaluate: evaluate({ judged: true, gateFresh: true, blockerCount: 3 }) });
      if (id === '13') return ok({ status: 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: true }) });
      const sid = id === '11' ? '101' : '104';
      return analyzed.has(sid)
        ? ok({ status: opts.afterAnalyze ?? 'ready_for_review', evaluate: evaluate({ judged: true, gateFresh: true }) })
        : ok({ status: 'draft', evaluate: evaluate() });
    }
    const sessions = /^\/forge\/prd\/prds\/(\d+)\/sessions$/.exec(url);
    if (m === 'get' && sessions) {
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
    expect(r.stdout).toMatch(/- prd-0003 {2}已是待评审/);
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

function proposalBackend(proposals: unknown[], submitted: Envelope = ok(proposalVo(301, { approvalId: 77 }, { gate: { verdict: 'PASS', blockerCount: 0 } }))): Responder {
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
  it('--dry-run: picks the one unsubmitted proposal, warns about the charge, sends no write', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--dry-run'], proposalBackend([proposalVo(301), proposalVo(300, { status: 'CONFIRMED' })]));
    expect(writes(r)).toBe(0);
    expect(r.stdout).toMatch(/→ prd-0005 {2}将提交修改提议 #301（1\.0\.3 → 1\.0\.4，\+5\/-2 行）.*扣 Credits.*不能合并/);
  });

  it('submits with the description and points to the approval', async () => {
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2', '--description', '修正错字'], proposalBackend([proposalVo(301)]));
    expect(r.http.post).toHaveBeenCalledWith('/forge/prd/proposals/301/submit', { description: '修正错字' }, { timeout: 330_000 });
    expect(r.stdout).toMatch(/✓ prd-0005 {2}已提交：审批 #77，放行判定 PASS；下一步审批人 approval approve 77/);
  });

  it('gate blockers after submit: failed (charged, but the proposal can not be merged)', async () => {
    const blocked = ok(proposalVo(301, { approvalId: 77 }, { gate: { verdict: 'BLOCKED', blockerCount: 2 }, mergeable: false }));
    const r = await prd(['proposal', 'submit', 'prd-0005', '--product-id', '2'], proposalBackend([proposalVo(301)], blocked));
    expect(r.stdout).toMatch(/✗ prd-0005 {2}已提交（审批 #77），但合并前放行判定有 2 个阻塞项.*重新 prd import-file/);
    expect(r.exitCode).toBe(1);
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
