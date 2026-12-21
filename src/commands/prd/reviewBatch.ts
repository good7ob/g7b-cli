/**
 * Shared batch runner of `prd analyze` / `prd gate-ignore` / `prd proposal submit` (migration step 7).
 *
 * Targets: `prd-0005` (PRD number, needs --product-id), `prd-0001..prd-0149` (range), or a bare number (the
 * command's own id: session id / PRD id / proposal id); `--file` adds one or more targets per line (`#` comments).
 * Every target is checked read-only first; `--dry-run` stops there. Items run one at a time, each ends as one line:
 * ✓ done, - skipped (reason), ✗ failed (backend reason). A rerun skips what is already done, so it resumes a batch.
 */
import { Command } from 'commander';
import fs from 'fs';
import apiClient from '../../services/ApiClient';
import { describeError, InputError, parseId, stripControl } from '../../utils/cliHelpers';

export type Target =
  | { raw: string; kind: 'prdNo'; prdNo: string; fromRange: boolean }
  | { raw: string; kind: 'id'; id: string };

export type Outcome = 'ok' | 'planned' | 'skipped' | 'failed' | 'not_run';

export interface ItemResult {
  target: string;
  prdNo?: string;
  prdId?: string;
  outcome: Outcome;
  message: string;
  /** Extra lines shown indented under the item (e.g. the blockers a dry-run would ignore). */
  notes?: string[];
  detail?: Record<string, unknown>;
}

/** A library row (`GET /forge/prd/prds`, `GET /forge/prd/prds/{id}`); ids are strings. */
export interface PrdRow {
  prdId: string;
  prdNo?: string;
  status?: string;
  currentDocumentId?: string;
}

/** What a command's read-only check decided for one target. */
export type Checked =
  | { kind: 'skip' | 'fail'; row?: PrdRow; message: string; notes?: string[]; detail?: Record<string, unknown> }
  | { kind: 'go'; row: PrdRow; plan: string; notes?: string[]; detail?: Record<string, unknown>; exec: () => Promise<Done> };

