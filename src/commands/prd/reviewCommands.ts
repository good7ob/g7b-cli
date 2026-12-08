/**
 * `prd analyze`, `prd gate-ignore`, `prd proposal submit`: the steps before `prd request-approval` /
 * `approval approve` that only the web page could do (PRD migration step 7, plan 6.10 / 6.13).
 *
 * Backend (good7ob/backend, same on origin/dev 385c5f6b4 and origin/main b0c4494c8):
 * - POST /forge/prd/sessions/{sessionId}/analyze: synchronous, one transaction; caller must own the session;
 *   draft / needs_clarification -> ready_for_review or needs_clarification; one model call (≤300 s), charged.
 * - POST /forge/prd/prds/{prdId}/gate/ignore {reason, itemCodes?, includeOpenQuestions?}: PRD creator or org
 *   owner/admin, not AI employees / MCP keys; no model call, no charge.
 * - POST /forge/prd/proposals/{id}/submit {description?}: opens a PRD_PROPOSAL approval and judges the merged
 *   content (one model call, charged) in one transaction; blockers keep the approval open but unmergeable.
 */
import { Command } from 'commander';
import apiClient from '../../services/ApiClient';
import { describeError, InputError, requireText, checkMaxLength } from '../../utils/cliHelpers';
import { batchFlags, Checked, Ctx, Done, PrdRow, runBatch, settle, Target } from './reviewBatch';

const STATUS: Record<string, string> = {
  draft: '草稿',
  ai_analyzing: 'AI 分析中',
  needs_clarification: '待澄清',
  ready_for_review: '待评审',
  reviewing: '评审中',
  approved: '已批准',
  archived: '已归档',
};
const label = (s?: string) => (s ? `${STATUS[s] ?? s}（${s}）` : '未知状态');

/** Model call ≤300 s (PrdGateService.DEADLINE_SECONDS) plus margin. */
const DEFAULT_TIMEOUT_SEC = 330;
/** After a client timeout / proxy 504, keep polling this much longer than the request timeout. */
const POLL_EXTRA_MS = 120_000;

interface Evaluate {
  judged?: boolean;
  gateFresh?: boolean;
  staleReason?: string | null;
  blockerCount?: number;
  ignoredCount?: number;
  openQuestionCount?: number;
  waivedQuestionCount?: number;
  currentVersion?: string;
}
interface Readiness {
  status?: string;
  evaluate?: Evaluate;
}

const readiness = (prdId: string): Promise<Readiness> => apiClient.get(`/forge/prd/prds/${prdId}/readiness`);
const prdDetail = (prdId: string | number): Promise<PrdRow> => apiClient.get(`/forge/prd/prds/${prdId}`);

async function rowOf(t: Target, ctx: Ctx): Promise<PrdRow> {
  return t.kind === 'prdNo' ? (await ctx.prdByNo(t.prdNo))! : prdDetail(t.id);
}

const STALE: Record<string, string> = { DOCUMENT_CHANGED: '文档在判定之后又改过', SENT_BACK: '评审打回后还没重新分析' };
const freshlyJudged = (e?: Evaluate) => !!(e?.judged && e.gateFresh);
const counts = (e?: Evaluate) => `阻塞项 ${e?.blockerCount ?? 0} 个，待确认问题 ${e?.openQuestionCount ?? 0} 个`;

/** Statuses past the step: nothing to do, say so. */
function pastStep(status: string | undefined, what: string): string | undefined {
  if (status === 'ready_for_review' || status === 'reviewing' || status === 'approved') return `已是${label(status)}，不需要${what}`;
  if (status === 'archived') return `已归档，不处理`;
  if (status === 'ai_analyzing') return `正在 AI 分析中（另一个请求），稍后重跑`;
  return undefined;
}

// ── prd analyze ─────────────────────────────────────────────────

/** The caller's own session of the PRD (analyze requires the session owner), active ones first. */
async function ownSession(prdId: string): Promise<string | undefined> {
  const sessions: Array<{ id: string; status?: string; mine?: boolean }> = (await apiClient.get(`/forge/prd/prds/${prdId}/sessions`)) ?? [];
  const mine = sessions.filter((s) => s.mine);
  return String((mine.find((s) => s.status !== 'archived') ?? mine[0])?.id ?? '') || undefined;
}

