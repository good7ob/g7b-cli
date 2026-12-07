/**
 * Pure helpers for `good7ob prd import-structure`: parse docs/prd (requirement index + FP/RP
 * tables) and map onto the backend's Feature / Function Point / Rule Point enums. The write itself
 * is done by the server (`POST /forge/structuring/import`, see importPayload.ts). Kept free of
 * apiClient so it can be unit tested.
 */

import fs from 'fs';
import path from 'path';
import { extractDocVersion } from './docInfo';

/** New name first; the legacy name is still accepted (g7b #1496). */
export const INDEX_FILES = ['prd-0000-requirement-index.md', 'prd-0000-good7ob-requirement-index.md'];
/** forge_feature.name / forge_function_point.name are VARCHAR(100). */
export const NAME_MAX = 100;

export const FP_TYPES = ['Create', 'Read', 'Update', 'Delete', 'Query', 'Search', 'Filter', 'Import', 'Export', 'Batch',
  'Rule', 'Workflow', 'Integration', 'Notification', 'Report', 'Permission', 'AI', 'Other'];
export const RP_TYPES = ['Input', 'Output', 'Validation', 'Data', 'Error Handling', 'Audit', 'Business Rule', 'Permission',
  'State', 'Notification', 'UI Behavior', 'Workflow', 'Integration', 'Security', 'Performance', 'Other'];
const RP_TYPE_ALIASES: Record<string, string> = { Report: 'Output', Query: 'Output', 'Input/Output': 'Input' };

type IndexStatus = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'SKIP';
const INDEX_FP_STATUS: Record<IndexStatus, string> = { DONE: 'Completed', IN_PROGRESS: 'In Progress', TODO: 'Draft', SKIP: 'On Hold' };
const VERIFIED_FP_STATUS: Record<string, string> = { DONE: 'Completed', PARTIAL: 'In Progress', TODO: 'Ready' };
const RP_IMPL_STATUSES = ['TODO', 'DONE', 'UNVERIFIED'];

export interface IndexRow { featureId: string; featureName: string; funId: string; desc: string; status: IndexStatus; prdLink?: string }
export interface PrdRp { rpId: string; text: string; type: string; line: number; section?: string }
export interface PrdFp { funId: string; fpType?: string; rps: PrdRp[]; line: number; section?: string; file?: string }
/** RP rows the parser saw but does not import; always reported, never dropped silently. funId is set when a whole FP block is skipped. */
export interface SkippedRps { file?: string; line: number; funId?: string; rpIds: string[]; reason: string }
export interface ParsedStructure {
  rows: IndexRow[]; prdFps: PrdFp[]; /** PRD file (relative path) → document version */ versions: Record<string, string | undefined>;
  skipped?: SkippedRps[];
  /** Files whose 文档信息 has no 版本 row, so `versions` holds the highest history version instead. */
  versionFallbacks?: string[];
}
export interface Verified { fpStatus: Record<string, string>; rpImplStatus: Record<string, string> }

export interface DesiredRp { key: string; statement: string; rpType: string; implStatus: string }
export interface DesiredFp { key: string; name: string; fpType: string; description?: string; status: string; rps: DesiredRp[] }
export interface DesiredFeature { key: string; name: string; fps: DesiredFp[] }

const unescapePipes = (s: string) => s.replace(/\\\|/g, '|').trim();

// ── parsing ──────────────────────────────────────────────────────────────

const INDEX_ROW = /^\|\s*(MOD-\d+-SUB-\d+)\s*\|\s*([^|]+?)\s*\|\s*`?(fun-[\w-]+)`?\s*\|\s*(.+?)\s*\|\s*(TODO|IN_PROGRESS|DONE|SKIP)\s*\|\s*(?:\[[^\]]*\]\(([^)]*)\))?/;

