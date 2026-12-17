/**
 * `good7ob agent hook …` runs inside a `git push` or an AI session: what the CLI says while it starts (the dev
 * environment banner, the ignored-apiUrl notice, an unreadable config) would show up there every time. The hooks print
 * their own output through process.stdout / stderr, so for them the console is switched off.
 */

type ConsoleLike = Pick<Console, 'log' | 'error' | 'warn'>;

export function isHookRun(argv: string[]): boolean {
  let i = 2;
  while (argv[i] === '--profile' || argv[i]?.startsWith('--profile=')) i += argv[i] === '--profile' ? 2 : 1;
  return argv[i] === 'agent' && argv[i + 1] === 'hook';
}

export function muteForHook(argv: string[], c: ConsoleLike = console): void {
  if (!isHookRun(argv)) return;
  c.log = c.error = c.warn = () => undefined;
}