function checkAnalyze(timeoutMs: number) {
  return async (t: Target, ctx: Ctx): Promise<Checked> => {
    let sessionId: string | undefined;
    let row: PrdRow;
    if (t.kind === 'id') {
      const session = await apiClient.get(`/forge/prd/session/${t.id}`);
      if (!session?.prdId) return { kind: 'fail', message: `会话 ${t.id} 不属于任何 PRD，无法分析` };
      sessionId = t.id;
      row = await prdDetail(session.prdId);
    } else {
      row = await rowOf(t, ctx);
    }
    const r = await readiness(row.prdId);
    row = { ...row, status: r.status };
    const past = pastStep(r.status, '做 AI 分析');
    if (past) return { kind: 'skip', row, message: past };
    if (r.status === 'needs_clarification' && freshlyJudged(r.evaluate)) {
      return { kind: 'skip', row, message: `当前版本已分析过（${counts(r.evaluate)}），不重复扣费；下一步 prd gate-ignore` };
    }
    if (r.status !== 'draft' && r.status !== 'needs_clarification') return { kind: 'fail', row, message: `状态 ${label(r.status)} 不能做 AI 分析` };
    sessionId = sessionId ?? (await ownSession(row.prdId));
    if (!sessionId) return { kind: 'fail', row, message: '你不是这份 PRD 任何会话的所有者：AI 分析只能由会话所有者发起（用导入它的人的 Key）' };
    const why = r.status === 'draft' ? '草稿' : `判定已过期：${STALE[r.evaluate?.staleReason ?? ''] ?? '还没有判定'}`;
    return {
      kind: 'go',
      row,
      plan: `将 AI 分析（${why}，会话 ${sessionId}，版本 ${r.evaluate?.currentVersion ?? '—'}）：调用一次模型，扣 Credits`,
      detail: { sessionId, statusBefore: r.status },
      exec: () => runAnalyze(row.prdId, sessionId!, timeoutMs),
    };
  };
}

async function analyzedDone(prdId: string, polled: boolean, reportId?: unknown): Promise<Done | null> {
  const r = await readiness(prdId);
  if (r.status === 'draft' || r.status === 'ai_analyzing' || !freshlyJudged(r.evaluate)) return null;
  const next = r.status === 'ready_for_review' ? '下一步 prd request-approval' : '下一步 prd gate-ignore';
  return {
    ok: true,
    message: `AI 分析完成${polled ? '（轮询确认）' : ''} → ${label(r.status)}，${counts(r.evaluate)}${reportId ? `，判定 #${reportId}` : ''}；${next}`,
    detail: { status: r.status, evaluate: r.evaluate, ...(reportId ? { gateReportId: reportId } : {}) },
  };
}

async function runAnalyze(prdId: string, sessionId: string, timeoutMs: number): Promise<Done> {
  process.stderr.write(`  … 会话 ${sessionId} AI 分析中（同步等待，最长约 ${Math.round(timeoutMs / 1000)} 秒）\n`);
  return settle(
    async () => {
      const res = await apiClient.post(`/forge/prd/sessions/${sessionId}/analyze`, undefined, { timeout: timeoutMs });
      return (await analyzedDone(prdId, false, res?.completeness?.gate?.reportId))
        ?? { ok: false, message: '分析接口已返回，但状态没有变化（请用 prd list 核对）' };
    },
    () => analyzedDone(prdId, true),
    timeoutMs + POLL_EXTRA_MS,
    `会话 ${sessionId}`
  );
}

// ── prd gate-ignore ─────────────────────────────────────────────

interface Issue { severity?: string; itemCode?: string; itemName?: string; ignored?: boolean }
interface Question { question?: string; waived?: boolean }

/** Open blockers of the newest judgement (item code + name). */
async function openBlockers(prdId: string): Promise<string[]> {
  const runs: Array<{ issues?: Issue[] }> = (await apiClient.get(`/forge/prd/prds/${prdId}/gate-runs`)) ?? [];
  return (runs[0]?.issues ?? []).filter((i) => i.severity === 'BLOCKER' && !i.ignored).map((i) => `${i.itemCode} ${i.itemName ?? ''}`.trim());
}

