/** Reading the 「文档信息」 table of a PRD markdown file. Pure, shared by import-file and import-structure / sync-structure. */

/** `| 版本 | 1.0.13 |` inside the `## 文档信息…` section -> `1.0.13`; undefined when there is no such row. */
export function extractDocVersion(md: string): string | undefined {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^##\s+文档信息/.test(l)); // also 「文档信息与修订历史」 (prd-0134)
  if (start < 0) return undefined;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end)
    .map((l) => l.match(/^\|\s*版本\s*\|\s*v?(\d+\.\d+\.\d+)\s*\|/)?.[1])
    .find(Boolean);
}
