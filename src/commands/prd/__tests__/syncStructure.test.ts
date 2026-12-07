/**
 * `good7ob prd sync-structure` — the command marks vanished requirements 已移除, so it must not write on --dry-run
 * and must stop (listing the impact) when the server answers NEEDS_CONFIRMATION without --confirm.
 */

import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { registerPrdCommands } from '../index';
import { bizError, Envelope, ok, runCli } from '../../../utils/__tests__/cliHarness';

const INDEX = `
| MOD-01-SUB-01 | 账户 | fun-a-0001 | 登录 | DONE | [→](./a.md) |
| MOD-01-SUB-02 | 支付 | fun-b-0001 | 付款 | TODO | [→](./b.md) |
`;
const prdFile = (fun: string, rp: string) =>
  `| 1.0.3 | 2026-11-01 | PM | x |\n\n## FP-1 · x\n\n**FP ID**：\`${fun}\`\n\n| \`${rp}\` | 规则 | Data | 1 |\n`;

function prdDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g7b-sync-'));
  fs.writeFileSync(path.join(dir, 'prd-0000-requirement-index.md'), INDEX);
  fs.writeFileSync(path.join(dir, 'prd-0001-a.md'), prdFile('fun-a-0001', 'rp-a-0001'));
  fs.writeFileSync(path.join(dir, 'prd-0002-b.md'), prdFile('fun-b-0001', 'rp-b-0001'));
  return dir;
}

const report = (status: string, extra: Record<string, unknown> = {}) => ok({
  status, counts: { rp: { created: 0, updated: 0, unchanged: 0, failed: 0, removed: 1 } },
  errors: [], changes: [{ code: 'rp-a-0009', field: 'status', from: '有效', to: '已移除' }], completeness: [], notes: [], ...extra,
});
const impacts = [{ nodeType: 'RP', nodeId: 9, kind: 'TASK', refId: 1450, name: '实现登录', status: 'in_progress' }];

const sync = (args: string[], responder: (n: number) => Envelope) => {
  let n = 0;
  return runCli(registerPrdCommands, ['prd', 'sync-structure', '--prd-dir', prdDir(), '--product', '10', '--tenant', '1', ...args],
    () => responder(n++));
};
const bodies = (r: Awaited<ReturnType<typeof sync>>) => r.http.post.mock.calls.map(([url, body]) => ({ url, ...(body as any) }));
const otherWrites = (r: Awaited<ReturnType<typeof sync>>) =>
  [r.http.put, r.http.patch, r.http.delete].reduce((n, spy) => n + spy.mock.calls.length, 0);

describe('good7ob prd sync-structure', () => {
  it('is registered under prd', async () => {
    const r = await runCli(registerPrdCommands, ['prd', '--help']);
    expect(r.stdout).toContain('sync-structure');
  });

  it('--dry-run sends dryRun=true for every file, writes nothing, and lists the diff', async () => {
    const r = await sync(['--dry-run'], () => report('DRY_RUN', { impacts }));
    const sent = bodies(r);
    expect(sent.map((b) => [b.url, b.prdNo, b.prdVersion, b.dryRun])).toEqual([
      ['/forge/structuring/sync', 'prd-0001', '1.0.3', true],
      ['/forge/structuring/sync', 'prd-0002', '1.0.3', true],
    ]);
    expect(sent.every((b) => !('confirm' in b))).toBe(true);
    expect(otherWrites(r)).toBe(0);
    expect(r.stdout).toContain('rp-a-0009  status: 有效 → 已移除');
    expect(r.stdout).toContain('任务 #1450');
    expect(r.stdout).toContain('--dry-run，未写入');
    expect(r.exitCode).toBeUndefined();
  });

  it('stops at NEEDS_CONFIRMATION without --confirm: lists the impact and does not send the remaining files', async () => {
    const r = await sync([], () => report('NEEDS_CONFIRMATION', { impacts }));
    expect(bodies(r).map((b) => [b.prdNo, b.dryRun, 'confirm' in b])).toEqual([['prd-0001', false, false]]);
    expect(r.stdout).toContain('任务 #1450 实现登录 [in_progress]');
    expect(r.stdout).toContain('--confirm');
    expect(r.stdout).toContain('未发送：prd-0002-b.md');
    expect(r.exitCode).toBe(1);
  });

  it('--confirm sends confirm=true and goes through every file', async () => {
    const r = await sync(['--confirm'], () => report('SYNCED'));
    expect(bodies(r).map((b) => [b.prdNo, b.confirm, b.dryRun])).toEqual([['prd-0001', true, false], ['prd-0002', true, false]]);
    expect(r.exitCode).toBeUndefined();
  });

  it('on a server error prints what was already synced and which files were not sent', async () => {
    const r = await sync([], (n) => (n === 0 ? report('SYNCED') : bizError(500, 'PRD prd-0002 当前状态为 draft，新版本批准后才能同步需求树')));
    expect(r.stdout).toContain('prd-0001-a.md  [SYNCED]');
    expect(r.stderr).toContain('prd-0002-b.md');
    expect(r.stderr).toContain('新版本批准后才能同步需求树');
    expect(r.exitCode).toBe(1);
  });
});