/** Unwaived open questions of the caller's own live sessions; other members' sessions can not be read. */
async function visibleQuestions(prdId: string): Promise<string[]> {
  const sessions: Array<{ id: string; status?: string; mine?: boolean }> = (await apiClient.get(`/forge/prd/prds/${prdId}/sessions`)) ?? [];
  const out: string[] = [];
  for (const s of sessions.filter((x) => x.mine && x.status !== 'archived')) {
    const raw = (await apiClient.get(`/forge/prd/session/${s.id}`))?.openQuestions;
    let list: Question[] = [];
    try {
      list = typeof raw === 'string' ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
    } catch {
      list = [];
    }
    list.filter((q) => !q.waived && q.question).forEach((q) => out.push(q.question!));
  }
  return out;
}

function checkGateIgnore(reason: string, withQuestions: boolean) {
  return async (t: Target, ctx: Ctx): Promise<Checked> => {
    const r0 = await rowOf(t, ctx);
    const r = await readiness(r0.prdId);
    const row = { ...r0, status: r.status };
    const e = r.evaluate;
    if (r.status === 'draft') return { kind: 'skip', row, message: '还没做 AI 分析，没有阻塞项可忽略；先 prd analyze' };
    const past = pastStep(r.status, '忽略阻塞项');
    if (past) return { kind: 'skip', row, message: past };
    if (r.status !== 'needs_clarification') return { kind: 'fail', row, message: `状态 ${label(r.status)} 不能忽略阻塞项` };
    if (!freshlyJudged(e)) {
      return { kind: 'skip', row, message: `最新判定不是当前版本（${STALE[e?.staleReason ?? ''] ?? '没有判定'}），忽略后也进不了待评审；先 prd analyze` };
    }
    const blockers = await openBlockers(row.prdId);
    const questions = (e?.openQuestionCount ?? 0) > 0 ? await visibleQuestions(row.prdId) : [];
    const hidden = Math.max(0, (e?.openQuestionCount ?? 0) - questions.length);
    const notes = [
      ...blockers.map((b) => `阻塞项 ${b}`),
      ...questions.map((q) => `待确认问题 ${q}`),
      ...(hidden ? [`另有 ${hidden} 个待确认问题在别人的会话里，CLI 读不到内容`] : []),
    ];
    if ((e?.openQuestionCount ?? 0) > 0 && !withQuestions) {
      return { kind: 'skip', row, notes, message: `还有 ${e!.openQuestionCount} 个待确认问题，只忽略阻塞项进不了待评审；加 --include-open-questions 一起放行` };
    }
    const what = `阻塞项 ${e?.blockerCount ?? 0} 个` + (withQuestions ? `、待确认问题 ${e?.openQuestionCount ?? 0} 个` : '');
    return {
      kind: 'go',
      row,
      notes,
      plan: `将忽略${what}（理由「${reason}」），之后应进入待评审；不调用模型，不扣 Credits`,
      detail: { blockers, openQuestions: questions, hiddenOpenQuestions: hidden },
      exec: async () => {
        const res = await apiClient.post(`/forge/prd/prds/${row.prdId}/gate/ignore`, { reason, ...(withQuestions ? { includeOpenQuestions: true } : {}) });
        const detail = { status: res?.status, remainingBlockers: res?.remainingBlockers, remainingOpenQuestions: res?.remainingOpenQuestions, openQuestionsWaived: res?.openQuestionsWaived };
        return res?.status === 'ready_for_review'
          ? { ok: true, detail, message: `已忽略${what} → ${label(res.status)}；下一步 prd request-approval` }
          : { ok: false, detail, message: `忽略已记录，但仍是 ${label(res?.status)}：剩余阻塞项 ${res?.remainingBlockers ?? '?'} 个，待确认问题 ${res?.remainingOpenQuestions ?? '?'} 个` };
      },
    };
  };
}

// ── prd proposal submit ─────────────────────────────────────────

interface ProposalVo {
  proposal?: { id?: string | number; status?: string; requiresApproval?: boolean; approvalId?: string | number | null; baseVersion?: string; targetVersion?: string; stats?: { linesAdded?: number; linesDeleted?: number } };
  prdId?: string | number;
  conflict?: boolean;
  conflictMessage?: string;
  gate?: { verdict?: string; blockerCount?: number } | null;
  mergeable?: boolean;
}

const BLOCKED_HINT = '这条提议不能批准合并；改正文（文档版本 +1）后重新 prd import-file 会生成新提议并自动撤销这条';

