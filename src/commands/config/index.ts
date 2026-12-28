/**
 * Configuration Commands
 *
 * Supports local CLI configuration under ~/.good7ob/config.json.
 */

import { Command } from 'commander';
import configService from '../../services/ConfigService';
import { CredentialVault, FORWARD_SECRET, hintOf } from '../../services/credentials';
import { activeProfile } from '../../services/profile';
import { readSecret } from '../setup/index';
import { AGENT_KEYS, getAgentValue, withAgentValue } from '../agent/config';

const KEY_ALIASES: Record<string, 'apiUrl' | 'apiKey' | 'userId' | 'orgId' | 'projectId' | 'theme'> = {
  'api-url': 'apiUrl',
  apiurl: 'apiUrl',
  apiUrl: 'apiUrl',
  'api-key': 'apiKey',
  apikey: 'apiKey',
  apiKey: 'apiKey',
  'user-id': 'userId',
  userid: 'userId',
  userId: 'userId',
  'org-id': 'orgId',
  orgid: 'orgId',
  orgId: 'orgId',
  'project-id': 'projectId',
  projectid: 'projectId',
  projectId: 'projectId',
  theme: 'theme',
};

const SENSITIVE_KEYS = new Set(['apiKey', 'agent.forward.secret']);
const AGENT_PREFIX = 'agent.';

function normalizeKey(input: string): 'apiUrl' | 'apiKey' | 'userId' | 'orgId' | 'projectId' | 'theme' {
  const normalized = KEY_ALIASES[input];
  if (!normalized) {
    throw new Error(`Unsupported config key: ${input}`);
  }
  return normalized;
}

function formatValue(key: string, value: unknown): string {
  if (SENSITIVE_KEYS.has(key)) {
    const text = String(value || '');
    if (key === 'agent.forward.secret') return text ? '(set)' : '(not set)';
    if (!text) return '(not set)';
    if (text.length <= 8) return '********';
    return `${text.slice(0, 4)}...${text.slice(-4)}`;
  }

  if (value === undefined || value === null || value === '') {
    return '(not set)';
  }

  return String(value);
}

const vault = () => new CredentialVault(configService);

/** arc-0015 §4: where the key the commands use comes from. */
function keySource(v: CredentialVault, env: NodeJS.ProcessEnv = process.env): string {
  if (env.GOOD7OB_PROFILE_LOCK?.trim() && env.GOOD7OB_MCP_KEY) return '环境变量 GOOD7OB_MCP_KEY';
  if (!activeProfile(env) && env.GOOD7OB_API_KEY) return '环境变量 GOOD7OB_API_KEY';
  return v.store() === 'keychain' ? '钥匙串' : '文件';
}

/** `…abcd（存在：钥匙串）`; the file keeps the old first-4…last-4 form. Never the key. */
function describeKey(v: CredentialVault, env: NodeJS.ProcessEnv = process.env): string {
  const source = keySource(v, env);
  const fromEnv = source.startsWith('环境变量') ? env[source.slice('环境变量 '.length)] : undefined;
  const shown = fromEnv ? hintOf(fromEnv) : v.store() === 'keychain' ? v.apiKeyHint() || '(not set)' : formatValue('apiKey', configService.get('apiKey'));
  return `${shown}（存在：${source}）`;
}

function forwardSecretSet(v: CredentialVault): boolean {
  return v.store() === 'keychain' ? v.keychainNames().includes(FORWARD_SECRET) : !!getAgentValue(configService.get('agent'), 'forward.secret');
}

async function setApiKey(value: string | undefined): Promise<void> {
  if (value !== undefined) console.error('! Key 会留在 shell 历史和进程参数里；下次不带值运行，从标准输入读或在终端里输入');
  const key = (value ?? (await readSecret('粘贴 Key（输入不显示）: '))).trim();
  if (!key) throw new Error('没有收到 Key');
  const v = vault();
  const store = await v.write({ apiKey: key });
  console.log(`✓ Config updated: apiKey = ${formatValue('apiKey', key)}（存在：${store === 'keychain' ? '钥匙串' : '文件'}）`);
}

