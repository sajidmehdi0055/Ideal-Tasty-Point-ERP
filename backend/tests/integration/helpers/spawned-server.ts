import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

/** The real API (src/server.ts) as a child process of a test. Moved unchanged from server-shutdown-postgres.test.ts. */
export interface Running {
  child: ChildProcess;
  port: number;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Everything the server has written so far. */
  output(): string;
}

/** The built server: the same `tsc` as `npm run build`, into a temporary folder next to node_modules. */
export async function buildServer(outDir: string): Promise<void> {
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json', '--outDir', outDir]);
}

/**
 * Ports below the Linux ephemeral range (32768-60999), so an outgoing
 * connection never holds the one picked; still retried on EADDRINUSE.
 */
export async function startServer(args: string[], env: Record<string, string>): Promise<Running> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await startOn(args, env, 20000 + Math.floor(Math.random() * 10000));
    } catch (error) {
      if (attempt >= 5 || !(error instanceof Error) || !error.message.includes('EADDRINUSE')) throw error;
    }
  }
}

async function startOn(args: string[], env: Record<string, string>, port: number): Promise<Running> {
  const child = spawn(process.execPath, args, {
    cwd: resolve('.'),
    env: { PATH: process.env.PATH ?? '', PORT: String(port), AUTH_JWT_SECRET: `spawned-test-${randomUUID()}-${randomUUID()}`, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(r => child.once('exit', (code, signal) => r({ code, signal })));
  let output = '';
  await new Promise<void>((ready, fail) => {
    const timer = setTimeout(() => fail(new Error('server did not start')), 30_000);
    child.stdout!.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (chunk.toString().includes('Server listening')) { clearTimeout(timer); ready(); }
    });
    child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.once('exit', () => {
      clearTimeout(timer);
      // Let the last output arrive, then name the cause (EADDRINUSE is retried by startServer()).
      setTimeout(() => fail(new Error(`server exited while starting: ${output.slice(-500)}`)), 50);
    });
  });
  return { child, port, exited, output: () => output };
}
