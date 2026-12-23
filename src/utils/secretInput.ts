/**
 * A secret piped in, so it never sits in the process arguments or the shell history (arc-0015 §4:
 * `config set api-key` without a value, `--token-stdin`). Typing one without echo: setup/index.ts readSecret.
 */

import { InputError } from './cliHelpers';

/** The first non-empty line of stdin (`printf %s "$KEY" | good7ob config set api-key`). */
export async function readStdinLine(stdin: NodeJS.ReadableStream = process.stdin): Promise<string> {
  let text = '';
  for await (const chunk of stdin) text += chunk.toString();
  return text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
}

/** The enrollment token: the argument, or stdin with `--token-stdin`; exactly one of them. */
export async function tokenArg(token: string | undefined, fromStdin: boolean | undefined, stdin: NodeJS.ReadableStream = process.stdin): Promise<string> {
  if (fromStdin && token !== undefined) throw new InputError('令牌只能二选一：写在命令行，或用 --token-stdin 从标准输入读');
  if (fromStdin) return readStdinLine(stdin);
  if (token === undefined) throw new InputError('缺少令牌：写在命令行，或用 --token-stdin 从标准输入读');
  return token;
}
