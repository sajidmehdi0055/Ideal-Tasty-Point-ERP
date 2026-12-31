import { execFile } from 'node:child_process';
import { chownSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** Where initdb and pg_ctl are (PG_BIN_DIR, or the Debian / Ubuntu place of PostgreSQL 16); null = not on this machine. */
export const PG_BIN_DIR = [process.env.PG_BIN_DIR, '/usr/lib/postgresql/16/bin'].find(dir => dir && existsSync(join(dir, 'initdb'))) ?? null;

export interface OwnCluster {
  connectionString: string;
  /** `immediate` = as after a power cut (crash recovery); `fast` = an ordinary restart of the service. */
  stop(mode: 'fast' | 'immediate'): Promise<void>;
  start(): Promise<void>;
  remove(): Promise<void>;
}

/** A PostgreSQL server of the test's own, so that a test can restart it without touching the shared one. */
export async function ownCluster(): Promise<OwnCluster> {
  const bin = PG_BIN_DIR!;
  const asRoot = process.getuid?.() === 0;
  const run = (program: string, args: string[]) => {
    const command = [join(bin, program), ...args];
    // PostgreSQL refuses to run as root.
    return asRoot
      ? promisify(execFile)('runuser', ['-u', 'postgres', '--', ...command], { cwd: tmpdir() })
      : promisify(execFile)(command[0]!, command.slice(1), { cwd: tmpdir() });
  };
  const home = mkdtempSync(join(tmpdir(), 'erp-own-cluster-'));
  if (asRoot) {
    const { stdout } = await promisify(execFile)('id', ['-u', 'postgres']);
    chownSync(home, Number(stdout), statSync(home).gid);
  }
  const data = join(home, 'data');
  const port = 30000 + Math.floor(Math.random() * 2000);
  const start = async () => {
    await run('pg_ctl', ['start', '-w', '-D', data, '-l', join(home, 'log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${home}`]);
  };
  const stop = async (mode: 'fast' | 'immediate') => { await run('pg_ctl', ['stop', '-w', '-D', data, '-m', mode]); };
  const remove = async () => {
    await stop('immediate').catch(() => undefined);
    rmSync(home, { recursive: true, force: true });
  };
  try {
    await run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8']);
    await start();
  } catch (error) {
    await remove();
    throw error;
  }
  return { connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`, stop, start, remove };
}
