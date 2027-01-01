import { Command } from 'commander';
import apiClient from '../../services/ApiClient';
import { extractRecords } from '../../utils/extractRecords';
import { fmtDateTime } from '../../utils/cliHelpers';
import { bugGetRequest, bugLabel, describeResolvedBug, resolveBugRef } from './bugRef';

const SEV_ICON: Record<string, string> = {
  blocker: '🔴', critical: '🟠', major: '🟡', minor: '🔵', trivial: '⚪',
};

const STATUS_CN: Record<string, string> = {
  open: '待处理', in_progress: '处理中', resolved: '已修复',
  reopen: '已重开', closed: '已关闭', rejected: '已拒绝',
};

/** 把 `qc bug update` 的命令行选项转成 PUT /qc/bugs/{id} 的请求体，只带用户显式给出的字段。 */
export function buildBugUpdateBody(options: Record<string, string | undefined>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (options.productId) body.productId = parseInt(options.productId, 10);
  if (options.title)     body.title       = options.title;
  if (options.module)    body.moduleName  = options.module;
  if (options.severity)  body.severity    = options.severity;
  if (options.priority)  body.priority    = options.priority;
  if (options.desc)      body.description = options.desc;
  if (options.stage)     body.foundStage  = options.stage;
  if (options.source)    body.sourceType  = options.source;
  return body;
}

const ORG_HELP = 'BUG-12 / 12 写法的查询范围：组织（与 --project 二选一）';
const PROJECT_HELP = 'BUG-12 / 12 写法的查询范围：项目（与 --org 二选一；都不给则用当前项目/组织，再没有就查个人空间）';

/** Resolve the Bug ref of a write command and tell stderr which Bug a short number landed on. */
async function resolveForWrite(ref: string, options: { org?: string; project?: string }) {
  const resolved = await resolveBugRef(ref, options);
  const note = describeResolvedBug(ref, resolved);
  if (note) console.error(note);
  return resolved;
}