function submittedDone(vo: ProposalVo, polled: boolean): Done {
  const p = vo.proposal ?? {};
  const blockers = vo.gate?.blockerCount ?? 0;
  const detail = { proposalId: p.id, approvalId: p.approvalId, gate: vo.gate, mergeable: vo.mergeable };
  return blockers > 0
    ? { ok: false, detail, message: `已提交（审批 #${p.approvalId}），但合并前放行判定有 ${blockers} 个阻塞项：${BLOCKED_HINT}` }
    : { ok: true, detail, message: `已提交${polled ? '（轮询确认）' : ''}：审批 #${p.approvalId}，放行判定 ${vo.gate?.verdict ?? '—'}；下一步审批人 approval approve ${p.approvalId}` };
}

function judgeProposal(vo: ProposalVo, row: PrdRow, note: string | undefined, timeoutMs: number): Checked {
  const p = vo.proposal ?? {};
  const detail = { proposalId: p.id, baseVersion: p.baseVersion, targetVersion: p.targetVersion };
  if (!p.requiresApproval) return { kind: 'fail', row, detail, message: `#${p.id} 不是已批准 PRD 的修改提议（不走审批，不能提交）` };
  if (p.status !== 'PENDING') return { kind: 'skip', row, detail, message: `修改提议 #${p.id} 已是 ${p.status}，不能再提交` };
  if (p.approvalId) {
    const blockers = vo.gate?.blockerCount ?? 0;
    return blockers > 0
      ? { kind: 'fail', row, detail, message: `修改提议 #${p.id} 已提交（审批 #${p.approvalId}），但放行判定有 ${blockers} 个阻塞项：${BLOCKED_HINT}` }
      : { kind: 'skip', row, detail, message: `修改提议 #${p.id} 已提交（审批 #${p.approvalId}），等审批人批准` };
  }
  if (row.status !== 'approved') return { kind: 'fail', row, detail, message: `PRD 是 ${label(row.status)}，不是已批准，不能提交修改提议` };
  if (vo.conflict) return { kind: 'fail', row, detail, message: vo.conflictMessage ?? '提议与正式版本冲突，不能合并' };
  const id = String(p.id);
  const lines = p.stats ? `，+${p.stats.linesAdded ?? 0}/-${p.stats.linesDeleted ?? 0} 行` : '';
  return {
    kind: 'go',
    row,
    detail,
    plan: `将提交修改提议 #${id}（${p.baseVersion} → ${p.targetVersion}${lines}）：提交时跑一次 AI 放行判定，扣 Credits；有阻塞项的提议不能合并`,
    exec: () => {
      process.stderr.write(`  … 修改提议 #${id} 提交中（含 AI 放行判定，最长约 ${Math.round(timeoutMs / 1000)} 秒）\n`);
      return settle(
        async () => submittedDone(await apiClient.post(`/forge/prd/proposals/${id}/submit`, note ? { description: note } : {}, { timeout: timeoutMs }), false),
        async () => {
          const now: ProposalVo = await apiClient.get(`/forge/prd/proposals/${id}`);
          return now?.proposal?.approvalId ? submittedDone(now, true) : null;
        },
        timeoutMs + POLL_EXTRA_MS,
        `修改提议 #${id}`
      );
    },
  };
}

