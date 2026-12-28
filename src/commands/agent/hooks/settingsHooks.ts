/**
 * Our entries in a Claude Code settings.json (arc-0008 §8.7), generalised from usage.ts's old withStopHook:
 * per event, the first hook whose command starts with `<cli> agent hook ` / `<cli> agent report-usage --hook` is
 * replaced in place, other copies of ours are dropped, everything else keeps its value and order; none → one group
 * appended. A result deep-equal to the input is `changed: false` (and the input object itself).
 */

import * as fs from 'fs';

export type ManagedEvent = 'SessionStart' | 'UserPromptSubmit' | 'SessionEnd' | 'Stop';
export const ALL_EVENTS: ManagedEvent[] = ['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'Stop'];

export const SUBCOMMAND: Record<ManagedEvent, string> = {
  SessionStart: 'agent hook session-start',
  UserPromptSubmit: 'agent hook prompt',
  SessionEnd: 'agent hook session-end',
  Stop: 'agent report-usage --hook',
};
/** arc-0008 §8.5: 5 s for the session hooks; Stop keeps the 30 s it always had. */
const TIMEOUT: Record<ManagedEvent, number> = { SessionStart: 5, UserPromptSubmit: 5, SessionEnd: 5, Stop: 30 };

export function managedHook(event: ManagedEvent, cli: string, scope: 'user' | 'project' = 'user'): { type: 'command'; command: string; timeout: number } {
  const suffix = scope === 'project' && event !== 'Stop' ? ' --scope project' : '';
  return { type: 'command', command: `${cli} ${SUBCOMMAND[event]}${suffix}`, timeout: TIMEOUT[event] };
}

export function isOurCommand(command: unknown, cli: string): boolean {
  return typeof command === 'string' && (command.startsWith(`${cli} agent hook `) || command.startsWith(`${cli} agent report-usage --hook`));
}

const deepEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isGroup = (g: any) => g && typeof g === 'object' && Array.isArray(g.hooks);

function mergeEvent(arr: any[], event: ManagedEvent, cli: string, scope: 'user' | 'project'): any[] {
  const ours = managedHook(event, cli, scope);
  let placed = false;
  const out: any[] = [];
  for (const g of arr) {
    if (!isGroup(g) || !g.hooks.some((h: any) => isOurCommand(h?.command, cli))) {
      out.push(g);
      continue;
    }
    const hooks: any[] = [];
    for (const h of g.hooks) {
      if (!isOurCommand(h?.command, cli)) hooks.push(h);
      else if (!placed) {
        hooks.push(ours);
        placed = true;
      }
    }
    if (hooks.length) out.push({ ...g, hooks });
  }
  if (!placed) out.push({ hooks: [ours] });
  return out;
}

export function withManagedHooks(settings: any, cli: string, events: ManagedEvent[] = ALL_EVENTS, scope: 'user' | 'project' = 'user'): { settings: any; changed: boolean } {
  const base = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  const hooks: Record<string, any> = { ...(base.hooks && typeof base.hooks === 'object' ? base.hooks : {}) };
  for (const event of events) hooks[event] = mergeEvent(Array.isArray(hooks[event]) ? hooks[event] : [], event, cli, scope);
  const next = { ...base, hooks };
  return deepEqual(next, base) ? { settings, changed: false } : { settings: next, changed: true };
}

export function withoutManagedHooks(settings: any, cli: string, events: ManagedEvent[] = ALL_EVENTS): { settings: any; changed: boolean } {
  const base = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
  if (!base.hooks || typeof base.hooks !== 'object') return { settings, changed: false };
  const hooks: Record<string, any> = { ...base.hooks };
  for (const event of events) {
    if (!Array.isArray(hooks[event])) continue;
    const arr = hooks[event]
      .map((g: any) => (isGroup(g) ? { ...g, hooks: g.hooks.filter((h: any) => !isOurCommand(h?.command, cli)) } : g))
      .filter((g: any) => !isGroup(g) || g.hooks.length > 0);
    if (arr.length) hooks[event] = arr;
    else delete hooks[event];
  }
  const next: any = { ...base, hooks };
  if (!Object.keys(hooks).length) delete next.hooks;
  return deepEqual(next, base) ? { settings, changed: false } : { settings: next, changed: true };
}

export function hasManagedHooks(settings: any, cli: string, events: ManagedEvent[] = ALL_EVENTS): boolean {
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  return events.every((event) => Array.isArray(hooks[event]) && hooks[event].some((g: any) => isGroup(g) && g.hooks.some((h: any) => isOurCommand(h?.command, cli))));
}

/** Not there → `{exists: false, raw: null, value: {}}`; not JSON → throws, the file is left alone. */
export function readSettings(file: string): { exists: boolean; raw: string | null; value: any } {
  if (!fs.existsSync(file)) return { exists: false, raw: null, value: {} };
  const raw = fs.readFileSync(file, 'utf-8');
  try {
    const value = raw.trim() === '' ? {} : JSON.parse(raw);
    return { exists: true, raw, value };
  } catch (e) {
    throw new Error(`${file} 不是合法 JSON，未修改: ${(e as Error).message}`);
  }
}

/** JSON in the original's indentation and trailing newline; a new file gets 2 spaces and a newline. */
export function serializeLike(raw: string | null, value: any): string {
  if (raw == null) return `${JSON.stringify(value, null, 2)}\n`;
  const indent = /\n([ \t]+)\S/.exec(raw)?.[1] ?? '  ';
  const trailing = /\r?\n$/.exec(raw)?.[0] ?? '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = JSON.stringify(value, null, indent);
  return (eol === '\n' ? text : text.replace(/\n/g, '\r\n')) + trailing;
}
