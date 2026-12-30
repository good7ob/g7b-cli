/**
 * `good7ob agent` — let the machine an agent (Hermes / Claude Code / Codex) runs on
 * pull good7ob AI tasks itself. One local work slot; see state.ts for the transitions.
 *
 * prd-0136 (idea #189, N-4): `listen` registers this machine as a Runner of the AI employee behind the key,
 * keeps the runner heartbeat going, and pulls the scheduler's assigned items first (`?runnerId=`).
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import apiClient, { resolveApiKey } from '../../services/ApiClient';
import configService from '../../services/ConfigService';
import { dataDir, runnerLogFile } from '../../services/flavor';
import { PROFILE_LOCK_ENV, activeProfile, profileLockValue } from '../../services/profile';
import { CredentialError, CredentialVault, FORWARD_SECRET, LISTEN_TIMEOUT_MS, REPAIR_HINT, Secrets, credentialState, withTimeout } from '../../services/credentials';
import { InputError, collect, parseId } from '../../utils/cliHelpers';
import { tokenArg } from '../../utils/secretInput';
import { describeRunError, stepLost } from '../run/input';
import { INTERVAL_MS as HEARTBEAT_INTERVAL_MS, finish as finishHeartbeat } from '../heartbeat';
import { runLoop } from '../heartbeat/loop';
import { writeEntry as writeHeartbeatEntry } from '../heartbeat/state';
import { AgentConfig, requireForward, resolveAgentConfig } from './config';
import {
  EXIT_HELD,
  SEAT_DENIED_TEXT,
  SignalExtra,
  describeConflict,
  describeEnd,
  describeSignalLine,
  describeStart,
  endBody,
  execPath,
  isSeatDenied,
  parseEstimate,
  parseOutcome,
  holderOf,
  requireSessionId,
  resolveSessionId,
  startBody,
} from './exec';
import { EnrollResult, describeEnroll, enroll } from './enroll';
import { ForwardTask, forwardCommand, forwardWebhook } from './forward';
import { RoundDeps, releaseTask, runRound } from './round';
import {
  CREDENTIAL_UNREADABLE_MESSAGE,
  HeartbeatRunner,
  KEY_INVALID_MESSAGE,
  REGISTER_PATH,
  RunnerOptions,
  describeAssignment,
  describeRunner,
  isFatalAuth,
  isKeyRejected,
  registerPayload,
  resolveRunnerOptions,
  toRegistration,
} from './runner';
import { updateListenStatus } from './listenStatus';
import { describePause, pauseAwareBeat, readPause, registerPauseCommands } from './pause';
import { AgentState, AgentStateStore, IDLE, RunnerRegistration } from './state';
import { registerUsageCommands } from './usageCommand';
import { registerHookCommands } from './hook';
import { registerHooksCommands } from './hooks';
import { describeDone, reportSlotStep, slotHoldsStep } from './slotStep';
import { wentToAcceptance } from '../pm/task';
import { ACCEPTANCE_HINT, stepTaskStatus } from '../run/steps';
import { createChildTracker, createLeaseRenewer } from './leaseRenew';
import { SessionStateStore } from './hook/sessionState';
import { installedSkillVersion } from './hook/versionCheck';
import { describeResolved, resolveTaskRefForSync } from '../pm/task/ref';
import { session10Of } from '../../services/session';
import { clientInfo, describeSignal } from '../../services/taskSync';
import { CLI_VERSION } from '../../services/version';

const EXIT_BUSY = 3;
const EXIT_EMPTY = 4;
/** Queue had items, but every one of them is assigned to another runner / employee (409 ASSIGNED_TO_OTHER). */
const EXIT_ASSIGNED_ELSEWHERE = 5;
/** listen: the key was rejected (401). Distinct so a service manager can stop restarting (design 7.7-5). */
export const EXIT_KEY_INVALID = 6;
/** listen: the credentials are in the keychain but cannot be read (locked, unanswered prompt, entry gone), arc-0015 §5.2. */
export const EXIT_CREDENTIAL_UNREADABLE = 7;

const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const stamp = (msg: string) => `[${new Date().toISOString()}] ${msg}`;

/** One line to a profile's runner.log; best effort (the terminal / service log still has it). */
function appendLog(file: string, line: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    /* best effort */
  }
}

function fail(prefix: string, e: unknown): never {
  console.error(e instanceof InputError ? `✗ 参数错误: ${e.message}` : `✗ ${prefix}: ${msgOf(e)}`);
  process.exit(1);
}

/** agent start / end failure: a 409 holder is a state (exit 3, like "busy"), anything else is a plain failure. */
function failExec(prefix: string, e: unknown, json: boolean | undefined, hintForce: boolean): never {
  if (isSeatDenied(e)) {
    if (json) console.log(JSON.stringify({ status: 'seat_denied', message: msgOf(e) }, null, 2));
    console.error(`✗ ${prefix}: ${SEAT_DENIED_TEXT}`);
    process.exit(1);
  }
  const holder = holderOf(e);
  if (!holder) return fail(prefix, e);
  if (json) console.log(JSON.stringify({ status: 'conflict', message: msgOf(e), holder }, null, 2));
  else console.error(describeConflict(e, holder, hintForce));
  process.exit(EXIT_HELD);
}

