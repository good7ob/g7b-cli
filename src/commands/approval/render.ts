import { ApiDate, DASH, dash, fmtDateTime, renderTable } from '../../utils/cliHelpers';
import { extractRecords, extractTotal } from '../../utils/extractRecords';

export interface Approval {
  id: number;
  orgId?: number | null;
  productId?: number | null;
  targetType?: string | null;
  targetId?: number | null;
  title?: string | null;
  description?: string | null;
  requestedBy?: number | null;
  status?: string | null;
  decidedBy?: number | null;
  decisionComment?: string | null;
  decidedAt?: ApiDate;
  selfApproved?: boolean | null;
  createdAt?: ApiDate;
  updatedAt?: ApiDate;
  canDecide?: boolean | null;
  canCancel?: boolean | null;
}

const yesNo = (v: boolean | null | undefined) => (v === null || v === undefined ? DASH : v ? '是' : '否');
const target = (a: Approval) => (a.targetType ? `${a.targetType}#${dash(a.targetId)}` : DASH);

export function renderApprovalList(result: unknown, pageNum: number, pageSize: number): string {
  const records = extractRecords<Approval>(result);
  if (!records.length) return '没有符合条件的审批。';

  const rows = [['ID', '状态', '目标', '标题', '申请人', '可决定', '创建时间']].concat(
    records.map((a) => [
      String(a.id), dash(a.status), target(a), dash(a.title), dash(a.requestedBy), yesNo(a.canDecide), fmtDateTime(a.createdAt),
    ])
  );
  const total = extractTotal(result, records);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return `${renderTable(rows, { 3: { truncate: 40 } })}\n共 ${total} 条，第 ${pageNum}/${pages} 页`;
}

export function renderApprovalDetail(a: Approval): string {
  const lines = [
    `审批 #${a.id}  ${dash(a.title)}`,
    '─'.repeat(60),
    `状态:     ${dash(a.status)}    目标: ${target(a)}    产品: ${dash(a.productId)}    组织: ${dash(a.orgId)}`,
    `申请:     by ${dash(a.requestedBy)} @ ${fmtDateTime(a.createdAt)}`,
    `我能决定: ${yesNo(a.canDecide)}    我能撤销: ${yesNo(a.canCancel)}`,
  ];
  if (a.status && a.status !== 'pending') {
    lines.push(`决定:     ${a.status} by ${dash(a.decidedBy)} @ ${fmtDateTime(a.decidedAt)}`);
    lines.push(`意见:     ${dash(a.decisionComment)}`);
  }
  if (a.selfApproved) lines.push('⚠ 自批：申请人在自己是组织唯一审批人时批准了自己的申请');
  if (a.description) lines.push('', '说明:', a.description);
  return lines.join('\n');
}

/** The judgement summary a 1007 refusal of `approve` carries (backend B3 #1786, ApprovalRefusedException data). */
export interface BlockedGate {
  reportId: number | string;
  blockerCount?: number;
  blockers?: Array<{ itemCode?: string | null; itemName?: string | null; evidence?: string | null }> | null;
}

/** A PRD review / proposal approval refused for unconfirmed blockers; anything else (other 1007s too) is not one. */
export function blockedGateOf(error: unknown): BlockedGate | undefined {
  const e = error as { code?: unknown; payload?: { data?: { reportId?: unknown } | null } } | null;
  const gate = e?.code === 1007 ? e.payload?.data : undefined;
  return gate?.reportId != null ? (gate as BlockedGate) : undefined;
}

const oneLine = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * prd-0020 rp-forge-prd-0196: list every open blocker with its evidence before the reviewer confirms 「已知晓 N 个阻塞问题，
 * 仍然批准」; here the confirmation is rerunning with the judgement id.
 */
export function renderBlockersToConfirm(approvalId: number, gate: BlockedGate, acked?: string): string {
  const blockers = gate.blockers ?? [];
  const n = gate.blockerCount ?? blockers.length;
  const outdated = acked !== undefined && String(acked) !== String(gate.reportId)
    ? `你确认的判定 #${acked} 不是被审版本现在的最新判定（期间有人补做或重新分析过）；` : '';
  const items = blockers.map((b, i) => {
    const name = b.itemName ? `${b.itemName}（${b.itemCode ?? DASH}）` : b.itemCode ?? DASH;
    const evidence = oneLine(b.evidence);
    return `  ${i + 1}. ${name}${evidence ? `：${evidence}` : ''}`;
  });
  return [
    `${outdated}被审版本最新的 AI 分析（判定 #${gate.reportId}）有 ${n} 个未忽略的阻塞问题，需确认已知晓才能批准（修改提议即合并）：`,
    ...items,
    `已知晓这 ${n} 个阻塞问题、仍然批准的，带上判定 id 再批：good7ob approval approve ${approvalId} --ack-blockers ${gate.reportId}`,
  ].join('\n');
}
