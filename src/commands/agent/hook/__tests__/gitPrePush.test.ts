import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { ok, runCli } from '../../../../utils/__tests__/cliHarness';
import { createBudget } from '../budget';
import { HookDeps } from '../events';
import { GitPrePushDeps, NO_TASK_HINT, PushCommit, clipBranch, clipSubject, commitRange, commitsToSend, describePushResult, onGitPrePush, parsePushLines, readCommits, repoNameOf } from '../gitPrePush';
import { HookHttp, HookHttpError, createHookHttp } from '../hookHttp';
import { hookIo, registerHookCommands } from '../index';
import { refKey, refsFromBranch } from '../refs';
import { UnlinkedHintStore } from '../linkGate';
import { SessionStateStore } from '../sessionState';

vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as typeof import('os');
  const homedir = () => (globalThis as { __agentTestHome?: string }).__agentTestHome ?? '/nonexistent-test-home';
  return { ...actual, default: { ...actual, homedir }, homedir };
});

let dir: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-')));
  (globalThis as { __agentTestHome?: string }).__agentTestHome = dir;
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Fake = GitPrePushDeps & { http: { get: any; post: any; hasKey: () => boolean }; stderr: ReturnType<typeof vi.fn>; readCommits: any };

function fakeDeps(o: { gitProject?: number; env?: NodeJS.ProcessEnv; commits?: PushCommit[]; http?: HookHttp } = { gitProject: 1 }): Fake {
  return {
    http: o.http ?? { hasKey: () => true, get: vi.fn(), post: vi.fn() },
    budget: createBudget(),
    store: new SessionStateStore(path.join(dir, 'sessions')),
    env: o.env ?? {},
    home: path.join(dir, 'home'),
    now: () => Date.parse('2026-12-16T01:00:00Z'),
    gitBranch: () => undefined,
    gitProjectId: () => o.gitProject,
    repoRoot: () => '/r',
    scope: 'user',
    hints: new UnlinkedHintStore(path.join(dir, 'hints.json')),
    configured: { projectId: 9 },
    rulesFile: path.join(dir, 'rules.json'),
    cliVersion: '0.6.0',
    upgrade: 'u',
    readCommits: vi.fn(() => o.commits ?? []),
    stderr: vi.fn(),
  } as unknown as Fake;
}
const commit = (subject: string, c = 'a'): PushCommit => ({ sha: c.repeat(40), subject, committedAt: '2026-12-15T10:02:00+09:00' });
const ZERO = '0'.repeat(40);
const line = (branch: string, remoteSha = ZERO) => `refs/heads/${branch} ${'a'.repeat(40)} refs/heads/${branch} ${remoteSha}\n`;
const advanced = { results: [{ taskId: 165, taskNo: '41-5', ref: 'feat/165-signal', source: 'CODE', outcome: 'ADVANCED' }] };

describe('解析 git 给的参数', () => {
  it('跳过删除与 tag', () => {
    expect(parsePushLines('refs/heads/feat/165-signal a1 refs/heads/feat/165-signal 0000\n(delete) 0000 refs/heads/old b2\nrefs/tags/v1 c3 refs/tags/v1 0000\nrefs/heads/x d4 refs/tags/x 0000\n\n'))
      .toEqual([{ localRef: 'refs/heads/feat/165-signal', localSha: 'a1', remoteRef: 'refs/heads/feat/165-signal', remoteSha: '0000' }]);
    expect(parsePushLines('')).toEqual([]);
    expect(parsePushLines('{}')).toEqual([]);
  });
  it('DD20：只传仓库名，不传 URL、账号、令牌', () => {
    expect(repoNameOf('git@github.com:good7ob/backend.git', 'origin')).toBe('backend');
    expect(repoNameOf('git@host:backend.git', 'origin')).toBe('backend');
    expect(repoNameOf('https://user:tok@host/a/backend.git/', 'origin')).toBe('backend');
    expect(repoNameOf('https://host/a/backend?token=x', 'origin')).toBe('backend');
    expect(repoNameOf('/srv/bare/backend.git', 'origin')).toBe('backend');
    expect(repoNameOf('/srv/backend/.git', 'origin')).toBe('backend');
    expect(repoNameOf('C:\\repos\\backend.git', 'origin')).toBe('backend');
    expect(repoNameOf(undefined, 'origin')).toBe('origin');
    expect(repoNameOf('https://user:tok@host', 'https://user:tok@host')).toBe('repo');
    expect(repoNameOf('..', '..')).toBe('repo');
    expect(repoNameOf(`/x/${'n'.repeat(200)}`, 'origin')).toHaveLength(100);
  });
  it('提交范围：只算任何远端都还没有的提交，已有分支再去掉它的旧 sha，最多读 500 条', () => {
    const l = (remoteSha: string) => ({ localRef: 'refs/heads/x', localSha: 'a', remoteRef: 'refs/heads/x', remoteSha });
    const fmt = '--format=%H%x09%cI%x09%s';
    expect(commitRange(l('0000'))).toEqual(['log', fmt, 'a', '--not', '--remotes', '-n', '500']);
    expect(commitRange(l('b'))).toEqual(['log', fmt, 'b..a', '--not', '--remotes', '-n', '500']);
  });
});

