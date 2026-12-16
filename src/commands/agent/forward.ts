/**
 * Hand a claimed task to the local agent: a signed webhook (Hermes webhook adapter)
 * or a detached shell command. Both throw on failure; the caller releases the task.
 */

import axios from 'axios';
import { spawn } from 'child_process';
import { createHmac } from 'crypto';
import { SESSION_ENV } from '../../services/session';

export interface ForwardTask {
  id: number;
  taskNo: string | number | null;
  name: string;
  projectId: number | null;
  claimedAtMs: number;
  /** prd-0136: present when the scheduler assigned the task (N-4); null for a free-pool claim. */
  assignmentId?: number | null;
  runId?: number | null;
  stepId?: number | null;
  nodeCode?: string | null;
  /** prd-0192: agent-exec session the claim opened; the child runs `agent start / end` and the hooks as it. */
  sessionId?: string | null;
}

const ALLOWED_PLACEHOLDERS = new Set(['taskId', 'taskNo']);

/** Only {taskId} / {taskNo} may appear: anything else would let user text (task names) reach the shell. */
export function validateCommandTemplate(template: string): void {
  const bad = Array.from(template.matchAll(/\{([^{}]*)\}/g))
    .map((m) => m[1])
    .filter((name) => !ALLOWED_PLACEHOLDERS.has(name));
  if (bad.length) {
    throw new Error(`agent.forward.command 只允许 {taskId} 和 {taskNo} 占位符，发现: ${bad.map((b) => `{${b}}`).join(', ')}`);
  }
}

export function renderCommand(template: string, task: { id: number; taskNo: string | number | null }): string {
  validateCommandTemplate(template);
  const values: Record<string, string> = { taskId: String(task.id), taskNo: String(task.taskNo ?? '') };
  for (const [k, v] of Object.entries(values)) {
    // These go into a shell line unquoted, so refuse anything but plain id characters.
    if (template.includes(`{${k}}`) && !/^[A-Za-z0-9_-]+$/.test(v)) {
      throw new Error(`${k} 含非法字符，拒绝代入命令: ${JSON.stringify(v)}`);
    }
  }
  return template.replace(/\{(taskId|taskNo)\}/g, (_, k: string) => values[k]);
}

export function sign(secret: string, timestamp: string, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export async function forwardWebhook(url: string, secret: string, task: ForwardTask, nowMs = Date.now()): Promise<void> {
  const body = JSON.stringify({
    task_id: task.id,
    task_no: task.taskNo,
    name: task.name,
    project_id: task.projectId,
    event: 'claimed',
    // prd-0136: only an assigned (scheduler) task carries its run context; a free-pool claim keeps the old body
    ...(task.assignmentId != null || task.stepId != null
      ? { assignment_id: task.assignmentId ?? null, run_id: task.runId ?? null, step_id: task.stepId ?? null, node_code: task.nodeCode ?? null }
      : {}),
  });
  const timestamp = String(Math.floor(nowMs / 1000));
  let status: number;
  try {
    const res = await axios.post(url, body, {
      timeout: 10_000,
      validateStatus: () => true,
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Timestamp': timestamp,
        'X-Webhook-Signature-V2': sign(secret, timestamp, body),
        'X-Request-ID': `good7ob-task-${task.id}-${task.claimedAtMs}`,
      },
    });
    status = res.status;
  } catch (e) {
    throw new Error(`webhook 请求失败: ${(e as Error).message}`);
  }
  if (status < 200 || status >= 300) throw new Error(`webhook 返回 HTTP ${status}`);
}

/** Marks the forwarded session with the step it was handed; `run/sessionUsage.ts` charges session tokens only then. */
export const SLOT_STEP_ENV = 'GOOD7OB_SLOT_STEP_ID';

/** The task the forwarded session works on (prd-0192 DD3: the hook's first id source). */
export const TASK_ENV = 'GOOD7OB_TASK_ID';
const SESSION_ID_ENV = SESSION_ENV;

/**
 * Child environment: this process's, the profile's extra variables (model keys), {@link SLOT_STEP_ENV} for an
 * assigned step, {@link TASK_ENV} and the claim's session as `G7B_SESSION_ID` (prd-0192, arc-0008 §8.11). A marker
 * or session inherited from a parent is dropped so it never names another step / session.
 */
export function childEnv(task: Pick<ForwardTask, 'id' | 'stepId' | 'sessionId'>, extra?: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // fix: BUG-634 review M2 — only the forwarded session may charge its tokens to the step
  const rest: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries({ ...base, ...(extra ?? {}) }).filter(([k]) => k !== SLOT_STEP_ENV && k !== SESSION_ID_ENV)
  );
  return {
    ...rest,
    ...(task.stepId != null ? { [SLOT_STEP_ENV]: String(task.stepId) } : {}),
    [TASK_ENV]: String(task.id),
    ...(task.sessionId ? { [SESSION_ID_ENV]: task.sessionId } : {}),
  };
}

/**
 * Starts the command detached; failure = spawn error or non-zero exit within `watchMs`.
 * `env` = extra variables for the child on top of this process's (a profile's env file: model keys).
 * Resolves with the child's pid when it is still running after `watchMs` (listen renews the lease only while it
 * lives, 12-16 review M4); a command that already exited 0 (it backgrounded the agent itself) gives undefined.
 */
/**
 * N8: `onExit` keeps listening after the hand-over, so listen knows at once when the child it started ends (a pid
 * check alone can be fooled by a reused pid). The child is unref'd: it never keeps listen's process alive.
 */
export function forwardCommand(
  template: string,
  task: ForwardTask,
  watchMs = 2000,
  env?: Record<string, string>,
  onExit?: (pid: number) => void
): Promise<number | undefined> {
  const command = renderCommand(template, task);
  return new Promise((resolve, reject) => {
    const child = spawn(command, { shell: true, detached: true, stdio: 'ignore', env: childEnv(task, env) });
    const timer = setTimeout(() => {
      child.removeAllListeners();
      const pid = child.pid;
      if (onExit && pid != null) child.once('exit', () => onExit(pid));
      child.unref();
      resolve(pid);
    }, watchMs);
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`命令启动失败: ${e.message}`));
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(undefined);
      else reject(new Error(`命令 ${watchMs}ms 内退出 (code=${code}${signal ? `, signal=${signal}` : ''}): ${command}`));
    });
  });
}