/** A run-step report failed (`agent done` / `agent end --done|--blocked`): say why, exit 1. */
function failStep(e: unknown): never {
  console.error(e instanceof InputError ? `✗ 参数错误: ${e.message}` : `✗ 回报步骤完成失败: ${describeRunError(e)}`);
  if (stepLost(e)) console.error('  该步骤已不属于本机：确认后用 good7ob agent reset --keep-runner 清空本地槽，或加 --no-step 直接改任务状态');
  process.exit(1);
}

/** prd-0192 (api-0004 §6.8 第 4 条): `<task>` is an internal id, or a display number resolved through by-no. */
async function resolveExecTask(ref: string): Promise<{ id: number; ref: string; displayNo: string | null }> {
  const raw = String(ref ?? '').trim();
  const resolved = await resolveTaskRefForSync(raw, process.cwd());
  const line = describeResolved(raw, resolved);
  if (line) console.error(line);
  const displayNo = resolved.task ? String(resolved.task.taskNo ?? raw).replace(/^#/, '') : null;
  return { id: parseId(resolved.id, 'task'), ref: raw, displayNo };
}

// the rules version a SKILL call follows is the installed skill's (project first, then user), as in the hook
const skillClient = () => clientInfo(CLI_VERSION, installedSkillVersion(process.cwd(), os.homedir()));
const skillExtra = (ref: string): SignalExtra => ({
  trigger: { type: 'MANUAL_CMD', idSource: 'EXPLICIT', ref },
  client: skillClient(),
});

/** signal.outcome IGNORED (e.g. NO_PERMISSION / SEAT): the call went through but nothing changed → exit 1. */
function exitIfIgnored(r: any, json: boolean | undefined): void {
  if (r?.signal?.outcome !== 'IGNORED') return;
  if (json) console.log(JSON.stringify(r, null, 2));
  console.error(`✗ ${describeSignal(r.signal)}`);
  process.exit(1);
}

/** The hook and the skill share one session state file (rp-pm-sync-0011); failing to write it never fails the command. */
function rememberSessionTask(sessionId: string, taskId: number, displayNo: string | null, r: any): void {
  try {
    const store = new SessionStateStore();
    const key = session10Of(sessionId);
    const cur = store.read(key);
    const at = new Date().toISOString();
    const same = cur?.taskId === taskId;
    store.write(key, {
      taskId,
      displayNo: r?.signal?.taskNo ?? displayNo ?? (same ? cur!.displayNo : null),
      startedAt: same ? cur!.startedAt : at,
      renewedAt: at,
    });
  } catch {
    /* the lease on the server is what counts */
  }
}

function forgetSessionTask(sessionId: string | undefined, taskId: number): void {
  if (!sessionId) return;
  try {
    const store = new SessionStateStore();
    const key = session10Of(sessionId);
    if (store.read(key)?.taskId === taskId) store.remove(key);
  } catch {
    /* see rememberSessionTask */
  }
}

const withSignal = (text: string, r: any) => [text, describeSignalLine(r)].filter(Boolean).join('\n');

function loadConfig(): AgentConfig {
  return resolveAgentConfig(configService.get('agent'));
}

/** Model the runner reports on claim: `--model`, then env GOOD7OB_RUNNER_MODEL, then `agent.model`; none = not reported. */
export function resolveModel(flag: string | undefined, cfg: AgentConfig, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const v of [flag, env.GOOD7OB_RUNNER_MODEL, cfg.model]) {
    const m = v?.trim();
    if (m) return m;
  }
  return undefined;
}

function deps(
  cfg: AgentConfig,
  store: AgentStateStore,
  log: (m: string) => void,
  runnerId?: number,
  model?: string,
  leaseSession = false,
): RoundDeps {
  return { api: apiClient, store, cfg, log, runnerId, model, leaseSession };
}

function describeSlot(state: AgentState, nowMs = Date.now()): string {
  if (state.status === 'idle') return '空闲（idle）';
  const left = Math.round((Date.parse(state.deadline) - nowMs) / 60_000);
  const timing = left >= 0 ? `剩余约 ${left} 分钟` : `已超时 ${-left} 分钟`;
  const lines = [
    `${state.status === 'busy' ? '处理中（busy）' : '已超时（timeout）'} 任务 #${state.taskId} ${state.taskNo ?? ''} ${state.name}`,
    `  项目: ${state.projectId ?? '-'}  领取: ${state.claimedAt}  截止: ${state.deadline}  ${timing}`,
  ];
  if (state.assignmentId != null || state.stepId != null) {
    lines.push(`  分配: #${state.assignmentId ?? '-'}  运行: #${state.runId ?? '-'}  步骤: #${state.stepId ?? '-'}  节点: ${state.nodeCode ?? '-'}`);
  }
  if (state.stopRequestedAt) lines.push(`  ! 后端已于 ${state.stopRequestedAt} 要求停止该步骤（服务端已释放，本地不再退回）`);
  return lines.join('\n');
}

