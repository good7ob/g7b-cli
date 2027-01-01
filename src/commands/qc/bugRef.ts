import apiClient from '../../services/ApiClient';
import configService from '../../services/ConfigService';
import { InputError } from '../../utils/cliHelpers';
import { pickScope, RefOptions, RefScope } from '../pm/task/ref';

/**
 * api-0191: a Bug ref is a long id (16+ digits), `BUG-12` (any case) or a bare `12`. GET accepts all three; every
 * write endpoint takes the long id only, so a short number is read first and its `id` is what gets written.
 */
const LONG_ID = /^\d{16,}$/;
const SHORT_NO = /^(?:BUG-)?([1-9]\d{0,14})$/i;

export type BugRef = { kind: 'id'; id: string } | { kind: 'no'; no: number };

export function parseBugRef(raw: string): BugRef {
  const ref = (raw ?? '').trim();
  if (LONG_ID.test(ref)) return { kind: 'id', id: ref };
  const m = SHORT_NO.exec(ref);
  if (m) return { kind: 'no', no: Number(m[1]) };
  throw new InputError(`Bug 标识须是长 ID、BUG-12 或 12，收到: ${raw === '' ? '(空)' : raw}`);
}

/** Where the number is looked up: --org / --project / current project / current org; none of them = my personal space. */
export function bugScope(
  options: RefOptions,
  configured: { projectId?: number; orgId?: number },
  env: NodeJS.ProcessEnv = process.env
): RefScope | Record<string, never> {
  const known = [options.org, options.project, env.GOOD7OB_PROJECT_ID, configured.projectId, env.GOOD7OB_ORG_ID, configured.orgId];
  if (known.every((v) => v === undefined)) return {};
  return pickScope(options, configured, env);
}

export interface ResolvedBug {
  id: string;
  /** The Bug as GET returned it; only present when a short number was looked up. */
  bug?: any;
}

/** The GET that reads a Bug: a long id as is, a short number as BUG-n plus the scope it is looked up in. */
export function bugGetRequest(raw: string, options: RefOptions): { url: string; params?: RefScope } {
  const ref = parseBugRef(raw);
  if (ref.kind === 'id') return { url: `/qc/bugs/${ref.id}` };
  const scope = bugScope(options, { projectId: configService.get('projectId'), orgId: configService.get('orgId') });
  return { url: `/qc/bugs/BUG-${ref.no}`, params: Object.keys(scope).length ? (scope as RefScope) : undefined };
}

export async function resolveBugRef(raw: string, options: RefOptions): Promise<ResolvedBug> {
  const ref = parseBugRef(raw);
  if (ref.kind === 'id') return { id: ref.id };
  const { url, params } = bugGetRequest(raw, options);
  const result = await apiClient.get(url, params);
  const bug = result?.bug ?? result;
  return { id: String(bug.id), bug };
}

/** `BUG-12 (long id)` when the Bug has a number, the long id alone when it does not. */
export function bugLabel(bug: { id?: unknown; displayNo?: string | null } | undefined, id: string): string {
  return bug?.displayNo ? `${bug.displayNo}（${id}）` : id;
}

/** One stderr line naming the Bug a short number resolved to, so a write never lands on a guessed Bug. */
export function describeResolvedBug(raw: string, resolved: ResolvedBug): string | undefined {
  const b = resolved.bug;
  if (!b) return undefined;
  return `ℹ ${raw} → Bug ${resolved.id}「${b.title ?? ''}」（项目 ${b.projectId}）`;
}
