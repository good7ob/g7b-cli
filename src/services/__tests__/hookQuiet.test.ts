import { describe, expect, it, vi } from 'vitest';
import { isHookRun, muteForHook } from '../hookQuiet';

const argv = (...a: string[]) => ['node', 'good7ob', ...a];

describe('hookQuiet：hook 里启动时的提示（环境横幅、配置读取失败）不进 git push 的终端', () => {
  it('只认 agent hook …，--profile 在前面也算', () => {
    expect(isHookRun(argv('agent', 'hook', 'git-pre-push', 'origin'))).toBe(true);
    expect(isHookRun(argv('--profile', 'dev', 'agent', 'hook', 'prompt'))).toBe(true);
    expect(isHookRun(argv('--profile=dev', 'agent', 'hook', 'prompt'))).toBe(true);
    expect(isHookRun(argv('agent', 'hooks', 'install'))).toBe(false);
    expect(isHookRun(argv('pm', 'task', 'create', '--name', 'agent', 'hook'))).toBe(false);
    expect(isHookRun(argv())).toBe(false);
  });
  it('hook 时 console 的输出全部静音，其他命令不动', () => {
    const c = { log: vi.fn(), error: vi.fn(), warn: vi.fn() };
    const { error } = c;
    muteForHook(argv('agent', 'status'), c);
    c.error('a');
    expect(error).toHaveBeenCalledTimes(1);
    muteForHook(argv('agent', 'hook', 'prompt'), c);
    c.error('b');
    c.warn('b');
    expect(error).toHaveBeenCalledTimes(1);
  });
});
