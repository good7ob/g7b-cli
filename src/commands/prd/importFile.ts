import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import apiClient from '../../services/ApiClient';

function extractTitle(md: string, filePath: string): string {
  const m = md.match(/^#\s+(.+)$/m);
  if (m) return m[1].trim();
  return path.basename(filePath, path.extname(filePath));
}

/** `| 文档编号 | PRD-good7ob-0004 |` -> `prd-0004`; undefined when the info table has no such row. */
export function extractPrdNo(md: string): string | undefined {
  const line = md.split('\n').find((l) => l.includes('文档编号'));
  const m = line?.match(/PRD(?:-[A-Za-z0-9_]+)*?-(\d+)/i);
  return m ? `prd-${m[1].padStart(4, '0')}` : undefined;
}

const SEMVER = /^\d+\.\d+\.\d+$/;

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

export function registerImportFileCommand(prdCommand: Command) {
  prdCommand
    .command('import-file')
    .description('把本地 PRD markdown 文件导入为平台上一个新的 PRD 会话（可在 /forge/prd 查看和编辑）')
    .argument('<file>', '本地 .md 文件路径')
    .option('--title <title>', '会话标题（默认从文件第一个 # 标题提取）')
    .option('--lang <language>', '文档语言（zh/en/ja）', 'zh')
    .option('--product-id <id>', '关联到的产品 ID（在 /forge/prd 用产品筛选器可查到）')
    .option('--prd-no <no>', 'PRD 编号（如 prd-0004，必须同时给 --product-id；默认从文档「文档编号」行自动提取）')
    .option('--version <x.y.z>', '平台文档版本（按编号导入时生效；默认取文档「文档信息」里的「版本」行）')
    .option('--json', '输出 JSON')
    .action(async (file: string, o) => {
      if (o.version !== undefined && !SEMVER.test(o.version)) {
        console.error(`✗ 参数错误: --version 必须是 x.y.z 形式（如 1.0.13）: ${o.version}`);
        process.exit(1);
      }
      const filePath = path.resolve(file);
      if (!fs.existsSync(filePath)) {
        console.error(`✗ 文件不存在: ${filePath}`);
        process.exit(1);
      }
      const content = fs.readFileSync(filePath, 'utf8');
      const title = o.title || extractTitle(content, filePath);

      let prdNo: string | undefined = o.prdNo;
      if (prdNo && !o.productId) {
        console.error('✗ 参数错误: --prd-no 需要同时指定 --product-id');
        process.exit(1);
      }
      if (!prdNo) {
        prdNo = extractPrdNo(content);
        if (prdNo && !o.productId) {
          console.error(`⚠ 文档编号 ${prdNo} 未传 --product-id，按旧方式导入为新会话（不按编号去重）`);
          prdNo = undefined;
        }
      }

      // The server takes a version only on the (product, prdNo) path; the legacy import always writes v1.
      if (o.version && !prdNo) {
        console.error('✗ 参数错误: --version 只在按编号导入时生效，需要 --product-id（以及 --prd-no 或文档里的「文档编号」行）');
        process.exit(1);
      }
      const docVersion = prdNo && !o.version ? extractDocVersion(content) : undefined;
      const version: string | undefined = o.version ?? docVersion;
      const versionSource = o.version ? '--version' : '取自文档信息';
      if (prdNo && !version) {
        console.error('⚠ 文档「文档信息」里没有找到「版本」行，未传版本：平台新建时记 1.0.0，重导时把微版本 +1');
      }

      try {
        const result = await apiClient.post('/forge/prd/import', {
          title,
          content,
          language: o.lang,
          productId: o.productId ? Number(o.productId) : undefined,
          prdNo,
          ...(version ? { version } : {}),
        });

        if (o.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        console.log(`✓ 导入成功`);
        if (result.prdId) console.log(`  PRD ID:   ${result.prdId}`);
        if (result.prdNo) console.log(`  PRD 编号: ${result.prdNo}`);
        if (result.version) console.log(`  版本:     ${result.version}${version ? `（${versionSource}）` : '（平台生成）'}`);
        if (result.unchanged) {
          console.log('  内容未变，未新增版本');
          if (version) console.log(`  ⚠ 平台版本没有改成 ${version}：内容未变时服务端不处理版本号`);
        }
        console.log(`  会话 ID:  ${result.sessionId}`);
        console.log(`  文档 ID:  ${result.documentId}`);
        console.log(`  标题:     ${result.title}`);
        console.log(`  查看:     ${result.viewUrl || `（在 good7ob 平台 /forge/prd 搜索"${title}"）`}`);
      } catch (e: any) {
        console.error('✗ 导入失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });
}