describe('截断不产生别的任务号', () => {
  /** `head` up to the 300th character, with `cut` characters of `ref` inside the limit. */
  const subjectWith = (ref: string, cut: number) => `g7b ${'x'.repeat(300 - 4 - cut - 1)} ${ref} 后面还有`;
  it.each([
    ['#165', 1], ['#165', 2], ['#165', 3],
    ['#41-5', 3], ['#41-5', 4], // before and after the `-`
    ['#41-52', 5],
  ])('标题第 300 字落在 %s 的第 %i 字后：整个号去掉', (ref, cut) => {
    const full = subjectWith(ref, cut);
    expect(full.slice(0, 300).endsWith(ref.slice(0, cut))).toBe(true);
    const out = clipSubject(full);
    expect(out).toBe(full.slice(0, 300 - cut));
    expect(out).not.toContain('#');
  });
  it.each(['#165', '#41-5'])('正好在 %s 末尾：保留', (ref) => {
    const out = clipSubject(subjectWith(ref, ref.length));
    expect(out).toHaveLength(300);
    expect(out.endsWith(` ${ref}`)).toBe(true);
  });
  it('前面完整的号不受影响；不超长的原样；不切开 emoji', () => {
    expect(clipSubject(`g7b #165 ${'x'.repeat(289)}, #166`)).toBe(`g7b #165 ${'x'.repeat(289)}, `);
    expect(clipSubject('feat: x g7b #165')).toBe('feat: x g7b #165');
    expect(clipSubject(`${'x'.repeat(299)}😀`)).toBe('x'.repeat(299));
  });
  it.each([
    ['最后一段很长', `feat/165-${'b'.repeat(300)}`],
    ['显示号，最后一段很长', `feat/41-5-${'b'.repeat(300)}`],
    ['号正好跨过 255', `${'a/'.repeat(126)}a/165-x`],
    ['显示号正好跨过 255', `${'a/'.repeat(126)}41-5-x`],
    ['中间段带号、最后一段不带', `x/165-${'b'.repeat(245)}/${'c'.repeat(30)}`],
    ['最后一段 254 字', `feat/165-${'b'.repeat(250)}`],
  ])('分支名超过 255：识别结果和原来一样（%s）', (_n, branch) => {
    const key = (b: string) => refsFromBranch(b).map(refKey);
    const out = clipBranch(branch);
    expect(branch.length).toBeGreaterThan(255);
    expect(out.length).toBeLessThanOrEqual(255);
    expect(out).toMatch(/^[^/]/);
    expect(key(out)).toEqual(key(branch));
  });
});

