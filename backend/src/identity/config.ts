import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from './domain/user.js';

/** The placeholder shipped in .env.example; never accepted as a real secret. */
export const JWT_SECRET_PLACEHOLDER = 'replace-with-at-least-32-random-characters';

export interface IdentityConfig {
  jwtSecret: string;
  passwordMinLength: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  accessTokenMinutes: number;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  /** A just-rotated refresh token is still accepted this long (parallel tabs); older ones count as theft. */
  refreshGraceSeconds: number;
  cookieSecure: boolean;
  /** Approval-phone idle life in hours (ADR-0014 update; at most 12, the database refuses more). Default 12. */
  approvalPhoneIdleHours?: number;
  /** Approval-phone absolute life in days (at most 7). Default 7. */
  approvalPhoneMaxDays?: number;
}

const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

export const passwordMinLengthSchema = int(1, PASSWORD_MAX_LENGTH, 8);

const envSchema = z.object({
  AUTH_JWT_SECRET: z.string({ error: 'AUTH_JWT_SECRET is required' })
    .refine(value => Buffer.byteLength(value, 'utf8') >= 32, 'AUTH_JWT_SECRET must be at least 32 bytes long (e.g. openssl rand -base64 48)')
    .refine(value => new Set(value).size >= 10, 'AUTH_JWT_SECRET is too simple: use at least 10 different characters (e.g. openssl rand -base64 48)')
    .refine(value => value !== JWT_SECRET_PLACEHOLDER, 'AUTH_JWT_SECRET still holds the .env.example placeholder; set a random secret'),
  AUTH_PASSWORD_MIN_LENGTH: passwordMinLengthSchema,
  AUTH_LOCKOUT_THRESHOLD: int(1, 1000, 5),
  AUTH_LOCKOUT_MINUTES: int(1, 525600, 15),
  AUTH_ACCESS_TOKEN_MINUTES: int(1, 1440, 15),
  AUTH_SESSION_IDLE_MINUTES: int(1, 525600, 30),
  AUTH_SESSION_MAX_HOURS: int(1, 8760, 12),
  AUTH_REFRESH_GRACE_SECONDS: int(0, 120, 30),
  AUTH_COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  AUTH_APPROVAL_PHONE_IDLE_HOURS: int(1, 12, 12),
  AUTH_APPROVAL_PHONE_MAX_DAYS: int(1, 7, 7),
});

export class IdentityConfigError extends Error {}

/**
 * Validates the AUTH_* settings. Throws IdentityConfigError listing every
 * problem by setting name; the error never echoes a setting's value.
 */
export function loadIdentityConfig(env: Record<string, string | undefined>): IdentityConfig {
  const blankToUndefined = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value === '' ? undefined : value]));
  const result = envSchema.safeParse(blankToUndefined);
  if (!result.success) {
    const problems = result.error.issues.map(issue => {
      const name = String(issue.path[0] ?? 'configuration');
      return issue.message.startsWith(name) ? issue.message : `${name}: ${issue.message}`;
    });
    throw new IdentityConfigError(`Invalid login settings in the environment:\n- ${problems.join('\n- ')}`);
  }
  const value = result.data;
  return {
    jwtSecret: value.AUTH_JWT_SECRET,
    passwordMinLength: value.AUTH_PASSWORD_MIN_LENGTH,
    lockoutThreshold: value.AUTH_LOCKOUT_THRESHOLD,
    lockoutMinutes: value.AUTH_LOCKOUT_MINUTES,
    accessTokenMinutes: value.AUTH_ACCESS_TOKEN_MINUTES,
    sessionIdleMinutes: value.AUTH_SESSION_IDLE_MINUTES,
    sessionMaxHours: value.AUTH_SESSION_MAX_HOURS,
    refreshGraceSeconds: value.AUTH_REFRESH_GRACE_SECONDS,
    cookieSecure: value.AUTH_COOKIE_SECURE === 'true',
    approvalPhoneIdleHours: value.AUTH_APPROVAL_PHONE_IDLE_HOURS,
    approvalPhoneMaxDays: value.AUTH_APPROVAL_PHONE_MAX_DAYS,
  };
}
