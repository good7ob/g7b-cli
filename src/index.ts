#!/usr/bin/env node

/**
 * good7ob CLI - Main Entry Point
 * Official command-line interface for the good7ob platform
 */

// must stay the first import: the global --profile has to be known before any module reads the config
import './services/profileBoot';
import { Command } from 'commander';
import { registerInfraCommands } from './commands/infra';
import { registerPmCommands } from './commands/pm';
import { registerOrgCommands } from './commands/org';
import { registerContentCommands } from './commands/content';
import { registerQcCommands } from './commands/qc';
import { registerConfigCommands } from './commands/config';
import { registerCredentialsCommands } from './commands/credentials';
import configService from './services/ConfigService';
import { PLAINTEXT_HINT, plaintextHintDue } from './services/credentials';
import { isHookRun } from './services/hookQuiet';
import { registerPrdCommands } from './commands/prd';
import { registerKbCommands } from './commands/kb';
import { registerReqCommands } from './commands/req';
import { registerLogCommands } from './commands/log';
import { registerCaseCommands } from './commands/case';
import { registerIdeaCommands } from './commands/idea';
import { registerWorkspaceCommands } from './commands/workspace';
import { registerReleaseCommands } from './commands/release';
import { registerApprovalCommands } from './commands/approval';
import { registerTraceCommands } from './commands/trace';
import { registerTemplateCommands } from './commands/template';
import { registerWhoamiCommands } from './commands/whoami';
import { registerSchemaCommands } from './commands/schema';
import { registerDesignCommands } from './commands/design';
import { registerCloudArchCommands } from './commands/cloudArch';
import { registerBlogCommands } from './commands/blog';
import { registerWorktreeCommands } from './commands/worktree';
import { registerAgentCommands } from './commands/agent';
import { registerSetupCommands } from './commands/setup';
import { registerServiceCommands } from './commands/service';
import { registerRunCommands } from './commands/run';
import { registerDevInfoCommands } from './commands/devInfo';
import { registerFileCommands } from './commands/file';
import { registerExportCommands } from './commands/export';
import { registerHeartbeatCommands } from './commands/heartbeat';
import { registerQuestionCommands } from './commands/question';
import { registerSyncCommands } from './commands/sync';
import { registerCacheCommands } from './commands/cache';
import { registerGithubCommands } from './commands/github';
import { registerUiCommands } from './commands/ui';
import { registerProgressCommands } from './commands/progress';
import { registerEstimateCommands } from './commands/estimate';
import { registerEvalCommands } from './commands/eval';
import { registerDecisionCommands } from './commands/decision';
import { registerHabitCommands } from './commands/habit';
import { registerArtifactCommands } from './commands/artifact';
import { registerFeatCommands } from './commands/feat';
import { registerDeliverableCommands } from './commands/deliverable';
import { registerAutomationCommands } from './commands/automation';
import { registerUcCommands } from './commands/uc';
import { registerCompetitorCommands } from './commands/competitor';
import { CLI_VERSION, takeSoftUpgradeNotice } from './services/version';

const program = new Command();

program
  .name('good7ob')
  .description('good7ob - Project management and cloud resource management CLI')
  .version(CLI_VERSION)
  // read from argv by services/profileBoot before the commands load; declared here for --help and the parser
  .option('--profile <name>', 'Use the configuration profile ~/.good7ob-profiles/<name> (env GOOD7OB_PROFILE): its own key, API address, work slot and logs');

// Register command groups
registerInfraCommands(program);
registerPmCommands(program);
registerOrgCommands(program);
registerContentCommands(program);
registerQcCommands(program);
registerConfigCommands(program);
registerPrdCommands(program);
registerKbCommands(program);
registerReqCommands(program);
registerLogCommands(program);
registerCaseCommands(program);
registerIdeaCommands(program);
registerWorkspaceCommands(program);
registerReleaseCommands(program);
registerApprovalCommands(program);
registerTraceCommands(program);
registerQuestionCommands(program);
registerTemplateCommands(program);
registerWhoamiCommands(program);
registerSyncCommands(program);
registerCacheCommands(program);
registerGithubCommands(program);
registerSchemaCommands(program);
registerDesignCommands(program);
registerCloudArchCommands(program);
registerBlogCommands(program);
registerWorktreeCommands(program);
registerAgentCommands(program);
registerSetupCommands(program);
registerServiceCommands(program);
registerCredentialsCommands(program);
registerRunCommands(program);
registerDevInfoCommands(program);
registerFileCommands(program);
registerExportCommands(program);
registerHeartbeatCommands(program);
registerUiCommands(program);
registerProgressCommands(program);
registerEstimateCommands(program);
registerEvalCommands(program);
registerHabitCommands(program);
registerDecisionCommands(program);
registerArtifactCommands(program);
registerFeatCommands(program);
registerDeliverableCommands(program);
registerAutomationCommands(program);
registerUcCommands(program);
registerCompetitorCommands(program);

// Called after the groups are registered so it only affects the root: without it the root
// swallows a `--version` given after a subcommand (`release create --version 1.2.0` would
// print the CLI version and exit). `good7ob --version` / `-V` still work.
program.enablePositionalOptions();

// arc-0015 §3: nothing moves to the keychain by itself; a person at a terminal hears about it once a day
if (!isHookRun(process.argv) && !process.argv.includes('credentials') && plaintextHintDue(configService)) console.error(PLAINTEXT_HINT);

// task #8: print soft upgrade notice to stderr after the command finishes (never on hook runs to avoid polluting pipe output)
process.on('exit', () => {
  if (isHookRun(process.argv)) return;
  const notice = takeSoftUpgradeNotice();
  if (notice) process.stderr.write(notice + '\n');
});

// Parse command line arguments
program.parse(process.argv);

// Show help if no arguments provided
if (!process.argv.slice(2).length) {
  program.outputHelp();
}
