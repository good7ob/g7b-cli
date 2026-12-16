import { Command } from 'commander';
import * as os from 'os';
import apiClient from '../../services/ApiClient';
import { dash, emit, guarded } from '../../utils/cliHelpers';
import { isTaskSyncInstalled } from '../agent/hooks/install';

/** prd-0192: shown after the identity when neither ~/.claude nor ./.claude has our hooks (local files only). */
export const HOOKS_HINT = '提示：运行 good7ob agent hooks install 让任务状态自动同步';

/** GET /api/v1/me/actor (prd-0092 rp-org-ai-emp-0069): who the configured key acts as — a person or an AI employee. */

export interface Actor {
  actorType?: string | null;
  userId?: number | null;
  channel?: string | null;
  employee?: {
    id?: number | null;
    orgId?: number | null;
    nickname?: string | null;
    mcpRole?: string | null;
    capabilityScope?: { tools?: string[] | null; productIds?: number[] | null } | null;
  } | null;
}

const list = (values: unknown[] | null | undefined, empty: string) => (values?.length ? values.join(', ') : empty);

export function renderActor(a: Actor): string {
  const e = a.employee;
  const lines = [
    `身份:     ${dash(a.actorType)}${e ? '（AI 员工）' : a.actorType === 'USER' ? '（人类用户）' : ''}`,
    `用户 ID:  ${dash(a.userId)}${e ? '（签发人，数据权限沿用其组织身份）' : ''}`,
    `渠道:     ${dash(a.channel)}`,
  ];
  if (e) {
    lines.push(
      'AI 员工:',
      `  ID:     ${dash(e.id)}`,
      `  昵称:   ${dash(e.nickname)}`,
      `  组织:   ${dash(e.orgId)}`,
      `  角色:   ${dash(e.mcpRole)}`,
      `  能力:   ${list(e.capabilityScope?.tools, '（无）')}`,
      `  产品:   ${list(e.capabilityScope?.productIds, '不限')}`
    );
  }
  return lines.join('\n');
}

export function registerWhoamiCommands(program: Command) {
  program
    .command('whoami')
    .description('Who the configured API key acts as: a user, or an AI employee (id, nickname, org, role, capabilities)')
    .option('--json', 'Output as JSON')
    .action((o) =>
      guarded('获取当前身份失败', {}, async () => {
        const actor: Actor = await apiClient.get('/api/v1/me/actor');
        emit(o.json, actor, () => renderActor(actor ?? {}));
        if (!o.json && !isTaskSyncInstalled(os.homedir(), process.cwd())) console.log(HOOKS_HINT);
      }));
}
