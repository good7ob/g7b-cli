/**
 * The two batch entry points of `qc testcase` (good7ob 生产任务 #15): `update <ids...>` with several ids and
 * `update-batch <file>`. Parsing and sending live in testcaseBatch.ts; this file prints and sets the exit code.
 */

import fs from 'fs';
import { batchCount, BatchPatch, describeOutcome, FileItem, MAX_BATCH, Outcome, parseCaseIds, parseUpdateFile, patchFromOptions, sendBatches, UNSUPPORTED_MESSAGE } from './testcaseBatch';
import { UpdateOptions } from './testcaseUpdate';

export interface UpdateRow {
  id: string;
  caseNo?: string;
  ok: boolean;
  code?: number;
  error?: string;
}

interface RunFlags {
  dryRun?: boolean;
  json?: boolean;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function bail(label: string, e: unknown): never {
  console.error(`✗ ${label}:`, message(e));
  process.exit(1);
}

const summary = (outcomes: Outcome[]): string => {
  const ok = outcomes.filter((o) => o.success).length;
  return `共 ${outcomes.length} 条：成功 ${ok}，失败 ${outcomes.length - ok}`;
};

/**
 * `update <id> <id> ...`: one patch for every id, sent in batches. Returns the rows plus the ids still to be
 * updated one by one (all of them when the server has no batch endpoint), or null after a dry run.
 */
export async function updateMany(ids: string[], o: UpdateOptions & RunFlags): Promise<{ rows: UpdateRow[]; rest: string[]; batched: boolean } | null> {
  let patches: BatchPatch[];
  try {
    const patch = patchFromOptions(o);
    patches = parseCaseIds(ids).map((caseId) => ({ ...patch, caseId }));
  } catch (e) {
    return bail('参数错误', e);
  }
  if (o.dryRun) {
    const { caseId: _id, ...patch } = patches[0];
    const text = `将更新 ${patches.length} 条用例（分 ${batchCount(patches.length)} 批，每批最多 ${MAX_BATCH} 条）：${JSON.stringify(patch)}`;
    if (o.json) console.log(JSON.stringify({ dryRun: true, count: patches.length, batches: batchCount(patches.length), patch }));
    else console.log(`○ ${text}（--dry-run，未发送）`);
    return null;
  }

  const rows: UpdateRow[] = [];
  const { outcomes, unsupported } = await sendBatches(patches, (m) => console.error(m), (done) => {
    for (const r of done) {
      const row: UpdateRow = { id: String(r.caseId), ok: r.success, ...(r.code !== undefined ? { code: r.code } : {}), ...(r.success ? {} : { error: r.message ?? '未知错误' }) };
      rows.push(row);
      if (o.json) continue;
      if (r.success) console.log(`✓ ${r.caseId} 已更新`);
      else console.error(`✗ ${r.caseId} 更新失败: ${describeOutcome(r)}`);
    }
  });
  if (unsupported) {
    console.error(`${UNSUPPORTED_MESSAGE}，改为逐条更新`);
    return { rows, rest: patches.slice(outcomes.length).map((p) => String(p.caseId)), batched: false };
  }
  if (!o.json) console.log(`\n${summary(outcomes)}`);
  return { rows, rest: [], batched: true };
}

/** `update-batch <file>`: JSON Lines in, one result per line out; exit code 1 when anything failed. */
export async function updateFromFile(file: string, o: RunFlags & { failedFile?: string }): Promise<void> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    return bail('读取文件失败', e);
  }
  const { items, errors } = parseUpdateFile(text);
  if (errors.length) {
    errors.forEach((e) => console.error(`✗ 第 ${e.line} 行: ${e.message}`));
    console.error(`\n共 ${errors.length} 行有误，已全部不发送；改好后重试`);
    return process.exit(1);
  }
  if (!items.length) return bail('没有可更新的条目', '文件里没有内容（每行一条 JSON，如 {"id":123,"status":"Active"}）');
  if (o.dryRun) {
    console.log(`共 ${items.length} 条，校验通过，将分 ${batchCount(items.length)} 批发送（每批最多 ${MAX_BATCH} 条），未发送（--dry-run）`);
    return;
  }

  const outcomes: Outcome[] = [];
  const { outcomes: sent, unsupported } = await sendBatches(items.map((i) => i.patch), (m) => console.error(m), (done, offset) => {
    done.forEach((r, i) => {
      if (o.json) return;
      const where = `第 ${items[offset + i].line} 行 用例 ${r.caseId}`;
      if (r.success) console.log(`✓ ${where} 已更新`);
      else console.error(`✗ ${where} 失败: ${describeOutcome(r)}`);
    });
  });
  outcomes.push(...sent);
  if (unsupported) {
    console.error(`✗ ${UNSUPPORTED_MESSAGE}，没有发送任何更新；等服务端升级后用同一个文件重试`);
    items.slice(sent.length).forEach((i) => outcomes.push({ caseId: i.patch.caseId, success: false, message: UNSUPPORTED_MESSAGE }));
  }

  const failedItems: FileItem[] = items.filter((_, i) => !outcomes[i].success);
  if (o.failedFile) {
    try {
      fs.writeFileSync(o.failedFile, failedItems.map((i) => `${i.raw}\n`).join(''));
    } catch (e) {
      console.error(`✗ 写入失败文件 ${o.failedFile} 出错:`, message(e));
    }
  }

  if (o.json) {
    console.log(JSON.stringify({
      total: outcomes.length,
      succeeded: outcomes.length - failedItems.length,
      failed: failedItems.length,
      results: outcomes.map((r, i) => ({
        line: items[i].line, caseId: r.caseId, success: r.success,
        ...(r.code !== undefined ? { code: r.code } : {}), ...(r.message !== undefined ? { message: r.message } : {}),
      })),
    }, null, 2));
  } else {
    console.log(`\n${summary(outcomes)}`);
    if (o.failedFile && failedItems.length) console.log(`失败的 ${failedItems.length} 条已按原样写入 ${o.failedFile}，修正后可用它直接重试`);
  }
  if (failedItems.length) process.exit(1);
}
