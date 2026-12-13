import { createECDH, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptPayload, encryptPayload } from '../../src/notifications/push/encrypt.js';
import { allowedEndpoint, DEFAULT_PUSH_HOSTS, parseHostList } from '../../src/notifications/push/endpoint.js';
import { generateVapidKeys, vapidAuthorization, vapidPrivateKey, vapidToken, verifyVapidToken } from '../../src/notifications/push/vapid.js';

const b = (value: string) => Buffer.from(value, 'base64url');

/** RFC 8291 Appendix A: "Encryption Example". */
const RFC8291 = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  message: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('Web Push encryption, RFC 8291 (node:crypto only)', () => {
  it('reproduces the Appendix A example byte for byte', () => {
    const message = encryptPayload(Buffer.from(RFC8291.plaintext), { p256dh: b(RFC8291.uaPublic), auth: b(RFC8291.auth) }, {
      serverPrivateKey: b(RFC8291.asPrivate), salt: b(RFC8291.salt),
    });
    expect(message.toString('base64url')).toBe(RFC8291.message);
    // The 86-byte header: salt, record size 4096, key id length 65, the server's public key.
    expect(message.readUInt32BE(16)).toBe(4096);
    expect(message.subarray(21, 86).toString('base64url')).toBe(RFC8291.asPublic);
  });

  it('the Appendix A message decrypts with the user agent key; any changed byte fails', () => {
    expect(decryptPayload(b(RFC8291.message), b(RFC8291.uaPrivate), b(RFC8291.auth)).toString()).toBe(RFC8291.plaintext);
    const broken = b(RFC8291.message);
    broken[100] = (broken[100] ?? 0) ^ 1;
    expect(() => decryptPayload(broken, b(RFC8291.uaPrivate), b(RFC8291.auth))).toThrow();
  });

  it('round trip with fresh keys and salt; too large a payload is refused', () => {
    const browser = createECDH('prime256v1');
    browser.generateKeys();
    const auth = randomBytes(16);
    const text = Buffer.from(JSON.stringify({ title: 'Approval needed', body: 'REQ-000042 Upper Kitchen: 2 items need approval' }));
    const sealed = encryptPayload(text, { p256dh: browser.getPublicKey(), auth });
    expect(decryptPayload(sealed, browser.getPrivateKey(), auth)).toEqual(text);
    expect(encryptPayload(text, { p256dh: browser.getPublicKey(), auth }).equals(sealed)).toBe(false);
    expect(() => encryptPayload(Buffer.alloc(4096), { p256dh: browser.getPublicKey(), auth })).toThrow('too large');
  });
});

describe('VAPID, RFC 8292', () => {
  it('signs an ES256 JWT that verifies with the public key, with aud, exp at most 12 h ahead and sub', () => {
    const keys = generateVapidKeys();
    const now = new Date('2026-12-10T10:00:00Z');
    const token = vapidToken('https://fcm.googleapis.com', 'mailto:owner@example.com', vapidPrivateKey(keys), now, 48 * 3600);
    const claims = verifyVapidToken(token, keys.publicKey);
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: 'mailto:owner@example.com' });
    expect(JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(verifyVapidToken(token, generateVapidKeys().publicKey)).toBeNull();
    const tampered = `${token.split('.')[0]}.${Buffer.from(JSON.stringify({ aud: 'https://evil.example', exp: 1, sub: 'x' })).toString('base64url')}.${token.split('.')[2]}`;
    expect(verifyVapidToken(tampered, keys.publicKey)).toBeNull();
    expect(vapidAuthorization(token, keys.publicKey)).toBe(`vapid t=${token}, k=${keys.publicKey}`);
  });

  it('refuses a key pair that does not match or is malformed, without echoing the key', () => {
    const a = generateVapidKeys();
    const c = generateVapidKeys();
    expect(() => vapidPrivateKey({ publicKey: a.publicKey, privateKey: c.privateKey })).toThrow('does not belong');
    expect(() => vapidPrivateKey({ publicKey: 'short', privateKey: a.privateKey })).toThrow(/65-byte/);
    try {
      vapidPrivateKey({ publicKey: a.publicKey, privateKey: 'not+base64' });
    } catch (error) {
      expect(String(error)).not.toContain('not+base64');
    }
  });

  it('pads a short private scalar to 32 bytes, so every generated pair is usable (key-pair flake)', () => {
    // A real P-256 key whose scalar starts with zero bytes: node:crypto hands it back shorter than 32 bytes.
    for (const zeros of [1, 2]) {
      const real = createECDH('prime256v1');
      real.setPrivateKey(Buffer.concat([Buffer.alloc(zeros), randomBytes(32 - zeros - 1), Buffer.from([1])]));
      expect(real.getPrivateKey().length).toBe(32 - zeros);
      const keys = generateVapidKeys(() => ({ generateKeys: () => real.getPublicKey(), getPublicKey: () => real.getPublicKey(), getPrivateKey: () => real.getPrivateKey() }));
      expect(b(keys.privateKey)).toHaveLength(32);
      expect(b(keys.privateKey).subarray(0, zeros).equals(Buffer.alloc(zeros))).toBe(true);
      expect(b(keys.publicKey)).toHaveLength(65);
      const token = vapidToken('https://fcm.googleapis.com', 'mailto:owner@example.com', vapidPrivateKey(keys), new Date());
      expect(verifyVapidToken(token, keys.publicKey)).not.toBeNull();
    }
    // And many real pairs: every one 32 / 65 bytes (about one in 256 had a short scalar before the fix).
    for (let i = 0; i < 1500; i += 1) {
      const keys = generateVapidKeys();
      expect(b(keys.privateKey).length === 32 && b(keys.publicKey).length === 65).toBe(true);
    }
  });
});

