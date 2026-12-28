/**
 * `prd analyze`, `prd gate-ignore`, `prd proposal submit`, `prd supplement-analyze` and the `--analyze-first` path of
 * `prd request-approval` (PRD migration step 7; AI analysis optional, prd-0020 1.0.24 rp-forge-prd-0187 ~ 0196).
 * The AI analysis is not a step before submitting any more: submitting never analyses unless asked.
 *
 * Backend (good7ob/backend B1 #1766 on dev; B2 #1782 for the supplement):
 * - POST /forge/prd/sessions/{sessionId}/analyze: caller must own the session; draft / needs_clarification ->
 *   ready_for_review or needs_clarification; ready_for_review (no ai_analyzing) stays or goes back to
 *   needs_clarification on blockers; one model call (≤300 s), charged.
 * - POST /forge/prd/prds/{prdId}/gate/ignore {reason, itemCodes?, includeOpenQuestions?}: PRD creator or org
 *   owner/admin, not AI employees / MCP keys; no model call, no charge.
 * - POST /forge/prd/{documentId}/request-approval {description?, analyzeFirst?}: without analyzeFirst no model call;
 *   with it, PrdReviewSubmitVo {submitted, approval, gate, status, message, alreadyJudged} (analysed and charged,
 *   submitted only without blockers); quota 4015 / 4031 / 4032 before any charge.
 * - POST /forge/prd/proposals/{id}/submit {description?, analyzeFirst?}: opens a PRD_PROPOSAL approval; only with
 *   analyzeFirst judges the merged content (one model call, charged); its blockers keep the approval open but unmergeable.
 * - backend #1794 (prd-0020 1.0.35 rp-forge-prd-0190): analyze, analyzeFirst and the proposal's analyzeFirst reuse the
 *   version's valid judgement, no model call, no charge, `alreadyJudged: true`; an older backend has no such field.
 * - POST /forge/prd/approvals/{approvalId}/supplement-analysis {confirmCharge: true} -> {gate, versionChanged}: the
 *   clicker pays; GET /forge/prd/approvals/{id}/document|proposal carry analysis, running and canSupplement.
 */
import { Command } from 'commander';
import apiClient from '../../services/ApiClient';
import { describeError, emit, ErrorCodeMap, guarded, InputError, parseId, requireText, checkMaxLength, stripControl } from '../../utils/cliHelpers';
import { confirmOrThrow } from '../habit/input';
import { Actor } from '../whoami';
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
  currentDocumentId?: string | null;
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

const STALE: Record<string, string> = {
  DOCUMENT_CHANGED: '文档在判定之后又改过',
  // backend B3 #1786 (prd-0020 1.0.29 rp-forge-prd-0092 / 0189): readiness and the review pages' gate say so
  DELIVERY_LEVEL_CHANGED: '交付等级在判定之后改过',
  SENT_BACK: '评审打回后还没重新分析',
};
/**
 * A valid judgement (prd-0020 1.0.29 rp-forge-prd-0190 「有效判定」): of the current version and not stale. The backend
 * says so in `gateFresh` / `staleReason` (new version, delivery level changed, sent back).
 */
const freshlyJudged = (e?: Evaluate) => !!(e?.judged && e.gateFresh);
/** Why there is no valid judgement; a reason this CLI does not know yet is shown as is. */
const staleText = (e?: { staleReason?: string | null }) => (e?.staleReason ? STALE[e.staleReason] ?? `判定已过期（${e.staleReason}）` : '还没有判定');
const counts = (e?: Evaluate) => `阻塞项 ${e?.blockerCount ?? 0} 个，待确认问题 ${e?.openQuestionCount ?? 0} 个`;

// fix: #1792 https://github.com/good7ob/backend/issues/1792 (backend #1794, prd-0020 1.0.35 rp-forge-prd-0190): a reused
// judgement ran no model and charged nothing, so never say 「已扣 Credits」 for it; no flag (older backend): as before
const REUSED = '已有本版本的 AI 分析，没有重复扣费';
/** `did（facts，已扣 Credits）`, or for a reused judgement `REUSED（facts）`. */
const analysedText = (reused: boolean | undefined, did: string, facts: string) => (reused ? `${REUSED}（${facts}）` : `${did}（${facts}，已扣 Credits）`);

/** Statuses past the step: nothing to do, say so. */
function pastStep(status: string | undefined, what: string): string | undefined {
  if (status === 'ready_for_review' || status === 'reviewing' || status === 'approved') return `已是${label(status)}，不需要${what}`;
  if (status === 'archived') return `已归档，不处理`;
  if (status === 'ai_analyzing') return `正在 AI 分析中（另一个请求），稍后重跑`;
  return undefined;
}