function checkProposal(note: string | undefined, timeoutMs: number) {
  return async (t: Target, ctx: Ctx): Promise<Checked> => {
    if (t.kind === 'id') {
      const vo: ProposalVo = await apiClient.get(`/forge/prd/proposals/${t.id}`);
      return judgeProposal(vo, await prdDetail(String(vo.prdId)), note, timeoutMs);
    }
    const row = await rowOf(t, ctx);
    const all: ProposalVo[] = (await apiClient.get(`/forge/prd/prds/${row.prdId}/proposals`)) ?? [];
    const pending = all.filter((v) => v.proposal?.status === 'PENDING' && v.proposal.requiresApproval);
    const open = pending.filter((v) => !v.proposal?.approvalId);
    if (!pending.length) return { kind: 'skip', row, message: '没有待处理的修改提议' };
    if (open.length > 1) {
      return { kind: 'fail', row, message: `有 ${open.length} 条待提交的修改提议（${open.map((v) => `#${v.proposal?.id}`).join('、')}），请用提议 id 指定要提交哪条` };
    }
    return judgeProposal(open[0] ?? pending[0], row, note, timeoutMs);
  };
}

// ── registration ────────────────────────────────────────────────

function timeoutMs(raw: string | undefined): number {
  const sec = raw === undefined ? DEFAULT_TIMEOUT_SEC : Number(raw);
  if (!Number.isInteger(sec) || sec < 30 || sec > 1800) throw new InputError(`--timeout 必须是 30~1800 的整数秒，收到: ${raw}`);
  return sec * 1000;
}

function inputGuard(fn: () => void): boolean {
  try {
    fn();
    return true;
  } catch (error) {
    console.error(error instanceof InputError ? `✗ 参数错误: ${error.message}` : `✗ ${describeError(error)}`);
    process.exit(1);
  }
}

const TARGETS_HELP = '目标：PRD 编号 prd-0005、范围 prd-0001..prd-0149，或数字 id';

export function registerReviewCommands(prd: Command) {
  batchFlags(
    prd
      .command('analyze')
      .description('AI 分析（放行判定）：草稿 / 待澄清 → 待评审或待澄清。【扣 Credits】每份调用一次模型（同步，最长约 300 秒），费用记在发起人（或其组织额度）上；失败不扣费。只有会话所有者能发起。已分析过当前版本、或已在待评审及之后的跳过，不重复扣费。逐份串行')
      .argument('[targets...]', `${TARGETS_HELP}（数字 = 会话 id）`)
      .option('--timeout <sec>', `单份等待上限（秒），超时后轮询结果`, String(DEFAULT_TIMEOUT_SEC))
  ).action(async (targets: string[], o) => {
    let ms = 0;
    inputGuard(() => (ms = timeoutMs(o.timeout)));
    await runBatch('prd analyze', targets, o, checkAnalyze(ms));
  });

  batchFlags(
    prd
      .command('gate-ignore')
      .description('忽略放行阻塞项（必须写理由），可一起放行待确认问题；待澄清且判定是当前版本时，忽略后自动进入待评审。【不扣 Credits】不调用模型。只有 PRD 创建者或组织所有者 / 管理员能做，AI 员工 Key 不行。--dry-run 列出每份将被忽略的阻塞项和待确认问题')
      .argument('[targets...]', `${TARGETS_HELP}（数字 = PRD id）`)
      .requiredOption('--reason <text>', '忽略理由（1~200 字，必填）')
      .option('--include-open-questions', '同时放行待确认问题（有待确认问题时不加这个，该份会跳过）')
  ).action(async (targets: string[], o) => {
    let reason = '';
    inputGuard(() => (reason = checkMaxLength(requireText(o.reason, 200, '--reason').trim(), 200, '--reason')));
    await runBatch('prd gate-ignore', targets, o, checkGateIgnore(reason, !!o.includeOpenQuestions));
  });

  const proposal = prd.command('proposal').description('已批准 PRD 的修改提议。submit：提交提议，【扣 Credits】提交时跑一次 AI 放行判定');
  batchFlags(
    proposal
      .command('submit')
      .description('提交修改提议，开出 PRD_PROPOSAL 审批。【扣 Credits】提交时对合并后的正文跑一次 AI 放行判定；判定有阻塞项时审批照样开出，但不能批准合并（已批准 PRD 不能再忽略阻塞项，只能改正文重新导入）；判定跑不起来（余额不足等）则整笔回滚、不扣费。按编号时：取该 PRD 唯一一条未提交的待处理提议；有多条时该份失败并列出 id，需用提议 id 指定')
      .argument('[targets...]', `${TARGETS_HELP}（数字 = 修改提议 id）`)
      .option('--description <text>', '给审批人的说明（≤2000 字）')
      .option('--timeout <sec>', `单份等待上限（秒），超时后轮询结果`, String(DEFAULT_TIMEOUT_SEC))
  ).action(async (targets: string[], o) => {
    let ms = 0;
    let note: string | undefined;
    inputGuard(() => {
      ms = timeoutMs(o.timeout);
      note = o.description === undefined ? undefined : checkMaxLength(o.description, 2000, '--description');
    });
    await runBatch('prd proposal submit', targets, o, checkProposal(note, ms));
  });
}
