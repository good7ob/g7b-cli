/**
 * Batch case update for `qc testcase update <ids...>` and `qc testcase update-batch <file>` (good7ob 生产任务 #15).
 * One `POST /qc/test/cases/batch-update` carries up to 200 patches, so a few thousand cases no longer run into the
 * per-user request limit. Free of commander so the parsing and sending can be tested directly.
 */

import apiClient from '../../services/ApiClient';
import { InputError } from '../../utils/cliHelpers';
import { parseStep } from './testcaseFiles';
import { splitCsv, UpdateOptions } from './testcaseUpdate';

export const MAX_BATCH = 200;
export const MAX_RETRIES = 3;
/** Used when a 429 names no wait; the server's limit window is one minute. */
const DEFAULT_WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 120;
/** 200 items are saved one by one on the server, so give the request more than the 30s default. */
const BATCH_TIMEOUT_MS = 120_000;

export const UNSUPPORTED_MESSAGE = '服务端还不支持批量更新';

/** Replaceable in tests, so a 429 wait does not take real time. */
export const timer = { sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)) };

export type BatchPatch = { caseId: number } & Record<string, unknown>;

export interface Outcome {
  caseId: number;
  success: boolean;
  code?: number;
  message?: string;
}

export interface SendResult {
  /** One per sent patch, in order; shorter than the input when the server has no batch endpoint. */
  outcomes: Outcome[];
  unsupported: boolean;
}

// ── option → patch ────────────────────────────────────────────────────────

/** `update <ids...>` ids must be the numeric case id; the batch endpoint has no `TC-n` form. */
export function parseCaseIds(ids: string[]): number[] {
  const bad = ids.filter((id) => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0);
  if (bad.length) throw new InputError(`批量更新的用例编号须是数字 ID（不支持 TC-n 写法）：${bad.join('、')}`);
  return Array.from(new Set(ids.map(Number)));
}

/** The patch (without caseId) the `update` options ask for; a field that is not given stays out of it. */
export function patchFromOptions(o: UpdateOptions): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (o.precondition !== undefined) patch.precondition = o.precondition;
  if (o.suite !== undefined) {
    if (!/^\d+$/.test(o.suite)) throw new InputError(`--suite 须是数字目录 ID：${o.suite}`);
    patch.suiteId = Number(o.suite);
  }
  if (o.type !== undefined) patch.caseType = o.type;
  if (o.priority !== undefined) patch.priority = o.priority;
  if (o.mode !== undefined) patch.execMode = o.mode;
  if (o.status !== undefined) patch.status = o.status;
  if (o.tags !== undefined) patch.tags = splitCsv(o.tags);
  if (o.addTag?.length) patch.addTags = o.addTag.flatMap(splitCsv);
  if (o.removeTag?.length) patch.removeTags = o.removeTag.flatMap(splitCsv);
  if (o.automation !== undefined) patch.automationFeasibility = o.automation;
  if (o.automationNote !== undefined) patch.automationNote = o.automationNote;
  return patch;
}

// ── JSON Lines file ───────────────────────────────────────────────────────

export interface FileItem {
  /** 1-based line in the file, blank lines counted. */
  line: number;
  /** The line as written, for --failed-file. */
  raw: string;
  patch: BatchPatch;
}

export interface LineError {
  line: number;
  message: string;
}

type Kind = 'string' | 'stringList' | 'int' | 'steps';
const FIELDS: Record<string, Kind> = {
  title: 'string', precondition: 'string', caseType: 'string', priority: 'string', execMode: 'string',
  status: 'string', scriptPath: 'string', scriptScenario: 'string', automationFeasibility: 'string',
  automationNote: 'string', tags: 'stringList', addTags: 'stringList', removeTags: 'stringList',
  suiteId: 'int', subModuleId: 'int', steps: 'steps',
};

/** `add_tags` → `addTags`, and `id` → `caseId`; the API spelling passes through. */
const canonical = (key: string): string => {
  const camel = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return camel === 'id' ? 'caseId' : camel;
};

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function parseCaseId(v: unknown): number | undefined {
  if (isPositiveInt(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v) && isPositiveInt(Number(v))) return Number(v);
  return undefined;
}

function parseSteps(v: unknown): { value?: { action: string; expected: string }[]; error?: string } {
  if (!Array.isArray(v) || v.length === 0) return { error: 'steps 须是非空数组' };
  const value: { action: string; expected: string }[] = [];
  for (const [i, s] of v.entries()) {
    const step = typeof s === 'string' ? parseStep(s) : s && typeof s === 'object' && !Array.isArray(s)
      ? { action: (s as any).action, expected: (s as any).expected ?? '' }
      : undefined;
    if (!step || typeof step.action !== 'string' || !step.action.trim() || typeof step.expected !== 'string') {
      return { error: `steps 第 ${i + 1} 项须是 {"action":"..","expected":".."} 或 "操作::预期"` };
    }
    value.push({ action: step.action, expected: step.expected });
  }
  return { value };
}

