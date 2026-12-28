/**
 * `good7ob agent hook session-start | prompt | session-end` — the Claude Code hooks of task status sync — and
 * `git-pre-push`, called by the pre-push hook (arc-0008 §8, api-0004 §6.6). Each reads its stdin, runs within the
 * 3-second budget and always exits 0: a broken platform, a missing key or a bad stdin only reaches
 * `<dataDir>/task-sync/hook.log`, never the session or the push (an exit 2 of UserPromptSubmit would even block the
 * prompt).
 */

import { Command } from 'commander';
import { spawnSync } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import configService from '../../../services/ConfigService';
import { CLI_VERSION, upgradeSteps } from '../../../services/version';
import { gitProjectId } from '../../pm/task/ref';
import { Budget, createBudget, processStartMs } from './budget';
import { HookDeps, HookOutcome, onPrompt, onSessionEnd, onSessionStart, renderHookStdout } from './events';
import { GitPrePushArgs, onGitPrePush, readCommits } from './gitPrePush';
import { createHookHttp } from './hookHttp';
import { HookEvent, appendHookLog } from './hookLog';
import { HookScope, UnlinkedHintStore, projectHookInstalled } from './linkGate';
import { SessionStateStore, taskSyncDir } from './sessionState';
import { StdinRead, readStdinWithin } from './stdin';

/** Reading stdin gets at most this much of the budget (Claude Code writes it at once and closes it). */
export const STDIN_CAP_MS = 1000;

/**
 * Indirection so command-level tests can feed stdin and keep the process. `finish` writes the output and exits 0 once
 * it is flushed, so nothing still pending (an open socket, a lookup's child process) keeps the hook alive past the
 * budget; DNS is in a child process (dnsLookup.ts) because an exit waits for a getaddrinfo of this process.
 */
export const hookIo = {
  readStdin: (budget: Budget): Promise<StdinRead> => readStdinWithin(budget.timeoutFor(STDIN_CAP_MS)),
  finish: (out: string, to: 'stdout' | 'stderr' = 'stdout'): void => {
    process[to].write(out ? `${out}\n` : '', () => process.exit(0));
  },
};

export function parseScope(raw: unknown): HookScope {
  return raw === 'project' ? 'project' : 'user';
}

