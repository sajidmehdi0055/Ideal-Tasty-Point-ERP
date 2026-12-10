import { z } from 'zod';
import { parseHostList } from './endpoint.js';
import { vapidPrivateKey, type VapidKeys } from './vapid.js';

/**
 * Phone push settings (design 11.3). Without VAPID keys push is OFF: the API
 * starts, GET …/push/config answers enabled: false and everything else works.
 * The private key is a secret: only in backend/.env, never logged or echoed.
 */
export interface PushConfig {
  enabled: boolean;
  vapid: VapidKeys | null;
  subject: string;
  hosts: string[];
  /** Life of a lock-screen action token, minutes (default 15). */
  tokenMinutes: number;
  /** Wait for a live confirmation before pushing, seconds (default 3). */
  delaySeconds: number;
  ratePerMinute: number;
  invalidPer10Minutes: number;
}

export class PushConfigError extends Error {}

const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  PUSH_ENDPOINT_HOSTS: z.string().optional(),
  PUSH_ACTION_TOKEN_MINUTES: int(1, 60, 15),
  PUSH_DELAY_SECONDS: int(0, 60, 3),
  PUSH_ACTION_RATE_PER_MINUTE: int(1, 10_000, 20),
  PUSH_ACTION_INVALID_PER_10_MIN: int(1, 10_000, 10),
});

export function loadPushConfig(env: Record<string, string | undefined>): PushConfig {
  const blank = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value === '' ? undefined : value]));
  const parsed = schema.safeParse(blank);
  if (!parsed.success) {
    throw new PushConfigError(`Invalid push settings: ${parsed.error.issues.map(i => String(i.path[0])).join(', ')}`);
  }
  const value = parsed.data;
  const base = {
    hosts: parseHostList(value.PUSH_ENDPOINT_HOSTS), tokenMinutes: value.PUSH_ACTION_TOKEN_MINUTES, delaySeconds: value.PUSH_DELAY_SECONDS,
    ratePerMinute: value.PUSH_ACTION_RATE_PER_MINUTE, invalidPer10Minutes: value.PUSH_ACTION_INVALID_PER_10_MIN,
  };
  if (!value.VAPID_PUBLIC_KEY && !value.VAPID_PRIVATE_KEY) return { ...base, enabled: false, vapid: null, subject: '' };
  if (!value.VAPID_PUBLIC_KEY || !value.VAPID_PRIVATE_KEY) throw new PushConfigError('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither');
  const subject = value.VAPID_SUBJECT ?? '';
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    throw new PushConfigError('VAPID_SUBJECT must be a mailto: address or an https: URL of the restaurant');
  }
  const vapid = { publicKey: value.VAPID_PUBLIC_KEY, privateKey: value.VAPID_PRIVATE_KEY };
  try {
    vapidPrivateKey(vapid);
  } catch (error) {
    throw new PushConfigError(`Invalid VAPID keys: ${error instanceof Error ? error.message : 'unreadable'}`);
  }
  return { ...base, enabled: true, vapid, subject };
}

/** Settings for tests and for a server without push. */
export const PUSH_OFF: PushConfig = {
  enabled: false, vapid: null, subject: '', hosts: parseHostList(undefined), tokenMinutes: 15, delaySeconds: 3, ratePerMinute: 20, invalidPer10Minutes: 10,
};
