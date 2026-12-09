import * as fs from 'fs';
import * as path from 'path';
import { TextDecoder } from 'util';
import apiClient from '../../services/ApiClient';
import { InputError, describeError } from '../../utils/cliHelpers';

/** Design document types the backend accepts (DesignDocs.TYPES); `ui` is not one of them. */
export const DOC_TYPES = ['arc', 'api', 'db', 'other'] as const;
export const DOC_STATUSES = ['draft', 'reviewing', 'published', 'archived'] as const;

const DOC_NO = /^(db|api|arc|other)-\d{4,9}$/;

export function parseDocNo(raw: string): string {
  const docNo = raw.trim();
  if (!DOC_NO.test(docNo)) {
    throw new InputError(`docNo 格式应为 <类型>-<编号>，如 arc-0003 / api-0012 / db-0001 / other-0002，收到: ${raw}`);
  }
  return docNo;
}

// fatal: invalid bytes throw instead of silently becoming U+FFFD; ignoreBOM: a BOM stays in the text, so what is sent is what is on disk
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The file as the exact UTF-8 string to send: no trim, no newline conversion, BOM kept.
 * A missing / unreadable / empty / non-UTF-8 file (or one with a NUL, which PostgreSQL cannot store) stops before any request.
 */
export function readMarkdown(file: string): string {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new InputError(`文件不存在: ${resolved}`);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(resolved);
  } catch (e) {
    throw new InputError(`无法读取 --file ${resolved}: ${e instanceof Error ? e.message : e}`);
  }
  if (bytes.length === 0) throw new InputError(`文件为空: ${resolved}`);
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    throw new InputError(`文件不是合法的 UTF-8: ${resolved}`);
  }
  if (text.includes('\u0000')) throw new InputError(`文件含 NUL 字符，平台无法保存: ${resolved}`);
  return text;
}

/** One version of a design document as the detail endpoint returns it. */
export interface DocVersion {
  versionLabel?: string | null;
  contentMd?: string | null;
}

/**
 * The body "in force" for a document: the draft / reviewing version while it is being worked on, otherwise the
 * published one (a published document's detail may carry no draft).
 */
export function currentVersion(doc: { status?: string; draftVersion?: DocVersion | null; publishedVersion?: DocVersion | null }): DocVersion | null {
  const working = doc.status === 'draft' || doc.status === 'reviewing';
  return (working ? doc.draftVersion ?? doc.publishedVersion : doc.publishedVersion ?? doc.draftVersion) ?? null;
}

function firstDifference(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * After a create / update: GET the document again and compare its body with the local text, strictly (===).
 * Anything else than an identical body throws; the message always names the document, which exists by then.
 */
export async function verifyReadback(detailUrl: string, docNo: string, local: string): Promise<void> {
  let stored: string | null | undefined;
  try {
    stored = currentVersion(await apiClient.get(detailUrl))?.contentMd;
  } catch (e) {
    throw new Error(`文档 ${docNo} 已保存，但读回校验失败，读回请求出错：${describeError(e)}`);
  }
  if (stored === local) return;
  const how = typeof stored === 'string'
    ? `本地 ${local.length} 个字符，平台 ${stored.length} 个字符，首个差异在第 ${firstDifference(local, stored)} 个字符`
    : '读回结果里没有正文';
  throw new Error(`文档 ${docNo} 已保存，但读回校验失败：平台上的正文与本地文件不一致（${how}）。用 good7ob design get ${docNo} --out <file> 取回核对`);
}