function git(args: string[], cwd: string, timeoutMs: number): string | undefined {
  if (timeoutMs <= 0) return undefined;
  try {
    const r = spawnSync('git', args, { cwd, timeout: timeoutMs, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || r.error) return undefined;
    return String(r.stdout ?? '').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The real deps of one hook run; the budget starts at process start. */
export function realHookDeps(_event: HookEvent, scope: HookScope): HookDeps {
  const budget = createBudget({ t0Ms: processStartMs() });
  const gitTimeout = () => budget.timeoutFor(300);
  return {
    http: createHookHttp(),
    budget,
    store: new SessionStateStore(),
    env: process.env,
    home: os.homedir(),
    now: Date.now,
    gitBranch: (cwd) => git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd, gitTimeout()),
    gitProjectId: (cwd) => (gitTimeout() > 0 ? gitProjectId(cwd, gitTimeout()) : undefined),
    repoRoot: (cwd) => git(['rev-parse', '--show-toplevel'], cwd, gitTimeout()),
    scope,
    hints: new UnlinkedHintStore(),
    configured: { projectId: configService.get('projectId'), orgId: configService.get('orgId') },
    rulesFile: path.join(taskSyncDir(), 'rules.json'),
    cliVersion: CLI_VERSION,
    upgrade: upgradeSteps(),
  };
}

const HANDLERS: Record<'session-start' | 'prompt' | 'session-end', { name: 'SessionStart' | 'UserPromptSubmit' | 'SessionEnd'; run: (i: any, d: HookDeps) => Promise<HookOutcome> }> = {
  'session-start': { name: 'SessionStart', run: onSessionStart },
  prompt: { name: 'UserPromptSubmit', run: onPrompt },
  'session-end': { name: 'SessionEnd', run: onSessionEnd },
};

type HookFactory = (event: HookEvent, scope: HookScope) => HookDeps;

/** The shell around one event: never throws, never exits non-zero, prints only what `work` returns as `out`. */
async function runShell(event: HookEvent, scope: HookScope, factory: HookFactory, work: (stdin: string, d: HookDeps) => Promise<HookOutcome & { out?: string }>): Promise<string> {
  const t0 = Date.now();
  let d: HookDeps | undefined;
  let entry: HookOutcome & { out?: string } = {};
  try {
    d = factory(event, scope);
    if (!d.http.hasKey()) return ''; // not logged in: no request, nothing to say
    const read = await hookIo.readStdin(d.budget);
    entry = read.timedOut ? { err: 'stdin timeout' } : await work(read.text, d);
  } catch (e) {
    entry = { err: e instanceof Error ? e.message : String(e) };
  } finally {
    if (d?.http.hasKey?.() !== false) {
      appendHookLog({ event, taskId: entry.taskId, outcome: entry.outcome, ms: d ? d.budget.elapsedMs() : Date.now() - t0, err: entry.err });
    }
    try {
      d?.budget.dispose();
    } catch {
      /* exiting anyway */
    }
    process.exitCode = 0;
  }
  return entry.out ?? '';
}

/** A Claude Code session hook: hook JSON in, hook JSON out (stdout). */
export async function runHook(event: keyof typeof HANDLERS, scope: HookScope, factory: HookFactory): Promise<void> {
  const out = await runShell(event, scope, factory, async (stdin, d) => {
    let input: any;
    try {
      input = JSON.parse(stdin || '{}');
    } catch {
      return { err: 'stdin 不是 JSON' };
    }
    if (!input || typeof input !== 'object') input = {};
    const h = HANDLERS[event];
    const projectDir = String(d.env.CLAUDE_PROJECT_DIR ?? '').trim() || (typeof input.cwd === 'string' ? input.cwd : undefined);
    // L6: the project-level hook of this event does the work
    if (scope === 'user' && projectHookInstalled(projectDir, h.name)) return { outcome: 'DEFER_PROJECT' };
    const o = await h.run(input, d);
    return { ...o, out: h.name === 'SessionEnd' ? '' : renderHookStdout(h.name, o.additionalContext) };
  });
  hookIo.finish(out);
}

/** The pre-push hook: git's ref lines in, one line per task out (stderr, which git shows in the terminal). */
export async function runGitPrePush(args: Omit<GitPrePushArgs, 'stdin' | 'cwd'>, factory: HookFactory, commits: typeof readCommits): Promise<void> {
  const out = await runShell('git-pre-push', 'user', factory, async (stdin, d) => {
    const lines: string[] = [];
    const o = await onGitPrePush({ ...args, stdin, cwd: process.cwd() }, { ...d, readCommits: commits, stderr: (l) => lines.push(l) });
    return { ...o, out: lines.join('\n') };
  });
  hookIo.finish(out, 'stderr');
}

export function registerHookCommands(agent: Command, deps: HookFactory = realHookDeps, commits: typeof readCommits = readCommits): void {
  const hook = agent
    .command('hook')
    .description('Task status sync hooks for Claude Code and git (installed by `agent hooks install`; read stdin, always exit 0)');
  const events: [keyof typeof HANDLERS, string][] = [
    ['session-start', 'SessionStart: recognise the task (env / branch), send a start signal, check versions'],
    ['prompt', 'UserPromptSubmit: renew the held task, or recognise one (env / prompt / branch) and start it'],
    ['session-end', 'SessionEnd: end the held task without a result (releases the lease)'],
  ];
  for (const [event, description] of events) {
    hook
      .command(event)
      .description(description)
      .option('--scope <scope>', 'Where the hook is installed: user (only linked repositories signal) or project', 'user')
      .action(async (opts) => runHook(event, parseScope(opts.scope), deps));
  }
  hook
    .command('git-pre-push')
    .description('git pre-push: report the pushed branches and commits that name a task (linked repositories only)')
    .argument('[remote]', 'Remote name, as git passes it', 'origin')
    .argument('[url]', 'Remote URL; only the repository name is sent')
    .allowUnknownOption() // whatever git passes: a usage error would show up in every push
    .allowExcessArguments(true)
    .action(async (remote: string, url: string | undefined) => runGitPrePush({ remote, url }, deps, commits));
}