export function parseIndex(md: string): IndexRow[] {
  const seen = new Set<string>();
  return md.split('\n').filter((line) => /^\|\s*MOD-\d+-SUB-\d+\s*\|/.test(line)).map((line) => {
    const m = line.match(INDEX_ROW);
    if (!m) throw new Error(`需求索引行无法解析: ${line}`);
    if (seen.has(m[3])) throw new Error(`需求索引中 ${m[3]} 重复出现`);
    seen.add(m[3]);
    return { featureId: m[1], featureName: m[2].trim(), funId: m[3], desc: unescapePipes(m[4]), status: m[5] as IndexStatus, prdLink: m[6] };
  });
}

const SUMMARY_HEADER = /^\|\s*FP ID\s*\|\s*名称\s*\|\s*类型\s*\|/;
const SUMMARY_ROW = /^\|\s*`(fun-[\w-]+)`\s*\|[^|]*\|\s*([^|]+?)\s*\|/;
const FP_ID_LINE = /^\*\*FP ID\*\*\s*[：:]\s*`(fun-[\w-]+)`/;
/** Lines that open an FP section. Older PRDs (user-story layout, no `## FP-` heading) use the last three. */
const FP_ANCHORS = [
  FP_ID_LINE,
  /^(?:\*\*)?需求\s?ID(?:\*\*)?\s*[：:]\s*`(fun-[\w-]+)`/, // 需求ID: `fun-x` / **需求 ID**：`fun-x`
  /^#{3,6}\s+Rule Points\s*·\s*`(fun-[\w-]+)`/, // #### Rule Points · `fun-x` 名称
  /^#{3,6}\s+`?(fun-[\w-]+)`?\s*[：:]/, // #### fun-x：名称
];
/**
 * `#### Rule Points（`fun-x` 补充，FP 定义见 prd-0055）`: RPs added to an FP that another PRD owns. Skipped: the server
 * attributes an FP to the PRD that last wrote it and marks a PRD's vanished nodes 已移除 on sync, so sending the FP
 * from two files would move its owner back and forth.
 */
const SUPPLEMENT = /^#{3,6}\s+Rule Points\s*[（(]\s*`(fun-[\w-]+)`\s*补充(?:[^）)]*?(prd-\d{4}))?/;
/** `| RP ID | 规则 | 类型 |` tables (no 复杂度 column); their rows are read only under such a header. */
const RP3_HEADER = /^\|\s*RP\s?ID\s*\|\s*规则\s*\|\s*类型\s*\|\s*$/;
const RP3_ROW = /^\|\s*`(rp-[\w-]+)`\s*\|(.+)\|([^|]+)\|\s*$/;
/** Any table row starting with an RP code; one that RP_ROW cannot read is reported. rp-xxx-… are format examples. */
const RP_LIKE_ROW = /^\|\s*`?(rp-[\w-]+?-\d{3,})`?\s*\|/;
const PLACEHOLDER_RP = /^rp-x+-/;
const fpAnchor = (line: string) => FP_ANCHORS.map((re) => line.match(re)?.[1]).find(Boolean);
// Greedy rule text so an escaped "\|" inside it stays in the text; the last two cells are type + complexity.
const RP_ROW = /^\|\s*`(rp-[\w-]+)`\s*\|(.+)\|([^|]+)\|[^|]*\|\s*$/;

/**
 * One PRD file → its FP sections (FP anchor line + Rule Points rows), fpType from the FP summary table.
 * RP rows it does not import (supplement blocks, unreadable rows) are appended to `skipped`.
 */
