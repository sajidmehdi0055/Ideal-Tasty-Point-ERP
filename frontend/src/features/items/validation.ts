import { z } from 'zod';
import { parseQuantity } from '../stock/quantity';
import { PRIMARY_ITEM_TYPES } from './types';

/** Mirrors backend/src/inventory/domain/item.ts's itemInputSchema exactly. */
const requiredText = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine(value => !value.includes(String.fromCharCode(0)), 'NUL characters are invalid');

export const itemInputSchema = z.object({
  item_name: requiredText,
  primary_item_type: z.enum(PRIMARY_ITEM_TYPES),
  base_uom: requiredText,
  brand: requiredText,
});

export type ItemFormValues = z.infer<typeof itemInputSchema>;

/** Field errors of the whole item form (Details and, Mahir 4.1, Qeemat aur levels). */
export type ItemFieldErrors = Partial<Record<keyof ItemFormValues | PricesLevelsField, string>> & {
  /** Mahir 6.9: errors of a kitchen's levels, by location id. */
  kitchens?: Record<string, LevelErrors | undefined>;
};

export interface RawItemFormValues {
  item_name: string;
  primary_item_type: string;
  base_uom: string;
  brand: string;
}

export function validateItemForm(values: RawItemFormValues): { data?: ItemFormValues; errors: ItemFieldErrors } {
  const result = itemInputSchema.safeParse(values);
  if (result.success) return { data: result.data, errors: {} };

  const errors: ItemFieldErrors = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if (typeof field !== 'string') continue;
    if (field === 'primary_item_type') {
      errors[field] = 'Select a primary item type';
      continue;
    }
    if (field in itemInputSchema.shape) errors[field as keyof ItemFormValues] = issue.message;
  }
  return { errors };
}

// --- Mahir 4.1 "Qeemat aur levels" (contract 5.2, D-6) ---

/** What the Prices & levels tab holds; empty text = not set. */
export interface PricesLevelsValues {
  category_id: string;
  default_price: string;
  alert_qty: string;
  reorder_qty: string;
  max_qty: string;
}

export type PricesLevelsField = keyof PricesLevelsValues;
export type PricesLevelsErrors = Partial<Record<PricesLevelsField, string>>;

export const PRICES_LEVELS_FIELDS: readonly PricesLevelsField[] = ['category_id', 'default_price', 'alert_qty', 'reorder_qty', 'max_qty'];

/** Same number shape the server accepts (up to 12 digits and 6 decimals). */
const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;

/** Exact (millionths), so 12-digit values compare without float drift. */
function decimalValue(text: string): bigint {
  return parseQuantity(text) ?? 0n;
}

/**
 * Client copy of the server's rules: levels are zero or more, the default
 * price above zero; when max is set it is not below reorder or alert (D-6).
 * The server stays the final guard (400 INVALID_ITEM_LEVELS).
 */
export function validatePricesLevels(values: PricesLevelsValues): PricesLevelsErrors {
  const errors: PricesLevelsErrors = {};
  const check = (field: PricesLevelsField, positive: boolean) => {
    const text = values[field].trim();
    if (!text) return;
    if (!DECIMAL.test(text)) errors[field] = 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 2.5.';
    else if (positive && decimalValue(text) <= 0n) errors[field] = 'The default price must be above zero.';
  };
  check('default_price', true);
  check('alert_qty', false);
  check('reorder_qty', false);
  check('max_qty', false);
  const max = values.max_qty.trim();
  if (max && !errors.max_qty) {
    const maxValue = decimalValue(max);
    const below = (field: 'alert_qty' | 'reorder_qty') => {
      const text = values[field].trim();
      return text && !errors[field] && maxValue < decimalValue(text);
    };
    if (below('reorder_qty') || below('alert_qty')) errors.max_qty = 'Max quantity cannot be below the reorder or alert quantity.';
  }
  return errors;
}

// --- Mahir 6.9 levels per kitchen ---

export type LevelField = 'alert_qty' | 'reorder_qty' | 'max_qty';
export type LevelValues = Record<LevelField, string>;
export type LevelErrors = Partial<Record<LevelField, string>>;

/** The same rules as the store levels, for one kitchen. */
export function validateLevels(values: LevelValues): LevelErrors {
  return validatePricesLevels({ ...values, category_id: '', default_price: '' });
}