/** A sleep that `wake()` can cut short, so SIGINT ends both loops of `listen` at once. */
function makeSleeper() {
  const wakers = new Set<() => void>();
  return {
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wakers.delete(wake);
          resolve();
        }, ms);
        const wake = () => {
          clearTimeout(timer);
          wakers.delete(wake);
          resolve();
        };
        wakers.add(wake);
      }),
    wakeAll: () => wakers.forEach((w) => w()),
  };
}

/** `POST /api/v1/me/runners`, retried on transient errors (rp-auto-sched-0014); a rejected key ends the command. */
async function registerRunner(
  opts: RunnerOptions,
  store: AgentStateStore,
  log: (m: string) => void,
  retry: { once: boolean; intervalMs: number; sleep: (ms: number) => Promise<void>; stopping: () => boolean },
  onKeyRejected: () => never
): Promise<RunnerRegistration | null> {
  for (;;) {
    try {
      const data = await apiClient.post(REGISTER_PATH, registerPayload(opts));
      const reg = toRegistration(data, opts);
      await store.withLock(async () => store.writeRunner(reg));
      return reg;
    } catch (e) {
      if (isKeyRejected(e)) onKeyRejected();
      if (isFatalAuth(e)) fail('注册 Runner 失败（需要 AI 员工 Key）', e);
      if (e instanceof InputError) fail('注册 Runner 失败', e);
      if (retry.once) fail('注册 Runner 失败', e);
      log(`注册 Runner 失败，${retry.intervalMs / 1000}s 后重试: ${msgOf(e)}`);
      await retry.sleep(retry.intervalMs);
      if (retry.stopping()) return null;
    }
  }
}

/** Heartbeat said stop: the backend already released those steps, so only the local slot is marked (no release). */
async function handleStopSteps(stepIds: number[], store: AgentStateStore, log: (m: string) => void): Promise<void> {
  log(`! 后端要求停止步骤: ${stepIds.join(', ')}`);
  await store.withLock(async () => {
    const cur = store.read();
    if (cur.status === 'idle' || cur.stepId == null || !stepIds.includes(cur.stepId) || cur.stopRequestedAt) return;
    store.write({ ...cur, stopRequestedAt: new Date().toISOString() });
    log(`本地任务 #${cur.taskId}（步骤 #${cur.stepId}）已标记停止：本机 agent 请终止执行，槽位在后端状态变化后自动释放`);
  });
}

