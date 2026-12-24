/** PostgreSQL error helpers shared by the repositories. */

/** SQLSTATE unique_violation. */
export const UNIQUE_VIOLATION = '23505';

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION;
}

/** A field of a database error as text (code, message, constraint), null when the error has none. */
export const fieldOf = (error: unknown, field: 'code' | 'message' | 'constraint'): string | null =>
  typeof error === 'object' && error !== null && field in error ? String((error as Record<string, unknown>)[field]) : null;

/**
 * A guard's RAISE EXCEPTION ('PREFIX: text', SQLSTATE P0001) as the API error that `errors` names for the prefix; any
 * other error is returned unchanged, so the raw database text is never sent.
 */
export function mapRaisedPrefix<E>(error: unknown, errors: Readonly<Record<string, (message: string) => E>>): unknown {
  if (fieldOf(error, 'code') !== 'P0001') return error;
  const message = fieldOf(error, 'message') ?? '';
  const prefix = /^([A-Z_]+):/.exec(message)?.[1];
  return prefix !== undefined && Object.hasOwn(errors, prefix) ? errors[prefix]!(message) : error;
}