export function parsePrd(md: string, skipped: SkippedRps[] = []): PrdFp[] {
  const types = new Map<string, string>();
  const fps: PrdFp[] = [];
  let current: PrdFp | undefined;
  let supplement: SkippedRps | undefined;
  let threeCol = false;
  let inSummary = false;
  let h1: string | undefined;
  let h2: string | undefined;
  const lines = md.split('\n');
  lines.forEach((line, i) => {
    if (/^#\s/.test(line)) { h1 = line.replace(/^#\s+/, '').trim(); h2 = undefined; }
    if (/^##\s/.test(line)) { h2 = line.replace(/^##\s+/, '').trim(); current = undefined; supplement = undefined; inSummary = false; }
    if (SUMMARY_HEADER.test(line)) { inSummary = true; return; }
    if (inSummary) {
      const s = line.match(SUMMARY_ROW);
      if (s) { types.set(s[1], s[2].trim()); return; }
      if (!line.startsWith('|')) inSummary = false;
    }
    if (RP3_HEADER.test(line)) { threeCol = true; return; }
    if (!line.startsWith('|')) threeCol = false;
    const section = [h1, h2].filter(Boolean).join(' > ') || undefined;
    const sup = line.match(SUPPLEMENT);
    if (sup) {
      current = undefined;
      supplement = { line: i + 1, funId: sup[1], rpIds: [], reason: `补充到${sup[2] ? ` ${sup[2]} ` : '其他 PRD '}定义的 FP，按 FP 所在 PRD 导入，此处跳过` };
      skipped.push(supplement);
      return;
    }
    const funId = fpAnchor(line);
    if (funId) { current = { funId, rps: [], line: i + 1, section }; supplement = undefined; fps.push(current); return; }
    const rp = line.match(threeCol ? RP3_ROW : RP_ROW);
    if (rp && supplement) { supplement.rpIds.push(rp[1]); return; }
    if (rp) {
      if (!current) throw new Error(`第 ${i + 1} 行 ${rp[1]} 不在任何 FP 小节内`);
      current.rps.push({ rpId: rp[1], text: unescapePipes(rp[2]), type: rp[3].trim(), line: i + 1, section });
      return;
    }
    const like = line.match(RP_LIKE_ROW);
    if (like && !PLACEHOLDER_RP.test(like[1])) {
      skipped.push({ line: i + 1, rpIds: [like[1]], reason: `表格行格式无法识别（应为 | RP | 规则 | 类型 | 复杂度 |${current ? `，所在 FP ${current.funId}` : ''}），已跳过` });
    }
  });
  return fps.map((fp) => ({ ...fp, fpType: types.get(fp.funId) }));
}

const semverKey = (v: string) => v.split('.').map(Number).reduce((acc, n) => acc * 1000 + n, 0);

/** Highest x.y.z in the version-history table (rows look like `| 1.0.5 | 2026-10-03 | ... |`), or undefined. */
export function parseDocVersion(md: string): string | undefined {
  const versions = md.split('\n')
    .map((line) => line.match(/^\|\s*(\d+\.\d+\.\d+)\s*\|\s*\d{4}-\d{2}-\d{2}\s*\|/)?.[1])
    .filter((v): v is string => !!v);
  return versions.sort((a, b) => semverKey(b) - semverKey(a))[0];
}

function listMarkdown(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '_templates' || e.name.startsWith('.') ? [] : listMarkdown(p);
    return e.name.endsWith('.md') && e.name !== '三层结构改造方案.md' ? [p] : [];
  });
}

export function loadStructure(prdDir: string, onlyFiles?: Set<string>): ParsedStructure {
  const indexPath = INDEX_FILES.map((f) => path.join(prdDir, f)).find((p) => fs.existsSync(p));
  if (!indexPath) throw new Error(`找不到需求索引: ${path.join(prdDir, INDEX_FILES[0])}（旧名 ${INDEX_FILES[1]} 也不存在）`);
  const rows = parseIndex(fs.readFileSync(indexPath, 'utf8'));
  const prdFps: PrdFp[] = [];
  const versions: Record<string, string | undefined> = {};
  const skipped: SkippedRps[] = [];
  const versionFallbacks: string[] = [];
  for (const file of listMarkdown(prdDir).sort()) {
    const rel = path.relative(prdDir, file);
    if (onlyFiles && !onlyFiles.has(rel) && !onlyFiles.has(path.basename(rel))) continue;
    const md = fs.readFileSync(file, 'utf8');
    if (!hasFpSections(md)) continue;
    let fps: PrdFp[];
    const fileSkipped: SkippedRps[] = [];
    try { fps = parsePrd(md, fileSkipped); } catch (e) { throw new Error(`${rel}: ${e instanceof Error ? e.message : e}`); }
    prdFps.push(...fps.map((fp) => ({ ...fp, file: rel })));
    skipped.push(...fileSkipped.map((s) => ({ ...s, file: rel })));
    // owner 2026-12-07: the platform version is the document's 文档信息 version, the same one import-file sends
    const info = extractDocVersion(md);
    versions[rel] = info ?? parseDocVersion(md);
    if (!info) versionFallbacks.push(rel);
  }
  const deduped = dropEmptyDuplicates(prdFps);
  return { rows, prdFps: deduped.kept, versions, skipped: [...skipped, ...deduped.skipped], versionFallbacks };
}

