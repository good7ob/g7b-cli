/**
 * Side-effect module, imported first by index.ts: turns the global `--profile <name>` into GOOD7OB_PROFILE before
 * ConfigService / ApiClient build their shared instances (see profile.ts). Before that, a hook run goes quiet.
 */

import { isHookRun, muteForHook } from './hookQuiet';
import { applyProfileArgv } from './profile';

muteForHook(process.argv);
if (isHookRun(process.argv)) process.removeAllListeners('warning'); // Node's own deprecation warnings

try {
  applyProfileArgv(process.argv, process.env);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
