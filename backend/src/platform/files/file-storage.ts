import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, statfs, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/**
 * Uploaded files on the server disk, restored from the removed Purchaser module
 * (git 3fc8ae6^, purchaser/persistence/photo-storage.ts and purchaser/config.ts)
 * and generalised (folder, extensions and limits are options; Mahir 4.2 bill
 * files, docs/engineering/mahir-4.2-purchase-bill-contract.md 3, 5.5): one
 * folder, files `<YYYY>/<MM>/<file id>.<ext>` written once with an exclusive
 * create, never changed, renamed or deleted by the application. The folder is
 * checked at start and for the health details: absolute, an existing
 * directory, not a link, outside the built frontend and the project folder,
 * and writable by a real write in `<dir>/_probe`.
 */
export type StorageState = 'ok' | 'missing' | 'not_writable' | 'unsafe';

/** The repository root (backend/..), from src/platform/files or dist/platform/files. */
const PROJECT_DIR = fileURLToPath(new URL('../../../../', import.meta.url));

export const PROBE_DIR = '_probe';
const storedPath = (extensions: readonly string[]) =>
  new RegExp(`^[0-9]{4}/[0-9]{2}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(${extensions.join('|')})$`);

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

export interface FileStorageOptions {
  /** The file extensions a stored path may have (lower case letters only), e.g. ['jpg', 'png', 'webp', 'pdf']. */
  extensions: readonly string[];
  frontendDist?: string | undefined;
  /** Test seam: free bytes of the folder's file system (default fs.statfs). */
  freeBytes?: (dir: string) => Promise<number>;
  /** Test seam: the project folder the file folder may not be inside. */
  projectDir?: string;
}

export interface IntegrityState { mismatches: number; last_file_id: string | null; last_at: string | null }

export class FileStorage {
  private state: StorageState = 'missing';
  readonly integrity: IntegrityState = { mismatches: 0, last_file_id: null, last_at: null };
  private readonly pattern: RegExp;

  constructor(readonly dir: string | null, private readonly options: FileStorageOptions) {
    if (options.extensions.length === 0 || options.extensions.some(ext => !/^[a-z]{1,8}$/.test(ext))) {
      throw new Error('File storage extensions must be lower-case letters');
    }
    this.pattern = storedPath(options.extensions);
  }

  /** The last checked state (file routes answer 503 unless 'ok'). */
  get current(): StorageState {
    return this.state;
  }

  /** Runs every check (start, health details) and remembers the result. */
  async check(): Promise<StorageState> {
    this.state = await this.evaluate();
    return this.state;
  }

  private async evaluate(): Promise<StorageState> {
    const dir = this.dir;
    if (!dir || !isAbsolute(dir)) return 'missing';
    let info;
    try {
      info = await lstat(dir);
    } catch {
      return 'missing';
    }
    if (info.isSymbolicLink()) return 'unsafe';
    if (!info.isDirectory()) return 'missing';
    try {
      const real = await realpath(dir);
      // A path through a link (junction, symbolic link in a parent) is not the folder it names.
      if (resolve(real) !== resolve(dir)) return 'unsafe';
      const project = await realpath(this.options.projectDir ?? PROJECT_DIR).catch(() => resolve(this.options.projectDir ?? PROJECT_DIR));
      if (inside(real, project)) return 'unsafe';
      if (this.options.frontendDist) {
        const dist = await realpath(this.options.frontendDist).catch(() => resolve(this.options.frontendDist!));
        if (inside(real, dist)) return 'unsafe';
      }
    } catch {
      return 'unsafe';
    }
    return (await this.probe(dir)) ? 'ok' : 'not_writable';
  }

