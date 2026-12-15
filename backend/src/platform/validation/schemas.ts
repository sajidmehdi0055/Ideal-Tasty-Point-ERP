import { z } from 'zod';

/**
 * Small Zod building blocks shared by the modules (moved unchanged from the
 * Inventory and POS domain files; one definition each).
 */

/** A uuid, lower-cased (ids are compared as text in the services). */
export const idSchema = z.uuid().transform(value => value.toLowerCase());

/** A query parameter "true" / "false" -> boolean. */
export const boolParam = z.enum(['true', 'false']).transform(value => value === 'true');

const hasNoNul = (value: string) => !value.includes('\u0000');
const NUL_MESSAGE = 'NUL characters are invalid';
/** Required text: trimmed, at least one character, no NUL. */
export const requiredText = z.string().trim().min(1).refine(hasNoNul, NUL_MESSAGE);
/** requiredText with a maximum length (the checks run in the same order as before: min, max, NUL). */
export const requiredTextMax = (max: number) => z.string().trim().min(1).max(max).refine(hasNoNul, NUL_MESSAGE);

/**
 * A positive quantity or rate as a decimal string (never a JSON number), so
 * the NUMERIC(18,6) "never float" guarantee holds at the API boundary too
 * (ADR-0009, ADR-0010): up to 12 digits and 6 decimals, more than 0.
 */
export function positiveDecimalSchema(label: string) {
  return z.string()
    .regex(/^\d{1,12}(\.\d{1,6})?$/, `${label} must be a plain decimal string, e.g. "10" or "10.5"`)
    .refine(value => Number(value) > 0, `${label} must be greater than 0`);
}