/**
 * An FP may appear in two files only when one of them has no RP rows (e.g. prd-0047 kept its FP headings after
 * being merged into prd-0020): the one with RPs wins and the empty ones are reported. Anything else is an error.
 */
function dropEmptyDuplicates(fps: PrdFp[]): { kept: PrdFp[]; skipped: SkippedRps[] } {
  const byFun = new Map<string, PrdFp[]>();
  fps.forEach((fp) => byFun.set(fp.funId, [...(byFun.get(fp.funId) ?? []), fp]));
  const dropped = [...byFun.entries()].filter(([, same]) => same.length > 1).flatMap(([funId, same]) => {
    const withRps = same.filter((fp) => fp.rps.length);
    if (withRps.length !== 1) throw new Error(`${funId} 同时出现在 ${same.map((fp) => fp.file).join(' 和 ')}`);
    return same.filter((fp) => fp !== withRps[0]).map((fp) => ({ fp, home: withRps[0].file }));
  });
  return {
    kept: fps.filter((fp) => !dropped.some((d) => d.fp === fp)),
    skipped: dropped.map(({ fp, home }) => ({ file: fp.file, line: fp.line, funId: fp.funId, rpIds: [],
      reason: `同一 FP 在 ${home} 有 RP 定义，此处没有 RP，跳过` })),
  };
}

const hasFpSections = (md: string) => /^## FP-/m.test(md) || md.split('\n').some((l) => !!fpAnchor(l) || SUPPLEMENT.test(l));

export const skippedWarnings = (parsed: ParsedStructure) => (parsed.skipped ?? []).map((s) =>
  `${s.file ?? ''}:${s.line}  ${s.funId ? `${s.funId}${s.rpIds.length ? `（${s.rpIds.length} 个 RP：${s.rpIds.join(', ')}）` : ''}` : s.rpIds.join(', ')}  ${s.reason}`);

export function parseVerified(raw: unknown): Verified {
  const bad = (m: string) => new Error(`--verified JSON 格式不正确: ${m}`);
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(raw)) throw bad('根节点必须是对象');
  if (!isObj(raw.fpStatus)) throw bad('缺少对象字段 fpStatus（{ "fun-...": "DONE"|"PARTIAL"|"TODO" }）');
  if (raw.rpImplStatus !== undefined && !isObj(raw.rpImplStatus)) throw bad('rpImplStatus 必须是对象');
  const check = (obj: Record<string, unknown>, field: string, allowed: string[]) => Object.entries(obj).forEach(([k, v]) => {
    if (!allowed.includes(v as string)) throw bad(`${field}["${k}"] = ${JSON.stringify(v)}，应为 ${allowed.join('|')}`);
  });
  const rpImplStatus = (raw.rpImplStatus ?? {}) as Record<string, unknown>;
  check(raw.fpStatus, 'fpStatus', Object.keys(VERIFIED_FP_STATUS));
  check(rpImplStatus, 'rpImplStatus', RP_IMPL_STATUSES);
  return { fpStatus: raw.fpStatus as Record<string, string>, rpImplStatus: rpImplStatus as Record<string, string> };
}

// ── mapping ──────────────────────────────────────────────────────────────

/** undefined = the PRD declares no (known) type; callers omit it so the server keeps the existing value (g7b #1496). */
export const mapFpType = (t?: string): string | undefined => (t && FP_TYPES.includes(t) ? t : undefined);
export const mapRpType = (t?: string) => (t && RP_TYPES.includes(t) ? t : RP_TYPE_ALIASES[t ?? ''] ?? 'Other');

