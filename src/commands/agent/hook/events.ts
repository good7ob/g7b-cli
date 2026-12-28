/**
 * The three Claude Code session hooks (arc-0008 §8.3), as functions of their stdin and injected deps:
 *   session-start  prune old state → (held: renew) | (link gate → recognise env / branch → start) + version check
 *   prompt         held: renew, a different task named → hint only (DD4) | link gate → env / prompt / branch → start
 *   session-end    held: end without a result (releases the lease, never changes the status), forget the state
 * A user-level hook only signals in a linked repository (12-16 decision, TS-113, linkGate.ts). The result is the text
 * injected into the session; errors only reach the log (the shell in index.ts never fails the agent).
 */

import { NO_SCOPE_HINT, syncScope } from '../../pm/task/ref';
import { ClientInfo, IdSource, SignalResult, SignalTrigger, clientInfo, describeSignal, isSuccessOutcome, taskLabel } from '../../../services/taskSync';
import { session10Of } from '../../../services/session';
import { BY_NO_CAP_MS, Budget } from './budget';
import { HookHttp } from './hookHttp';
import { HookScope, UNLINKED_HINT, UNLINKED_PROJECT_HINT, UnlinkedHintStore, linkState } from './linkGate';
import { TaskRef, pickTaskRef, refsFromBranch, refsFromEnv, refsFromPrompt } from './refs';
import { SessionStateStore, SessionTask } from './sessionState';
import { installedSkillVersion, loadRules, versionNotice } from './versionCheck';

export interface SessionStartInput { session_id?: string; cwd?: string; source?: string }
export interface PromptInput { session_id?: string; cwd?: string; prompt?: string }
export interface SessionEndInput { session_id?: string; cwd?: string; reason?: string }

export interface HookDeps {
  http: HookHttp;
  budget: Budget;
  store: SessionStateStore;
  env: NodeJS.ProcessEnv;
  home: string;
  now(): number;
  gitBranch(cwd: string): string | undefined;
  gitProjectId(cwd: string): number | undefined;
  /** git rev-parse --show-toplevel; undefined outside a repository */
  repoRoot(cwd: string): string | undefined;
  /** from the command line --scope (default user) */
  scope: HookScope;
  hints: UnlinkedHintStore;
  configured: { projectId?: number; orgId?: number };
  rulesFile: string;
  cliVersion: string;
  upgrade: string;
}

export interface HookOutcome {
  additionalContext?: string;
  taskId?: number | null;
  outcome?: string;
  err?: string;
}

type HookEventName = 'SessionStart' | 'UserPromptSubmit' | 'SessionEnd';

const startPath = (id: number) => `/progress/tasks/${id}/agent-exec/start`;
const endPath = (id: number) => `/progress/tasks/${id}/agent-exec/end`;

export function renderHookStdout(eventName: 'SessionStart' | 'UserPromptSubmit', ctx: string | undefined): string {
  if (!ctx) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: eventName, additionalContext: ctx } });
}

function sessionOf(input: { session_id?: string }, env: NodeJS.ProcessEnv): string {
  const sid = (env.G7B_SESSION_ID ?? '').trim() || String(input.session_id ?? '').trim();
  return sid ? session10Of(sid) : '';
}