export function registerBugCommands(qcCommand: Command) {
  const bugCmd = qcCommand
    .command('bug')
    .description('Bug 追踪 — 创建、列表、详情、修改、状态流转、分配');

  // ── list ──────────────────────────────────────────────────────────────

  bugCmd
    .command('list <project-id>')
    .description('列出项目下的 Bug')
    .option('--status <status>', '按状态筛选（逗号分隔，可多选）')
    .option('--severity <severity>', '按严重度筛选（逗号分隔）')
    .option('--module <module>', '按模块名筛选')
    .option('--keyword <keyword>', '标题关键词搜索')
    .option('-p, --page <num>', '页码', '1')
    .option('-l, --limit <num>', '每页条数', '20')
    .option('--json', '输出 JSON')
    .action(async (projectId, options) => {
      try {
        const body: Record<string, unknown> = {
          projectId: parseInt(projectId),
          pageNum: parseInt(options.page),
          pageSize: parseInt(options.limit),
        };
        if (options.status)   body.statuses   = options.status.split(',');
        if (options.severity) body.severities  = options.severity.split(',');
        if (options.module)   body.moduleName  = options.module;
        if (options.keyword)  body.keyword     = options.keyword;

        const result = await apiClient.post('/qc/bugs/list', body);
        // fix: #4 https://github.com/good7ob/g7b-cli/issues/4
        const bugs: any[] = extractRecords(result);

        if (options.json) { console.log(JSON.stringify(result, null, 2)); return; }
        if (!bugs.length) { console.log('未找到 Bug。'); return; }

        console.log(`\nBug 列表 — 项目 ${projectId}  (共 ${result.total} 条)`);
        console.log('─'.repeat(118));
        console.log(
          'ID'.padEnd(30) +
          '标题'.padEnd(30) +
          '严重度'.padEnd(12) +
          '状态'.padEnd(10) +
          '模块'.padEnd(18) +
          '创建时间'
        );
        console.log('─'.repeat(118));
        bugs.forEach((b: any) => {
          const icon = SEV_ICON[b.severity] ?? ' ';
          console.log(
            (b.displayNo ? `${b.displayNo} ${b.id}` : String(b.id)).padEnd(30) +
            (b.title || '').substring(0, 28).padEnd(30) +
            (icon + ' ' + (b.severity || '')).padEnd(12) +
            (STATUS_CN[b.status] || b.status || '').padEnd(10) +
            (b.moduleName || '-').substring(0, 16).padEnd(18) +
            fmtDateTime(b.createdAt, '-')
          );
        });
        console.log('─'.repeat(118));
        if (result?.total > bugs.length) {
          console.log(`（第 ${options.page} 页，共 ${result.total} 条）`);
        }
        console.log();
      } catch (e) {
        console.error('✗ 获取 Bug 列表失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });

  // ── get ───────────────────────────────────────────────────────────────

  bugCmd
    .command('get <id>')
    .description('查看 Bug 详情（含操作历史）；<id> 可写长 ID、BUG-12 或 12')
    .option('--org <orgId>', ORG_HELP)
    .option('--project <projectId>', PROJECT_HELP)
    .option('--json', '输出 JSON')
    .action(async (id, options) => {
      try {
        const { url, params } = bugGetRequest(id, options);
        const result = await apiClient.get(url, params);
        if (options.json) { console.log(JSON.stringify(result, null, 2)); return; }

        const b: any       = result?.bug ?? result;
        const history: any[] = result?.history ?? [];

        console.log('\n── Bug 详情 ────────────────────────────────────────');
        console.log(`ID:           ${b.id}${b.displayNo ? `  (${b.displayNo})` : ''}`);
        console.log(`标题:         ${b.title}`);
        console.log(`状态:         ${STATUS_CN[b.status] ?? b.status}  (${b.status})`);
        console.log(`严重度:       ${SEV_ICON[b.severity] ?? ''} ${b.severity}   优先级: ${b.priority}`);
        console.log(`产品ID:       ${b.productId || '-'}`);
        console.log(`模块:         ${b.moduleName || '-'}`);
        console.log(`描述:         ${b.description || '-'}`);
        console.log(`负责人ID:     ${b.assignedTo || '-'}`);
        console.log(`开发人员ID:   ${b.developerId || '-'}`);
        console.log(`测试人员ID:   ${b.testerId || '-'}`);
        console.log(`修复次数:     ${b.fixCount ?? 0}   Reopen次数: ${b.reopenCount ?? 0}   验证次数: ${b.verifyCount ?? 0}`);
        console.log(`创建时间:     ${fmtDateTime(b.createdAt, '-')}`);
        if (b.firstResolvedAt) console.log(`首次解决:     ${fmtDateTime(b.firstResolvedAt)}`);
        if (b.finalResolvedAt) console.log(`最终解决:     ${fmtDateTime(b.finalResolvedAt)}`);
        if (b.closedAt)        console.log(`关闭时间:     ${fmtDateTime(b.closedAt)}`);
        if (b.reasonType)      console.log(`原因分类:     ${b.reasonType}`);
        if (b.rootCause)       console.log(`根本原因:     ${b.rootCause}`);

        if (history.length) {
          console.log('\n── 操作历史 ─────────────────────────────────────────');
          history.forEach((h: any) => {
            const arrow = h.oldStatus ? `${h.oldStatus} → ${h.newStatus}` : h.newStatus;
            console.log(`  [${fmtDateTime(h.createdAt)}] ${(h.actionType || '').padEnd(10)} ${arrow}${h.comment ? '  ' + h.comment : ''}`);
          });
        }
        console.log();
      } catch (e) {
        console.error('✗ 获取 Bug 详情失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });

  // ── create ────────────────────────────────────────────────────────────

  bugCmd
    .command('create')
    .description('创建新 Bug')
    .requiredOption('--project-id <id>', '项目 ID')
    .requiredOption('--title <title>', 'Bug 标题')
    .requiredOption('--module <module>', '模块名称')
    .option('--product-id <id>', '所属产品 ID（可选）')
    .option('--severity <severity>', '严重度 (blocker|critical|major|minor|trivial)', 'major')
    .option('--priority <priority>', '优先级 (high|medium|low)', 'medium')
    .option('--desc <desc>', 'Bug 描述')
    .option('--stage <stage>', '发现阶段 (dev_test|sit|uat|production)')
    .option('--source <source>', '来源 (tester|developer|customer|monitor|system|user)')
    .option('--json', '输出 JSON')
    .action(async (options) => {
      try {
        const body: Record<string, unknown> = {
          projectId:  parseInt(options.projectId),
          title:      options.title,
          moduleName: options.module,
          severity:   options.severity,
          priority:   options.priority,
        };
        if (options.productId) body.productId = parseInt(options.productId);
        if (options.desc)   body.description = options.desc;
        if (options.stage)  body.foundStage  = options.stage;
        if (options.source) body.sourceType  = options.source;

        const result = await apiClient.post('/qc/bugs', body);
        if (options.json) { console.log(JSON.stringify(result, null, 2)); return; }
        const bugId = result?.id ?? result?.data?.id;
        const no = result?.displayNo ?? result?.data?.displayNo;
        console.log(`✓ Bug 已创建  ID: ${bugId}${no ? `  (${no})` : ''}  状态: open`);
      } catch (e) {
        console.error('✗ 创建 Bug 失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });

  // ── transition ────────────────────────────────────────────────────────

  bugCmd
    .command('transition <id> <target-status>')
    .description('Bug 状态流转  (in_progress | resolved | closed | reopen | rejected)；<id> 可写长 ID、BUG-12 或 12')
    .option('--org <orgId>', ORG_HELP)
    .option('--project <projectId>', PROJECT_HELP)
    .option('--comment <comment>', '操作说明（打回/拒绝时必填）')
    .option('--reason-type <type>', '原因分类（关闭时必填）')
    .option('--root-cause <cause>', '根本原因（关闭时必填）')
    .option('--assign-to <user-id>', '负责人用户 ID')
    .option('--developer-id <user-id>', '开发人员 ID')
    .option('--json', '输出 JSON')
    .action(async (id, targetStatus, options) => {
      try {
        const body: Record<string, unknown> = { targetStatus };
        if (options.comment)    body.comment    = options.comment;
        if (options.reasonType) body.reasonType = options.reasonType;
        if (options.rootCause)  body.rootCause  = options.rootCause;
        if (options.assignTo)   body.assignedTo = parseInt(options.assignTo);
        if (options.developerId) body.developerId = parseInt(options.developerId);

        const resolved = await resolveForWrite(id, options);
        const result = await apiClient.post(`/qc/bugs/${resolved.id}/transition`, body);
        if (options.json) { console.log(JSON.stringify(result, null, 2)); return; }
        const newStatus = result?.status ?? targetStatus;
        console.log(`✓ Bug ${bugLabel(result?.displayNo ? result : resolved.bug, resolved.id)} 状态已更新 → ${STATUS_CN[newStatus] ?? newStatus}  (${newStatus})`);
      } catch (e) {
        console.error('✗ 状态流转失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });

  // ── update ────────────────────────────────────────────────────────────

  bugCmd
    .command('update <id>')
    .description('修改 Bug 基础信息（含所属产品）；已关闭/已拒绝的 Bug 不可编辑；<id> 可写长 ID、BUG-12 或 12')
    .option('--org <orgId>', ORG_HELP)
    .option('--project <projectId>', PROJECT_HELP)
    .option('--product-id <id>', '所属产品 ID')
    .option('--title <title>', 'Bug 标题')
    .option('--module <module>', '模块名称')
    .option('--severity <severity>', '严重度 (blocker|critical|major|minor|trivial)')
    .option('--priority <priority>', '优先级 (high|medium|low)')
    .option('--desc <desc>', 'Bug 描述')
    .option('--stage <stage>', '发现阶段 (dev_test|sit|uat|production)')
    .option('--source <source>', '来源 (tester|developer|customer|monitor|system|user)')
    .option('--json', '输出 JSON')
    .action(async (id, options) => {
      try {
        const body = buildBugUpdateBody(options);
        if (Object.keys(body).length === 0) {
          console.error('✗ 至少指定一个要修改的字段（如 --product-id）');
          process.exit(1);
        }
        const resolved = await resolveForWrite(id, options);
        const result = await apiClient.put(`/qc/bugs/${resolved.id}`, body);
        if (options.json) { console.log(JSON.stringify(result, null, 2)); return; }
        console.log(`✓ Bug ${bugLabel(result?.displayNo ? result : resolved.bug, resolved.id)} 已更新: ${Object.keys(body).join(', ')}`);
      } catch (e) {
        console.error('✗ 更新 Bug 失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });

  // ── assign ────────────────────────────────────────────────────────────

  bugCmd
    .command('assign <id>')
    .description('分配 Bug 给指定人员；<id> 可写长 ID、BUG-12 或 12')
    .option('--org <orgId>', ORG_HELP)
    .option('--project <projectId>', PROJECT_HELP)
    .option('--assigned-to <user-id>', '负责人用户 ID')
    .option('--developer-id <user-id>', '开发人员 ID')
    .option('--tester-id <user-id>', '测试人员 ID')
    .action(async (id, options) => {
      try {
        const body: Record<string, unknown> = {};
        if (options.assignedTo)  body.assignedTo  = parseInt(options.assignedTo);
        if (options.developerId) body.developerId = parseInt(options.developerId);
        if (options.testerId)    body.testerId    = parseInt(options.testerId);

        const resolved = await resolveForWrite(id, options);
        await apiClient.post(`/qc/bugs/${resolved.id}/assign`, body);
        console.log(`✓ Bug ${bugLabel(resolved.bug, resolved.id)} 已分配`);
      } catch (e) {
        console.error('✗ 分配失败:', e instanceof Error ? e.message : String(e));
        process.exit(1);
      }
    });
}