export function registerConfigCommands(program: Command) {
  const configCommand = program
    .command('config')
    .description('Manage local CLI configuration');

  configCommand
    .command('set <key> [value]')
    .description('Set a configuration value (api-key without a value: read from stdin, or typed without echo)')
    .action(async (key, value) => {
      try {
        if (KEY_ALIASES[key] === 'apiKey') return await setApiKey(value);
        if (value === undefined) throw new Error(`${key} 需要一个值`);
        if (key === 'agent.forward.secret') {
          // arc-0015 §4: the webhook secret goes to the credential store like the key
          await vault().write({ forwardSecret: String(value) });
          console.log(`✓ Config updated: ${key} = ${formatValue(key, value)}`);
          return;
        }
        if (key.startsWith(AGENT_PREFIX)) {
          const agentKey = key.slice(AGENT_PREFIX.length);
          configService.set('agent', withAgentValue(configService.get('agent'), agentKey, value));
          console.log(`✓ Config updated: ${key} = ${formatValue(key, getAgentValue(configService.get('agent'), agentKey))}`);
          return;
        }
        const normalizedKey = normalizeKey(key);
        const isNumeric = normalizedKey === 'userId' || normalizedKey === 'orgId' || normalizedKey === 'projectId';
        const parsedValue = isNumeric ? parseInt(value, 10) : value;

        if (isNumeric && Number.isNaN(parsedValue)) {
          throw new Error(`${normalizedKey} must be a number`);
        }

        configService.set(normalizedKey, parsedValue);
        console.log(`✓ Config updated: ${normalizedKey} = ${formatValue(normalizedKey, parsedValue)}`);
      } catch (error) {
        console.error('✗ Failed to update config:', error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  configCommand
    .command('get <key>')
    .description('Get a configuration value')
    .action((key) => {
      try {
        if (key === 'agent.forward.secret') return console.log(`${key}=${forwardSecretSet(vault()) ? '(set)' : '(not set)'}`);
        if (key.startsWith(AGENT_PREFIX)) {
          console.log(`${key}=${formatValue(key, getAgentValue(configService.get('agent'), key.slice(AGENT_PREFIX.length)))}`);
          return;
        }
        const normalizedKey = normalizeKey(key);
        if (normalizedKey === 'apiKey') return console.log(`apiKey=${describeKey(vault())}`);
        const value = configService.get(normalizedKey);
        console.log(`${normalizedKey}=${formatValue(normalizedKey, value)}`);
      } catch (error) {
        console.error('✗ Failed to read config:', error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  configCommand
    .command('list')
    .description('List current configuration')
    .action(() => {
      const config = configService.getAll();
      console.log('Current configuration:');
      console.log(`  environment: ${configService.activeEnvironment()}`);
      if (configService.profileName()) console.log(`  profile: ${configService.profileName()} (${configService.directory()})`);
      console.log(`  apiUrl: ${formatValue('apiUrl', config.apiUrl)}`);
      const v = vault();
      console.log(`  apiKey: ${describeKey(v)}`);
      console.log(`  userId: ${formatValue('userId', config.userId)}`);
      console.log(`  orgId: ${formatValue('orgId', config.orgId)}`);
      console.log(`  projectId: ${formatValue('projectId', config.projectId)}`);
      console.log(`  theme: ${formatValue('theme', config.theme)}`);
      AGENT_KEYS.forEach((k) => {
        const key = `${AGENT_PREFIX}${k}`;
        const shown = key === 'agent.forward.secret' ? (forwardSecretSet(v) ? '(set)' : '(not set)') : formatValue(key, getAgentValue(config.agent, k));
        console.log(`  ${key}: ${shown}`);
      });
    });

  configCommand
    .command('reset')
    .description('Reset configuration to defaults (also deletes this data dir\'s keychain entries)')
    .action(async () => {
      try {
        await vault().clear();
        configService.reset();
        console.log('✓ Configuration reset to defaults');
      } catch (error) {
        console.error('✗ Failed to reset config:', error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  configCommand
    .command('clear-credentials')
    .description('Remove the stored API key (and this data dir\'s keychain entries)')
    .action(async () => {
      try {
        await vault().clear();
        console.log('✓ Stored API key removed');
      } catch (error) {
        console.error('✗ Failed to remove credentials:', error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  return configCommand;
}