export function errText(e: any): string {
  if (e?.kind === 'exhausted') return 'budget exhausted';
  const kind = e?.kind ?? 'error';
  const code = e?.code != null && e.code !== e?.status ? ` ${e.code}` : '';
  const status = e?.status != null ? ` ${e.status}` : '';
  return `${kind}${status}${code}${kind === 'error' && e?.message ? ` ${e.message}` : ''}`;
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join('\n') || undefined;

const refLabel = (r: TaskRef) => (r.kind === 'no' ? `#${r.no}` : `#${r.id}`);
const refArg = (r: TaskRef) => (r.kind === 'no' ? r.no : String(r.id));

function client(d: HookDeps, cwd: string): ClientInfo {
  return clientInfo(d.cliVersion, installedSkillVersion(cwd, d.home));
}

function endHint(taskId: number): string {
  return `完成时请运行 good7ob agent end ${taskId} --done --summary "<交付了什么>"；卡住时 good7ob agent end ${taskId} --blocked "<原因>"`;
}

/**
 * A branch (arc R1) or a `#N` in free prompt text is a weak hint: naming no task of yours stays silent.
 * Env and a task link are explicit and still say so.
 */
const weakSource = (s: IdSource) => s === 'BRANCH' || s === 'PROMPT';

/** Context for a start signal that did not start the task. */
function ignoredText(s: SignalResult, idSource: IdSource): string | undefined {
  if (s.reason === 'STATUS_NOT_ALLOWED' && s.fromStatus === 'completed') return `任务 ${taskLabel(s)} 已完成，请确认任务号`;
  if (weakSource(idSource) && s.reason === 'NOT_FOUND') return undefined;
  return describeSignal(s);
}

export const outcomeText = (s: SignalResult) => `${s.outcome}${s.reason ? `/${s.reason}` : ''}`;

/**
 * FAILED = the server hit an internal error on a HOOK signal (HTTP 200 since backend 12-16, a 500 before): a passing
 * fault, handled exactly like a request that threw. Only the log says so; nothing is injected and nothing is decided
 * about the task, unlike IGNORED. Undefined for every other outcome.
 */
function failedSignal(s: SignalResult | undefined, taskId: number): HookOutcome | undefined {
  return s?.outcome === 'FAILED' ? { taskId, outcome: outcomeText(s), err: 'signal FAILED' } : undefined;
}

/** Resolves the ref (display number → id via by-no) and sends the HOOK start signal. */
async function startFrom(
  ref: TaskRef,
  ctx: { sid: string; cwd: string; gitProject: number | undefined; type: 'SESSION' | 'PROMPT'; hookEvent: HookEventName; branch?: string },
  d: HookDeps
): Promise<HookOutcome> {
  let taskId: number;
  let displayNo: string | null = null;
  if (ref.kind === 'id') {
    taskId = ref.id;
  } else {
    const scope = syncScope(ctx.gitProject, d.configured, d.env);
    if (!scope) return { additionalContext: NO_SCOPE_HINT, outcome: 'NO_SCOPE' };
    let task: any;
    try {
      task = await d.http.get('/progress/tasks/by-no', { no: ref.no, ...scope }, d.budget, BY_NO_CAP_MS);
    } catch (e: any) {
      const notFound = e?.kind === 'biz' || (e?.kind === 'http' && e?.status === 404);
      return {
        additionalContext: notFound && !weakSource(ref.idSource) ? `任务 #${ref.no} 不存在或无权编辑，请确认任务号` : undefined,
        outcome: notFound ? 'NOT_FOUND' : undefined,
        err: errText(e),
      };
    }
    taskId = Number(task?.id);
    if (!Number.isFinite(taskId) || taskId <= 0) return { outcome: 'NOT_FOUND', err: 'by-no 没有返回任务' };
    displayNo = task?.taskNo != null ? String(task.taskNo) : ref.no;
  }

  const trigger: SignalTrigger = { type: ctx.type, idSource: ref.idSource, ref: ref.raw, hookEvent: ctx.hookEvent };
  if (ref.idSource === 'BRANCH' && ctx.branch) trigger.branch = ctx.branch;
  let r: any;
  try {
    r = await d.http.post(startPath(taskId), { sessionId: ctx.sid, source: 'HOOK', trigger, client: client(d, ctx.cwd) }, d.budget);
  } catch (e) {
    // an old server (1001 for the new fields) or the network: never an error in the session, only the log
    return { taskId, err: errText(e) };
  }
  const signal: SignalResult | undefined = r?.signal;
  const at = new Date(d.now()).toISOString();
  if (!signal) {
    // old server: it took the call as a plain start; remember it so session-end releases the lease
    d.store.write(ctx.sid, { taskId, displayNo, startedAt: at, renewedAt: at });
    return { taskId, outcome: 'NO_SIGNAL' };
  }
  const failed = failedSignal(signal, taskId);
  if (failed) return failed;
  if (!isSuccessOutcome(signal.outcome)) {
    return { additionalContext: ignoredText(signal, ref.idSource), taskId, outcome: outcomeText(signal) };
  }
  const id = signal.taskId ?? taskId;
  d.store.write(ctx.sid, { taskId: id, displayNo: signal.taskNo ?? displayNo, startedAt: at, renewedAt: at });
  return { additionalContext: `${describeSignal(signal)}\n${endHint(id)}`, taskId: id, outcome: signal.outcome };
}

/**
 * RENEW of the held task. `dropped` = the server says it is no longer ours (IGNORED): the state is forgotten. A FAILED
 * renewal keeps it, so session-end still sends the end signal.
 */
async function renew(held: SessionTask, sid: string, cwd: string, hookEvent: HookEventName, d: HookDeps): Promise<HookOutcome & { dropped?: boolean }> {
  const trigger: SignalTrigger = { type: hookEvent === 'UserPromptSubmit' ? 'PROMPT' : 'SESSION', hookEvent };
  try {
    const r = await d.http.post(startPath(held.taskId), { sessionId: sid, source: 'HOOK', trigger, client: client(d, cwd) }, d.budget);
    const signal: SignalResult | undefined = r?.signal;
    const failed = failedSignal(signal, held.taskId);
    if (failed) return failed;
    if (signal && !isSuccessOutcome(signal.outcome)) {
      d.store.remove(sid);
      return { taskId: held.taskId, outcome: outcomeText(signal), dropped: true };
    }
    d.store.write(sid, { ...held, renewedAt: new Date(d.now()).toISOString() });
    return { taskId: held.taskId, outcome: signal?.outcome ?? 'NO_SIGNAL' };
  } catch (e) {
    return { taskId: held.taskId, err: errText(e) };
  }
}

/**
 * Not linked (no local project link, no Runner task), user- or project-level hook alike (N6): nothing is sent, the
 * log says UNLINKED, one hint per repository per day.
 */
function unlinked(cwd: string, d: HookDeps): HookOutcome {
  const root = d.repoRoot(cwd);
  const text = d.scope === 'project' ? UNLINKED_PROJECT_HINT : UNLINKED_HINT;
  const hint = root && d.hints.shouldHint(root, d.now()) ? text : undefined;
  return { additionalContext: hint, outcome: 'UNLINKED' };
}

function manyText(refs: TaskRef[]): string {
  return `提示词里出现了 ${refs.map(refLabel).join('、')} 共 ${refs.length} 个任务，请确认任务号：确定本次做哪个后运行 good7ob agent start <任务>`;
}

function sameTask(held: SessionTask, r: TaskRef): boolean {
  return r.kind === 'id' ? r.id === held.taskId : held.displayNo != null && r.no === held.displayNo;
}

export async function onSessionStart(i: SessionStartInput, d: HookDeps): Promise<HookOutcome> {
  const cwd = i.cwd || process.cwd();
  const sid = sessionOf(i, d.env);
  try {
    d.store.prune(d.now());
  } catch {
    /* best effort */
  }
  if (!sid) return { err: 'no session id' };
  // 12-16 review M2: local git first, then the start signal, the rules last (capped), so the signal gets the budget
  let held = d.store.read(sid);
  // M3: a runner session handed another task (GOOD7OB_TASK_ID) does not go on with the old one
  const envRef = refsFromEnv(d.env.GOOD7OB_TASK_ID)[0];
  if (held && envRef && !sameTask(held, envRef)) {
    d.store.remove(sid);
    held = undefined;
  }
  // N9: one `git config` per event, and only when needed (a held session that renews never asks)
  let project: { id: number | undefined } | undefined;
  const gitProjectOnce = () => (project ??= { id: d.gitProjectId(cwd) }).id;
  if (!held && linkState(d.scope, d.env, gitProjectOnce()) === 'unlinked') return unlinked(cwd, d);

  let o: HookOutcome | undefined;
  if (held) {
    // resume / compact: the session goes on with its task
    const r = await renew(held, sid, cwd, 'SessionStart', d);
    if (!r.dropped) o = r;
    // the held task is gone: from here on this is an unheld session, so the link gate applies again
    else if (linkState(d.scope, d.env, gitProjectOnce()) === 'unlinked') return unlinked(cwd, d);
  }
  if (!o) {
    const gitProject = gitProjectOnce();
    const branch = d.gitBranch(cwd);
    const pick = pickTaskRef([refsFromEnv(d.env.GOOD7OB_TASK_ID), refsFromBranch(branch)]);
    if (pick.status === 'none') o = {};
    else if (pick.status === 'many') o = { additionalContext: manyText(pick.refs), outcome: 'MANY' };
    else o = await startFrom(pick.ref, { sid, cwd, gitProject, type: 'SESSION', hookEvent: 'SessionStart', branch }, d);
  }

  let rulesErr: unknown;
  const rules = await loadRules(d.http, d.budget, d.rulesFile, d.now(), (e) => (rulesErr = e));
  const notice = versionNotice(rules, d.cliVersion, installedSkillVersion(cwd, d.home), d.upgrade);
  // TS-42: a rules request that failed (budget used up, platform unreachable) is a failure line in the log,
  // unless the signal already logged its own error; it never reaches the session
  const err = o.err ?? (rulesErr == null ? undefined : (rulesErr as any)?.kind === 'exhausted' ? 'budget exhausted' : `rules ${errText(rulesErr)}`);
  return { ...o, additionalContext: join(o.additionalContext, notice), ...(err ? { err } : {}) };
}

export async function onPrompt(i: PromptInput, d: HookDeps): Promise<HookOutcome> {
  const cwd = i.cwd || process.cwd();
  const sid = sessionOf(i, d.env);
  if (!sid) return { err: 'no session id' };
  const prompt = String(i.prompt ?? '');
  const held = d.store.read(sid);
  if (held) {
    const r = await renew(held, sid, cwd, 'UserPromptSubmit', d);
    if (!r.dropped) {
      // DD4: naming another task never switches by itself
      const named = pickTaskRef([refsFromPrompt(prompt)]);
      if (named.status === 'one' && !sameTask(held, named.ref)) {
        const cur = held.displayNo ? `#${held.displayNo}` : `#${held.taskId}`;
        return {
          ...r,
          additionalContext: `本会话正在做 ${cur}；提示词提到了 ${refLabel(named.ref)}。要切换请先运行 good7ob agent end ${held.taskId}，再运行 good7ob agent start ${refArg(named.ref)}`,
        };
      }
      return r;
    }
  }
  const gitProject = d.gitProjectId(cwd);
  if (linkState(d.scope, d.env, gitProject) === 'unlinked') return unlinked(cwd, d);
  const fromEnv = refsFromEnv(d.env.GOOD7OB_TASK_ID);
  const fromPrompt = fromEnv.length ? [] : refsFromPrompt(prompt);
  const branch = fromEnv.length || fromPrompt.length ? undefined : d.gitBranch(cwd);
  const pick = pickTaskRef([fromEnv, fromPrompt, refsFromBranch(branch)]);
  if (pick.status === 'none') return {};
  if (pick.status === 'many') return { additionalContext: manyText(pick.refs), outcome: 'MANY' };
  return startFrom(pick.ref, { sid, cwd, gitProject, type: 'PROMPT', hookEvent: 'UserPromptSubmit', branch }, d);
}

export async function onSessionEnd(i: SessionEndInput, d: HookDeps): Promise<HookOutcome> {
  const cwd = i.cwd || process.cwd();
  const sid = sessionOf(i, d.env);
  if (!sid) return { err: 'no session id' };
  const held = d.store.read(sid);
  if (!held) return {};
  d.store.remove(sid);
  try {
    const r = await d.http.post(
      endPath(held.taskId),
      { sessionId: sid, source: 'HOOK', trigger: { type: 'SESSION', hookEvent: 'SessionEnd' }, client: client(d, cwd) },
      d.budget
    );
    return failedSignal(r?.signal, held.taskId) ?? { taskId: held.taskId, outcome: r?.signal?.outcome ?? 'NO_SIGNAL' };
  } catch (e) {
    return { taskId: held.taskId, err: errText(e) };
  }
}