  /** N-8: a real write: create, write and fsync one byte, remove it, in `<dir>/_probe` (created here when missing). */
  private async probe(dir: string): Promise<boolean> {
    const probeDir = join(dir, PROBE_DIR);
    try {
      const info = await lstat(probeDir).catch(() => null);
      if (info === null) await mkdir(probeDir);
      else if (info.isSymbolicLink() || !info.isDirectory()) return false;
      const file = join(probeDir, `probe-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
      const handle = await open(file, 'wx', 0o600);
      try {
        await handle.write(Buffer.from([0x31]));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await unlink(file);
      return true;
    } catch {
      return false;
    }
  }

  /** The absolute path of a stored relative path (checked against the stored-path pattern). */
  private absolute(storagePath: string): string {
    if (!this.dir || !this.pattern.test(storagePath)) throw new Error('Invalid file storage path');
    const full = resolve(this.dir, ...storagePath.split('/'));
    if (!full.startsWith(resolve(this.dir) + sep)) throw new Error('Invalid file storage path');
    return full;
  }

  /** Written once: exclusive create (0o640), write, fsync, close. */
  async write(storagePath: string, bytes: Buffer): Promise<void> {
    const full = this.absolute(storagePath);
    await mkdir(dirname(full), { recursive: true });
    const handle = await open(full, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o640);
    try {
      await handle.write(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  /** Best effort after a failed insert (the API account may not be allowed to delete on the server); true when removed. */
  async tryRemove(storagePath: string): Promise<boolean> {
    try {
      await unlink(this.absolute(storagePath));
      return true;
    } catch {
      return false;
    }
  }

  /** The stored bytes, or null when the file is missing (410). */
  async read(storagePath: string): Promise<Buffer | null> {
    try {
      return await readFile(this.absolute(storagePath));
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
      throw error;
    }
  }

  /** Free bytes on the folder's file system. */
  async freeBytes(): Promise<number> {
    if (!this.dir) return 0;
    if (this.options.freeBytes) return this.options.freeBytes(this.dir);
    const stats = await statfs(this.dir);
    return Number(stats.bavail) * Number(stats.bsize);
  }

  recordMismatch(fileId: string): void {
    this.integrity.mismatches += 1;
    this.integrity.last_file_id = fileId;
    this.integrity.last_at = new Date().toISOString();
  }
}

/** Settings of one file folder, read from `<PREFIX>_*` (e.g. BILL_FILES_DIR, BILL_FILES_MAX_BYTES). */
export interface FileStorageConfig {
  /** Absolute folder (<PREFIX>_DIR); null = not configured (file routes 503, the rest works). */
  dir: string | null;
  maxBytes: number;
  ratePerHour: number;
  maxConcurrent: number;
  maxPerUser: number;
  bodyDeadlineMs: number;
  /** Absolute send deadline of one file GET: the connection is closed when it passes. */
  serveDeadlineMs: number;
  minFreeBytes: number;
  /** Files served at once, server-wide and per user (fixed, not read from the environment). */
  serveMaxConcurrent: number;
  serveMaxPerUser: number;
}

export type FileStorageDefaults = Omit<FileStorageConfig, 'dir'>;

export class FileConfigError extends Error {}

const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);

/**
 * Reads `<prefix>_DIR`, `_MAX_BYTES`, `_RATE_PER_HOUR`, `_MAX_CONCURRENT`, `_MAX_PER_USER`, `_BODY_DEADLINE_MS`,
 * `_SERVE_DEADLINE_MS` and `_MIN_FREE_BYTES` (empty = default); throws FileConfigError on a bad value or a value above
 * `ceilingBytes` (the database CHECK), so the API does not start with a wrong setting.
 */
export function loadFileStorageConfig(prefix: string, env: NodeJS.ProcessEnv, defaults: FileStorageDefaults, ceilingBytes: number): FileStorageConfig {
  const value = (name: string) => (env[`${prefix}_${name}`] === '' ? undefined : env[`${prefix}_${name}`]);
  const parsed = z.object({
    DIR: z.string().refine(isAbsolute, `${prefix}_DIR must be an absolute path`).optional(),
    MAX_BYTES: int(1).default(defaults.maxBytes),
    RATE_PER_HOUR: int(1).default(defaults.ratePerHour),
    MAX_CONCURRENT: int(1).default(defaults.maxConcurrent),
    MAX_PER_USER: int(1).default(defaults.maxPerUser),
    BODY_DEADLINE_MS: int(1000).default(defaults.bodyDeadlineMs),
    SERVE_DEADLINE_MS: int(1000).default(defaults.serveDeadlineMs),
    MIN_FREE_BYTES: int(0).default(defaults.minFreeBytes),
  }).safeParse(Object.fromEntries(['DIR', 'MAX_BYTES', 'RATE_PER_HOUR', 'MAX_CONCURRENT', 'MAX_PER_USER', 'BODY_DEADLINE_MS',
    'SERVE_DEADLINE_MS', 'MIN_FREE_BYTES'].map(name => [name, value(name)]).filter(([, v]) => v !== undefined)));
  if (!parsed.success) {
    throw new FileConfigError(`File settings: ${parsed.error.issues.map(i => `${prefix}_${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const v = parsed.data;
  if (v.MAX_BYTES > ceilingBytes) throw new FileConfigError(`${prefix}_MAX_BYTES may not be above the database ceiling ${ceilingBytes}`);
  return {
    dir: v.DIR ?? null, maxBytes: v.MAX_BYTES, ratePerHour: v.RATE_PER_HOUR, maxConcurrent: v.MAX_CONCURRENT, maxPerUser: v.MAX_PER_USER,
    bodyDeadlineMs: v.BODY_DEADLINE_MS, serveDeadlineMs: v.SERVE_DEADLINE_MS, minFreeBytes: v.MIN_FREE_BYTES,
    serveMaxConcurrent: defaults.serveMaxConcurrent, serveMaxPerUser: defaults.serveMaxPerUser,
  };
}