describe('readCommits（真实 git）', () => {
  let repo: string;
  const git = (...a: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
  const at = (localSha: string, remoteSha = ZERO) => ({ localRef: 'refs/heads/x', localSha, remoteRef: 'refs/heads/x', remoteSha });
  const subjects = (cs: PushCommit[]) => cs.map((c) => c.subject);
  beforeEach(() => {
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'base g7b #1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  it('新分支：从旧到新（首个提交在前，服务端据此取开始时间），标题里的制表符保留', () => {
    git('commit', '-q', '--allow-empty', '-m', 'one\ttab');
    git('commit', '-q', '--allow-empty', '-m', 'two 二\n\nbody g7b #9');
    const r = readCommits(repo, at(git('rev-parse', 'HEAD')), 5000);
    expect(subjects(r)).toEqual(['one\ttab', 'two 二']);
    expect(r[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(r[0].committedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/);
  });
  it('把 origin/main 合进分支再推：别人已在远端的提交不算这次推送的', () => {
    git('checkout', '-qb', 'x');
    git('commit', '-q', '--allow-empty', '-m', 'mine');
    const pushed = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'someone g7b #77');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', 'x');
    git('merge', '-q', '--no-ff', '-m', 'merge main', 'main');
    expect(subjects(readCommits(repo, at(git('rev-parse', 'HEAD'), pushed), 5000))).toEqual(['merge main']);
  });
  it('远端 sha 本地没有（强推盖掉别人的提交）：退回新分支的算法', () => {
    git('commit', '-q', '--allow-empty', '-m', 'mine');
    expect(subjects(readCommits(repo, at(git('rev-parse', 'HEAD'), 'b'.repeat(40)), 5000))).toEqual(['mine']);
  });
  it('新建分支、强推改写过的分支：只报还没推过的', () => {
    git('checkout', '-qb', 'x');
    git('commit', '-q', '--allow-empty', '-m', 'v1');
    const old = git('rev-parse', 'HEAD');
    expect(subjects(readCommits(repo, at(old), 5000))).toEqual(['v1']);
    git('update-ref', 'refs/remotes/origin/x', old);
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'v2');
    expect(subjects(readCommits(repo, at(git('rev-parse', 'HEAD'), old), 5000))).toEqual(['v2']);
  });
  it('直接推 URL，目标分支没有跟踪引用：去掉它的旧 sha 之前的提交', () => {
    git('update-ref', '-d', 'refs/remotes/origin/main');
    const old = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'mine');
    expect(subjects(readCommits(repo, at(git('rev-parse', 'HEAD'), old), 5000))).toEqual(['mine']);
  });
  describe('两个远端（upstream + 自己的 fork）', () => {
    const push = async (branch: string, o: object = advanced) => {
      const d = fakeDeps();
      d.readCommits = readCommits;
      d.http.post.mockResolvedValue(o);
      const r = await onGitPrePush({ remote: 'origin', url: 'https://x/fork.git', stdin: `refs/heads/${branch} ${git('rev-parse', branch)} refs/heads/${branch} ${ZERO}\n`, cwd: repo }, d);
      return { r, d, sent: d.http.post.mock.calls.map((c: any[]) => [c[1].branch, subjects(c[1].commits)]) };
    };
    beforeEach(() => {
      git('checkout', '-qb', 'up');
      git('commit', '-q', '--allow-empty', '-m', 'someone g7b #77');
      git('update-ref', 'refs/remotes/upstream/main', 'HEAD'); // origin (the fork) is behind
    });
    it('从 upstream 拉下来再推到 fork：只报自己的提交', async () => {
      git('checkout', '-qb', 'work');
      git('commit', '-q', '--allow-empty', '-m', 'mine g7b #165');
      expect((await push('work')).sent).toEqual([['work', ['mine g7b #165']]]);
    });
    it('只把 upstream 的提交同步到 fork：什么都不报，也不提示', async () => {
      const { r, d, sent } = await push('up');
      expect([r, sent, d.stderr.mock.calls]).toEqual([{ outcome: 'NO_TASK' }, [], []]);
    });
    it('同一批提交推到第二个远端：提交不重复报；分支名带号仍按分支报，不带号不说「未关联」', async () => {
      git('checkout', '-qb', 'feat/165-x');
      git('commit', '-q', '--allow-empty', '-m', 'mine g7b #165');
      git('branch', 'work');
      git('update-ref', 'refs/remotes/upstream/feat/165-x', 'HEAD');
      expect((await push('feat/165-x')).sent).toEqual([['feat/165-x', []]]);
      const { d, sent } = await push('work');
      expect([sent, d.stderr.mock.calls]).toEqual([[], []]);
    });
  });
  it('超过 50 条也都读到（标题再长也行）；git 出错时抛出', () => {
    const tree = git('rev-parse', 'HEAD^{tree}');
    let tip = git('rev-parse', 'HEAD');
    for (let i = 0; i < 60; i++) tip = execFileSync('git', ['-C', repo, 'commit-tree', tree, '-p', tip], { input: `c${i} ${'x'.repeat(30_000)}`, encoding: 'utf-8' }).trim();
    const r = subjects(readCommits(repo, at(tip), 5000)).map((s: string) => s.split(' ')[0]);
    expect([r.length, r[0], r[59]]).toEqual([60, 'c0', 'c59']);
    expect(() => readCommits(repo, at('c'.repeat(40)), 5000)).toThrow('git log');
    expect(() => readCommits(repo, at(git('rev-parse', 'HEAD')), 0)).toThrow('git log');
  });
});