export function registerAgentCommands(program: Command) {
  const agent = program
    .command('agent')
    .description('Let a local AI agent pull good7ob AI tasks (single work slot per machine)');

  agent
    .command('listen')
    .description('Register this machine as a Runner, keep its heartbeat, poll the AI task queue (assigned items first), claim one task at a time and hand it to the local agent')
    .option('--interval <seconds>', 'Polling interval in seconds (overrides agent.intervalSeconds)')
    .option('--once', 'Run a single round and exit')
    .option('--slots <n>', 'Runner slots announced to the scheduler, 1-8 (default: agent.slots or 1)')
    .option('--env <tags>', 'Runner env tags, comma separated subset of dev,test,prod (default: agent.envTags or none)')
    .option('--agent-kind <code>', 'Agent kind, e.g. CLAUDE_CODE / CODEX (default: agent.agentKind or CLAUDE_CODE)')
    .option('--host-id <id>', 'Host identity the runner is registered under (default: agent.hostId or the hostname)')
    .option('--model <id>', 'Model id reported when claiming a task, checked by the backend model policy (default: env GOOD7OB_RUNNER_MODEL, then agent.model; none = not reported)')
    .action(async (opts) => {
      const profile = activeProfile();
      const statusDir = dataDir();
      // arc-0015 §5: every credential read once, through the store, within 10 s; unreadable = exit 7 (no restart)
      let secrets: Secrets;
      let apiKey: string;
      try {
        const vault = new CredentialVault(configService, { timeoutMs: LISTEN_TIMEOUT_MS });
        secrets = await withTimeout(LISTEN_TIMEOUT_MS, '读取凭据', () => vault.readAll());
        apiKey = await resolveApiKey(configService, process.env, { stored: async () => secrets.apiKey });
      } catch (e) {
        if (!(e instanceof CredentialError)) fail('读取凭据失败', e);
        const why = msgOf(e).includes(REPAIR_HINT) ? msgOf(e) : `${msgOf(e)}：${REPAIR_HINT}`;
        const line = stamp(`✗ ${CREDENTIAL_UNREADABLE_MESSAGE}：${why}，再重新运行 good7ob service install`);
        updateListenStatus(statusDir, { credentialErrorAt: new Date().toISOString(), credentialError: msgOf(e) });
        console.error(line);
        if (profile) appendLog(runnerLogFile(), line);
        process.exit(EXIT_CREDENTIAL_UNREADABLE);
      }
      apiClient.setApiKey(apiKey);
      updateListenStatus(statusDir, { credentialErrorAt: undefined, credentialError: undefined });
      let cfg: AgentConfig;
      let runnerOpts: RunnerOptions;
      try {
        const raw = configService.get('agent') ?? {};
        const forward = { ...(raw.forward ?? {}), ...(secrets.forwardSecret ? { secret: secrets.forwardSecret } : {}) };
        cfg = resolveAgentConfig({ ...raw, forward, ...(opts.interval !== undefined ? { intervalSeconds: opts.interval } : {}) });
        requireForward(cfg);
        runnerOpts = resolveRunnerOptions(opts, cfg);
      } catch (e) {
        fail('agent 配置无效', e);
      }
      // g7b #3632: with a profile, the forward command gets the profile's env file (model keys) and every log line
      // also goes to <profile>/runner.log. Without one nothing changes.
      // g7b #3633: plus GOOD7OB_MCP_KEY (the profile's own key), which the MCP entry `setup` writes refers to as
      // ${GOOD7OB_MCP_KEY}, so no MCP config file ever holds the key and a re-enrolled key reaches it at once.
      // fix: #160 https://github.com/good7ob/g7b-cli/issues/160 — plus GOOD7OB_PROFILE_LOCK=<profile> (`-` without
      // one, arc-0015 1.0.2 §6.3): the child and every `good7ob` it runs cannot switch to another employee's key.
      // arc-0015: the model keys and the profile's own key come from the store (keychain or file), read above.
      // Review N1 of #161: without a profile too, the child gets listen's own key, not a GOOD7OB_MCP_KEY the shell had.
      const ownKey = profile ? secrets.apiKey : apiKey;
      const profileEnv = profile ? secrets.env : {};
      const childEnv: Record<string, string> = { ...profileEnv, ...(ownKey ? { GOOD7OB_MCP_KEY: ownKey } : {}), [PROFILE_LOCK_ENV]: profileLockValue(profile) };
      const logFile = profile ? runnerLogFile() : undefined;
      const toLogFile = (line: string) => {
        if (logFile) appendLog(logFile, line);
      };
      const { url, secret, command } = cfg.forward;
      // N8: the exit of a child this process started is known by its event, not by a pid check
      const children = createChildTracker();
      const onChildExit = (pid: number, taskId: number) => {
        children.exited(pid);
        store
          .withLock(async () => {
            const cur = store.read();
            if (cur.status !== 'idle' && cur.taskId === taskId) store.write({ ...cur, childExitedAt: new Date().toISOString() });
          })
          .catch(() => undefined); // the in-process mark is enough for the renewer
      };
      const forward = url
        ? (t: ForwardTask) => forwardWebhook(url, secret as string, t)
        : async (t: ForwardTask) => {
            const pid = await forwardCommand(command as string, t, undefined, childEnv, (p) => onChildExit(p, t.id));
            if (pid != null) children.started(pid);
            return pid;
          };
      const log = (m: string) => {
        const line = stamp(m);
        console.log(line);
        toLogFile(line);
      };
      const logError = (m: string) => {
        const line = stamp(m);
        console.error(line);
        toLogFile(line);
      };
      const store = new AgentStateStore();
      const { sleep, wakeAll } = makeSleeper();
      // DF-36: `agent pause` (a flag in this data dir) stops new claims; a running task carries on
      const isPaused = () => readPause(statusDir) !== null;

      let stopping = false;
      let exitCode = 0;
      const stop = (why = '收到退出信号') => {
        if (stopping) return;
        stopping = true;
        log(`${why}，退出（当前任务不退回；未开始的分配由后端收回）`);
        wakeAll();
      };
      process.once('SIGINT', () => stop());
      process.once('SIGTERM', () => stop());
      // 401 anywhere (register, heartbeat, queue, claim): stop claiming, say so, exit non-zero (design 7.7-5)
      let keyInvalid = false;
      const onKeyInvalid = () => {
        if (keyInvalid) return;
        keyInvalid = true;
        exitCode = EXIT_KEY_INVALID;
        updateListenStatus(statusDir, { keyInvalidAt: new Date().toISOString() });
        logError(KEY_INVALID_MESSAGE);
        stop('停止领取任务');
      };
      if (profile) log(`配置档 ${profile}（${dataDir()}）${childEnv && Object.keys(childEnv).length ? `，转交命令附带环境变量: ${Object.keys(childEnv).join(', ')}` : ''}`);

      // 1. register (idempotent on employee + host id)
      const reg = await registerRunner(runnerOpts, store, log, {
        once: !!opts.once,
        intervalMs: cfg.intervalSeconds * 1000,
        sleep,
        stopping: () => stopping,
      }, () => {
        updateListenStatus(statusDir, { keyInvalidAt: new Date().toISOString() });
        logError(KEY_INVALID_MESSAGE);
        process.exit(EXIT_KEY_INVALID);
      });
      if (!reg) return;
      updateListenStatus(statusDir, { pid: process.pid, runnerId: reg.runnerId, keyInvalidAt: undefined });
      log(`Runner 已注册: #${reg.runnerId} ${reg.hostLabel}（hostId ${reg.runnerKey}，slots ${reg.slots}，env ${reg.envTags.join(',') || '无'}，${reg.agentKind}）`);
      if (reg.slots > 1) log(`提示: 本机仍按单工作槽执行，slots=${reg.slots} 只用于向调度器申报容量`);

      // 2. heartbeat loop (same loop as `good7ob heartbeat`), in-process so stopStepIds reach the local slot
      const hbRunner: HeartbeatRunner = { runnerId: reg.runnerId, runnerKey: reg.runnerKey };
      writeHeartbeatEntry({
        agentPid: process.pid,
        loopPid: process.pid,
        startedAt: new Date().toISOString(),
        runner: { ...hbRunner, slots: reg.slots, envTags: reg.envTags },
      });
      let lastBeatFailure = '';
      let beatKeyRejected = false;
      // prd-0192 (arc-0008 §8.11): a busy slot's agent-exec lease is renewed every 20 minutes on this heartbeat
      const renewLease = createLeaseRenewer({
        api: apiClient, store, log, alive: children.alive,
        // read on each renewal: the skill may be upgraded while listen runs
        get client() {
          return skillClient();
        },
      });
      const slotIdle = () => {
        try {
          return store.read().status === 'idle';
        } catch {
          return false; // unreadable slot: keep the runner beat, the round reports the file
        }
      };
      let round: Promise<unknown> = Promise.resolve();
      const sendPausable = pauseAwareBeat(hbRunner, { pause: () => readPause(statusDir), slotIdle, round: () => round }, log);
      const beat = async () => {
        // not awaited: a slow renewal (≤ 3 s, never two at once) must not hold up the heartbeat
        void renewLease().catch(() => undefined);
        const r = await sendPausable();
        beatKeyRejected = !!r.keyRejected;
        if (r.result === 'ok') updateListenStatus(statusDir, { lastBeatAt: new Date().toISOString() });
        if (r.result === 'retry' && r.message !== lastBeatFailure) log(`心跳失败，继续重试: ${r.message}`);
        lastBeatFailure = r.result === 'retry' ? r.message ?? '' : '';
        if (r.stopStepIds.length) await handleStopSteps(r.stopStepIds, store, log);
        return r.result;
      };
      const heartbeat = opts.once
        ? beat().then((r) => (r === 'fatal' ? 'fatal' : 'agent-gone'))
        : runLoop({ beat, agentAlive: () => !stopping, sleep, intervalMs: HEARTBEAT_INTERVAL_MS });
      const heartbeatDone = heartbeat.then((end) => {
        if (end === 'fatal' && beatKeyRejected) {
          onKeyInvalid();
        } else if (end === 'fatal') {
          exitCode = 1;
          stop('心跳被后端拒绝（Key 无效或非 AI 员工 Key）');
        }
      });

      // 3. poll → claim (assigned first) → forward
      const model = resolveModel(opts.model, cfg);
      const d: RoundDeps = { ...deps(cfg, store, log, reg.runnerId, model, true), paused: isPaused };
      log(`开始监听 AI 任务队列（间隔 ${cfg.intervalSeconds}s，转交: ${url ? `webhook ${url}` : 'command'}${cfg.projectId ? `，项目 ${cfg.projectId}` : ''}，runnerId ${reg.runnerId}，模型 ${model ?? '未上报'}）`);
      let lastKind = '';
      while (!stopping) {
        try {
          const pending = runRound(d, forward);
          round = pending.catch(() => undefined);
          const r = await pending;
          // busy / empty repeat every round; only say so when it changes.
          if (r.kind !== lastKind && (r.kind === 'busy' || r.kind === 'empty' || r.kind === 'assigned_elsewhere' || r.kind === 'paused')) {
            log(
              r.kind === 'busy'
                ? describeSlot(r.state)
                : r.kind === 'paused'
                ? '已暂停接单，不领取新任务（good7ob agent resume 恢复）'
                : r.kind === 'assigned_elsewhere'
                ? `队列中的任务 #${r.refused.join(', #')} 已分配给其他 Runner，等待分配给本 Runner 的工作项`
                : '队列为空，等待新任务'
            );
          }
          if (r.kind === 'claimed') {
            const ctx = describeAssignment(r.task);
            if (ctx) console.log(ctx);
          }
          lastKind = r.kind;
        } catch (e) {
          if (isKeyRejected(e)) {
            onKeyInvalid();
            break;
          }
          log(`本轮失败: ${msgOf(e)}`);
          lastKind = '';
        }
        if (opts.once || stopping) break;
        await sleep(cfg.intervalSeconds * 1000);
      }
      stopping = true;
      wakeAll();
      await heartbeatDone;
      // rp-auto-sched-0013: clean exit frees the runner's unclaimed leases
      await finishHeartbeat(process.pid, hbRunner);
      if (exitCode) process.exit(exitCode);
    });

  agent
    .command('enroll [token]')
    .description('Redeem a one-time enrollment token (g7e_…): writes the AI employee key, API address and model keys into a configuration profile, never printing them')
    .option('--token-stdin', 'Read the token from stdin instead of the command line (keeps it out of the process arguments)')
    .option('--profile <name>', 'Profile to write (default: the global --profile / GOOD7OB_PROFILE, else the name in the answer, e.g. org115-emp41)')
    .option('--api-url <url>', 'API address to redeem at and store in the profile (default: the profile\'s, else this install\'s)')
    .option('--agent-kind <code>', 'Agent kind sent with the redeem and stored as agent.agentKind (default: CLAUDE_CODE)')
    .option('--no-forward', 'Do not write the default Claude Code forward command (written only for agentKind CLAUDE_CODE when the profile has no forward yet)')
    .option('--json', 'Output as JSON (no key in it)')
    .action(async (token, opts) => {
      let r: EnrollResult;
      try {
        r = await enroll({ token: await tokenArg(token, opts.tokenStdin), profile: opts.profile, apiUrl: opts.apiUrl, agentKind: opts.agentKind, forward: opts.forward });
      } catch (e) {
        return fail('接入失败', e);
      }
      console.log(opts.json ? JSON.stringify(r, null, 2) : describeEnroll(r));
    });

  agent
    .command('next')
    .description(`Claim the next task for the calling agent (exit ${EXIT_BUSY}: slot busy, ${EXIT_EMPTY}: queue empty, ${EXIT_ASSIGNED_ELSEWHERE}: only tasks assigned to other runners)`)
    .option('--model <id>', 'Model id reported on claim (default: env GOOD7OB_RUNNER_MODEL, then agent.model; none = not reported)')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      let r;
      let runner: RunnerRegistration | null = null;
      try {
        const store = new AgentStateStore();
        runner = store.readRunner();
        const cfg = loadConfig();
        r = await runRound(deps(cfg, store, (m) => console.error(m), runner?.runnerId, resolveModel(opts.model, cfg)));
      } catch (e) {
        fail('领取任务失败', e);
      }
      if (r.kind === 'empty') {
        console.log(opts.json ? JSON.stringify({ status: 'empty' }) : '队列为空，没有可领取的任务');
        process.exit(EXIT_EMPTY);
      }
      if (r.kind === 'assigned_elsewhere') {
        console.log(
          opts.json
            ? JSON.stringify({ status: 'assigned_elsewhere', refused: r.refused })
            : `队列中的任务 #${r.refused.join(', #')} 已分配给其他 Runner（409），本 Runner${runner ? ` #${runner.runnerId}` : '（未注册）'} 无可领取的任务`
        );
        process.exit(EXIT_ASSIGNED_ELSEWHERE);
      }
      if (r.kind === 'busy') {
        console.log(opts.json ? JSON.stringify(r.state, null, 2) : `本机已有任务在处理，不领取新任务:\n${describeSlot(r.state)}`);
        process.exit(EXIT_BUSY);
      }
      if (r.kind === 'claimed') {
        if (opts.json) return console.log(JSON.stringify({ slot: r.state, task: r.task, runner }, null, 2));
        const ctx = describeAssignment(r.task);
        console.log(`✓ 已领取:\n${describeSlot(r.state)}${ctx ? `\n${ctx}` : ''}`);
      }
    });

  agent
    .command('done <taskId>')
    .description('Finish the task and free the local slot. A slot holding a run step reports `run step done` (the run engine moves the task); otherwise the task status is set directly')
    .option('--status <status>', 'Target status (e.g. awaiting_completion_approval for gated tasks); for a run step only `blocked` is used: the step fails as BLOCKED (waiting on a person)', 'completed')
    .option('--summary <text>', 'Run step: completion summary (≤ 500 chars)')
    .option('--pr <url>', 'Run step: PR link, https:// only (repeatable)', collect, [])
    .option('--no-step', 'Even when the slot holds a run step, set the task status directly (old path; the run engine follows the task status)')
    .option('--json', 'Output as JSON (task id, requested and actual status; for a run step: the step report)')
    .action(async (taskId, opts, cmd: Command) => {
      let id: number;
      let store: AgentStateStore;
      let slot: AgentState;
      try {
        id = parseId(taskId, 'taskId');
        store = new AgentStateStore();
        slot = store.read();
      } catch (e) {
        return fail('更新任务状态失败', e);
      }
      // prd-0137 / design n3 §7: a slot claimed from a scheduler assignment carries its step → report the step.
      if (opts.step !== false && slotHoldsStep(slot, id)) {
        try {
          // --status blocked = waiting on a person (e.g. an open Question, rp-pm-wf-0058): the step fails as BLOCKED so
          // the run stops and a person can retry it after answering; reporting it done would let the run move on.
          const blocked = cmd.getOptionValueSource('status') === 'cli' && String(opts.status).trim().toLowerCase() === 'blocked';
          if (cmd.getOptionValueSource('status') === 'cli' && !blocked) {
            console.error(`! 本地工作槽持有运行 #${slot.runId} 的步骤 #${slot.stepId}：任务状态由运行引擎推进，--status ${opts.status} 未使用（需要直接改任务状态请加 --no-step）`);
          }
          const line = await reportSlotStep(store, slot, { blocked, summary: opts.summary, pr: opts.pr });
          console.log(opts.json ? JSON.stringify({ taskId: id, stepReport: line }, null, 2) : line);
        } catch (e) {
          failStep(e);
        }
        return;
      }
      try {
        // Backend state machine errors (e.g. gated tasks) are surfaced verbatim by ApiClient.
        const task = await apiClient.put(`/progress/tasks/${id}`, { status: opts.status });
        await store.withLock(async () => {
          const cur = store.read();
          if (cur.status !== 'idle' && cur.taskId !== id) {
            console.error(`! 本地记录的任务是 #${cur.taskId}，与 #${id} 不一致；本地工作槽仍按要求清空`);
          }
          store.write(IDLE);
        });
        // fix: BUG-236 C-1 (backend #1634) print the status the server stored, not the requested one
        console.log(opts.json
          ? JSON.stringify({ taskId: id, requestedStatus: opts.status, status: task?.status ?? null, acceptanceRequired: wentToAcceptance(task, opts.status) }, null, 2)
          : describeDone(id, opts.status, task));
      } catch (e) {
        fail('更新任务状态失败', e);
      }
    });

  agent
    .command('start <task>')
    .description(`Mark the task as executed by this agent session (agent-exec lease; exit ${EXIT_HELD}: another session holds it). <task>: internal id, or a display number like 41-5. A not_started task moves to in_progress first; same session again = renew`)
    .option('--session <uuid>', 'Session id of this agent window (default: env G7B_SESSION_ID, then CLAUDE_CODE_SESSION_ID)')
    .option('--estimate <hours>', 'Your own estimate of the work in hours; fills the task\'s estimate and planned end date when they are empty')
    .option('--json', 'Output as JSON')
    .action(async (task, opts) => {
      let r;
      let sessionId: string;
      let t: { id: number; ref: string; displayNo: string | null };
      try {
        apiClient.explainsSeatErrors();
        sessionId = requireSessionId(opts.session);
        const estimate = parseEstimate(opts.estimate);
        t = await resolveExecTask(task);
        r = await apiClient.post(execPath(t.id, 'start'), startBody(sessionId, estimate, skillExtra(t.ref)));
      } catch (e) {
        return failExec('开始执行失败', e, opts.json, false);
      }
      exitIfIgnored(r, opts.json);
      rememberSessionTask(sessionId, t.id, t.displayNo, r);
      console.log(opts.json ? JSON.stringify(r, null, 2) : withSignal(describeStart(r), r));
    });

  agent
    .command('end <task>')
    .description(`End this session's execution of the task (nothing held = no-op; exit ${EXIT_HELD}: another session holds it). <task>: internal id, or a display number like 41-5`)
    .option('--session <uuid>', 'Session id of this agent window (default: env G7B_SESSION_ID, then CLAUDE_CODE_SESSION_ID; none = match on user + AI employee)')
    .option('--force', 'End somebody else\'s execution (task owner or project admin only)')
    .option('--done', 'The work is finished: the task goes to awaiting acceptance (an AI never completes a task itself)')
    .option('--blocked <reason>', 'The work is stuck: the task goes to blocked with this reason')
    .option('--summary <text>', 'With --done: what was delivered')
    .option('--json', 'Output as JSON')
    .action(async (task, opts) => {
      let sessionId: string | undefined;
      let outcome: ReturnType<typeof parseOutcome>;
      let t: { id: number; ref: string; displayNo: string | null };
      try {
        apiClient.explainsSeatErrors();
        sessionId = resolveSessionId(opts.session);
        outcome = parseOutcome(opts);
        t = await resolveExecTask(task);
      } catch (e) {
        return failExec('结束执行失败', e, opts.json, !opts.force);
      }
      // DD13: the local slot holds a run step of this task → report the step first (the run engine moves the task),
      // then release the lease without an outcome. A failed report stops here; the lease waits for expiry / next end.
      const store = new AgentStateStore();
      let stepLine: string | undefined;
      if (outcome) {
        const slot = store.read();
        if (slotHoldsStep(slot, t.id)) {
          try {
            stepLine = await reportSlotStep(store, slot, { blocked: outcome.outcome === 'blocked', summary: outcome.summary });
          } catch (e) {
            failStep(e);
          }
        }
      }
      let r;
      try {
        r = await apiClient.post(execPath(t.id, 'end'), endBody(sessionId, !!opts.force, stepLine ? undefined : outcome, skillExtra(t.ref)));
      } catch (e) {
        if (!stepLine) return failExec('结束执行失败', e, opts.json, !opts.force);
        // the step is reported, which is what counts; the lease expires on its own
        if (opts.json) {
          console.log(JSON.stringify({ taskId: t.id, stepReport: stepLine, released: false, error: msgOf(e) }, null, 2));
          return;
        }
        console.log(stepLine);
        console.error(`! 步骤已回报，但释放执行占用失败: ${msgOf(e)}（占用到期后自动释放）`);
        return;
      }
      if (stepLine && !opts.json) console.log(stepLine);
      exitIfIgnored(r, opts.json);
      forgetSessionTask(sessionId, t.id);
      // an end with a result also frees a work slot holding this task (as `agent done` does); a plain end leaves it
      if (outcome && !stepLine) {
        try {
          await store.withLock(async () => {
            const cur = store.read();
            if (cur.status !== 'idle' && cur.taskId === t.id) store.write(IDLE);
          });
        } catch {
          /* the server side is done; a stale slot is cleared by agent reset */
        }
      }
      // fix: BUG-236 (1-36) --done without a run step: requested vs stored status, as agent done (the step line has its own)
      const done = outcome?.outcome === 'done' && !stepLine ? stepTaskStatus(r) : undefined;
      if (opts.json) console.log(JSON.stringify(stepLine ? { ...r, stepReport: stepLine } : { ...r, ...done }, null, 2));
      else console.log(withSignal(describeEnd(r) + (done?.acceptanceRequired ? `\n  ${ACCEPTANCE_HINT}` : ''), r));
    });

  agent
    .command('status')
    .description('Show the local work slot, the runner registration and the effective agent config')
    .option('--json', 'Output as JSON')
    .action(async (opts) => {
      try {
        const cfg = loadConfig();
        const store = new AgentStateStore();
        const slot = store.read();
        const runner = store.readRunner();
        const vault = new CredentialVault(configService);
        const cred = await credentialState(vault);
        const secret = cfg.forward.secret || vault.keychainNames().includes(FORWARD_SECRET);
        const paused = readPause();
        if (opts.json) {
          const config = { ...cfg, forward: { ...cfg.forward, secret: secret ? '(set)' : undefined } };
          return console.log(JSON.stringify({ slot, runner, paused, config, ...cred }, null, 2));
        }
        const { url, command } = cfg.forward;
        if (activeProfile()) console.log(`配置档: ${activeProfile()}（${dataDir()}）`);
        console.log(`工作槽: ${describeSlot(slot)}`);
        console.log(describePause(paused));
        console.log(`Runner: ${describeRunner(runner)}`);
        console.log('配置:');
        console.log(`  intervalSeconds: ${cfg.intervalSeconds}`);
        console.log(`  expectedMinutes: ${cfg.expectedMinutes}`);
        console.log(`  graceMinutes:    ${cfg.graceMinutes}`);
        console.log(`  projectId:       ${cfg.projectId ?? '(全部)'}`);
        console.log(`  slots:           ${cfg.slots ?? '(默认 1)'}`);
        console.log(`  envTags:         ${cfg.envTags?.length ? cfg.envTags.join(',') : '(无)'}`);
        console.log(`  agentKind:       ${cfg.agentKind ?? '(默认 CLAUDE_CODE)'}`);
        console.log(`  hostId:          ${cfg.hostId ?? '(默认 hostname)'}`);
        console.log(`  model:           ${resolveModel(undefined, cfg) ?? '(未设置，领取时不上报)'}`);
        console.log(`  forward.url:     ${url || '(not set)'}`);
        console.log(`  forward.secret:  ${secret ? '(set)' : '(not set)'}`);
        console.log(`  forward.command: ${command || '(not set)'}`);
        const where = cred.credentialStore === 'keychain' ? '钥匙串' : '文件';
        console.log(`凭据: ${where}${cred.apiKeyHint ? ` ${cred.apiKeyHint}` : ''}，${cred.credentialReadable ? '能读到' : `读不到（${cred.credentialError}）`}`);
      } catch (e) {
        fail('读取 agent 状态失败', e);
      }
    });

  agent
    .command('reset')
    .description('Force the local slot back to idle and forget the runner registration (listen re-registers)')
    .option('--release', 'Release the current task back to the queue first')
    .option('--keep-runner', 'Keep the runner registration, only reset the slot')
    .action(async (opts) => {
      try {
        const store = new AgentStateStore();
        let hadRunner = false;
        await store.withLock(async () => {
          // A corrupt state file must still be resettable, so don't let read() block a plain reset.
          let cur: AgentState = IDLE;
          let runner: RunnerRegistration | null = null;
          try {
            cur = store.read();
            runner = store.readRunner();
          } catch (e) {
            if (opts.release) throw e;
          }
          if (opts.release && cur.status !== 'idle') {
            const r = await releaseTask(apiClient, cur.taskId, '本机 agent 手动 reset 退回');
            console.log(`✓ 任务 #${cur.taskId} 已退回（${r?.status ?? '-'}）`);
          }
          hadRunner = !!runner;
          store.write(IDLE);
          if (!opts.keepRunner) store.writeRunner(null);
        });
        console.log(`✓ 本地工作槽已重置为 idle${opts.keepRunner ? '' : hadRunner ? '，Runner 注册记录已清除' : ''}`);
      } catch (e) {
        fail('重置失败', e);
      }
    });

  registerPauseCommands(agent);
  registerUsageCommands(agent);
  registerHookCommands(agent);
  registerHooksCommands(agent);

  return agent;
}
