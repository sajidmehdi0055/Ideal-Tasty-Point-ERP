import { isSessionNever, SESSION_NEVER } from '../domain/session-class.js';

/**
 * 'infinity' session times (pos-2-contract.md 5.2, STATION_SCREEN): the one
 * place that converts them. node-postgres parses a timestamptz 'infinity' as
 * the number Infinity, and row_to_json gives the string "infinity"; both
 * become SESSION_NEVER. Never call .getTime() on a raw session time.
 */
export function fromDbTime(value: unknown): Date {
  if (value === Infinity || value === 'infinity') return SESSION_NEVER;
  if (value instanceof Date) return value;
  return new Date(String(value));
}

/** SESSION_NEVER is written as 'infinity'; any other date as itself. */
export function toDbTime(value: Date): Date | 'infinity' {
  return isSessionNever(value) ? 'infinity' : value;
}
