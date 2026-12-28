import { spawnSync } from 'child_process';
import apiClient from '../../../services/ApiClient';
import configService from '../../../services/ConfigService';
import { InputError, parseId } from '../../../utils/cliHelpers';

/**
 * g7b #3274 (api-0190 §7.1): a task ref like `1600-3` (parent task number + sub-task sequence) is not an internal
 * id. `get` / `update` / `delete` turn it into one through GET /progress/tasks/by-no; a bare number stays the
 * internal id and never reaches by-no.
 */
const DISPLAY_NO_REF = /^#?(\d+-\d+)$/;

export interface RefOptions {
  org?: string;
  project?: string;
}

export type RefScope = { orgId: number } | { projectId: number };

export function isDisplayNoRef(ref: string): boolean {
  return DISPLAY_NO_REF.test(ref);
}

/**
 * Which organization the number is unique in: --org, or --project (its organization), else the current project
 * (GOOD7OB_PROJECT_ID, then `pm project use`), else the current organization (GOOD7OB_ORG_ID, then `config set org-id`).
 */
export function pickScope(
  options: RefOptions,
  configured: { projectId?: number; orgId?: number },
  env: NodeJS.ProcessEnv = process.env
): RefScope {
  if (options.org !== undefined && options.project !== undefined) {
    throw new InputError('--org 与 --project 只能二选一');
  }
  if (options.org !== undefined) return { orgId: parseId(options.org, '--org') };
  if (options.project !== undefined) return { projectId: parseId(options.project, '--project') };
  const project = env.GOOD7OB_PROJECT_ID ?? configured.projectId;
  if (project !== undefined) return { projectId: parseId(String(project), 'GOOD7OB_PROJECT_ID') };
  const org = env.GOOD7OB_ORG_ID ?? configured.orgId;
  if (org !== undefined) return { orgId: parseId(String(org), 'GOOD7OB_ORG_ID') };
  throw new InputError(
    '任务号只在组织内唯一，需要知道组织：请加 --org <组织号> 或 --project <项目号>，' +
      '或先运行 `good7ob pm project use <id>`'
  );
}

/** What the command works on: the internal id, plus the task when by-no already returned it. */
export interface ResolvedTask {
  id: string;
  task?: any;
}

export async function resolveTaskRef(ref: string, options: RefOptions): Promise<ResolvedTask> {
  const match = DISPLAY_NO_REF.exec(ref);
  if (!match) return { id: ref };
  const scope = pickScope(options, { projectId: configService.get('projectId'), orgId: configService.get('orgId') });
  const task = await apiClient.get('/progress/tasks/by-no', { no: match[1], ...scope });
  return { id: String(task.id), task };
}

/** One stderr line naming the task a display number resolved to, so a write never lands on a guessed task. */
export function describeResolved(ref: string, resolved: ResolvedTask): string | undefined {
  const t = resolved.task;
  if (!t) return undefined;
  return `ℹ ${ref} → 任务 ${t.id}「${t.name}」（项目 ${t.projectId}）`;
}

/**
 * prd-0192 (arc-0008 §8.2): the platform project this repository is linked to, from the repository's own config
 * (`git config --local good7ob.projectId`, written by `agent hooks install --project`). A global / system value does
 * not count. Not a repository, no git, a timeout or a non-number → undefined.
 */
export function gitProjectId(cwd: string, timeoutMs = 1000): number | undefined {
  try {
    const r = spawnSync('git', ['config', '--local', '--get', 'good7ob.projectId'], { cwd, timeout: timeoutMs, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || r.error) return undefined;
    const v = String(r.stdout ?? '').trim();
    return /^\d{1,18}$/.test(v) && Number(v) > 0 ? Number(v) : undefined;
  } catch {
    return undefined;
  }
}

/** Display-number scope for task sync: the repository's project, then pickScope's chain; none → null. */
export function syncScope(
  gitProject: number | undefined,
  configured: { projectId?: number; orgId?: number },
  env: NodeJS.ProcessEnv = process.env
): RefScope | null {
  if (gitProject !== undefined) return { projectId: gitProject };
  try {
    return pickScope({}, configured, env);
  } catch (e) {
    if (e instanceof InputError) return null;
    throw e;
  }
}

export const NO_SCOPE_HINT = '无法确定项目，请运行 good7ob pm project use <id>';

/**
 * `agent start / end` (and `--task`): a bare number is the internal id; `41-5` / `#41-5` goes through by-no with the
 * repository's project first (syncScope). No scope → InputError(NO_SCOPE_HINT), no request.
 */
export async function resolveTaskRefForSync(ref: string, cwd: string = process.cwd()): Promise<ResolvedTask> {
  const raw = String(ref ?? '').trim();
  const match = DISPLAY_NO_REF.exec(raw);
  if (!match) return { id: raw };
  const scope = syncScope(gitProjectId(cwd), { projectId: configService.get('projectId'), orgId: configService.get('orgId') });
  if (!scope) throw new InputError(NO_SCOPE_HINT);
  const task = await apiClient.get('/progress/tasks/by-no', { no: match[1], ...scope });
  return { id: String(task.id), task };
}
