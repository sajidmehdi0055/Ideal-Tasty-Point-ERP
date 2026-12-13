import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, statfs, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Bill photo files on the server disk (pur-1-contract.md 7.4): one folder
 * (PURCHASER_PHOTO_DIR), files `<YYYY>/<MM>/<photo id>.<ext>` written once
 * with an exclusive create, never changed, renamed or deleted by the
 * application. The folder is checked at start and for the health details:
 * absolute, an existing directory, not a link, outside the built frontend and
 * the project folder, and writable by a real write in `<dir>/_probe`.
 */
export type StorageState = 'ok' | 'missing' | 'not_writable' | 'unsafe';

/** The repository root (backend/..), from src/purchaser/persistence or dist/purchaser/persistence. */
const PROJECT_DIR = fileURLToPath(new URL('../../../../', import.meta.url));

export const PROBE_DIR = '_probe';
const STORED_PATH = /^[0-9]{4}\/[0-9]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

const inside = (child: string, parent: string) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

export interface PhotoStorageOptions {
  frontendDist?: string | undefined;
  /** Test seam: free bytes of the folder's file system (default fs.statfs). */
  freeBytes?: (dir: string) => Promise<number>;
  /** Test seam: the project folder the photo folder may not be inside. */
  projectDir?: string;
}

export interface IntegrityState { mismatches: number; last_photo_id: string | null; last_at: string | null }

export class PhotoStorage {
  private state: StorageState = 'missing';
  readonly integrity: IntegrityState = { mismatches: 0, last_photo_id: null, last_at: null };

  constructor(readonly dir: string | null, private readonly options: PhotoStorageOptions = {}) {}

  /** The last checked state (photo routes answer 503 unless 'ok'). */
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
    if (!this.dir || !STORED_PATH.test(storagePath)) throw new Error('Invalid photo storage path');
    const full = resolve(this.dir, ...storagePath.split('/'));
    if (!full.startsWith(resolve(this.dir) + sep)) throw new Error('Invalid photo storage path');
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

  /** Best effort after a failed insert (the API account may not delete on the server, 7.7); true when removed. */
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

  recordMismatch(photoId: string): void {
    this.integrity.mismatches += 1;
    this.integrity.last_photo_id = photoId;
    this.integrity.last_at = new Date().toISOString();
  }
}
