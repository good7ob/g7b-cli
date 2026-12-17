/**
 * `good7ob agent hooks install / uninstall / status` (arc-0008 §8.7, api-0004 §6.6): one command puts task status
 * sync in place — Claude Code hooks, the skill, the Codex AGENTS.md block, the repository's project mapping and its git
 * pre-push hook.
 */

import { Command } from 'commander';
import * as os from 'os';
import { InputError, parseId } from '../../../utils/cliHelpers';
import { CLI_VERSION } from '../../../services/version';
import { createBudget } from '../hook/budget';
import { createHookHttp } from '../hook/hookHttp';
import { UNLINKED_HINT } from '../hook/linkGate';
import { RULES_PATH } from '../hook/versionCheck';
import { ACTION_TEXT, HooksDeps, HooksOptions, PartResult, installTaskSync, realHooksDeps, taskSyncStatus, uninstallTaskSync } from './install';

const PART_TEXT: Record<string, string> = {
  claude: 'Claude Code hook',
  skill: 'skill',
  codex: 'Codex AGENTS.md',
  'project-map': '仓库项目映射',
  git: 'git pre-push',
  'git-template': 'git 模板',
};

export const CLI_NAME = /^[A-Za-z0-9._-]+$/;

export function hooksOptions(opts: any): HooksOptions {
  const scope = opts.scope ?? 'user';
  if (scope !== 'user' && scope !== 'project') throw new InputError(`--scope 只能是 user 或 project，收到: ${scope}`);
  const cli = String(opts.cli ?? 'good7ob');
  if (!CLI_NAME.test(cli)) throw new InputError(`--cli 只能是命令名（字母、数字、. _ -），收到: ${cli}`);
  return {
    scope,
    claude: opts.claude !== false,
    codex: opts.codex !== false,
    skill: opts.skill !== false,
    git: opts.git !== false,
    gitTemplate: !!opts.gitTemplate,
    projectId: opts.project !== undefined ? parseId(opts.project, '--project') : undefined,
    cli,
    dryRun: !!opts.dryRun,
    cwd: process.cwd(),
    home: os.homedir(),
  };
}

export function describePart(r: PartResult): string {
  const note = r.note ? `（${r.note}）` : '';
  const version = r.version != null && r.part !== 'project-map' ? `  v${r.version}` : r.version != null ? `  项目 ${r.version}` : '';
  return `${PART_TEXT[r.part] ?? r.part}  ${ACTION_TEXT[r.action]}  ${r.path}${note}${version}`;
}

const toJson = (rows: PartResult[]) => rows.map(({ part, path, action, version, note, snippet }) => ({ part, path, action, version, note, snippet }));

/** rulesVersion of the platform as shown by status, quietly (no ApiClient: it prints and exits on 401 / 426). */
async function platformRulesText(): Promise<string> {
  const budget = createBudget({ deadlineMs: 3000 });
  try {
    const http = createHookHttp();
    if (!http.hasKey()) return '未知（未登录）';
    const rules = await http.get(RULES_PATH, {}, budget);
    return typeof rules?.rulesVersion === 'number' ? String(rules.rulesVersion) : '未知（平台不可达）';
  } catch {
    return '未知（平台不可达）';
  } finally {
    budget.dispose();
  }
}

export function registerHooksCommands(agent: Command, deps: () => HooksDeps = realHooksDeps): void {
  const hooks = agent.command('hooks').description('Task status sync: install / uninstall / check the Claude Code hooks, the skill, the Codex AGENTS.md block and the git pre-push hook');

  const common = (c: Command) =>
    c
      .option('--scope <scope>', 'user (~/.claude, ~/.codex) or project (./.claude, ./AGENTS.md)', 'user')
      .option('--no-claude', 'Leave the Claude Code settings.json alone')
      .option('--no-codex', 'Leave AGENTS.md alone')
      .option('--no-skill', 'Leave the skill alone')
      .option('--no-git', 'Leave the git pre-push hook alone')
      .option('--project <id>', 'Link this repository to a platform project (git config --local good7ob.projectId; default: the `pm project use` project)')
      .option('--cli <name>', 'Command name the hooks run (default good7ob; a dev install uses its own, e.g. good7ob-dev)', 'good7ob')
      .option('--dry-run', 'Only show what would change')
      .option('--json', 'Output as JSON: [{part, path, action, version, note, snippet}]');

  const run = (kind: 'install' | 'uninstall') => (opts: any) => {
    let rows: PartResult[];
    let o: HooksOptions;
    try {
      o = hooksOptions(opts);
      rows = kind === 'install' ? installTaskSync(o, deps()) : uninstallTaskSync(o, deps());
    } catch (e) {
      console.error(e instanceof InputError ? `✗ 参数错误: ${e.message}` : `✗ ${kind === 'install' ? '安装' : '卸载'}失败: ${(e as Error).message}`);
      process.exit(1);
    }
    if (opts.json) console.log(JSON.stringify(toJson(rows), null, 2));
    else {
      if (o.dryRun) console.log('[dry-run] 未写入任何文件');
      rows.forEach((r) => {
        console.log(describePart(r));
        if (r.snippet) console.log(`\n${r.snippet}`);
      });
      // a user-level hook only signals in linked repositories (12-16 decision): say so where it matters
      if (kind === 'install' && o.scope === 'user' && rows.find((r) => r.part === 'project-map')?.action === 'skipped') console.log(UNLINKED_HINT);
    }
    if (rows.some((r) => r.action === 'failed')) process.exit(1);
  };

  common(hooks.command('install').description('Install task status sync (idempotent: an unchanged part is reported as such)'))
    .option('--git-template', 'Also put the pre-push hook into repositories created or cloned later (global init.templateDir); it stays silent until they are linked')
    .action(run('install'));
  common(hooks.command('uninstall').description('Remove only what install added; files and directories it created are deleted again')).action(run('uninstall'));

  hooks
    .command('status')
    .description('Show each part (installed / absent / outdated), the CLI version and the platform rulesVersion')
    .option('--scope <scope>', 'user or project', 'user')
    .option('--cli <name>', 'Command name the hooks run', 'good7ob')
    .option('--json', 'Output as JSON: [{part, path, action, version, note, snippet}]')
    .action(async (opts) => {
      let rows: PartResult[];
      try {
        rows = taskSyncStatus(hooksOptions(opts), deps());
      } catch (e) {
        console.error(e instanceof InputError ? `✗ 参数错误: ${e.message}` : `✗ 读取状态失败: ${(e as Error).message}`);
        process.exit(1);
      }
      if (opts.json) return console.log(JSON.stringify(toJson(rows), null, 2));
      rows.forEach((r) => console.log(describePart(r)));
      console.log(`CLI 版本: ${CLI_VERSION}  平台规则版本: ${await platformRulesText()}`);
    });
}
