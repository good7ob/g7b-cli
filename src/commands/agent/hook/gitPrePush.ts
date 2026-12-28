/**
 * `agent hook git-pre-push <remote> <url>` (arc-0008 §8.9, api-0004 §6.2.1 K1): the refs git is about to push, one
 * PUSHED code event per branch that may name a task, one line on stderr per task. The task numbers are the server's to
 * parse; `mightHaveTaskRef` (refs.ts) only decides whether there is anything to send. Only a repository linked with
 * `git config --local good7ob.projectId` sends: the hook can also come from the git template, and a runner's
 * GOOD7OB_TASK_ID does not count here (12-16 decision: no git hook for repositories the runner clones).
 */

import { spawnSync } from 'child_process';
import { SignalResult, clientInfo, describeSignal, taskLabel } from '../../../services/taskSync';
import { HookDeps, HookOutcome, errText, outcomeText } from './events';
import { mightHaveTaskRef, subjectRefs } from './refs';
import { installedSkillVersion } from './versionCheck';

export interface PushLine { localRef: string; localSha: string; remoteRef: string; remoteSha: string }
export interface PushCommit { sha: string; subject: string; committedAt: string }
export interface GitPrePushArgs { remote: string; url?: string; stdin: string; cwd: string }
export type GitPrePushDeps = HookDeps & { readCommits: typeof readCommits; stderr(line: string): void };

export const CODE_EVENTS_PATH = '/progress/code-events';
export const NO_TASK_HINT = '本次推送未关联任务，可在分支名或提交信息中写 g7b #编号';
export const ZERO_SHA = /^0+$/;
/** K1's limit on what one event carries, and how many commits are looked at to find them. */
const MAX_COMMITS = 50;
const MAX_READ = 500;
/** One `git log`; the push waits for it, so no more than a part of the budget. */
export const GIT_LOG_CAP_MS = 800;
/** With one of these the next branch would fail the same way. */
const PLATFORM_DOWN = new Set(['timeout', 'exhausted', 'network', 'auth', 'upgrade']);

const HEADS = 'refs/heads/';

/** The local branch; for `HEAD:x` or `<sha>:x` the remote one; undefined when no branch is pushed (a tag). */
function branchOf(l: PushLine): string | undefined {
  if (l.remoteRef.startsWith('refs/tags/')) return undefined;
  const ref = [l.localRef, l.remoteRef].find((r) => r.startsWith(HEADS));
  return ref?.slice(HEADS.length);
}

/** git's stdin, `<local ref> <local sha> <remote ref> <remote sha>` per ref, without deletions and tags. */
export function parsePushLines(stdin: string): PushLine[] {
  const out: PushLine[] = [];
  for (const raw of stdin.split('\n')) {
    const m = /^(.+) ([0-9a-f]+) (\S+) ([0-9a-f]+)\r?$/.exec(raw); // the local ref may have spaces: HEAD@{1 day ago}
    if (!m || ZERO_SHA.test(m[2])) continue;
    const l = { localRef: m[1], localSha: m[2], remoteRef: m[3], remoteSha: m[4] };
    if (branchOf(l)) out.push(l);
  }
  return out;
}

/** DD20: the repository's name only, never its host, path or the credentials in its URL. */
export function repoNameOf(url: string | undefined, remote: string): string {
  const raw = (url || remote).trim();
  const scheme = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i;
  const where = scheme.test(raw) ? raw.replace(scheme, '').replace(/[?#].*$/, '') : raw.replace(/^[^/\\:]*:/, '');
  const parts = where.split(/[\\/]+/).filter(Boolean);
  if (parts[parts.length - 1] === '.git') parts.pop();
  const name = (parts.pop() ?? '').split(/[@:]/).pop()!.replace(/\.git$/, '');
  if (name && !/^\.+$/.test(name)) return name.slice(0, 100);
  return url && url !== remote ? remote.slice(0, 100) : 'repo';
}

/**
 * `git log` arguments for the commits nobody has pushed anywhere yet: not on any remote, nor below the old tip of the
 * target branch (a push to a bare URL leaves no remote-tracking ref). Comparing with the target remote alone would
 * report other people's commits when upstream, or main, is merged and pushed on to a fork or a branch, and start their
 * tasks; the cost is that pushing the same commits to a second remote reports only what the branch name says, after
 * the first push has reported them.
 */
export function commitRange(line: PushLine): string[] {
  const from = ZERO_SHA.test(line.remoteSha) ? line.localSha : `${line.remoteSha}..${line.localSha}`;
  return ['log', '--format=%H%x09%cI%x09%s', from, '--not', '--remotes', '-n', String(MAX_READ)];
}

/** The pushed commits, oldest first (the first one naming a task is when its work began, rp-pm-sync-0032). */
export function readCommits(cwd: string, line: PushLine, timeoutMs: number): PushCommit[] {
  const log = (l: PushLine) => {
    if (timeoutMs <= 0) return undefined;
    const r = spawnSync('git', ['-c', 'log.showSignature=false', '-c', 'i18n.logOutputEncoding=UTF-8', ...commitRange(l), '--'], {
      cwd,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, // a partial clone must not go to the network here
    });
    return r.error ? undefined : r;
  };
  let r = log(line);
  // a forced push over commits never fetched: the range cannot be read, take it as a new branch
  if (r && r.status !== 0 && !ZERO_SHA.test(line.remoteSha)) r = log({ ...line, remoteSha: '0' });
  if (!r || r.status !== 0) throw new Error('git log failed');
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [sha, committedAt, ...subject] = row.split('\t');
      return { sha, committedAt, subject: subject.join('\t') };
    })
    .reverse();
}