function parseLine(text: string): { patch?: BatchPatch; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: '不是合法的 JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '每行须是一个 JSON 对象' };

  const problems: string[] = [];
  const fields: Record<string, unknown> = {};
  const seen = new Set<string>();
  let caseId: number | undefined;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const name = canonical(key);
    if (seen.has(name)) { problems.push(`字段 "${key}" 与同一行里另一种写法重复`); continue; }
    seen.add(name);
    if (name === 'caseId') {
      caseId = parseCaseId(value);
      if (caseId === undefined) problems.push(`用例编号须是数字 ID（不支持 TC-n 写法）：${JSON.stringify(value)}`);
      continue;
    }
    const kind = FIELDS[name];
    if (!kind) { problems.push(`未知字段 "${key}"`); continue; }
    if (value === null) continue; // null = keep the stored value, same as leaving it out
    if (kind === 'string' && typeof value !== 'string') problems.push(`"${key}" 须是字符串`);
    else if (kind === 'stringList' && !(Array.isArray(value) && value.every((x) => typeof x === 'string'))) problems.push(`"${key}" 须是字符串数组`);
    else if (kind === 'int' && !isPositiveInt(value)) problems.push(`"${key}" 须是正整数`);
    else if (kind === 'steps') {
      const s = parseSteps(value);
      if (s.error) problems.push(s.error); else fields[name] = s.value;
    } else fields[name] = value;
  }
  if (!seen.has('caseId')) problems.push('缺少用例编号（id 或 caseId）');
  else if (caseId !== undefined && Object.keys(fields).length === 0 && problems.length === 0) problems.push('没有任何要修改的字段');
  if (problems.length) return { error: problems.join('；') };
  return { patch: { caseId: caseId!, ...fields } };
}

/** Parse the whole file; every bad line is reported (not just the first) and a repeated case id counts as bad. */
export function parseUpdateFile(text: string): { items: FileItem[]; errors: LineError[] } {
  const items: FileItem[] = [];
  const errors: LineError[] = [];
  const firstLine = new Map<number, number>();
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const line = index + 1;
    const { patch, error } = parseLine(raw);
    if (error || !patch) { errors.push({ line, message: error ?? '无法解析' }); return; }
    const earlier = firstLine.get(patch.caseId);
    if (earlier !== undefined) { errors.push({ line, message: `用例 ${patch.caseId} 与第 ${earlier} 行重复` }); return; }
    firstLine.set(patch.caseId, line);
    items.push({ line, raw, patch });
  });
  return { items, errors };
}

// ── sending ───────────────────────────────────────────────────────────────

const isRateLimited = (e: any): boolean => e?.status === 429 || e?.code === 429;
const isMissingEndpoint = (e: any): boolean => e?.status === 404 || e?.code === 404;

const failAll = (batch: BatchPatch[], message: string, code?: number): Outcome[] =>
  batch.map((p) => ({ caseId: p.caseId, success: false, ...(code !== undefined ? { code } : {}), message }));

/** Pairs the server's per-item results with the request by position; any mismatch fails the whole batch. */
function toOutcomes(batch: BatchPatch[], data: any): Outcome[] {
  const results: any[] | undefined = data?.results;
  const aligned = Array.isArray(results) && results.length === batch.length
    && results.every((r, i) => r?.caseId === undefined || r.caseId === null || Number(r.caseId) === batch[i].caseId);
  if (!aligned) {
    const got = Array.isArray(results) ? `${results.length} 条` : '无结果';
    return failAll(batch, `服务端返回的结果与请求不符（请求 ${batch.length} 条，返回 ${got}），请查看用例后重试`);
  }
  return results!.map((r, i): Outcome => ({
    caseId: batch[i].caseId,
    success: r.success === true,
    ...(r.code != null ? { code: Number(r.code) } : {}),
    ...(r.message != null ? { message: String(r.message) } : {}),
  }));
}

async function sendOne(batch: BatchPatch[], log: (m: string) => void): Promise<Outcome[] | 'unsupported'> {
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await apiClient.post('/qc/test/cases/batch-update', { items: batch }, { timeout: BATCH_TIMEOUT_MS });
      return toOutcomes(batch, data);
    } catch (e: any) {
      if (isMissingEndpoint(e)) return 'unsupported';
      if (!isRateLimited(e)) return failAll(batch, e instanceof Error ? e.message : String(e), typeof e?.code === 'number' ? e.code : undefined);
      if (attempt >= MAX_RETRIES) return failAll(batch, `被限流（429），已重试 ${MAX_RETRIES} 次仍失败`, 429);
      const seconds = Math.min(e.retryAfterSeconds ?? DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS);
      log(`被限流（429），${seconds} 秒后重试（第 ${attempt + 1}/${MAX_RETRIES} 次）`);
      await timer.sleep(seconds * 1000);
    }
  }
}

/**
 * Send `patches` in order, 200 per request. A 429 waits as told and resends that batch (3 times at most, then the
 * batch fails); a 404 means the server has no batch endpoint and stops there. `onBatch` sees each finished batch.
 */
export async function sendBatches(
  patches: BatchPatch[],
  log: (message: string) => void,
  onBatch: (outcomes: Outcome[], offset: number) => void = () => undefined,
): Promise<SendResult> {
  const outcomes: Outcome[] = [];
  for (let offset = 0; offset < patches.length; offset += MAX_BATCH) {
    const done = await sendOne(patches.slice(offset, offset + MAX_BATCH), log);
    if (done === 'unsupported') return { outcomes, unsupported: true };
    outcomes.push(...done);
    onBatch(done, offset);
  }
  return { outcomes, unsupported: false };
}

export const batchCount = (n: number): number => Math.ceil(n / MAX_BATCH);

/** `[code] message`, or just the message when the server gave no code. */
export const describeOutcome = (o: Outcome): string => `${o.code !== undefined ? `[${o.code}] ` : ''}${o.message ?? '未知错误'}`;
