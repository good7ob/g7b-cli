import { Command } from 'commander';
import * as fs from 'fs';
import apiClient from '../../services/ApiClient';
import {
  ErrorCodeMap, checkMaxLength, dash, emit, fmtDateTime, guarded, parseIntInRange, renderTable, requireOneOf, requireText,
  resolveProductId, stripControl, withTimeoutHint,
} from '../../utils/cliHelpers';
import { extractRecords, extractTotal } from '../../utils/extractRecords';
import { TASK_OPTION, collectTask, printTaskSync, resolveTasks, taskIdsBody } from '../pm/task/taskOption';
import { DOC_STATUSES, DOC_TYPES, currentVersion, parseDocNo, readMarkdown, verifyReadback } from './source';

/**
 * Design documents of a product (forge/products/{productId}/designs, backend DesignDocController).
 * A document starts as a draft: `create` / `update` write it in place, `submit-review` opens the DESIGN_DOC approval
 * that publishes it, and once published a change goes through `propose`. There is no delete command on purpose.
 * The file goes to the platform exactly as it is on disk, and `create` / `update` read it back and compare strictly.
 */

const MAX_TITLE = 200;
const MAX_NOTE = 2000; // submit-review note
const MAX_SUMMARY = 500; // proposal summary
const J = ['--json', 'Output as JSON'] as const;
const P = ['--product <id>', 'Product id (default: env GOOD7OB_PRODUCT_ID)'] as const;

const COMMON_CODES: ErrorCodeMap = {
  1001: '参数不合法',
  1002: '设计文档（或版本）不存在',
  2000: '你不是该产品所属组织的有效成员，或产品不存在',
};
const UPDATE_CODES: ErrorCodeMap = {
  ...COMMON_CODES,
  1007: '当前状态不能直接编辑：update 只改草稿；已发布的文档请用 `good7ob design propose <docNo> --file <md>` 提交修改提议；评审中请等审批结果；已归档或产品已归档为只读',
};
const CREATE_CODES: ErrorCodeMap = { ...COMMON_CODES, 1006: '编号并发冲突，请重试', 1007: '产品已归档，设计文档只读' };
const REVIEW_CODES: ErrorCodeMap = {
  ...COMMON_CODES,
  1006: '该文档已有进行中的评审审批单',
  1007: '不能提交评审：只有非空的草稿可以提交；已归档或产品已归档为只读',
};
const PROPOSE_CODES: ErrorCodeMap = {
  ...COMMON_CODES,
  1007: '不能提交修改提议：只有已发布的文档可以提议（草稿请用 `good7ob design update` 直接改）；评审中请等审批结果；已归档或产品已归档为只读',
};

/** Numbers are assigned by the server and the POST has no idempotency key, so a blind retry after a timeout can create a second draft. */
const createTimeoutHint = (productId: number) =>
  `请求可能已到达服务端，草稿不一定没建出来：重试前先运行 good7ob design list --product ${productId} 确认是否已创建，直接重试可能建出重复的草稿`;

/**
 * A 502 / 503 / 504 reached the gateway, so the outcome is unknown whatever the body is. ApiClient turns a JSON body into
 * a numeric `code` (= the HTTP status), which the shared withTimeoutHint reads as a business error, so check `status` first.
 */
