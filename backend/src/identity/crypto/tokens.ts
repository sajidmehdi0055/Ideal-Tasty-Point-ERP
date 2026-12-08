import { createHash, randomBytes } from 'node:crypto';

/** 32 random bytes, base64url. Only its SHA-256 is ever stored. */
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A refresh token as issued: 43 base64url characters. Anything else is not looked up at all. */
export function isWellFormedRefreshToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
