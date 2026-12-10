import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/identity/crypto/password.js';
import { signAccessToken, verifyAccessToken } from '../../src/identity/crypto/jwt.js';
import { hashRefreshToken, isWellFormedRefreshToken, newRefreshToken } from '../../src/identity/crypto/tokens.js';
import { clearRefreshCookie, parseCookies, refreshCookie } from '../../src/identity/api/cookies.js';
import { IdentityConfigError, JWT_SECRET_PLACEHOLDER, loadIdentityConfig } from '../../src/identity/config.js';

const SECRET = 'jwt-test-secret-0123456789abcdefghijklmn';
const now = new Date('2026-12-09T08:00:00.000Z');
const ids = { sub: '6f1c0a50-8a39-4d8c-9a55-0d6c2f1f8a01', sid: '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d' };

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const signWith = (secret: string, header: unknown, payload: unknown) => {
  const unsigned = `${b64(header)}.${b64(payload)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
};

describe('password hashing (scrypt)', () => {
  it('hashes in the documented format and verifies only the right password', async () => {
    const hash = await hashPassword('correct horse');
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(hash).not.toContain('correct horse');
    const [, , , , salt, key] = hash.split('$');
    expect(Buffer.from(salt!, 'base64')).toHaveLength(16);
    expect(Buffer.from(key!, 'base64')).toHaveLength(64);
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('correct horsE', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('uses a fresh salt each time', async () => {
    const [a, b] = await Promise.all([hashPassword('same-password'), hashPassword('same-password')]);
    expect(a).not.toBe(b);
  });

  it.each(['', 'plain-text', 'scrypt$1$8$1$AAAA$BBBB', 'bcrypt$...', 'scrypt$32768$8$1$$'])('never matches a malformed stored hash %j', async stored => {
    expect(await verifyPassword('plain-text', stored)).toBe(false);
  });
});

describe('JWT HS256', () => {
  it('round-trips sub/sid/iat/exp', () => {
    const token = signAccessToken(ids, SECRET, now, 900);
    const claims = verifyAccessToken(token, SECRET, now);
    expect(claims).toEqual({ ...ids, iat: now.getTime() / 1000, exp: now.getTime() / 1000 + 900 });
    expect(JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' });
  });

  it('rejects a tampered signature, payload or a different secret', () => {
    const token = signAccessToken(ids, SECRET, now, 900);
    const [header, payload, signature] = token.split('.') as [string, string, string];
    const flipped = signature.slice(0, -2) + (signature.at(-2) === 'A' ? 'B' : 'A') + signature.at(-1);
    expect(verifyAccessToken(`${header}.${payload}.${flipped}`, SECRET, now)).toBeNull();
    const otherPayload = b64({ ...ids, sub: '00000000-0000-4000-8000-000000000000', iat: 1, exp: 9_999_999_999 });
    expect(verifyAccessToken(`${header}.${otherPayload}.${signature}`, SECRET, now)).toBeNull();
    expect(verifyAccessToken(token, `${SECRET}x`, now)).toBeNull();
  });

  it('rejects alg none and every other algorithm, even with a valid HMAC', () => {
    const payload = { ...ids, iat: now.getTime() / 1000, exp: now.getTime() / 1000 + 900 };
    expect(verifyAccessToken(`${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.`, SECRET, now)).toBeNull();
    expect(verifyAccessToken(`${b64({ alg: 'none' })}.${b64(payload)}`, SECRET, now)).toBeNull();
    expect(verifyAccessToken(signWith(SECRET, { alg: 'HS512', typ: 'JWT' }, payload), SECRET, now)).toBeNull();
    expect(verifyAccessToken(signWith(SECRET, { typ: 'JWT' }, payload), SECRET, now)).toBeNull();
    expect(verifyAccessToken(signWith(SECRET, { alg: 'HS256', typ: 'JWT' }, payload), SECRET, now)).not.toBeNull();
  });

  it('rejects an expired token (after the small leeway) and accepts one inside it', () => {
    const token = signAccessToken(ids, SECRET, now, 60);
    expect(verifyAccessToken(token, SECRET, new Date(now.getTime() + 62_000))).not.toBeNull();
    expect(verifyAccessToken(token, SECRET, new Date(now.getTime() + 66_000))).toBeNull();
  });

  it('rejects malformed tokens and claims', () => {
    const payload = { ...ids, iat: now.getTime() / 1000, exp: now.getTime() / 1000 + 900 };
    for (const token of ['', 'a.b', 'a.b.c.d', '***.***.***', signWith(SECRET, { alg: 'HS256' }, { ...payload, sub: 'not-a-uuid' }),
      signWith(SECRET, { alg: 'HS256' }, { sid: ids.sid, iat: payload.iat, exp: payload.exp }),
      signWith(SECRET, { alg: 'HS256' }, { ...payload, iat: payload.iat + 3600 })]) {
      expect(verifyAccessToken(token, SECRET, now)).toBeNull();
    }
  });
});

describe('refresh tokens', () => {
  it('are 32 random bytes in base64url and stored as SHA-256 hex', () => {
    const token = newRefreshToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(isWellFormedRefreshToken(token)).toBe(true);
    expect(newRefreshToken()).not.toBe(token);
    expect(hashRefreshToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(isWellFormedRefreshToken('short')).toBe(false);
  });
});

describe('cookies', () => {
  it('parses a Cookie header by hand', () => {
    const cookies = parseCookies('a=1; itp_refresh=abc_DEF-123;  other="quoted" ; bad; =x; enc=a%20b; itp_refresh=second');
    expect(cookies.get('itp_refresh')).toBe('abc_DEF-123');
    expect(cookies.get('a')).toBe('1');
    expect(cookies.get('other')).toBe('quoted');
    expect(cookies.get('enc')).toBe('a b');
    expect(cookies.has('bad')).toBe(false);
    expect(parseCookies(undefined).size).toBe(0);
    expect(parseCookies('x=%E0%A4%A').get('x')).toBe('%E0%A4%A');
  });

  it('builds the refresh cookie with the contract attributes', () => {
    expect(refreshCookie('tok', 3600.9, false)).toBe('itp_refresh=tok; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=3600');
    expect(refreshCookie('tok', 10, true)).toBe('itp_refresh=tok; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=10; Secure');
    expect(clearRefreshCookie(false)).toBe('itp_refresh=; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=0');
  });
});

describe('identity settings', () => {
  const secret = 'abcdefghij0123456789ABCDEFGHIJKL';

  it('applies the ADR-0014 defaults', () => {
    expect(loadIdentityConfig({ AUTH_JWT_SECRET: secret })).toEqual({
      jwtSecret: secret, passwordMinLength: 8, lockoutThreshold: 5, lockoutMinutes: 15, accessTokenMinutes: 15,
      sessionIdleMinutes: 30, sessionMaxHours: 12, refreshGraceSeconds: 30, cookieSecure: false, approvalPhoneIdleHours: 12, approvalPhoneMaxDays: 7,
    });
  });

  it('reads every setting', () => {
    expect(loadIdentityConfig({
      AUTH_JWT_SECRET: secret, AUTH_PASSWORD_MIN_LENGTH: '10', AUTH_LOCKOUT_THRESHOLD: '3', AUTH_LOCKOUT_MINUTES: '60',
      AUTH_ACCESS_TOKEN_MINUTES: '5', AUTH_SESSION_IDLE_MINUTES: '20', AUTH_SESSION_MAX_HOURS: '8', AUTH_COOKIE_SECURE: 'true', AUTH_REFRESH_GRACE_SECONDS: '0',
    })).toMatchObject({ passwordMinLength: 10, lockoutThreshold: 3, lockoutMinutes: 60, accessTokenMinutes: 5, sessionIdleMinutes: 20, sessionMaxHours: 8, refreshGraceSeconds: 0, cookieSecure: true });
  });

  it.each([
    [{}, /AUTH_JWT_SECRET is required/],
    [{ AUTH_JWT_SECRET: '' }, /AUTH_JWT_SECRET is required/],
    [{ AUTH_JWT_SECRET: 'short-secret' }, /at least 32 bytes/],
    [{ AUTH_JWT_SECRET: JWT_SECRET_PLACEHOLDER }, /placeholder/],
    [{ AUTH_JWT_SECRET: secret, AUTH_LOCKOUT_THRESHOLD: '0' }, /AUTH_LOCKOUT_THRESHOLD/],
    [{ AUTH_JWT_SECRET: secret, AUTH_COOKIE_SECURE: 'yes' }, /AUTH_COOKIE_SECURE/],
    // The owner's maximums for approval phones (15.1) cannot be raised by a setting.
    [{ AUTH_JWT_SECRET: secret, AUTH_APPROVAL_PHONE_IDLE_HOURS: '13' }, /AUTH_APPROVAL_PHONE_IDLE_HOURS/],
    [{ AUTH_JWT_SECRET: secret, AUTH_APPROVAL_PHONE_MAX_DAYS: '8' }, /AUTH_APPROVAL_PHONE_MAX_DAYS/],
    [{ AUTH_JWT_SECRET: 'x'.repeat(40) }, /at least 10 different characters/],
    [{ AUTH_JWT_SECRET: 'abababababababababababababababababab' }, /at least 10 different characters/],
    // 16 characters but 32 bytes: the length rule passes, the variety rule decides.
    [{ AUTH_JWT_SECRET: 'éééééééééééééééé' }, /at least 10 different characters/],
    [{ AUTH_JWT_SECRET: 'abcdefghij0123456789' }, /at least 32 bytes/],
    [{ AUTH_JWT_SECRET: secret, AUTH_REFRESH_GRACE_SECONDS: '121' }, /AUTH_REFRESH_GRACE_SECONDS/],
    [{ AUTH_JWT_SECRET: secret, AUTH_REFRESH_GRACE_SECONDS: '-1' }, /AUTH_REFRESH_GRACE_SECONDS/],
  ])('refuses invalid settings %#', (env, message) => {
    expect(() => loadIdentityConfig(env)).toThrow(IdentityConfigError);
    expect(() => loadIdentityConfig(env)).toThrow(message);
  });

  it('measures the secret in bytes: 16 distinct two-byte characters are accepted', () => {
    expect(loadIdentityConfig({ AUTH_JWT_SECRET: 'αβγδεζηθικλμνξοπ' }).jwtSecret).toBe('αβγδεζηθικλμνξοπ');
    expect(() => loadIdentityConfig({ AUTH_JWT_SECRET: 'αβγδεζηθικλμνξο' })).toThrow(/at least 32 bytes/);
  });

  it('never echoes the secret in the error', () => {
    const shortSecret = 'my-short-secret-value';
    try {
      loadIdentityConfig({ AUTH_JWT_SECRET: shortSecret });
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(shortSecret);
    }
  });
});
