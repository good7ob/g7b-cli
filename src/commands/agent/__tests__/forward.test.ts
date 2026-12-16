import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { childEnv, forwardCommand, forwardWebhook, renderCommand, sign, validateCommandTemplate } from '../forward';
import { resolveAgentConfig, requireForward, withAgentValue } from '../config';

const task = { id: 42, taskNo: 'T42', name: 'a; rm -rf /', projectId: 3, claimedAtMs: 1700000000123 };

afterEach(() => vi.restoreAllMocks());

describe('sign', () => {
  it('is hex HMAC-SHA256 of "<timestamp>.<body>"', () => {
    const body = '{"task_id":42,"task_no":"T42","event":"claimed"}';
    expect(sign('shh', '1700000000', body)).toBe('74af3f44e9d6ef86be45cd05fb82aa1f109e66df88c9f46bde376370fdb39743');
  });
});

describe('command template', () => {
  it('substitutes {taskId} and {taskNo}', () => {
    expect(renderCommand('hermes chat -q "处理 good7ob 任务 {taskId} ({taskNo})"', task)).toBe(
      'hermes chat -q "处理 good7ob 任务 42 (T42)"'
    );
  });

  it('rejects any other placeholder', () => {
    expect(() => validateCommandTemplate('claude -p "{name}"')).toThrow(/\{name\}/);
    expect(() => resolveAgentConfig({ forward: { command: 'x {projectId}' } })).toThrow(/占位符/);
    expect(() => withAgentValue({}, 'forward.command', 'x {name}')).toThrow(/占位符/);
  });

  it('refuses non-id characters in substituted values', () => {
    expect(() => renderCommand('run {taskNo}', { id: 1, taskNo: 'x;rm' })).toThrow(/非法字符/);
  });
});

describe('forwardWebhook', () => {
  it('posts the signed body with the agreed headers', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 202 } as never);
    await forwardWebhook('http://127.0.0.1:8644/webhooks/good7ob-task', 'shh', task, 1700000000999);
    const [url, body, conf] = post.mock.calls[0] as any[];
    expect(url).toBe('http://127.0.0.1:8644/webhooks/good7ob-task');
    expect(JSON.parse(body)).toEqual({ task_id: 42, task_no: 'T42', name: task.name, project_id: 3, event: 'claimed' });
    expect(conf.headers['X-Webhook-Timestamp']).toBe('1700000000');
    expect(conf.headers['X-Webhook-Signature-V2']).toBe(sign('shh', '1700000000', body));
    expect(conf.headers['X-Request-ID']).toBe('good7ob-task-42-1700000000123');
  });

  it('non-2xx is a failure', async () => {
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 500 } as never);
    await expect(forwardWebhook('http://x', 's', task)).rejects.toThrow(/HTTP 500/);
  });
});

describe('forwardCommand', () => {
  it('fails when the command exits non-zero within the watch window', async () => {
    await expect(forwardCommand('exit 3', task, 1000)).rejects.toThrow(/code=3/);
  });

  it('succeeds when the command exits 0 or keeps running; a running command yields its pid (M4)', async () => {
    await expect(forwardCommand('true {taskId}', task, 1000)).resolves.toBeUndefined();
    const pid = await forwardCommand('sleep 1', task, 100);
    expect(typeof pid).toBe('number');
    expect(() => process.kill(pid as number, 0)).not.toThrow();
  });
  it('N8 转交后子进程退出：exit 监听还在，回调给出 pid', async () => {
    const onExit = vi.fn();
    const pid = await forwardCommand('sleep 0.4', task, 100, undefined, onExit);
    expect(typeof pid).toBe('number');
    expect(onExit).not.toHaveBeenCalled();
    for (let i = 0; i < 50 && !onExit.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(onExit).toHaveBeenCalledWith(pid);
  });
});

describe('agent config', () => {
  it('applies defaults and requires exactly one forward target', () => {
    const cfg = resolveAgentConfig(undefined);
    expect(cfg).toMatchObject({ intervalSeconds: 15, expectedMinutes: 60, graceMinutes: 30 });
    expect(() => requireForward(cfg)).toThrow(/未配置转交方式/);
    expect(() => requireForward(resolveAgentConfig({ forward: { url: 'http://x' } }))).toThrow(/secret/);
    expect(() => requireForward(resolveAgentConfig({ forward: { url: 'http://x', secret: 's', command: 'c' } }))).toThrow(
      /只能配置一个/
    );
    expect(withAgentValue({}, 'graceMinutes', '45')).toEqual({ graceMinutes: 45 });
    expect(() => withAgentValue({}, 'graceMinutes', 'abc')).toThrow(/正数/);
  });

  it('runner defaults: agent.slots / envTags / agentKind / hostId (prd-0136)', () => {
    expect(withAgentValue({}, 'slots', '2')).toEqual({ slots: 2 });
    expect(() => withAgentValue({}, 'slots', '9')).toThrow(/1 到 8/);
    expect(withAgentValue({}, 'envTags', 'dev,Test')).toEqual({ envTags: ['dev', 'test'] });
    expect(() => withAgentValue({}, 'envTags', 'staging')).toThrow(/staging/);
    expect(withAgentValue({}, 'agentKind', 'codex')).toEqual({ agentKind: 'CODEX' });
    expect(withAgentValue({ slots: 2 }, 'slots', '')).toEqual({ slots: undefined });
    const cfg = resolveAgentConfig({ slots: 3, envTags: ['prod'], agentKind: 'CUSTOM', hostId: 'box' });
    expect(cfg).toMatchObject({ slots: 3, envTags: ['prod'], agentKind: 'CUSTOM', hostId: 'box' });
    expect(resolveAgentConfig({})).toMatchObject({ slots: undefined, envTags: undefined, agentKind: undefined });
  });
});

// fix: BUG-634 review M2 — only the forwarded session may charge its tokens to the step it was handed
describe('childEnv', () => {
  it('marks the forwarded session with the step it works on, on top of the base and profile env', () => {
    expect(childEnv({ ...task, stepId: 45 }, { K: 'v' }, { PATH: '/bin' })).toEqual({ PATH: '/bin', K: 'v', GOOD7OB_SLOT_STEP_ID: '45', GOOD7OB_TASK_ID: '42' });
  });

  it('a free-pool task (no step) gets no marker, and a stale marker from the parent is dropped', () => {
    expect(childEnv({ ...task, stepId: null }, undefined, { PATH: '/bin', GOOD7OB_SLOT_STEP_ID: '9' })).toEqual({ PATH: '/bin', GOOD7OB_TASK_ID: '42' });
  });

  it('子进程环境有 GOOD7OB_TASK_ID 与 G7B_SESSION_ID；没有会话号时清掉继承来的', () => {
    expect(childEnv({ id: 165, stepId: null, sessionId: 'rc_4l' }, undefined, { PATH: '/bin' }))
      .toMatchObject({ GOOD7OB_TASK_ID: '165', G7B_SESSION_ID: 'rc_4l', PATH: '/bin' });
    const env = childEnv({ id: 165, stepId: null, sessionId: null }, undefined, { G7B_SESSION_ID: 'stale', GOOD7OB_TASK_ID: '9' });
    expect(env.G7B_SESSION_ID).toBeUndefined();
    expect(env.GOOD7OB_TASK_ID).toBe('165');
  });
});