describe('push endpoint allow-list (SSRF guard, 3.2)', () => {
  const hosts = DEFAULT_PUSH_HOSTS;
  it('accepts the push services, normalising an explicit :443', () => {
    expect(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc:def', hosts)).toBe('https://fcm.googleapis.com/fcm/send/abc:def');
    expect(allowedEndpoint('https://fcm.googleapis.com:443/fcm/send/x', hosts)).toBe('https://fcm.googleapis.com/fcm/send/x');
    expect(allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x', hosts)).toBeTruthy();
    expect(allowedEndpoint('https://web.push.apple.com/QOk', hosts)).toBeTruthy();
    expect(allowedEndpoint('https://FCM.googleapis.com/fcm/send/x', hosts)).toBe('https://fcm.googleapis.com/fcm/send/x');
  });

  it.each([
    ['not https', 'http://fcm.googleapis.com/fcm/send/x'],
    ['another port', 'https://fcm.googleapis.com:8443/fcm/send/x'],
    ['port 22', 'https://fcm.googleapis.com:22/x'],
    ['a user name', 'https://fcm.googleapis.com@10.0.0.5/x'],
    ['user and password', 'https://a:b@fcm.googleapis.com/x'],
    ['an IPv4 literal', 'https://10.0.0.5/x'],
    ['an IPv6 literal', 'https://[::1]/x'],
    ['a look-alike suffix', 'https://evilpush.services.mozilla.com/x'],
    ['a suffix of an exact entry', 'https://evil.fcm.googleapis.com/x'],
    ['the bare wildcard domain', 'https://push.services.mozilla.com/x'],
    ['another host', 'https://example.com/x'],
    ['a fragment', 'https://fcm.googleapis.com/x#y'],
    ['too long', `https://fcm.googleapis.com/${'a'.repeat(1100)}`],
    ['not a URL', 'fcm.googleapis.com/x'],
  ])('refuses %s', (_label, url) => {
    expect(allowedEndpoint(url, hosts)).toBeNull();
  });

  it('reads PUSH_ENDPOINT_HOSTS, defaulting to the four services', () => {
    expect(parseHostList(undefined)).toEqual(DEFAULT_PUSH_HOSTS);
    expect(parseHostList(' Push.Test.Example , *.stub.example ')).toEqual(['push.test.example', '*.stub.example']);
  });
});

describe('push-action limiter: a full table drops the oldest addresses (review NOTE 4)', () => {
  it('a new address is served when the table is full; a blocked address stays blocked', async () => {
    const { PushActionLimiter } = await import('../../src/notifications/push/rate-limit.js');
    let now = 1_000_000;
    const limiter = new PushActionLimiter(20, 2, () => now, 10);
    limiter.check('blocked');
    limiter.invalid('blocked');
    limiter.invalid('blocked');
    for (let i = 0; i < 9; i += 1) { now += 1; expect(limiter.check(`ip-${i}`)).toBeNull(); }
    // Full (10). An eleventh address is not refused...
    now += 1;
    expect(limiter.check('newcomer')).toBeNull();
    // ...the oldest unblocked one was dropped (its count starts again), and the blocked one is still refused.
    expect(limiter.check('blocked')).toBeGreaterThan(0);
    for (let i = 0; i < 200; i += 1) { now += 1; expect(limiter.check(`flood-${i}`)).toBeNull(); }
    expect(limiter.check('blocked')).toBeGreaterThan(0);
  });
});
