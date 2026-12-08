/**
 * `good7ob update` (good7ob 生产任务 #9): upgrade a git-clone install in place, running the steps of version.ts
 * (GIT_UPGRADE_STEPS, the same ones the forced-upgrade notice prints). Every refusal or failure says what was done,
 * what state the directory is in and how to go on; nothing is changed before the checks (clean tree, upstream,
 * reachable remote, something new) have passed.
 */

import { spawnSync } from 'child_process';
import { GIT_UPGRADE_STEPS, REINSTALL_COMMAND, isGitInstall, readVersion } from '../../services/version';

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
/** `inherit`: show the command's own output live (the upgrade steps); otherwise capture it. */
export type Exec = (cmd: string, args: string[], opts: { cwd: string; inherit?: boolean }) => ExecResult;
export interface Io {
  log(message: string): void;
  error(message: string): void;
}

export const realExec: Exec = (cmd, args, { cwd, inherit }) => {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf-8',
    stdio: inherit ? 'inherit' : 'pipe',
    shell: process.platform === 'win32', // npm is npm.cmd there
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || r.error?.message || '' };
};

const short = (sha: string) => sha.slice(0, 7);
const MAX_LISTED = 10;

export function runUpdate(root: string, exec: Exec, io: Io): number {
  const current = readVersion(root);
  if (!isGitInstall(root)) {
    io.error(
      [
        `✗ 这份 good7ob CLI（${current}）不是 git 克隆安装，good7ob update 没有改动任何东西。`,
        `  重新安装最新版本：${REINSTALL_COMMAND}`,
      ].join('\n')
    );
    return 1;
  }
  const git = (...args: string[]) => exec('git', args, { cwd: root });
  const refuse = (...lines: string[]): number => {
    io.error(['✗ good7ob update 没有执行，目录没有任何改动。', ...lines.map((l) => `  ${l}`)].join('\n'));
    return 1;
  };

  // untracked files are ignored on purpose: dev-env.json and local scratch files must not block an upgrade,
  // and git itself refuses a pull that would overwrite an untracked file
  const status = git('status', '--porcelain', '--untracked-files=no');
  if (status.status !== 0) return refuse('读取 git 状态失败（没有安装 git，或目录不是有效的仓库）：', status.stderr.trim());
  const changed = status.stdout.split('\n').filter((l) => l.trim());
  if (changed.length) {
    const listed = changed.slice(0, MAX_LISTED).map((l) => `    ${l}`);
    if (changed.length > MAX_LISTED) listed.push(`    …共 ${changed.length} 处`);
    const lockOnly = changed.every((l) => l.trim().endsWith('package-lock.json'));
    return refuse(
      `安装目录有未提交的改动（${root}）：`,
      ...listed,
      '先提交（git commit）、暂存（git stash）或丢弃这些改动，再重新执行 good7ob update。',
      ...(lockOnly ? ['只有 package-lock.json 时，多半是之前手动 npm install 改的，可以直接丢弃：git checkout -- package-lock.json'] : [])
    );
  }

  const upstream = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}');
  if (upstream.status !== 0) {
    return refuse(
      '当前分支没有上游分支（或处于游离 HEAD），不知道该升级到哪里。',
      `先切到要跟随的分支（如 main）并设置上游：cd ${JSON.stringify(root)} && git checkout main && git branch --set-upstream-to origin/main`
    );
  }
  const track = upstream.stdout.trim();

  const fetched = git('fetch');
  if (fetched.status !== 0) {
    return refuse(`git fetch 失败，连不上 ${track} 所在的远端：`, fetched.stderr.trim(), '网络恢复后重新执行 good7ob update。');
  }
  const behind = git('rev-list', '--count', 'HEAD..@{u}').stdout.trim();
  if (behind === '0') {
    io.log(`✓ 已是最新版本 ${current}（${track} 没有新的提交）。`);
    return 0;
  }

  const before = git('rev-parse', 'HEAD').stdout.trim();
  io.log(`升级 good7ob CLI：当前 ${current}，${track} 有 ${behind} 个新提交。`);
  for (const [i, step] of GIT_UPGRADE_STEPS.entries()) {
    io.log(`[${i + 1}/${GIT_UPGRADE_STEPS.length}] ${step.join(' ')}`);
    const result = exec(step[0], step.slice(1), { cwd: root, inherit: true });
    if (result.status !== 0) {
      return fail(root, io, git('rev-parse', 'HEAD').stdout.trim(), before, i, result);
    }
  }
  // The tree was clean before, so any lockfile change is `npm install`'s own rewrite: drop it, otherwise the next
  // update would refuse on a "dirty" tree the user never touched. node_modules already matches the installed set.
  const touched = git('status', '--porcelain', '--untracked-files=no').stdout.split('\n').filter((l) => l.trim());
  if (touched.length > 0 && touched.every((l) => l.trim().endsWith('package-lock.json'))) {
    git('checkout', '--', 'package-lock.json');
  }
  const after = readVersion(root);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  io.log(
    after === current
      ? `✓ 升级完成：代码 ${short(before)} → ${short(now)}，版本号仍是 ${after}。`
      : `✓ 升级完成：${current} → ${after}（代码 ${short(before)} → ${short(now)}）。`
  );
  return 0;
}

/** A failed upgrade step: where it stopped, what state the directory is in, how to go on. */
function fail(root: string, io: Io, now: string, before: string, index: number, result: ExecResult): number {
  const step = GIT_UPGRADE_STEPS[index].join(' ');
  const where = `${index + 1}/${GIT_UPGRADE_STEPS.length}`;
  const code = result.status === null ? '无法执行' : `退出码 ${result.status}`;
  const lines = [`✗ 升级失败：停在第 ${where} 步 \`${step}\`（${code}）。`];
  if (result.stderr.trim()) lines.push(`  ${result.stderr.trim()}`);
  if (now === before) {
    lines.push(
      `  当前状态：代码没有改变（仍在 ${short(before)}），node_modules 和 dist 也没有动过。`,
      `  恢复：排除上面的原因后重新执行 good7ob update。`,
      `  常见原因：本地有上游没有的提交，无法 fast-forward——先自行 git rebase 或 git merge 上游，再重新执行。`
    );
  } else {
    lines.push(
      `  当前状态：代码已更新到 ${short(now)}（原来是 ${short(before)}），但依赖安装 / 构建没有完成：node_modules 或 dist 可能是旧的或不完整的。`,
      `  继续升级：排除上面的原因后执行 cd ${JSON.stringify(root)} && npm install && npm run build`,
      `  放弃升级（工作区升级前是干净的，不会丢改动）：cd ${JSON.stringify(root)} && git reset --hard ${before} && npm install && npm run build`
    );
  }
  io.error(lines.join('\n'));
  return 1;
}