describe('commitsToSend：只发带号的提交', () => {
  const at = (n: number, subject: string): PushCommit => ({ sha: n.toString(16).padStart(40, '0'), subject, committedAt: '2026-12-15T10:02:00+09:00' });
  it('标题不带 g7b # 的不发；顺序不变', () => {
    const all = [at(1, '秘密计划'), at(2, 'a g7b #165'), at(3, 'fix #12'), at(4, 'b g7b #41-5')];
    expect(commitsToSend(all).map((c) => c.subject)).toEqual(['a g7b #165', 'b g7b #41-5']);
  });
  it('超过 50 条：每个号最早的那条都在，其余从旧到新补足', () => {
    const all = [at(0, 'start g7b #1'), ...Array.from({ length: 70 }, (_, i) => at(i + 1, `more g7b #1 ${i}`)), at(99, 'late g7b #2')];
    const r = commitsToSend(all).map((c) => c.subject);
    expect(r).toHaveLength(50);
    expect([r[0], r[1], r[48], r[49]]).toEqual(['start g7b #1', 'more g7b #1 0', 'more g7b #1 47', 'late g7b #2']);
  });
  it('号在 300 字之后、截掉了的：这条也不发', () => {
    expect(commitsToSend([at(1, `${'x'.repeat(300)} g7b #165`)])).toEqual([]);
  });
});

