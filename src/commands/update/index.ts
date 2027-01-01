import { Command } from 'commander';
import { INSTALL_ROOT } from '../../services/version';
import { realExec, runUpdate } from './update';

/** `good7ob update`: no backend request (so no version reminder either); the work is in update.ts. */
export function registerUpdateCommands(program: Command) {
  program
    .command('update')
    .description('Upgrade this good7ob CLI to the latest version (git-clone installs; others get reinstall instructions)')
    .action(() => {
      process.exitCode = runUpdate(INSTALL_ROOT, realExec, { log: console.log, error: console.error });
    });
}