export function fpStatusFor(funId: string, indexStatus: IndexStatus, v?: Verified): string {
  const s = v?.fpStatus[funId];
  return s ? VERIFIED_FP_STATUS[s] : INDEX_FP_STATUS[indexStatus];
}

/** Only RPs under a verified FP carry a verdict (unlisted ones there are DONE); otherwise undeclared → undefined, server keeps its value. */
export function rpImplStatusFor(funId: string, rpId: string, v?: Verified): string | undefined {
  return v?.fpStatus[funId] ? v.rpImplStatus[rpId] ?? 'DONE' : undefined;
}

/** Truncate to max UTF-16 units without splitting a surrogate pair; the leading id token always survives. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const chars = Array.from(s);
  while (chars.join('').length > max - 1) chars.pop();
  return `${chars.join('')}…`;
}

export function buildDesired(parsed: ParsedStructure, verified?: Verified):
  { features: DesiredFeature[]; warnings: string[]; skipped: { fps: number; rps: number } } {
  const prdByFun = new Map(parsed.prdFps.map((fp) => [fp.funId, fp]));
  const indexed = new Set(parsed.rows.map((r) => r.funId));
  const rpIds = new Set(parsed.prdFps.flatMap((fp) => fp.rps.map((rp) => rp.rpId)));
  const notIndexed = parsed.prdFps.filter((fp) => !indexed.has(fp.funId));
  const skippedBlocks = parsed.skipped ?? [];
  const skipped = {
    fps: notIndexed.length + skippedBlocks.filter((s) => s.funId).length,
    rps: notIndexed.reduce((n, fp) => n + fp.rps.length, 0) + skippedBlocks.reduce((n, s) => n + s.rpIds.length, 0),
  };
  const warnings = [
    ...skippedWarnings(parsed),
    ...notIndexed.map((fp) => `PRD 中的 ${fp.funId} 不在需求索引里，已跳过（含 ${fp.rps.length} 个 RP）`),
    ...Object.keys(verified?.fpStatus ?? {}).filter((id) => !indexed.has(id)).map((id) => `--verified fpStatus 中的 ${id} 不在需求索引里`),
    ...Object.keys(verified?.rpImplStatus ?? {}).filter((id) => !rpIds.has(id)).map((id) => `--verified rpImplStatus 中的 ${id} 在 PRD 中找不到`),
  ];

  const features = new Map<string, DesiredFeature>();
  for (const row of parsed.rows) {
    if (!features.has(row.featureId)) {
      features.set(row.featureId, { key: row.featureId, name: clip(`${row.featureId} ${row.featureName}`, NAME_MAX), fps: [] });
    }
    const prd = prdByFun.get(row.funId);
    features.get(row.featureId).fps.push({
      key: row.funId,
      name: clip(`${row.funId} ${row.desc}`, NAME_MAX),
      fpType: mapFpType(prd?.fpType) ?? 'Other',
      description: row.prdLink ? `来源：docs/prd/${row.prdLink.replace(/^\.\//, '')}` : undefined,
      status: fpStatusFor(row.funId, row.status, verified),
      rps: (prd?.rps ?? []).map((rp) => ({
        key: rp.rpId,
        statement: `${rp.rpId} ${rp.text}`,
        rpType: mapRpType(rp.type),
        implStatus: rpImplStatusFor(row.funId, rp.rpId, verified) ?? 'TODO',
      })),
    });
  }
  return { features: [...features.values()], warnings, skipped };
}

export function summarize(features: DesiredFeature[]) {
  const tally = (values: string[]) => values.reduce<Record<string, number>>((acc, v) => ({ ...acc, [v]: (acc[v] ?? 0) + 1 }), {});
  const fps = features.flatMap((f) => f.fps);
  const rps = fps.flatMap((fp) => fp.rps);
  return {
    features: features.length, fps: fps.length, rps: rps.length,
    fpStatus: tally(fps.map((fp) => fp.status)),
    rpImplStatus: tally(rps.map((rp) => rp.implStatus)),
  };
}
