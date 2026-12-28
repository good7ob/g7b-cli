/**
 * The hook JSON on stdin, read asynchronously within the budget (12-16 review M1). `fs.readFileSync(0)` after touching
 * `process.stdin` fails with EAGAIN on a pipe (the stream switched fd 0 to non-blocking), which turned a big prompt
 * into an empty string. A terminal (manual run) counts as `{}`; a stdin that does not close in time is given up.
 * No imports beyond node: a child process test loads this file directly.
 */

export interface StdinRead {
  text: string;
  timedOut: boolean;
}

export function readStdinWithin(timeoutMs: number, stream: NodeJS.ReadStream = process.stdin): Promise<StdinRead> {
  if (stream.isTTY) return Promise.resolve({ text: '{}', timedOut: false });
  if (timeoutMs <= 0) return Promise.resolve({ text: '', timedOut: true });
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const onData = (c: Buffer | string) => chunks.push(typeof c === 'string' ? Buffer.from(c, 'utf-8') : c);
    const settle = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      if (timedOut) {
        try {
          stream.pause();
          stream.destroy();
        } catch {
          /* the process exits right after */
        }
      }
      resolve({ text: Buffer.concat(chunks).toString('utf-8'), timedOut });
    };
    const onEnd = () => settle(false);
    const onError = () => settle(false);
    const timer = setTimeout(() => settle(true), timeoutMs);
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
  });
}
