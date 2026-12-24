import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { CLI_VERSION, upgradeSteps } from '../../services/version';

const INSTALL_ROOT = path.resolve(__dirname, '..', '..', '..');

function readVersion(root: string): string {
  try {
    const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')).version;
    return typeof version === 'string' && version ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function isGitInstall(root: string): boolean {
  return fs.existsSync(path.join(root, '.git'));
}

function hasUncommittedChanges(root: string): boolean {
  try {
    const out = execSync('git status --porcelain', { cwd: root, encoding: 'utf-8' });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

export function registerUpdateCommands(program: Command) {
  program
    .command('update')
    .description('将 good7ob CLI 升级到最新版本')
    .action(() => {
      const root = INSTALL_ROOT;

      if (!isGitInstall(root)) {
        console.log('此安装非 git 克隆，无法自动升级。');
        console.log(`升级方式：${upgradeSteps(root)}`);
        process.exit(0);
      }

      if (hasUncommittedChanges(root)) {
        console.error('✗ 工作区有未提交的改动，拒绝升级以避免覆盖本地修改。');
        console.error(`  请先提交或暂存改动（git stash），再运行 good7ob update。`);
        process.exit(1);
      }

      const before = CLI_VERSION;
      console.log(`当前版本：${before}`);
      console.log('正在拉取最新代码并重新构建……');

      try {
        execSync('git pull', { cwd: root, stdio: 'inherit' });
        execSync('npm install', { cwd: root, stdio: 'inherit' });
        execSync('npm run build', { cwd: root, stdio: 'inherit' });
      } catch (err) {
        console.error('✗ 升级失败：', err instanceof Error ? err.message : String(err));
        process.exit(1);
      }

      const after = readVersion(root);
      console.log(`升级完成：${before} → ${after}`);
    });
}