function withCreateHint(error: unknown, productId: number): unknown {
  const status = (error as { status?: unknown } | null)?.status;
  if (status !== 502 && status !== 503 && status !== 504) return withTimeoutHint(error, createTimeoutHint(productId));
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${message}（${message.includes(String(status)) ? '' : `HTTP ${status}；`}${createTimeoutHint(productId)}）`);
}

const url = (productId: number, docNo?: string, tail = '') => `/forge/products/${productId}/designs${docNo ? `/${docNo}` : ''}${tail}`;

function renderList(records: any[]): string {
  if (!records.length) return '（没有符合条件的设计文档）';
  return renderTable([
    ['编号', '类型', '状态', '发布版本', '待审提议', '标题', '更新时间'],
    ...records.map((d) => [d.docNo, d.docType, d.status, dash(d.publishedVersionLabel), String(d.pendingProposalCount ?? 0), d.title, fmtDateTime(d.updatedAt)]),
  ]);
}

function renderDetail(doc: any, body: string | null | undefined): string {
  const version = currentVersion(doc);
  const lines = [
    `${doc.docNo}  ${doc.title}`,
    `类型: ${doc.docType}   状态: ${doc.status}   版本: ${version?.versionLabel ?? '草稿'}`,
    `待处理修改提议: ${doc.pendingProposalCount ?? 0}   评审审批 ID: ${dash(doc.pendingReviewApprovalId)}   更新: ${fmtDateTime(doc.updatedAt)}`,
    '────────────────────────────────',
    body ?? '（没有正文）',
  ];
  return lines.join('\n');
}

export function registerDesignCommands(program: Command): void {
  const design = program.command('design').description('Design documents of a product: list, read, draft, review, propose changes (no delete)');

  design.command('list').description('List design documents of a product (newest update first)')
    .option(...P).option('--type <type>', `Type: ${DOC_TYPES.join('|')}`)
    .option('--status <status>', `Status: ${DOC_STATUSES.join('|')}`).option('-k, --keyword <text>', 'Match the number or the title')
    .option('--page <n>', 'Page number', undefined).option('--limit <n>', 'Page size (1-100, default 20)', undefined).option(...J)
    .action((o) => guarded('获取设计文档列表失败', COMMON_CODES, async () => {
      const productId = resolveProductId(o.product);
      const params: Record<string, string | number> = {};
      if (o.type !== undefined) params.docType = requireOneOf(o.type, DOC_TYPES, '--type');
      if (o.status !== undefined) params.status = requireOneOf(o.status, DOC_STATUSES, '--status');
      if (o.keyword !== undefined) params.keyword = o.keyword;
      if (o.page !== undefined) params.pageNum = parseIntInRange(o.page, '--page', 1, 1_000_000);
      if (o.limit !== undefined) params.pageSize = parseIntInRange(o.limit, '--limit', 1, 100);
      const page = await apiClient.get(url(productId), params);
      const records = extractRecords(page);
      emit(o.json, page, () => `${renderList(records)}\n\n共 ${extractTotal(page, records)} 份（第 ${page?.current ?? 1} 页）`);
    }));

  design.command('get <docNo>').description('Show a design document with its body (--out saves the body byte for byte)')
    .option(...P).option('--out <file>', 'Write the body to this file (as Markdown) instead of printing it').option(...J)
    .action((docNo, o) => guarded('获取设计文档失败', COMMON_CODES, async () => {
      const no = parseDocNo(docNo);
      const doc = await apiClient.get(url(resolveProductId(o.product), no));
      const body: string | null | undefined = currentVersion(doc)?.contentMd;
      if (o.out !== undefined) {
        if (typeof body !== 'string') throw new Error(`${no} 没有可保存的正文`);
        fs.writeFileSync(o.out, body, 'utf8');
      }
      if (o.json) { console.log(JSON.stringify(doc, null, 2)); return; }
      if (o.out !== undefined) {
        console.log(stripControl(`${renderDetail(doc, `（正文已写入 ${o.out}，${body!.length} 个字符）`)}`));
        return;
      }
      console.log(stripControl(renderDetail(doc, body)));
    }));

  design.command('create').description('Create a draft from a Markdown file; prints the number the platform assigns, then reads the body back')
    .option(...P).requiredOption('--type <type>', `Type: ${DOC_TYPES.join('|')}`).requiredOption('--title <title>', `Title (max ${MAX_TITLE})`)
    .requiredOption('--file <md>', 'Markdown file (UTF-8, sent as is)').option(...TASK_OPTION, collectTask, []).option(...J)
    .action((o) => guarded('创建设计文档失败', CREATE_CODES, async () => {
      const productId = resolveProductId(o.product);
      const docType = requireOneOf(o.type, DOC_TYPES, '--type');
      const title = requireText(o.title, MAX_TITLE, '--title');
      const content = readMarkdown(o.file);
      const tasks = await resolveTasks(o.task);
      const { data: created, taskSync } = await apiClient.postEnvelope(url(productId), { docType, title, contentMd: content, ...taskIdsBody(tasks) })
        .catch((err: unknown) => { throw withCreateHint(err, productId); });
      try {
        await verifyReadback(url(productId, created.docNo), created.docNo, content);
        emit(o.json, { ...created, verified: true }, () => [
          `✓ 已创建设计文档草稿 ${created.docNo}  ${created.title ?? title}`,
          `  读回校验通过：平台上的正文与本地文件逐字一致（${content.length} 个字符）`,
          ...(created.warnings ?? []).map((w: any) => `  ⚠ ${w?.message ?? JSON.stringify(w)}`),
          `  下一步: good7ob design submit-review ${created.docNo} --product ${productId}`,
        ].join('\n'));
      } finally {
        // also when the read-back fails: the document exists and its tasks may have been started
        printTaskSync(taskSync, tasks);
      }
    }));

  design.command('update <docNo>').description('Replace the body (and optionally the title) of a DRAFT; published documents use `design propose`')
    .option(...P).requiredOption('--file <md>', 'Markdown file (UTF-8, sent as is)').option('--title <title>', `New title (max ${MAX_TITLE})`).option(...J)
    .action((docNo, o) => guarded('更新设计文档失败', UPDATE_CODES, async () => {
      const no = parseDocNo(docNo);
      const productId = resolveProductId(o.product);
      const title = o.title === undefined ? undefined : requireText(o.title, MAX_TITLE, '--title');
      const content = readMarkdown(o.file);
      const updated = await apiClient.put(url(productId, no), { contentMd: content, ...(title === undefined ? {} : { title }) });
      await verifyReadback(url(productId, no), no, content);
      emit(o.json, { ...updated, verified: true }, () =>
        `✓ 已更新设计文档草稿 ${no}\n  读回校验通过：平台上的正文与本地文件逐字一致（${content.length} 个字符）`);
    }));

  design.command('submit-review <docNo>').description('Submit a draft for review (opens a DESIGN_DOC approval); prints the approval id')
    .option(...P).option('--note <text>', `Note for the approver (max ${MAX_NOTE})`).option(...TASK_OPTION, collectTask, []).option(...J)
    .action((docNo, o) => guarded('提交评审失败', REVIEW_CODES, async () => {
      const no = parseDocNo(docNo);
      const productId = resolveProductId(o.product);
      const note = o.note === undefined ? undefined : checkMaxLength(o.note, MAX_NOTE, '--note');
      const tasks = await resolveTasks(o.task);
      const { data: r, taskSync } = await apiClient.postEnvelope(url(productId, no, '/submit-review'), { ...(note === undefined ? {} : { note }), ...taskIdsBody(tasks) });
      emit(o.json, r, () => `✓ 已提交评审 ${r.docNo ?? no}（状态 ${r.status}）\n  审批 ID: ${r.approvalId}`);
      printTaskSync(taskSync, tasks);
    }));

  design.command('propose <docNo>').description('Propose a change to a PUBLISHED document (opens a DESIGN_PROPOSAL approval; approval merges it)')
    .option(...P).requiredOption('--file <md>', 'The complete proposed Markdown (UTF-8, sent as is)')
    .option('--note <text>', `What changed (max ${MAX_SUMMARY})`).option(...J)
    .action((docNo, o) => guarded('提交修改提议失败', PROPOSE_CODES, async () => {
      const no = parseDocNo(docNo);
      const productId = resolveProductId(o.product);
      const summary = o.note === undefined ? undefined : checkMaxLength(o.note, MAX_SUMMARY, '--note');
      const content = readMarkdown(o.file);
      const r = await apiClient.post(url(productId, no, '/proposals'), { contentMd: content, ...(summary === undefined ? {} : { summary }) });
      emit(o.json, r, () => [
        `✓ 已提交修改提议 #${r.id}（${r.docNo ?? no}，基于 ${dash(r.baseVersionLabel)}，状态 ${r.status}）`,
        `  审批 ID: ${dash(r.approvalId)}`,
        '  审批通过即合并为新版本',
      ].join('\n'));
    }));

  design.command('versions <docNo>').description('List the published versions of a document (no body)')
    .option(...P).option(...J)
    .action((docNo, o) => guarded('获取版本列表失败', COMMON_CODES, async () => {
      const rows: any[] = (await apiClient.get(url(resolveProductId(o.product), parseDocNo(docNo), '/versions'))) ?? [];
      emit(o.json, rows, () => rows.length
        ? renderTable([['版本', '来源', '发布时间', '发布人'], ...rows.map((v) => [dash(v.versionLabel), dash(v.source), fmtDateTime(v.publishedAt), dash(v.publishedBy)])])
        : `${docNo} 还没有已发布的版本（没有版本记录）`);
    }));
}
