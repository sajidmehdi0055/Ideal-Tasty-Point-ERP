import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Web Push message encryption, RFC 8291 (aes128gcm, RFC 8188), with
 * node:crypto only (no dependency; design 3.2). One record: the payload must
 * fit in `recordSize - 17` bytes. Reproduced byte for byte against the RFC's
 * Appendix A example (tests/unit/push-crypto.test.ts).
 */
export const RECORD_SIZE = 4096;
const TAG_LENGTH = 16;
const KEY_LENGTH = 65;

export interface PushKeys {
  /** The browser's P-256 public key, 65 bytes uncompressed (base64url `p256dh`). */
  p256dh: Buffer;
  /** The browser's 16-byte authentication secret (base64url `auth`). */
  auth: Buffer;
}

/** Fixed inputs, for the RFC test vector only. */
export interface EncryptOptions {
  serverPrivateKey?: Buffer;
  salt?: Buffer;
  recordSize?: number;
}

function derive(ecdhSecret: Buffer, auth: Buffer, uaPublic: Buffer, asPublic: Buffer, salt: Buffer) {
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  return { cek, nonce };
}

/** Encrypts `plaintext` for one subscription: header (86 bytes) || ciphertext || tag. */
export function encryptPayload(plaintext: Buffer, keys: PushKeys, options: EncryptOptions = {}): Buffer {
  if (keys.p256dh.length !== KEY_LENGTH || keys.p256dh[0] !== 0x04) throw new Error('p256dh must be an uncompressed P-256 point');
  if (keys.auth.length !== 16) throw new Error('auth must be 16 bytes');
  const recordSize = options.recordSize ?? RECORD_SIZE;
  if (plaintext.length + 1 + TAG_LENGTH > recordSize) throw new Error('Push payload too large for one record');
  const ecdh = createECDH('prime256v1');
  if (options.serverPrivateKey) ecdh.setPrivateKey(options.serverPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(keys.p256dh);
  const salt = options.salt ?? randomBytes(16);
  const { cek, nonce } = derive(ecdhSecret, keys.auth, keys.p256dh, asPublic, salt);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // The last (only) record ends with the 0x02 delimiter, no padding.
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** The browser side of the same scheme (tests and the local push-service stub only). */
export function decryptPayload(message: Buffer, receiverPrivateKey: Buffer, auth: Buffer): Buffer {
  const salt = message.subarray(0, 16);
  const idLength = message.readUInt8(20);
  const asPublic = message.subarray(21, 21 + idLength);
  const body = message.subarray(21 + idLength);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(receiverPrivateKey);
  const uaPublic = ecdh.getPublicKey();
  const { cek, nonce } = derive(ecdh.computeSecret(asPublic), auth, uaPublic, asPublic, salt);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(body.subarray(body.length - TAG_LENGTH));
  const padded = Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_LENGTH)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  if (end < 0 || padded[end] !== 0x02) throw new Error('Invalid record delimiter');
  return padded.subarray(0, end);
}