// ── prd analyze ─────────────────────────────────────────────────

/** Why `prd analyze` has nothing to do (never charge twice for one version), or undefined. */
function analyzeSkip(r: Readiness): string | undefined {
  if (r.status === 'ready_for_review') {
    return freshlyJudged(r.evaluate) ? `待评审，当前版本已有有效的 AI 分析结论（${counts(r.evaluate)}），不重复扣费；下一步 prd request-approval` : undefined;
  }
  if (r.status === 'reviewing') return `已是${label(r.status)}，不能再单独分析；要对被审版本补做 AI 分析用 prd supplement-analyze <审批 id>`;
  if (r.status === 'needs_clarification' && freshlyJudged(r.evaluate)) {
    return `当前版本已分析过（${counts(r.evaluate)}），不重复扣费；下一步 prd gate-ignore`;
  }
  return pastStep(r.status, '做 AI 分析');
}

const WHY: Record<string, (e?: Evaluate) => string> = {
  draft: () => '草稿',
  needs_clarification: (e) => `判定已过期：${staleText(e)}`,
  ready_for_review: (e) => `待评审，当前版本没有有效判定：${staleText(e)}`,
};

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
    const skip = analyzeSkip(r);
    if (skip) return { kind: 'skip', row, message: skip };
    if (!['draft', 'needs_clarification', 'ready_for_review'].includes(r.status ?? '')) return { kind: 'fail', row, message: `状态 ${label(r.status)} 不能做 AI 分析` };
    sessionId = sessionId ?? (await ownSession(row.prdId));
    if (!sessionId) return { kind: 'fail', row, message: '你不是这份 PRD 任何会话的所有者：AI 分析只能由会话所有者发起（用导入它的人的 Key）' };
    const why = WHY[r.status ?? ''](r.evaluate);
    const stays = r.status === 'ready_for_review' ? '；不进 AI 分析中，无阻塞留在待评审，有阻塞退回待澄清' : '';
    return {
      kind: 'go',
      row,
      plan: `将 AI 分析（${why}，会话 ${sessionId}，版本 ${r.evaluate?.currentVersion ?? '—'}）：调用一次模型，扣 Credits${stays}`,
      detail: { sessionId, statusBefore: r.status },
      exec: () => runAnalyze(row.prdId, sessionId!, timeoutMs),
    };
  };
}

/** `reused`: the backend answered with the version's judgement made meanwhile (another analysis won the race). */
async function analyzedDone(prdId: string, polled: boolean, reportId?: unknown, reused?: boolean): Promise<Done | null> {
  const r = await readiness(prdId);
  if (r.status === 'draft' || r.status === 'ai_analyzing' || !freshlyJudged(r.evaluate)) return null;
  const next = r.status === 'ready_for_review' ? '下一步 prd request-approval' : '下一步 prd gate-ignore';
  return {
    ok: true,
    message: `${reused ? REUSED : 'AI 分析完成'}${polled ? '（轮询确认）' : ''} → ${label(r.status)}，${counts(r.evaluate)}${reportId ? `，判定 #${reportId}` : ''}；${next}`,
    detail: { status: r.status, evaluate: r.evaluate, ...(reportId ? { gateReportId: reportId } : {}), ...(reused ? { alreadyJudged: true } : {}) },
  };
}