export interface Done {
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

export interface Ctx {
  productId?: number;
  /** The PRD with this number in --product-id (archived included); undefined when there is none. */
  prdByNo(prdNo: string): Promise<PrdRow | undefined>;
}

/** Clock of the outcome polling; tests replace it. */
export const timing = {
  pollMs: 15_000,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

const PRD_NO = /^prd-(\d{1,6})$/i;
const LIST_PAGE = 100; // PrdLibraryService.MAX_PAGE_SIZE
const MAX_RANGE = 1000;

const pad = (n: number) => `prd-${String(n).padStart(4, '0')}`;

/** One token: `prd-5` / `prd-0005` / `prd-0001..prd-0010` / `prd-0001..0010` / `123`. */
export function parseTarget(token: string): Target[] {
  const raw = token.trim();
  const range = /^(prd-\d{1,6})\.\.((?:prd-)?\d{1,6})$/i.exec(raw);
  if (range) {
    const from = parseInt(PRD_NO.exec(range[1])![1], 10);
    const to = parseInt(range[2].replace(/^prd-/i, ''), 10);
    if (to < from || to - from + 1 > MAX_RANGE) {
      throw new InputError(`范围无效: ${raw}（结束编号要不小于起始编号，一次最多 ${MAX_RANGE} 个）`);
    }
    return Array.from({ length: to - from + 1 }, (_, i) => ({ raw: pad(from + i), kind: 'prdNo' as const, prdNo: pad(from + i), fromRange: true }));
  }
  const no = PRD_NO.exec(raw);
  if (no) return [{ raw, kind: 'prdNo', prdNo: pad(parseInt(no[1], 10)), fromRange: false }];
  return [{ raw, kind: 'id', id: String(parseId(raw, '目标（PRD 编号如 prd-0005，或数字 id）')) }];
}

/** Positional targets plus `--file` lines, de-duplicated in order. */
export function collectTargets(args: string[], file?: string): Target[] {
  const tokens = [...args];
  if (file) {
    if (!fs.existsSync(file)) throw new InputError(`列表文件不存在: ${file}`);
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
      tokens.push(...line.replace(/#.*/, '').split(/[\s,]+/).filter(Boolean));
    });
  }
  if (!tokens.length) throw new InputError('至少给一个目标：PRD 编号（prd-0005）、范围（prd-0001..prd-0010）、数字 id，或 --file 列表文件');
  const seen = new Set<string>();
  return tokens.flatMap(parseTarget).filter((t) => {
    const key = t.kind === 'prdNo' ? t.prdNo : `#${t.id}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

function makeCtx(productId: number | undefined): Ctx {
  let byNo: Promise<Map<string, PrdRow>> | undefined;
  const load = async () => {
    const map = new Map<string, PrdRow>();
    for (let page = 1; ; page++) {
      const res = await apiClient.get('/forge/prd/prds', { productId, includeArchived: true, sort: 'prd_no_asc', page, pageSize: LIST_PAGE });
      const list: PrdRow[] = res?.list ?? [];
      list.forEach((p) => p.prdNo && map.set(p.prdNo.toLowerCase(), p));
      if (list.length < LIST_PAGE || page * LIST_PAGE >= (res?.total ?? 0)) return map;
    }
  };
  return {
    productId,
    prdByNo: async (prdNo) => {
      byNo = byNo ?? load();
      return (await byNo).get(prdNo.toLowerCase());
    },
  };
}

/** No business code and a timeout / gateway / dropped connection: the server may still be working. */
export function outcomeUnknown(error: unknown): boolean {
  const e = error as { code?: unknown; status?: unknown; message?: unknown } | null;
  if (typeof e?.code === 'number') return false;
  if (e?.status === 502 || e?.status === 503 || e?.status === 504) return true;
  return /timeout|status code 50[234]|ECONNRESET|ECONNABORTED|socket hang up/i.test(String(e?.message ?? error));
}

/** Advice when a write's outcome stays unknown, for writes whose rerun is idempotent (it skips what is done). */
export const RERUN_HINT = '稍后重跑同一条命令即可：已完成的会跳过';

/**
 * Runs a write whose outcome can stay unknown (client timeout, proxy 504): then polls `probe` every
 * timing.pollMs until it reports the result or `deadlineMs` after the start has passed. An unknown outcome ends with
 * `unknownHint`; pass another one when rerunning the write is not safe (e.g. it would charge again).
 */
export async function settle(
  write: () => Promise<Done>,
  probe: () => Promise<Done | null>,
  deadlineMs: number,
  label: string,
  unknownHint: string = RERUN_HINT
): Promise<Done> {
  const start = timing.now();
  try {
    return await write();
  } catch (error) {
    if (!outcomeUnknown(error)) throw error;
    process.stderr.write(`  … ${label}：请求没有拿到响应（${describeError(error)}），服务器可能还在处理，开始轮询结果\n`);
    while (timing.now() - start < deadlineMs) {
      await timing.sleep(timing.pollMs);
      const seen = await probe().catch(() => null);
      if (seen) return seen;
    }
    return {
      ok: false,
      message: `结果未知：请求没有响应（${describeError(error)}），${Math.round(deadlineMs / 1000)} 秒内也没看到结果。${unknownHint}`,
    };
  }
}

/** Codes that fail every remaining item the same way: login (401/999) and Credits / quota (4015). */
const BATCH_FATAL = new Set([401, 999, 4015]);

export interface BatchOptions {
  dryRun?: boolean;
  json?: boolean;
  stopOnError?: boolean;
  productId?: string;
  file?: string;
}

/** Common flags of the three commands. */
export function batchFlags(c: Command): Command {
  return c
    .option('--product-id <id>', 'PRD 编号所属的产品（用 prd-NNNN 编号或范围时必填）')
    .option('--file <path>', '列表文件：每行一个或多个目标（编号 / 范围 / id），# 后为注释')
    .option('--dry-run', '只解析和只读检查，列出每份将做什么，不调用任何写接口')
    .option('--stop-on-error', '遇到第一份失败就停（默认继续跑完并汇总）')
    .option('--json', '结束时输出 JSON（逐份结果 + 合计）');
}

const ICON: Record<Outcome, string> = { ok: '✓', planned: '→', skipped: '-', failed: '✗', not_run: '·' };

function line(r: ItemResult): string {
  const who = r.prdNo && r.prdNo !== r.target ? `${r.target}（${r.prdNo}）` : r.target;
  return stripControl([`${ICON[r.outcome]} ${who}  ${r.message}`, ...(r.notes ?? []).map((n) => `    ${n}`)].join('\n'));
}

/**
 * Checks then (unless --dry-run) runs every target in order. Text mode prints each line as it finishes; exits 1
 * when any item failed. Default: keep going and summarize; --stop-on-error stops at the first failure.
 */
export async function runBatch(
  name: string,
  args: string[],
  o: BatchOptions,
  check: (t: Target, ctx: Ctx) => Promise<Checked>
): Promise<void> {
  let targets: Target[];
  let ctx: Ctx;
  try {
    targets = collectTargets(args, o.file);
    const productId = o.productId === undefined ? undefined : parseId(o.productId, '--product-id');
    if (productId === undefined && targets.some((t) => t.kind === 'prdNo')) {
      throw new InputError('用 PRD 编号（prd-NNNN）时必须给 --product-id（编号在产品内唯一）');
    }
    ctx = makeCtx(productId);
  } catch (error) {
    console.error(error instanceof InputError ? `✗ 参数错误: ${error.message}` : `✗ ${name}失败: ${describeError(error)}`);
    process.exit(1);
  }

  const results: ItemResult[] = [];
  let stopReason: string | undefined;
  for (const t of targets) {
    if (stopReason) {
      results.push({ target: t.raw, outcome: 'not_run', message: `未执行（${stopReason}）` });
      continue;
    }
    const r = await runOne(t, ctx, o, check);
    results.push(r.result);
    if (!o.json) console.log(line(r.result));
    if (r.result.outcome === 'failed' && (o.stopOnError || r.fatal)) {
      stopReason = r.fatal ? '前面的失败对其余各份同样成立（登录或额度），已停止' : '--stop-on-error：前面有失败，已停止';
    }
  }

  const count = (k: Outcome) => results.filter((r) => r.outcome === k).length;
  const summary = { total: results.length, ok: count('ok'), planned: count('planned'), skipped: count('skipped'), failed: count('failed'), notRun: count('not_run') };
  if (o.json) {
    console.log(JSON.stringify({ command: name, dryRun: !!o.dryRun, results, summary }, null, 2));
  } else {
    results.filter((r) => r.outcome === 'not_run').forEach((r) => console.log(line(r)));
    const done = o.dryRun ? `将执行 ${summary.planned}` : `成功 ${summary.ok}`;
    console.log(`\n合计 ${summary.total} 份：${done}，跳过 ${summary.skipped}，失败 ${summary.failed}` + (summary.notRun ? `，未执行 ${summary.notRun}` : '') + (o.dryRun ? '（--dry-run，未调用任何写接口）' : ''));
    if (!o.dryRun && (summary.failed || summary.notRun)) console.log('重跑同一条命令即可从断点继续：已完成的会跳过，不会重复调用。');
  }
  if (summary.failed) process.exit(1);
}

async function runOne(t: Target, ctx: Ctx, o: BatchOptions, check: (t: Target, ctx: Ctx) => Promise<Checked>): Promise<{ result: ItemResult; fatal?: boolean }> {
  const base = (row?: PrdRow): ItemResult => ({ target: t.raw, prdNo: row?.prdNo, prdId: row?.prdId, outcome: 'failed', message: '' });
  let c: Checked;
  try {
    if (t.kind === 'prdNo' && !(await ctx.prdByNo(t.prdNo))) {
      return t.fromRange
        ? { result: { ...base(), outcome: 'skipped', message: `产品 ${ctx.productId} 下没有这个编号（范围内的空号）` } }
        : { result: { ...base(), message: `产品 ${ctx.productId} 下没有 PRD ${t.prdNo}（或你看不到）` } };
    }
    c = await check(t, ctx);
  } catch (error) {
    return { result: { ...base(), message: `检查失败: ${describeError(error)}` }, fatal: isFatal(error) };
  }
  if (c.kind !== 'go') {
    return { result: { ...base(c.row), outcome: c.kind === 'skip' ? 'skipped' : 'failed', message: c.message, notes: c.notes, detail: c.detail } };
  }
  if (o.dryRun) return { result: { ...base(c.row), outcome: 'planned', message: c.plan, notes: c.notes, detail: c.detail } };
  try {
    const d = await c.exec();
    return { result: { ...base(c.row), outcome: d.ok ? 'ok' : 'failed', message: d.message, detail: { ...c.detail, ...d.detail } } };
  } catch (error) {
    return { result: { ...base(c.row), message: describeError(error), detail: c.detail }, fatal: isFatal(error) };
  }
}

function isFatal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'number' && BATCH_FATAL.has(code);
}
