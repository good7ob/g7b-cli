import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerUiCommands } from '../index';
import { Envelope, Responder, bizError, noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';

/** prd-0192 (api-0004 §6.4): `ui version create --task` (JSON body) and `ui preview add --task` (one form field). */

const ui = (args: string[], response: Responder = ok(null)) => runCli(registerUiCommands, ['ui', ...args], response);
const started = (id: number, no: string) => ({ taskId: id, taskNo: no, source: 'PLATFORM', outcome: 'ADVANCED', message: `已开始 #${no}《x》` });
const withSync = (data: unknown, ...taskSync: unknown[]) => ({ ...ok(data), taskSync } as Envelope);

let dir: string;
let html: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-task-'));
  html = path.join(dir, 'a.html');
  fs.writeFileSync(html, '<p>hi</p>');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe('ui version create --task', () => {
  const args = ['version', 'create', '9', '--type', 'current', '--label', 'v2'];

  it('sends taskIds in the JSON body and prints the results', async () => {
    const r = await ui([...args, '--task', '165'], withSync({ id: 3 }, started(165, '41-5')));
    expect(r.http.post).toHaveBeenCalledWith('/forge/ui-design/screens/9/versions', { versionType: 'current', label: 'v2', taskIds: [165] });
    expect(r.stdout).toBe('✓ 版本已创建: #3 v2');
    expect(r.stderr).toContain('✓ 已开始 #41-5《x》');
  });

  it('without --task sends no taskIds: an empty list would clear the tasks linked to the screen', async () => {
    const r = await ui(args, ok({ id: 3 }));
    expect(Object.keys(r.http.post.mock.calls[0][1] as object)).not.toContain('taskIds');
    expect(r.stderr).toBe('');
  });

  it('its help says the tasks replace those linked to the screen; `version update` takes no --task', async () => {
    expect((await ui(['version', 'create', '--help'])).stdout.replace(/\s+/g, '')).toContain('替换该页面已关联的任务');
    const r = await ui(['version', 'update', '3', '--screen', '9', '--task', '165']);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });
});

describe('ui preview add --task', () => {
  const args = () => ['preview', 'add', '--org', '7', '--name', '首页稿', '--file', html];
  const form = (r: Awaited<ReturnType<typeof ui>>) => (r.http.post.mock.calls[0][1] as { getBuffer(): Buffer }).getBuffer().toString('utf8');

  it('sends taskIds=165,166 as one form field and prints the results', async () => {
    const r = await ui([...args(), '--task', '165', '--task', '166', '--json'], withSync({ preview: { id: 4 } }, started(165, '41-5'), started(166, '41-6')));
    expect(r.http.post.mock.calls[0][0]).toBe('/api/v1/ui-previews');
    expect(form(r)).toMatch(/name="taskIds"\r\n\r\n165,166\r\n/);
    expect(JSON.parse(r.stdout)).toEqual({ preview: { id: 4 } });
    expect(r.stderr).toContain('✓ 已开始 #41-5《x》');
    expect(r.stderr).toContain('✓ 已开始 #41-6《x》');
  });

  it('without --task there is no such field', async () => {
    expect(form(await ui(args(), ok({ preview: { id: 4 } })))).not.toContain('taskIds');
  });

  it('the file is checked before a number is resolved, and nothing is uploaded when the server refuses the tasks', async () => {
    const bad = await ui(['preview', 'add', '--org', '7', '--name', 'n', '--file', path.join(dir, 'nope.html'), '--task', '41-5']);
    expect(bad.stderr).toContain('不是可读文件');
    expect(noHttpCalls(bad)).toBe(true);
    const refused = await ui([...args(), '--task', '165'], bizError(1001, '关联任务 #41-5 不在本产品的项目里'));
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('关联任务 #41-5 不在本产品的项目里');
  });
});
