import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** Small clock-skew allowance when checking `exp`. */
export const JWT_LEEWAY_SECONDS = 5;

export interface AccessClaims { sub: string; sid: string; iat: number; exp: number }

const HEADER = { alg: 'HS256', typ: 'JWT' } as const;

const headerSchema = z.object({ alg: z.literal('HS256'), typ: z.literal('JWT').optional() });
const claimsSchema = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
});

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function sign(input: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(input).digest();
}

/** HS256 JWT with claims sub (user id), sid (session id), iat, exp. */
export function signAccessToken(claims: { sub: string; sid: string }, secret: string, now: Date, lifetimeSeconds: number): string {
  const iat = Math.floor(now.getTime() / 1000);
  const payload: AccessClaims = { sub: claims.sub, sid: claims.sid, iat, exp: iat + lifetimeSeconds };
  const unsigned = `${base64url(JSON.stringify(HEADER))}.${base64url(JSON.stringify(payload))}`;
  return `${unsigned}.${base64url(sign(unsigned, secret))}`;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function decodeJson(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Returns the claims of a valid, unexpired HS256 token signed with `secret`,
 * otherwise null. Any other algorithm (including `none`) is rejected before
 * the signature is even considered.
 */
export function verifyAccessToken(token: string, secret: string, now: Date): AccessClaims | null {
  if (token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  if (!BASE64URL.test(headerPart) || !BASE64URL.test(payloadPart) || !BASE64URL.test(signaturePart)) return null;
  if (!headerSchema.safeParse(decodeJson(headerPart)).success) return null;
  const expected = sign(`${headerPart}.${payloadPart}`, secret);
  const presented = Buffer.from(signaturePart, 'base64url');
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return null;
  const claims = claimsSchema.safeParse(decodeJson(payloadPart));
  if (!claims.success) return null;
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (claims.data.exp + JWT_LEEWAY_SECONDS <= nowSeconds) return null;
  if (claims.data.iat - JWT_LEEWAY_SECONDS > nowSeconds) return null;
  return claims.data;
}