const MAX_SUBJECT = 300;
const MAX_BRANCH = 255;
/** `#165`, `#41-5`: the whole number, as the server reads it. */
const TASK_NUMBER = /#\d+(?:-\d+)?/g;

/**
 * A subject within the limit. A task number across the cut goes as a whole: half of `#165` is `#16`, somebody else's
 * task, and the server cannot see that it was cut.
 */
export function clipSubject(subject: string): string {
  if (subject.length <= MAX_SUBJECT) return subject;
  let end = MAX_SUBJECT;
  for (const m of subject.matchAll(TASK_NUMBER)) {
    const at = m.index ?? 0;
    if (at < MAX_SUBJECT && at + m[0].length > MAX_SUBJECT) end = at;
  }
  return subject.slice(0, end).replace(/[\ud800-\udbff]$/, '');
}

/**
 * A branch name within the limit that still names the same task. The number is read from the start of the last segment
 * (refs.ts), so that is the part to keep: cutting the end could halve the number, or make a middle segment the last.
 */
export function clipBranch(branch: string): string {
  if (branch.length <= MAX_BRANCH) return branch;
  const last = branch.slice(branch.lastIndexOf('/') + 1);
  const kept = last.length >= MAX_BRANCH ? last.slice(0, MAX_BRANCH) : branch.slice(-MAX_BRANCH).replace(/^[\udc00-\udfff]/, '').replace(/^\/+/, '');
  return kept.replace(/[\ud800-\udbff]$/, '');
}

/**
 * The commits worth sending: those whose subject names a task (DD20: other titles are nobody's business), at most 50.
 * The first commit naming each task stays in any case, as the server takes the start time from it.
 */
export function commitsToSend(commits: PushCommit[]): PushCommit[] {
  const named = commits
    .filter((c) => /^[0-9a-f]{40}$/.test(c.sha))
    .map((c) => ({ ...c, subject: clipSubject(c.subject) }))
    .filter((c) => subjectRefs(c.subject).length > 0);
  if (named.length <= MAX_COMMITS) return named;
  const seen = new Set<string>();
  const first = new Set(named.filter((c) => subjectRefs(c.subject).filter((r) => !seen.has(r) && seen.add(r)).length > 0));
  const kept = new Set([...first, ...named.filter((c) => !first.has(c))].slice(0, MAX_COMMITS));
  return named.filter((c) => kept.has(c));
}

/** The request body, within K1's limits (a longer branch or a SHA-256 id would have the whole event refused). */
export function codeEventBody(o: { branch: string; repo: string; projectId: number; commits: PushCommit[]; pushedAt: string; client: ReturnType<typeof clientInfo> }): Record<string, unknown> {
  return {
    kind: 'PUSHED',
    projectId: o.projectId,
    repo: { name: o.repo },
    branch: clipBranch(o.branch),
    pushedAt: o.pushedAt,
    commits: commitsToSend(o.commits),
    client: o.client,
  };
}

export function describePushResult(r: SignalResult): string {
  const text =
    r.outcome === 'ADVANCED' ? `${taskLabel(r)} 已转进行中` : r.outcome === 'ALREADY' ? `${taskLabel(r)} 已在进行中` : describeSignal(r);
  // the server's text goes to a terminal: no control characters
  // eslint-disable-next-line no-control-regex
  return `good7ob：${text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')}`;
}

export async function onGitPrePush(args: GitPrePushArgs, d: GitPrePushDeps): Promise<HookOutcome> {
  const projectId = d.gitProjectId(args.cwd);
  if (projectId === undefined) return { outcome: 'UNLINKED' };
  const lines = parsePushLines(args.stdin);
  if (!lines.length) return { outcome: 'NO_BRANCH' };

  const repo = repoNameOf(args.url, args.remote);
  const pushedAt = new Date(d.now()).toISOString();
  const client = clientInfo(d.cliVersion, installedSkillVersion(args.cwd, d.home));
  const results: SignalResult[] = [];
  let err: string | undefined;
  let news = false; // new commits, or a name the server looked at: something the hint could be about
  for (const line of lines) {
    const branch = branchOf(line)!;
    let commits: PushCommit[] = [];
    try {
      commits = d.readCommits(args.cwd, line, d.budget.timeoutFor(GIT_LOG_CAP_MS));
    } catch (e) {
      err ??= (e as Error).message; // the branch name alone can still name the task
    }
    news = news || commits.length > 0;
    if (!mightHaveTaskRef(branch, commits.map((c) => c.subject))) continue;
    try {
      const r = await d.http.post(CODE_EVENTS_PATH, codeEventBody({ branch, repo, projectId, commits, pushedAt, client }), d.budget);
      news = true;
      if (Array.isArray(r?.results)) results.push(...r.results);
      else err ??= 'no results';
    } catch (e) {
      err ??= errText(e);
      if (PLATFORM_DOWN.has((e as { kind?: string })?.kind ?? '')) break;
    }
  }

  if (!results.length) {
    if (err) return { err };
    if (news) d.stderr(`good7ob：${NO_TASK_HINT}`);
    return { outcome: 'NO_TASK' };
  }
  // FAILED is a passing fault of the server: only the log says so, as for the session hooks
  for (const text of new Set(results.filter((r) => r.outcome !== 'FAILED').map(describePushResult))) d.stderr(text);
  if (results.some((r) => r.outcome === 'FAILED')) err ??= 'signal FAILED';
  const ids = new Set(results.map((r) => r.taskId));
  return {
    ...(ids.size === 1 ? { taskId: results[0].taskId } : {}),
    outcome: [...new Set(results.map(outcomeText))].join(','),
    ...(err ? { err } : {}),
  };
}
