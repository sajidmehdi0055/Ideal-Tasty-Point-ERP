/**
 * One `Idempotency-Key` per form: receive goods (README "Receipt retry
 * protection (ERP-REVIEW-FIX-002)"), POS, and since PUR-1 (contract 13.4)
 * each purchaser purchase form and each bill photo. The server accepts 1–128 letters,
 * digits, `_` or `-`; a UUID fits. `crypto.randomUUID` needs a secure context
 * (https or localhost); elsewhere the key is built from `getRandomValues`.
 */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Same shape the server accepts; used by tests and as a guard. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
