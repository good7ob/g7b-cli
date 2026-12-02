import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerBugCommands } from '../bug';
import { bugScope, parseBugRef } from '../bugRef';
import { noHttpCalls, ok, runCli } from '../../../utils/__tests__/cliHarness';

/** api-0191: `qc bug` accepts a long id, BUG-12 (any case) or 12; writes only ever see the long id. */

const LONG = '2118174692280152066';
const bug = { id: LONG, projectId: 4, orgId: 7, bugNo: 12, displayNo: 'BUG-12', title: '登录失败', status: 'open', severity: 'major' };

const register = (program: Command) => registerBugCommands(program.command('qc'));
const answer = (method: string) => ok(method === 'get' ? { bug, history: [] } : { ...bug, status: 'in_progress' });
const run = (args: string[]) => runCli(register, ['qc', 'bug', ...args], (m) => answer(m));

beforeEach(() => {
  delete process.env.GOOD7OB_PROJECT_ID;
  delete process.env.GOOD7OB_ORG_ID;
});
afterEach(() => vi.restoreAllMocks());

describe('parseBugRef', () => {
  it.each([LONG, '1234567890123456'])('%s is a long id', (ref) => {
    expect(parseBugRef(ref)).toEqual({ kind: 'id', id: ref });
  });
  it.each([['BUG-12', 12], ['bug-12', 12], ['Bug-7', 7], ['12', 12], [' 12 ', 12]])('%s is number %s', (ref, no) => {
    expect(parseBugRef(ref)).toEqual({ kind: 'no', no });
  });
  it.each(['', 'BUG-0', '0', '12a', 'TASK-12', '-1', 'BUG-', '1600-3', 'BUG-12-1'])('%s is rejected', (ref) => {
    expect(() => parseBugRef(ref)).toThrow('Bug');
  });
});

describe('bugScope', () => {
  it('--org / --project win', () => {
    expect(bugScope({ org: '7' }, {}, {})).toEqual({ orgId: 7 });
    expect(bugScope({ project: '4' }, {}, {})).toEqual({ projectId: 4 });
  });
  it('falls back to the configured project, then org', () => {
    expect(bugScope({}, { projectId: 9 }, {})).toEqual({ projectId: 9 });
    expect(bugScope({}, { orgId: 2 }, {})).toEqual({ orgId: 2 });
  });
  it('nothing given = personal space (no scope)', () => {
    expect(bugScope({}, {}, {})).toEqual({});
  });
  it('still refuses --org with --project', () => {
    expect(() => bugScope({ org: '7', project: '4' }, {}, {})).toThrow('只能二选一');
  });
});

describe('qc bug get', () => {
  it('long id: one GET without scope', async () => {
    const r = await run(['get', LONG]);
    expect(r.http.get.mock.calls).toEqual([[`/qc/bugs/${LONG}`, { params: undefined }]]);
  });
  it.each(['BUG-12', 'bug-12', '12'])('%s + --org 7 asks BUG-12 with orgId', async (ref) => {
    const r = await run(['get', ref, '--org', '7']);
    expect(r.http.get.mock.calls).toEqual([['/qc/bugs/BUG-12', { params: { orgId: 7 } }]]);
  });
  it('--project 4 sends projectId', async () => {
    const r = await run(['get', '12', '--project', '4']);
    expect(r.http.get.mock.calls).toEqual([['/qc/bugs/BUG-12', { params: { projectId: 4 } }]]);
  });
  it('no scope anywhere = personal space, no params', async () => {
    const r = await run(['get', 'BUG-3']);
    expect(r.http.get.mock.calls).toEqual([['/qc/bugs/BUG-3', { params: undefined }]]);
  });
  it('shows displayNo next to the id', async () => {
    const r = await run(['get', '12', '--org', '7']);
    expect(r.stdout).toContain(`ID:           ${LONG}  (BUG-12)`);
  });
  it('shows only the long id when displayNo is missing', async () => {
    const r = await runCli(register, ['qc', 'bug', 'get', LONG], ok({ bug: { ...bug, displayNo: null, bugNo: null }, history: [] }));
    expect(r.stdout).toContain(`ID:           ${LONG}\n`);
    expect(r.stdout).not.toContain('(null)');
  });
  it('--json passes the new fields through', async () => {
    const r = await run(['get', '12', '--org', '7', '--json']);
    expect(JSON.parse(r.stdout).bug).toMatchObject({ bugNo: 12, displayNo: 'BUG-12', orgId: 7 });
  });
  it('rejects a bad ref before any request', async () => {
    const r = await run(['get', 'TASK-12']);
    expect(r.exitCode).toBe(1);
    expect(noHttpCalls(r)).toBe(true);
  });
});

describe('writes resolve a short number to the long id first', () => {
  it('transition', async () => {
    const r = await run(['transition', 'BUG-12', 'in_progress', '--org', '7']);
    expect(r.http.get.mock.calls).toEqual([['/qc/bugs/BUG-12', { params: { orgId: 7 } }]]);
    expect(r.http.post.mock.calls[0][0]).toBe(`/qc/bugs/${LONG}/transition`);
    expect(r.stdout).toContain('BUG-12');
    expect(r.stderr).toContain(LONG);
  });
  it('update', async () => {
    const r = await run(['update', '12', '--title', 'x', '--project', '4']);
    expect(r.http.get.mock.calls).toEqual([['/qc/bugs/BUG-12', { params: { projectId: 4 } }]]);
    expect(r.http.put.mock.calls[0][0]).toBe(`/qc/bugs/${LONG}`);
  });
  it('assign', async () => {
    const r = await run(['assign', 'BUG-12', '--assigned-to', '5', '--org', '7']);
    expect(r.http.post.mock.calls[0][0]).toBe(`/qc/bugs/${LONG}/assign`);
  });
  it('a long id writes directly, no lookup', async () => {
    const r = await run(['transition', LONG, 'in_progress']);
    expect(r.http.get).not.toHaveBeenCalled();
    expect(r.http.post.mock.calls[0][0]).toBe(`/qc/bugs/${LONG}/transition`);
  });
  it('a failed lookup writes nothing', async () => {
    const r = await runCli(register, ['qc', 'bug', 'assign', '99', '--org', '7'], { code: 500, msg: 'Bug不存在，编号: BUG-99', success: false });
    expect(r.exitCode).toBe(1);
    expect(r.http.post).not.toHaveBeenCalled();
  });
});

describe('qc bug list', () => {
  it('prints displayNo beside the id, id alone when missing', async () => {
    const list = { total: 2, list: [bug, { ...bug, id: '2118174692280152099', displayNo: null }] };
    const r = await runCli(register, ['qc', 'bug', 'list', '4'], ok(list));
    expect(r.stdout).toContain(`BUG-12 ${LONG}`);
    expect(r.stdout).toMatch(/\n2118174692280152099 /);
  });
});
