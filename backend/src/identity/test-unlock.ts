import { createHmac, timingSafeEqual } from 'node:crypto';
import type { UserRecord } from './domain/user.js';

/**
 * TEST SERVER ONLY (TEST_OWNER_LOGIN, identity/quick-login.ts): what a browser keeps after an Owner signed in there
 * with his password. With it the quick-login buttons work in that browser; without it they do not exist.
 * Signed, not stored. The Owner's password hash is part of the signature, so a changed or reset password ends it.
 */
export const TEST_UNLOCK_DAYS = 30;
export const TEST_UNLOCK_SECONDS = TEST_UNLOCK_DAYS * 86_400;
const TOKEN = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;

type Owner = Pick<UserRecord, 'id' | 'password_hash'>;
const sign = (secret: string, owner: Owner, expires: number) =>
  createHmac('sha256', secret).update(`itp-test-unlock|${owner.id}|${expires}|${owner.password_hash}`).digest('base64url');

export function newTestUnlock(secret: string, owner: Owner, now: Date): string {
  const expires = Math.floor(now.getTime() / 1000) + TEST_UNLOCK_SECONDS;
  return `${owner.id}.${expires}.${sign(secret, owner, expires)}`;
}

/** The Owner a token names, before anything about it is believed; null when it is malformed or run out. */
export function testUnlockOwnerId(token: string | undefined, now: Date): string | null {
  const parts = TOKEN.exec(token ?? '');
  return parts && Number(parts[2]) * 1000 > now.getTime() ? parts[1]! : null;
}

export function testUnlockMatches(secret: string, token: string, owner: Owner): boolean {
  const parts = TOKEN.exec(token);
  return parts !== null && parts[1] === owner.id
    && timingSafeEqual(Buffer.from(parts[3]!), Buffer.from(sign(secret, owner, Number(parts[2]))));
}
