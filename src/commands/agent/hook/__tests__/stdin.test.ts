import { describe, expect, it } from 'vitest';
import { spawn } from 'child_process';
import * as path from 'path';

const MODULE = path.resolve(__dirname, '..', 'stdin.ts');
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');

/** A real child process reading its piped stdin through readStdinWithin (M1: no readFileSync(0) / EAGAIN). */
function child(input: string | null, timeoutMs: number): Promise<{ len: number; timedOut: boolean; ms: number }> {
  const code = `const t=Date.now();require(${JSON.stringify(MODULE)}).readStdinWithin(${timeoutMs}).then((r)=>{process.stdout.write(JSON.stringify({len:r.text.length,timedOut:r.timedOut,ms:Date.now()-t}),()=>process.exit(0));});`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', code], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    p.on('error', reject);
    p.on('close', () => {
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(new Error(`child output: ${out}`));
      }
    });
    if (input !== null) {
      // write in pieces, as a pipe delivers a big prompt
      const buf = Buffer.from(input, 'utf-8');
      let i = 0;
      const step = () => {
        if (i >= buf.length) return void p.stdin.end();
        p.stdin.write(buf.subarray(i, i + 16384), step);
        i += 16384;
      };
      step();
    }
  });
}

describe('readStdinWithin (real pipe)', () => {
  it('M1 300 KB 的提示词经管道完整读到，不会被当成空串', async () => {
    const prompt = '做 #41-5 '.repeat(300 * 1024 / 12);
    const json = JSON.stringify({ session_id: 's1', prompt });
    expect(json.length).toBeGreaterThan(300 * 1024 / 3);
    const r = await child(json, 2000);
    expect(r.timedOut).toBe(false);
    expect(r.len).toBe(json.length);
  }, 20000);
  it('M1 stdin 一直不关：到时放弃，timedOut=true', async () => {
    const r = await child(null, 300);
    expect(r.timedOut).toBe(true);
    expect(r.len).toBe(0);
    expect(r.ms).toBeGreaterThanOrEqual(290);
    expect(r.ms).toBeLessThan(1500);
  }, 20000);
});
