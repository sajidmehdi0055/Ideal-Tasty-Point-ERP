import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** scrypt cost parameters (ADR-0014): N=2^15, r=8, p=1, 64-byte key, 16-byte salt. */
const N = 32768;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
// 128 * N * r = 32 MiB is needed; Node's default maxmem is exactly 32 MiB, so allow headroom.
const MAX_MEM = 128 * 1024 * 1024;

function derive(password: string, salt: Buffer, options: ScryptOptions, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, keyLength, { ...options, maxmem: MAX_MEM }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

/** Returns `scrypt$N$r$p$saltB64$hashB64`. The plain password is never stored or logged. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, { N, r: R, p: P }, KEY_LENGTH);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

interface ParsedHash { n: number; r: number; p: number; salt: Buffer; key: Buffer }

function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  // Accept only sane parameters so a corrupt row cannot exhaust memory or CPU.
  if (!Number.isInteger(n) || n < 2 || n > 1_048_576 || (n & (n - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) return null;
  if (128 * n * r > MAX_MEM) return null;
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const key = Buffer.from(parts[5] ?? '', 'base64');
  if (salt.length < 16 || key.length < 32 || key.length > 128) return null;
  return { n, r, p, salt, key };
}

/** Constant-time comparison of the derived key. A malformed stored hash never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) {
    await verifyDummy(password);
    return false;
  }
  const candidate = await derive(password, parsed.salt, { N: parsed.n, r: parsed.r, p: parsed.p }, parsed.key.length);
  return timingSafeEqual(candidate, parsed.key);
}

let dummyHash: Promise<string> | undefined;

/**
 * Spends the same scrypt work as a real check, for unknown or inactive users,
 * so response timing does not reveal whether a username exists.
 */
export async function verifyDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(32).toString('base64'));
  const parsed = parseHash(await dummyHash);
  if (parsed) await derive(password, parsed.salt, { N: parsed.n, r: parsed.r, p: parsed.p }, parsed.key.length);
}
