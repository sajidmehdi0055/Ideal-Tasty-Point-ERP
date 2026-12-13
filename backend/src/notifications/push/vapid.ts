import { createECDH, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/**
 * VAPID, RFC 8292: an ES256 JWT (aud = the push service origin, exp at most
 * 12 hours ahead, sub = the restaurant's contact) and the application server
 * public key, sent as `Authorization: vapid t=…, k=…`. node:crypto only.
 *
 * Keys are base64url: the public key is the 65-byte uncompressed P-256 point
 * (the browser's `applicationServerKey`), the private key the 32-byte scalar.
 * `npm run push:keys` prints a new pair; the private key lives only in
 * backend/.env (never in the repository).
 */
export interface VapidKeys { publicKey: string; privateKey: string }
export const MAX_VAPID_LIFETIME_SECONDS = 12 * 3600;

const B64URL = /^[A-Za-z0-9_-]+$/;

/**
 * A new key pair. node:crypto returns the private scalar without its leading
 * zero bytes (about one key in 256 is 31 bytes or shorter), so it is
 * left-padded to the 32 bytes that vapidPrivateKey and RFC 8292 expect; the
 * uncompressed public point is always 65 bytes. `ecdhFactory` is for tests.
 */
export interface VapidKeySource { generateKeys(): unknown; getPublicKey(): Buffer; getPrivateKey(): Buffer }

export function generateVapidKeys(ecdhFactory: () => VapidKeySource = () => createECDH('prime256v1')): VapidKeys {
  const ecdh = ecdhFactory();
  ecdh.generateKeys();
  const scalar = ecdh.getPrivateKey();
  if (scalar.length > 32) throw new Error('A P-256 private key is at most 32 bytes');
  const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: privateKey.toString('base64url') };
}

/** Checks a key pair from the environment; throws a message without the key on a bad value. */
export function vapidPrivateKey(keys: VapidKeys): KeyObject {
  if (!B64URL.test(keys.publicKey) || !B64URL.test(keys.privateKey)) throw new Error('VAPID keys must be base64url');
  const publicKey = Buffer.from(keys.publicKey, 'base64url');
  const privateKey = Buffer.from(keys.privateKey, 'base64url');
  if (publicKey.length !== 65 || publicKey[0] !== 0x04) throw new Error('VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point');
  if (privateKey.length !== 32) throw new Error('VAPID_PRIVATE_KEY must be 32 bytes');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(privateKey);
  if (!ecdh.getPublicKey().equals(publicKey)) throw new Error('VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY');
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: publicKey.subarray(1, 33).toString('base64url'), y: publicKey.subarray(33).toString('base64url') },
    format: 'jwk',
  });
}

export function vapidPublicKeyObject(publicKey: string): KeyObject {
  const raw = Buffer.from(publicKey, 'base64url');
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
    format: 'jwk',
  });
}

/** The VAPID JWT for one push service origin. */
export function vapidToken(audience: string, subject: string, key: KeyObject, now: Date, lifetimeSeconds = MAX_VAPID_LIFETIME_SECONDS): string {
  const exp = Math.floor(now.getTime() / 1000) + Math.min(lifetimeSeconds, MAX_VAPID_LIFETIME_SECONDS);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ aud: audience, exp, sub: subject })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${signature.toString('base64url')}`;
}

/** Verifies an ES256 VAPID JWT with the public key; returns the claims or null. */
export function verifyVapidToken(token: string, publicKey: string): { aud: string; exp: number; sub: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, claims, signature] = parts as [string, string, string];
  try {
    const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { alg?: string };
    if (head.alg !== 'ES256') return null;
    const ok = verify('sha256', Buffer.from(`${header}.${claims}`), { key: vapidPublicKeyObject(publicKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'));
    return ok ? JSON.parse(Buffer.from(claims, 'base64url').toString('utf8')) as { aud: string; exp: number; sub: string } : null;
  } catch {
    return null;
  }
}

export function vapidAuthorization(token: string, publicKey: string): string {
  return `vapid t=${token}, k=${publicKey}`;
}
