import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { hasManagedHooks, isOurCommand, managedHook, readSettings, serializeLike, withManagedHooks, withoutManagedHooks } from '../settingsHooks';

const other = { hooks: [{ type: 'command', command: 'echo hi' }] };
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-hooks-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('withManagedHooks', () => {
  it('TS-26 空 settings：四个事件各一条，hook timeout 5、Stop 沿用 30；不注册子代理事件', () => {
    const { settings, changed } = withManagedHooks({}, 'good7ob');
    expect(changed).toBe(true);
    expect(settings.hooks).toEqual({
      SessionStart: [{ hooks: [{ type: 'command', command: 'good7ob agent hook session-start', timeout: 5 }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'good7ob agent hook prompt', timeout: 5 }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'good7ob agent hook session-end', timeout: 5 }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook', timeout: 30 }] }],
    });
    expect(Object.keys(settings.hooks)).not.toContain('SubagentStart');
    expect(Object.keys(settings.hooks)).not.toContain('SubagentStop');
    expect(JSON.stringify(settings)).not.toMatch(/apiKey|Bearer|g7k_/);
  });
  it('TS-27 已有别的 hook 和旧版我们的：原地替换不重复，别的保持原样与顺序；再装一次 changed=false', () => {
    const before = { model: 'sonnet', hooks: { UserPromptSubmit: [other, { matcher: '', hooks: [{ type: 'command', command: 'good7ob agent hook prompt --old', timeout: 9 }] }, other] } };
    const { settings, changed } = withManagedHooks(before, 'good7ob');
    expect(changed).toBe(true);
    expect(settings.hooks.UserPromptSubmit).toEqual([other, { matcher: '', hooks: [{ type: 'command', command: 'good7ob agent hook prompt', timeout: 5 }] }, other]);
    expect(settings.model).toBe('sonnet');
    const again = withManagedHooks(settings, 'good7ob');
    expect(again.changed).toBe(false);
    expect(again.settings).toBe(settings);
  });
  it('重复的我们的条目去重，删空的组', () => {
    const dup = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook', timeout: 30 }] }, { hooks: [{ type: 'command', command: 'good7ob agent report-usage --hook' }] }] } };
    expect(withManagedHooks(dup, 'good7ob', ['Stop']).settings.hooks.Stop).toEqual([{ hooks: [managedHook('Stop', 'good7ob')] }]);
  });
  it('project 级：会话 hook 带 --scope project，Stop 不带；从 user 级命令原地替换', () => {
    const { settings } = withManagedHooks({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'good7ob agent hook session-start', timeout: 5 }] }] } }, 'good7ob', undefined, 'project');
    expect(settings.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'good7ob agent hook session-start --scope project', timeout: 5 }] }]);
    expect(settings.hooks.Stop[0].hooks[0].command).toBe('good7ob agent report-usage --hook');
    expect(withManagedHooks(settings, 'good7ob', undefined, 'project').changed).toBe(false);
  });
  it('只管同名 cli 的条目：good7ob-dev 的不动', () => {
    const s = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'good7ob-dev agent report-usage --hook' }] }] } };
    expect(withManagedHooks(s, 'good7ob', ['Stop']).settings.hooks.Stop).toHaveLength(2);
    expect(isOurCommand('good7ob-dev agent hook prompt', 'good7ob')).toBe(false);
    expect(isOurCommand('good7ob agent hook prompt --scope project', 'good7ob')).toBe(true);
  });
  it('只装 Stop（原 withStopHook 用例）：保留别的设置，只追加一次；空 settings 也可', () => {
    const first = withManagedHooks({ model: 'sonnet', hooks: { Stop: [other] } }, 'good7ob', ['Stop']);
    expect(first.changed).toBe(true);
    expect(first.settings.model).toBe('sonnet');
    expect(first.settings.hooks.Stop).toHaveLength(2);
    expect(Object.keys(first.settings.hooks)).toEqual(['Stop']);
    expect(withManagedHooks(first.settings, 'good7ob', ['Stop']).changed).toBe(false);
    expect(withManagedHooks({}, 'good7ob', ['Stop']).settings.hooks.Stop[0].hooks[0].command).toBe('good7ob agent report-usage --hook');
  });
  it('卸载删我们的项、空组、空键与空 hooks', () => {
    const installed = withManagedHooks({ model: 'sonnet', hooks: { Stop: [other] } }, 'good7ob').settings;
    expect(hasManagedHooks(installed, 'good7ob')).toBe(true);
    expect(withoutManagedHooks(installed, 'good7ob').settings).toEqual({ model: 'sonnet', hooks: { Stop: [other] } });
    expect(withoutManagedHooks(withManagedHooks({}, 'good7ob').settings, 'good7ob').settings).toEqual({});
    expect(withoutManagedHooks({ model: 'x' }, 'good7ob').changed).toBe(false);
  });
});

describe('settings file', () => {
  it('serializeLike 保留 4 空格缩进与无结尾换行；新文件 2 空格加换行', () => {
    const raw = '{\n    "a": 1\n}';
    expect(serializeLike(raw, { a: 1 })).toBe(raw);
    expect(serializeLike('{\n\t"a": 1\n}\n', { a: 2 })).toBe('{\n\t"a": 2\n}\n');
    expect(serializeLike(null, { a: 1 })).toBe('{\n  "a": 1\n}\n');
  });
  it('readSettings：非法 JSON 抛出且带「未修改」，不存在 → exists=false、value={}', () => {
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ "hooks": ');
    expect(() => readSettings(bad)).toThrow(/不是合法 JSON，未修改/);
    expect(readSettings(path.join(dir, 'none.json'))).toEqual({ exists: false, raw: null, value: {} });
  });
});
