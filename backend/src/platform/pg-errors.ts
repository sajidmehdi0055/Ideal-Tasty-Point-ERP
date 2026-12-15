/** PostgreSQL error helpers shared by the repositories. */

/** SQLSTATE unique_violation. */
export const UNIQUE_VIOLATION = '23505';

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION;
}

/** A field of a database error as text (code, message, constraint), null when the error has none. */
export const fieldOf = (error: unknown, field: 'code' | 'message' | 'constraint'): string | null =>
  typeof error === 'object' && error !== null && field in error ? String((error as Record<string, unknown>)[field]) : null;