describe('onGitPrePush', () => {
  const run = (d: Fake, stdin: string, url: string | undefined = 'https://x/backend.git') => onGitPrePush({ remote: 'origin', url, stdin, cwd: '/r' }, d);

  it('TS-48 / TS-101 带任务号：POST code-events（PUSHED、repo.name、projectId、commits），打印一行', async () => {
    const d = fakeDeps({ gitProject: 1, commits: [commit('feat: x g7b #165')] });
    d.http.post.mockResolvedValue(advanced);
    const o = await run(d, line('feat/165-signal'));
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.http.post).toHaveBeenCalledWith('/progress/code-events', {
      kind: 'PUSHED', projectId: 1, repo: { name: 'backend' }, branch: 'feat/165-signal', pushedAt: '2026-12-16T01:00:00.000Z',
      commits: [{ sha: 'a'.repeat(40), subject: 'feat: x g7b #165', committedAt: '2026-12-15T10:02:00+09:00' }],
      client: { cliVersion: '0.6.0', rulesVersion: null },
    }, d.budget);
    expect(d.stderr.mock.calls).toEqual([['good7ob：#41-5 已转进行中']]);
    expect(o).toEqual({ taskId: 165, outcome: 'ADVANCED' });
  });
  it('每种结果的文字：已在进行中、重复、解析不到；服务端文字里的控制字符去掉', () => {
    const r = (x: object) => describePushResult({ taskId: 165, taskNo: '41-5', source: 'CODE', outcome: 'ALREADY', ...x } as any);
    expect(r({})).toBe('good7ob：#41-5 已在进行中');
    expect(r({ taskNo: null })).toBe('good7ob：#165 已在进行中');
    expect(r({ outcome: 'DUPLICATE' })).toBe('good7ob：#41-5 已在进行中（重复信号）');
    expect(r({ taskId: null, taskNo: null, ref: '#99-1', outcome: 'IGNORED', reason: 'NOT_FOUND', message: '任务 #99-1 不存在\n\u001b[31m或无权编辑' }))
      .toBe('good7ob：任务 #99-1 不存在 [31m或无权编辑');
  });
  it('HEAD:分支名、任意 sha 推到分支：用远端分支名；改名推送用本地分支名', async () => {
    for (const [l, branch] of [[`HEAD ${'a'.repeat(40)} refs/heads/feat/165-x ${ZERO}\n`, 'feat/165-x'], [`HEAD@{1 day ago} ${'a'.repeat(40)} refs/heads/feat/165-x ${ZERO}\n`, 'feat/165-x'], [`refs/heads/feat/165-l ${'a'.repeat(40)} refs/heads/tmp ${ZERO}\n`, 'feat/165-l']]) {
      const d = fakeDeps();
      d.http.post.mockResolvedValue(advanced);
      await run(d, l);
      expect(d.http.post.mock.calls[0][1].branch).toBe(branch);
    }
  });
  it('多个分支：只为带任务号的各发一次，相同的结果只打印一行', async () => {
    const d = fakeDeps();
    d.http.post.mockResolvedValue(advanced);
    await run(d, line('feat/165-a') + line('chore/x') + line('feat/165-b'));
    expect(d.http.post.mock.calls.map((c: any[]) => c[1].branch)).toEqual(['feat/165-a', 'feat/165-b']);
    expect(d.stderr).toHaveBeenCalledTimes(1);
  });
  it('TS-60 没有任务号：不调接口，只提示一次', async () => {
    const d = fakeDeps({ gitProject: 1, commits: [commit('chore: tidy')] });
    expect(await run(d, line('chore/cleanup') + line('chore/other'))).toEqual({ outcome: 'NO_TASK' });
    expect(d.http.post).not.toHaveBeenCalled();
    expect(d.stderr.mock.calls).toEqual([[`good7ob：${NO_TASK_HINT}`]]);
  });
  it('日期分支 release/2026-12 不是任务号（refs.ts 的规则）', async () => {
    const d = fakeDeps();
    await run(d, line('release/2026-12'));
    expect(d.http.post).not.toHaveBeenCalled();
  });
  it('服务端一个任务号都没认出来（results 为空）：同样提示一次', async () => {
    const d = fakeDeps({ gitProject: 1, commits: [commit('x')] });
    d.http.post.mockResolvedValue({ results: [] });
    await run(d, line('feat/2015-3-fix'));
    expect(d.stderr.mock.calls).toEqual([[`good7ob：${NO_TASK_HINT}`]]);
  });
  it('已有分支、没有新提交（只推了已在远端的）：不提示', async () => {
    const d = fakeDeps();
    await run(d, line('main', 'b'.repeat(40)));
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it.each([['没有映射', {}], ['Runner 会话（GOOD7OB_TASK_ID）也不例外', { GOOD7OB_TASK_ID: '165' }]])('未关联的仓库（%s）：不读提交、不调接口、不打印', async (_n, env) => {
    const d = fakeDeps({ gitProject: undefined, env });
    expect(await run(d, line('fix/123-typo'))).toEqual({ outcome: 'UNLINKED' });
    expect(d.readCommits).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it('只推 tag / 删除分支 / 什么都没推：不调接口、不打印', async () => {
    const d = fakeDeps();
    expect(await run(d, `refs/tags/v1 ${'a'.repeat(40)} refs/tags/v1 ${ZERO}\n(delete) ${ZERO} refs/heads/feat/165-x ${'b'.repeat(40)}\n`)).toEqual({ outcome: 'NO_BRANCH' });
    expect(await run(d, '')).toEqual({ outcome: 'NO_BRANCH' });
    expect(d.http.post).not.toHaveBeenCalled();
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it('平台不可达：只记日志，不打印，也不再为后面的分支等', async () => {
    const d = fakeDeps();
    d.http.post.mockRejectedValue(new HookHttpError('timeout', 'timeout'));
    expect(await run(d, line('feat/165-a') + line('feat/166-b'))).toEqual({ err: 'timeout' });
    expect(d.http.post).toHaveBeenCalledTimes(1);
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it('旧服务端没有这个接口（404）、参数错误（1001）：只记日志', async () => {
    const d = fakeDeps();
    d.http.post.mockRejectedValueOnce(new HookHttpError('http', 'HTTP 404', { status: 404, code: 404 })).mockResolvedValueOnce(advanced);
    const o = await run(d, line('feat/165-a') + line('feat/165-b'));
    expect(o).toEqual({ taskId: 165, outcome: 'ADVANCED', err: 'http 404' });
    expect(d.stderr).toHaveBeenCalledTimes(1);
  });
  it('FAILED（服务端临时故障）：只记日志，不打印，也不说「未关联」', async () => {
    const d = fakeDeps({ gitProject: 1, commits: [commit('x g7b #165')] });
    d.http.post.mockResolvedValue({ results: [{ taskId: 165, taskNo: '41-5', source: 'CODE', outcome: 'FAILED', reason: 'INTERNAL' }] });
    expect(await run(d, line('main'))).toEqual({ taskId: 165, outcome: 'FAILED/INTERNAL', err: 'signal FAILED' });
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it('读提交失败：分支名带号照样上报；不带号时不说「未关联」，只记日志', async () => {
    const d = fakeDeps();
    d.readCommits.mockImplementation(() => {
      throw new Error('git log failed');
    });
    d.http.post.mockResolvedValue(advanced);
    expect(await run(d, line('feat/165-x'))).toMatchObject({ outcome: 'ADVANCED', err: 'git log failed' });
    expect(d.http.post.mock.calls[0][1].commits).toEqual([]);
    d.stderr.mockClear();
    expect(await run(d, line('chore/x'))).toEqual({ err: 'git log failed' });
    expect(d.stderr).not.toHaveBeenCalled();
  });
  it('超过接口上限的内容先截断：分支 255、标题 300；不是 40 位的 sha（SHA-256 仓库）不带', async () => {
    const d = fakeDeps({ gitProject: 1, commits: [commit('g7b #165 ' + 'x'.repeat(400)), { ...commit('y'), sha: 'a'.repeat(64) }] });
    d.http.post.mockResolvedValue(advanced);
    await run(d, line(`feat/165-${'b'.repeat(300)}`));
    const body = d.http.post.mock.calls[0][1];
    expect(body.branch).toHaveLength(255);
    expect(body.commits.map((c: PushCommit) => c.subject.length)).toEqual([300]);
  });
});

describe('good7ob agent hook git-pre-push（命令级）', () => {
  const register = (d: HookDeps, commits: PushCommit[] = []) => (program: Command) => registerHookCommands(program.command('agent'), () => d, () => commits);
  const log = () => fs.readFileSync(path.join(dir, '.good7ob', 'task-sync', 'hook.log'), 'utf-8');
  let finish: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    finish = vi.spyOn(hookIo, 'finish').mockImplementation(() => undefined);
  });
  const stdin = (text: string) => vi.spyOn(hookIo, 'readStdin').mockResolvedValue({ text, timedOut: false });

  it('结果写到 stderr 后收尾；日志不含提交标题、分支名', async () => {
    stdin(line('feat/165-signal'));
    const d = fakeDeps();
    d.http.post.mockResolvedValue(advanced);
    const r = await runCli(register(d, [commit('feat: 秘密 g7b #165')]), ['agent', 'hook', 'git-pre-push', 'origin', 'https://u:tok@x/backend.git'], ok(null));
    expect(r.exitCode).toBeUndefined();
    expect(r.stdout).toBe('');
    expect(finish.mock.calls).toEqual([['good7ob：#41-5 已转进行中', 'stderr']]);
    expect(log()).toMatch(/^\[[^\]]+\] git-pre-push task=165 outcome=ADVANCED ms=\d+ err=-\n$/);
    expect(log()).not.toMatch(/秘密|tok|feat\//);
  });
  it('TS-50 平台不响应：3 秒内结束、退出 0、终端没有输出、日志记失败', async () => {
    const server = http.createServer(() => undefined);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    stdin(line('feat/165-x'));
    const d = fakeDeps({ gitProject: 1, http: createHookHttp({ apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'g7k_secret' }) });
    const t = Date.now();
    const r = await runCli(register(d), ['agent', 'hook', 'git-pre-push', 'origin', 'u'], ok(null));
    server.closeAllConnections?.();
    server.close();
    expect(Date.now() - t).toBeLessThan(3000);
    expect([r.exitCode, r.stdout, r.stderr]).toEqual([undefined, '', '']);
    expect(finish.mock.calls).toEqual([['', 'stderr']]);
    expect(log()).toMatch(/git-pre-push task=- outcome=- ms=\d+ err=timeout/);
    expect(log()).not.toContain('g7k_secret');
  });
  it('没有 Key：不读 git、不调接口、不打印', async () => {
    const readStdin = stdin(line('feat/165-x'));
    const d = fakeDeps();
    d.http.hasKey = () => false;
    await runCli(register(d), ['agent', 'hook', 'git-pre-push', 'origin', 'u'], ok(null));
    expect(readStdin).not.toHaveBeenCalled();
    expect(d.http.post).not.toHaveBeenCalled();
    expect(finish.mock.calls).toEqual([['', 'stderr']]);
  });
  it('意外异常、缺参数、多参数、像选项的参数：都安静退出 0', async () => {
    stdin(line('feat/165-x'));
    const d = fakeDeps();
    d.gitProjectId = () => {
      throw new Error('boom');
    };
    for (const args of [[], ['origin'], ['origin', 'u', 'extra'], ['origin', '--weird']]) {
      const r = await runCli(register(d), ['agent', 'hook', 'git-pre-push', ...args], ok(null));
      expect([r.exitCode, r.stdout, r.stderr]).toEqual([undefined, '', '']);
    }
    expect(log()).toContain('err=boom');
  });
});