async function runAnalyze(prdId: string, sessionId: string, timeoutMs: number): Promise<Done> {
  process.stderr.write(`  … 会话 ${sessionId} AI 分析中（同步等待，最长约 ${Math.round(timeoutMs / 1000)} 秒）\n`);
  return settle(
    async () => {
      const res = await apiClient.post(`/forge/prd/sessions/${sessionId}/analyze`, undefined, { timeout: timeoutMs });
      return (await analyzedDone(prdId, false, res?.completeness?.gate?.reportId, res?.completeness?.alreadyJudged))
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
      return { kind: 'skip', row, message: `最新判定不是当前版本（${e?.staleReason ? staleText(e) : '没有判定'}），忽略后也进不了待评审；先 prd analyze` };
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
  /** The judgement made at this submission; null when it was submitted without analysis. */
  gate?: Gate | null;
  /** NONE / SUBMIT / SUPPLEMENT / PREVIOUS_SUBMISSION (B2 #1782). */
  analysis?: string;
  /** The version's judgement from an earlier submission of the proposal, or from a supplement: shown, never blocks. */
  previousGate?: Gate | null;
  supplementGate?: Gate | null;
  mergeable?: boolean;
  /** Only on a submit answer with analyzeFirst: the version's valid judgement was reused as the gate (backend #1794 S2). */
  alreadyJudged?: boolean;
}

interface SubmitOpts {
  note?: string;
  analyzeFirst: boolean;
  timeoutMs: number;
}

const blockedHint = (why = '提交时做了 AI 分析且结论为阻塞') => `这条提议不能批准合并（${why}；已批准 PRD 不能再忽略阻塞项）；改正文（文档版本 +1）后重新 prd import-file 会生成新提议并自动撤销这条，重新提交时可以不做 AI 分析`;

/** What the submit answered: rendered from the gate it carries, so a backend that still always analyses is reported as charged. */
function submittedDone(vo: ProposalVo, polled: boolean): Done {
  const p = vo.proposal ?? {};
  const g = vo.gate;
  // fix: #158 https://github.com/good7ob/g7b-cli/pull/158 (review §4): a GET never carries alreadyJudged (always false)
  const detail = { proposalId: p.id, approvalId: p.approvalId, gate: g, analysis: vo.analysis, previousGate: vo.previousGate, mergeable: vo.mergeable, ...(polled ? {} : { alreadyJudged: vo.alreadyJudged }) };
  const head = `已提交${polled ? '（轮询确认）' : ''}`;
  const next = `下一步审批人 approval approve ${p.approvalId}`;
  const earlier = vo.previousGate ?? vo.supplementGate;
  if (!g && earlier) {
    // resubmitted without analysis on a version that already has a judgement (B2 #1782, rp-forge-prd-0121)
    const which = vo.analysis === 'PREVIOUS_SUBMISSION' ? '上次提交时做的判定' : '之前评审中补做的判定';
    return { ok: true, detail, message: `${head}：审批 #${p.approvalId}，本次没做 AI 分析，没扣 Credits；审查页显示${which}（${gateText(earlier)}），只作提醒，不拦合并；${next}` };
  }
  if (!g) {
    return { ok: true, detail, message: `${head}：审批 #${p.approvalId}，未做 AI 分析，没扣 Credits（审查页标「未做 AI 分析」，可以合并）；需要时审查人或你可以补做 prd supplement-analyze ${p.approvalId}；${next}` };
  }
  if (polled) {
    // whether this submission reused the judgement (no charge) is unknown: say nothing about the charge
    return (g.blockerCount ?? 0) > 0
      ? { ok: false, detail, message: `已提交（审批 #${p.approvalId}，轮询确认），放行判定有 ${g.blockerCount} 个阻塞项（判定 #${g.reportId}）：${blockedHint('本版本的 AI 分析结论为阻塞')}` }
      : { ok: true, detail, message: `${head}：审批 #${p.approvalId}，放行判定 ${g.verdict ?? '—'}（判定 #${g.reportId}）；${next}` };
  }
  const reused = vo.alreadyJudged;
  const passed = reused ? `${REUSED}（放行判定 ${g.verdict ?? '—'}，判定 #${g.reportId}）` : `提交时做了 AI 放行判定 ${g.verdict ?? '—'}（判定 #${g.reportId}，已扣 Credits）`;
  return (g.blockerCount ?? 0) > 0
    ? { ok: false, detail, message: `已提交（审批 #${p.approvalId}），${analysedText(reused, '提交时做了 AI 放行判定', `判定 #${g.reportId}`)}，有 ${g.blockerCount} 个阻塞项：${blockedHint(reused ? '本版本已有的 AI 分析结论为阻塞' : undefined)}` }
    : { ok: true, detail, message: `${head}：审批 #${p.approvalId}，${passed}；${next}` };
}

function judgeProposal(vo: ProposalVo, row: PrdRow, opts: SubmitOpts): Checked {
  const p = vo.proposal ?? {};
  const detail = { proposalId: p.id, baseVersion: p.baseVersion, targetVersion: p.targetVersion };
  if (!p.requiresApproval) return { kind: 'fail', row, detail, message: `#${p.id} 不是已批准 PRD 的修改提议（不走审批，不能提交）` };
  if (p.status !== 'PENDING') return { kind: 'skip', row, detail, message: `修改提议 #${p.id} 已是 ${p.status}，不能再提交` };
  if (p.approvalId) {
    const blockers = vo.gate?.blockerCount ?? 0;
    return blockers > 0
      ? { kind: 'fail', row, detail, message: `修改提议 #${p.id} 已提交（审批 #${p.approvalId}），但放行判定有 ${blockers} 个阻塞项：${blockedHint()}` }
      : { kind: 'skip', row, detail, message: `修改提议 #${p.id} 已提交（审批 #${p.approvalId}），等审批人批准` };
  }
  if (row.status !== 'approved') return { kind: 'fail', row, detail, message: `PRD 是 ${label(row.status)}，不是已批准，不能提交修改提议` };
  if (vo.conflict) return { kind: 'fail', row, detail, message: vo.conflictMessage ?? '提议与正式版本冲突，不能合并' };
  const id = String(p.id);
  const lines = p.stats ? `，+${p.stats.linesAdded ?? 0}/-${p.stats.linesDeleted ?? 0} 行` : '';
  const { note, analyzeFirst, timeoutMs } = opts;
  const body = { ...(note ? { description: note } : {}), ...(analyzeFirst ? { analyzeFirst: true } : {}) };
  return {
    kind: 'go',
    row,
    detail,
    plan: `将提交修改提议 #${id}（${p.baseVersion} → ${p.targetVersion}${lines}）：` + (analyzeFirst
      ? '提交时先对合并后的正文跑一次 AI 放行判定，扣 Credits；有阻塞项的提议不能合并'
      : '不做 AI 分析，不扣 Credits（审查页标「未做 AI 分析」，可以合并；要先判定加 --analyze-first）'),
    exec: () => {
      if (analyzeFirst) process.stderr.write(`  … 修改提议 #${id} 提交中（含 AI 放行判定，最长约 ${Math.round(timeoutMs / 1000)} 秒）\n`);
      return settle(
        async () => submittedDone(await apiClient.post(`/forge/prd/proposals/${id}/submit`, body, { timeout: timeoutMs }), false),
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

function checkProposal(opts: SubmitOpts) {
  return async (t: Target, ctx: Ctx): Promise<Checked> => {
    if (t.kind === 'id') {
      const vo: ProposalVo = await apiClient.get(`/forge/prd/proposals/${t.id}`);
      return judgeProposal(vo, await prdDetail(String(vo.prdId)), opts);
    }
    const row = await rowOf(t, ctx);
    const all: ProposalVo[] = (await apiClient.get(`/forge/prd/prds/${row.prdId}/proposals`)) ?? [];
    const pending = all.filter((v) => v.proposal?.status === 'PENDING' && v.proposal.requiresApproval);
    const open = pending.filter((v) => !v.proposal?.approvalId);
    if (!pending.length) return { kind: 'skip', row, message: '没有待处理的修改提议' };
    if (open.length > 1) {
      return { kind: 'fail', row, message: `有 ${open.length} 条待提交的修改提议（${open.map((v) => `#${v.proposal?.id}`).join('、')}），请用提议 id 指定要提交哪条` };
    }
    return judgeProposal(open[0] ?? pending[0], row, opts);
  };
}

// ── prd request-approval --analyze-first ────────────────────────

/** Quota / Credits refusals of an analysis that never ran (nothing charged, status unchanged). */
export const ANALYZE_FIRST_QUOTA_CODES: ErrorCodeMap = Object.fromEntries(
  [4015, 4031, 4032].map((c) => [c, '额度不足，未能做 AI 分析（没有扣费，PRD 状态没变）；去掉 --analyze-first 可以不做分析直接提交评审'])
);

type ReviewSubmitVo = {
  submitted?: boolean;
  approval?: { id?: unknown } | null;
  gate?: Gate | null;
  status?: string;
  message?: string | null;
  /** The version's valid judgement was reused: no model call, nothing charged (backend #1794); absent on older ones. */
  alreadyJudged?: boolean;
  /** A backend without analyzeFirst answers the plain approval. */
  id?: unknown;
};

const approvalRef = (id: unknown) => `审批 #${id}（good7ob approval get ${id}）`;

function reviewSubmitDone(docId: number, vo: ReviewSubmitVo): Done {
  if (vo.submitted === undefined) {
    return { ok: true, detail: vo, message: `文档 #${docId} 已提交审批，但服务端没有先做 AI 分析（服务端还不认 --analyze-first），${approvalRef(vo.id)}` };
  }
  const g = vo.gate ?? {};
  const reused = vo.alreadyJudged;
  if (vo.submitted) {
    return { ok: true, detail: vo, message: `文档 #${docId} ${analysedText(reused, '先做了 AI 分析', `判定 #${g.reportId}，${g.verdict}，阻塞 ${g.blockerCount ?? 0} 个`)}并已提交审批，${approvalRef(vo.approval?.id)}` };
  }
  // the backend ends its reason with the same note when reused (PrdReviewSubmitService.REUSED_NOTE): say it once
  const reason = reused ? vo.message?.replace(`（${REUSED}）`, '') : vo.message;
  const why = reason ? `：${reason}` : '';
  return (g.blockerCount ?? 0) > 0
    ? { ok: false, detail: vo, message: `文档 #${docId} ${analysedText(reused, '已做 AI 分析', `判定 #${g.reportId}，阻塞 ${g.blockerCount} 个`)}，有阻塞，未提交审批；PRD 现在是${label(vo.status)}${why}。改正文后重新分析，或 prd gate-ignore 忽略阻塞项后再提交` }
    : { ok: false, detail: vo, message: `文档 #${docId} ${analysedText(reused, '已做 AI 分析', `判定 #${g.reportId}，${g.verdict}`)}，但没有提交审批${why}` };
}

/**
 * `prd request-approval --analyze-first`: analyse, then submit only without blockers. Waits like `prd analyze`; on a
 * client timeout polls the document's approval state. Prints the outcome; returns false when not submitted.
 */
export async function requestApprovalAnalyzedFirst(docId: number, body: Record<string, unknown>, json?: boolean): Promise<boolean> {
  const ms = DEFAULT_TIMEOUT_SEC * 1000;
  process.stderr.write(`  … 文档 #${docId} 先做 AI 分析再提交（同步等待，最长约 ${DEFAULT_TIMEOUT_SEC} 秒）\n`);
  const done = await settle(
    async () => reviewSubmitDone(docId, (await apiClient.post(`/forge/prd/${docId}/request-approval`, body, { timeout: ms })) ?? {}),
    async () => {
      const s = await apiClient.get(`/forge/prd/${docId}/approval`);
      // an approval opens only after an analysis without blockers; the state does not say whether it was reused
      // (backend #1794), so nothing about the charge (#158 review §4)
      return s?.approvalId && (s.status === 'pending' || s.status === 'approved')
        ? { ok: true, detail: s, message: `文档 #${docId} 已提交审批（轮询确认，AI 分析没有阻塞），${approvalRef(s.approvalId)}` }
        : null;
    },
    ms + POLL_EXTRA_MS,
    `文档 #${docId}`,
    'AI 分析可能已经做完并扣费（有阻塞时服务端不会提交）'
  );
  const out = done.detail ? done : { ...done, message: `${done.message}；${await afterUnknownSubmit(docId)}` };
  emit(json, out.detail ?? out, () => `${out.ok ? '✓' : '✗'} ${out.message}`);
  return out.ok;
}

/**
 * After an unknown `--analyze-first` outcome: read the version's valid judgement and say what to do next. A rerun with
 * `--analyze-first` reuses a valid judgement, no model call and no charge (backend #1794, prd-0020 1.0.35 rp-0190), and
 * analyses (and charges) only when there is none. By the time this runs the server's model deadline has passed, so no
 * valid judgement means none was stored or charged.
 */
async function afterUnknownSubmit(docId: number): Promise<string> {
  const check = `先用 good7ob prd approval-status ${docId} 看是否已提交，再看当前版本有没有有效的 AI 分析结论`
    + `（good7ob prd analyze <会话 id> --dry-run，会话 id 见 good7ob prd get ${docId}）；`
    + '没提交的，再加 --analyze-first 提交时，这次分析若已做成会复用那条结论、不再扣费，没做成则分析一次、扣一次';
  try {
    const doc = await apiClient.get(`/forge/prd/${docId}`);
    if (!doc?.prdId) return check;
    const r = await readiness(String(doc.prdId));
    const e = r.evaluate;
    if (e?.currentDocumentId !== String(docId)) return check;
    if (r.status === 'ai_analyzing') {
      return `PRD 还在 AI 分析中（这次分析还没结束），稍后用 good7ob prd approval-status ${docId} 再看是否已提交，现在不要再加 --analyze-first 重跑`;
    }
    if (!freshlyJudged(e)) {
      // a blocked judgement from before a send-back still stops a direct submit (prd-0020 1.0.28 rp-forge-prd-0098)
      return e?.staleReason === 'SENT_BACK' && (e.blockerCount ?? 0) > 0
        ? `当前版本没有新的有效 AI 分析结论：这次分析应当没有做成，没有扣费。打回前那条阻塞判定（阻塞 ${e.blockerCount} 个）仍会拦直接提交：只能重新分析（再加 --analyze-first 提交，或 prd analyze）通过后提交，或改出新版本`
        : `当前版本没有有效的 AI 分析结论${e?.staleReason ? `（${staleText(e)}）` : ''}：这次分析应当没有做成，没有扣费。可以再加 --analyze-first 提交（会分析一次、扣一次），或去掉 --analyze-first 直接提交`;
    }
    // fix: #158 https://github.com/good7ob/g7b-cli/pull/158 (review §4, backend #1794): a rerun reuses this judgement
    const next = (e?.blockerCount ?? 0) > 0
      ? `有 ${e?.blockerCount} 个阻塞，不能提交（再加 --analyze-first 重跑只会复用这条结论、不扣费，照样不提交）：改正文后再分析，或 prd gate-ignore 忽略阻塞项后，去掉 --analyze-first 再提交`
      : `没有阻塞：先用 good7ob prd approval-status ${docId} 确认是否已经提交（最后一次轮询可能没赶上）；没提交就直接提交（good7ob prd request-approval ${docId}），加不加 --analyze-first 都不会再扣费（加了会复用这条结论）`;
    return `当前版本已有有效的 AI 分析结论（${counts(e)}；是这次分析做的就已扣 Credits，之前就有的这次没扣），PRD 现在是${label(r.status)}。${next}`;
  } catch {
    return check;
  }
}

// ── prd supplement-analyze ──────────────────────────────────────

interface Gate {
  reportId?: unknown;
  verdict?: string;
  blockerCount?: number;
  triggerKind?: string;
  /** Set on a review page's judgement made at another delivery level: no valid judgement (backend B3, rp-0189 / 0193). */
  staleReason?: string | null;
}

/** `GET /forge/prd/approvals/{id}/document` (PRD review) or `/proposal` (modification proposal). */
interface ReviewView {
  version?: string;
  proposal?: { id?: unknown; targetVersion?: string };
  /** NONE / SUBMIT / SUPPLEMENT; proposals also PREVIOUS_SUBMISSION. */
  analysis?: string;
  gate?: Gate | null;
  supplementGate?: Gate | null;
  previousGate?: Gate | null;
  running?: { kind?: string; startedBy?: string | null } | null;
  /** Absent on a backend without the supplement (B2). */
  canSupplement?: boolean;
}

const SUPPLEMENT_TYPES: Record<string, { path: string; what: (v: ReviewView) => string; blocked: string }> = {
  PRD: {
    path: 'document',
    what: (v) => `PRD 评审，版本 ${v.version ?? '—'}`,
    // rp-forge-prd-0196 / 0098 (prd-0020 1.0.28): the supplement's blockers stop a resubmission of the same version
    blocked: '评审人仍可批准（需确认已知晓这些阻塞项）或打回；评审进行中补做的结论不会把 PRD 退回待澄清；'
      + '但评审被撤回或打回后，不改内容再提交时这条阻塞照样拦（撤回后 PRD 会退回待澄清）；重新分析通过、或改出新版本才能再提交',
  },
  PRD_PROPOSAL: {
    path: 'proposal',
    what: (v) => `PRD 修改提议 #${v.proposal?.id ?? '—'}，版本 ${v.proposal?.targetVersion ?? '—'}`,
    blocked: '审查人仍可批准合并（补做的阻塞不拦合并）或打回',
  },
};

const SUPPLEMENT_QUOTA = '额度不足，未能做 AI 分析，没有扣费；评审照常进行，发起人或其他评审人仍可补做';
const SUPPLEMENT_CODES: ErrorCodeMap = {
  1001: '没带确认扣费标志（加 --yes，或在提示里确认）',
  1002: '不是 PRD 评审或修改提议的审批，或被审版本不存在',
  1006: '被审版本已有 AI 分析结论，或有人正在做 AI 分析',
  1007: '审批已结束（不在待处理），或 AI 分析失败（没有扣费）',
  2000: '无权补做该审批的 AI 分析（只有发起人和有资格的评审人可以，AI 员工只能作为发起人；审批不存在也是这个提示）',
  4015: SUPPLEMENT_QUOTA,
  4031: SUPPLEMENT_QUOTA,
  4032: SUPPLEMENT_QUOTA,
  7101: 'AI 服务暂不可用，没有扣费，可以稍后再试',
  7102: 'AI 调用超时，没有扣费，可以稍后再试',
};

const gateText = (g: Gate) => `判定 #${g.reportId ?? '—'}，${g.verdict ?? '—'}，阻塞 ${g.blockerCount ?? 0} 个`;

/** `GET /approvals/{id}`: what the supplement needs of the approval. */
interface ApprovalHead {
  targetType?: string;
  /** The requester's user id (an AI employee's submission carries its issuer's). */
  requestedBy?: unknown;
  submitterEmployeeId?: unknown;
}

const sameId = (a: unknown, b: unknown) => a != null && b != null && String(a) === String(b);

/** Who a supplement is charged to: the caller; an AI employee key charges the user who issued it (B1 #1766). */
function payerWho(a: Actor): string {
  return a.employee
    ? `签发这把 Key 的用户 #${a.userId}（AI 员工「${a.employee.nickname ?? a.employee.id}」按现有计费归属记在签发人名下）或其所在组织的 Credits 额度`
    : `你（用户 #${a.userId}）或你所在组织的 Credits 额度`;
}

/** The payer, and whether that is the requester: the requester supplementing their own approval pays it themselves. */
function payerText(a: Actor, apv: ApprovalHead): string {
  if (a.employee) return payerWho(a) + (sameId(apv.submitterEmployeeId, a.employee.id) ? '（你就是这张审批的发起人）' : '，不扣发起人');
  if (!sameId(apv.requestedBy, a.userId)) return `${payerWho(a)}，不扣发起人`;
  return payerWho(a) + (apv.submitterEmployeeId != null ? '（这张审批由你签发的 AI 员工发起，费用同样记在你名下）' : '（你就是这张审批的发起人）');
}

function supplementDone(id: number, blocked: string, who: string, res: { gate?: Gate | null; versionChanged?: boolean }, polled: boolean): Done {
  const g = res.gate ?? {};
  const lines = [`审批 #${id} 补做 AI 分析完成${polled ? '（轮询确认）' : ''}：${gateText(g)}；费用记在${who}上`];
  if ((g.blockerCount ?? 0) > 0) lines.push(blocked);
  if (res.versionChanged) lines.push('⚠ 分析期间审批已结束或被审版本变了：结果已保存并扣费，挂在被判定的旧版本上，不显示在新版本上');
  return { ok: true, detail: res, message: lines.join('\n  ') };
}

/** Returns false when the supplement did not happen for a reason the caller must act on (exit 1). */
async function supplementAnalyze(rawId: string, o: { dryRun?: boolean; yes?: boolean; json?: boolean }): Promise<boolean> {
  const id = parseId(rawId, 'approval-id');
  const approval: ApprovalHead = (await apiClient.get(`/approvals/${id}`)) ?? {};
  const type = SUPPLEMENT_TYPES[approval.targetType ?? ''];
  if (!type) throw new Error(stripControl(`审批 #${id} 不是 PRD 评审或修改提议的审批（类型 ${approval.targetType ?? '未知'}），不能补做 AI 分析`));
  const viewUrl = `/forge/prd/approvals/${id}/${type.path}`;
  const view: ReviewView = (await apiClient.get(viewUrl)) ?? {};
  const head = `审批 #${id}（${type.what(view)}）`;
  const existing = view.gate ?? view.supplementGate ?? view.previousGate;
  // a judgement stale by a delivery level change counts as none: it can be supplemented (backend B3, rp-forge-prd-0193)
  const stale = existing?.staleReason ? `被审版本的判定 #${existing.reportId ?? '—'} 已过期（${staleText(existing)}），等于没有有效判定` : undefined;
  if (!stale && (view.analysis ? view.analysis !== 'NONE' : !!existing)) {
    // the facts only: the review page also carries the whole PRD text
    const facts = { approvalId: id, targetType: approval.targetType, analysis: view.analysis ?? null, gate: existing ?? null, running: view.running ?? null, canSupplement: view.canSupplement ?? null };
    emit(o.json, facts, () => `- ${head} 被审版本已有 AI 分析结论（${existing ? gateText(existing) : view.analysis}），不需要补做`);
    return true;
  }
  // names and versions come from the server: no terminal escapes in errors and prompts (fail / readline do not strip)
  if (view.running) throw new Error(stripControl(`${view.running.startedBy ?? '有人'} 正在做 AI 分析，请等分析结束后再看`));
  if (view.canSupplement === false) {
    throw new Error('你现在不能补做这张审批的 AI 分析：只有发起人和有资格的评审人能补做（AI 员工只能作为发起人），且审批须在待处理');
  }
  const actor: Actor = (await apiClient.get('/api/v1/me/actor')) ?? {};
  const payer = payerText(actor, approval);
  const who = payerWho(actor);
  if (o.dryRun) {
    const eligibility = view.canSupplement === undefined ? '服务端没有返回补做资格（补做接口可能还没上线），由服务端在提交时判断' : '你可以补做';
    const facts = { approvalId: id, targetType: approval.targetType, canSupplement: view.canSupplement ?? null, analysis: view.analysis ?? null, ...(stale ? { staleGate: existing } : {}), running: view.running ?? null, payer: actor };
    emit(o.json, facts, () => [`→ ${head}`, `    ${stale ?? '被审版本还没有 AI 分析结论'}；${eligibility}`, `    会扣：${payer}`, '（--dry-run，未调用任何写接口）'].join('\n'));
    return true;
  }
  if (!(await confirmOrThrow(o.yes, stripControl(`将对${head}补做 AI 分析，调用一次模型；会扣${payer}`)))) {
    console.log('已取消');
    return true;
  }
  const ms = DEFAULT_TIMEOUT_SEC * 1000;
  process.stderr.write(stripControl(`  … ${head} 补做 AI 分析中（同步等待，最长约 ${DEFAULT_TIMEOUT_SEC} 秒）`) + '\n');
  const done = await settle(
    async () => supplementDone(id, type.blocked, who, await apiClient.post(`/forge/prd/approvals/${id}/supplement-analysis`, { confirmCharge: true }, { timeout: ms }), false),
    async () => {
      const now: ReviewView = await apiClient.get(viewUrl);
      const g = now.analysis === 'SUPPLEMENT' ? now.supplementGate ?? now.gate : null;
      return g ? supplementDone(id, type.blocked, who, { gate: g }, true) : null;
    },
    ms + POLL_EXTRA_MS,
    head
  );
  emit(o.json, done.detail ?? done, () => `${done.ok ? '✓' : '✗'} ${done.message}`);
  return done.ok;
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
      .description('AI 分析（放行判定）。提交评审不需要先做（prd request-approval 默认不分析），想提前知道质量时用。草稿 / 待澄清 → 待评审或待澄清；待评审且当前版本没有有效判定（还没判定、正文出了新版本、评审打回后） → 不进 AI 分析中，无阻塞留在待评审，有阻塞退回待澄清。【扣 Credits】每份调用一次模型（同步，最长约 300 秒），费用记在发起人（或其组织额度）上；失败不扣费。只有会话所有者能发起。当前版本已有有效判定、或已在评审中及之后的跳过，不重复扣费（评审中补做用 prd supplement-analyze）。逐份串行')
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

  const proposal = prd.command('proposal').description('已批准 PRD 的修改提议。submit：提交提议（默认不做 AI 分析、不扣 Credits；--analyze-first 先做放行判定，扣 Credits）');
  batchFlags(
    proposal
      .command('submit')
      .description('提交修改提议，开出 PRD_PROPOSAL 审批。默认不做 AI 分析、不扣 Credits：审查页标「未做 AI 分析」，可以合并；审查人或提议人可在审查中用 prd supplement-analyze 补做（补做的结论不拦合并）。加 --analyze-first：【扣 Credits】提交时先对合并后的正文跑一次 AI 放行判定；有阻塞项时审批照样开出，但不能批准合并（已批准 PRD 不能再忽略阻塞项，只能改正文重新导入）；判定跑不起来（余额不足等）则整笔回滚、不扣费。按编号时：取该 PRD 唯一一条未提交的待处理提议；有多条时该份失败并列出 id，需用提议 id 指定')
      .argument('[targets...]', `${TARGETS_HELP}（数字 = 修改提议 id）`)
      .option('--description <text>', '给审批人的说明（≤2000 字）')
      .option('--analyze-first', '提交时先做 AI 放行判定（【扣 Credits】，有阻塞项的提议不能合并）；不加则不做')
      .option('--timeout <sec>', `单份等待上限（秒），超时后轮询结果`, String(DEFAULT_TIMEOUT_SEC))
  ).action(async (targets: string[], o) => {
    const opts: SubmitOpts = { analyzeFirst: !!o.analyzeFirst, timeoutMs: 0 };
    inputGuard(() => {
      opts.timeoutMs = timeoutMs(o.timeout);
      opts.note = o.description === undefined ? undefined : checkMaxLength(o.description, 2000, '--description');
    });
    await runBatch('prd proposal submit', targets, o, checkProposal(opts));
  });

  prd
    .command('supplement-analyze <approval-id>')
    .description('评审中补做 AI 分析（放行判定）：对 PRD 评审或修改提议审批的被审版本补做一次。【扣 Credits】费用记在你（点的人，或你所在组织的额度）头上，不扣发起人；调用一次模型（同步，最长约 300 秒，超时后轮询结果）；失败不扣费。只有发起人和有资格的评审人能做，AI 员工只能作为发起人；被审版本已有判定、或有人正在分析时不做。不改 PRD 状态、不撤销审批单；补做出阻塞评审人仍可批准。须确认扣费：终端里会问，非交互环境加 --yes')
    .option('--yes', '确认这次分析扣你（或你所在组织）的 Credits（非交互环境必填）')
    .option('--dry-run', '只读：看你有没有资格、被审版本有没有判定、会扣谁，不调用写接口')
    .option('--json', '输出 JSON')
    .action(async (approvalId: string, o) => {
      let ok = true;
      await guarded('补做 AI 分析失败', SUPPLEMENT_CODES, async () => {
        ok = await supplementAnalyze(approvalId, o);
      });
      if (!ok) process.exit(1);
    });
}
