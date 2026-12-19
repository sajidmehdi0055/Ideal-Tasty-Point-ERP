import { z } from 'zod';

/**
 * Mahir parity slice 5.6, expiry labels (docs/engineering/mahir-5.6-expiry-label-contract.md 1.2, 4; DEFAULT D-2):
 * the shelf life of an item, a whole number of hours (1 … 720) or days (1 … 365); value and unit set together or
 * both empty. The same ranges as the CHECK item_master_shelf_life (migration 202612310200).
 */
export const SHELF_LIFE_UNITS = ['HOURS', 'DAYS'] as const;
export type ShelfLifeUnit = typeof SHELF_LIFE_UNITS[number];
export const SHELF_LIFE_MAX: Readonly<Record<ShelfLifeUnit, number>> = { HOURS: 720, DAYS: 365 };

/** The two item keys (spread into the item schema); null + null removes the shelf life. */
export const shelfLifeFields = {
  shelf_life_value: z.number().int('shelf_life_value must be a whole number').min(1).max(SHELF_LIFE_MAX.HOURS).nullable().optional(),
  shelf_life_unit: z.enum(SHELF_LIFE_UNITS).nullable().optional(),
};

interface ShelfLifeKeys { shelf_life_value?: number | null | undefined; shelf_life_unit?: ShelfLifeUnit | null | undefined }

/** Refinement of a body carrying shelfLifeFields: both keys or neither, both null or both set, the range by unit. */
export function checkShelfLife(value: ShelfLifeKeys, context: z.RefinementCtx): void {
  const { shelf_life_value: amount, shelf_life_unit: unit } = value;
  if ((amount === undefined) !== (unit === undefined)) {
    context.addIssue({ code: 'custom', path: [amount === undefined ? 'shelf_life_value' : 'shelf_life_unit'],
      message: 'Send shelf_life_value and shelf_life_unit together' });
    return;
  }
  if ((amount === null) !== (unit === null)) {
    context.addIssue({ code: 'custom', path: [amount === null ? 'shelf_life_value' : 'shelf_life_unit'],
      message: 'shelf_life_value and shelf_life_unit are both set or both null' });
    return;
  }
  if (typeof amount === 'number' && unit && amount > SHELF_LIFE_MAX[unit]) {
    context.addIssue({ code: 'custom', path: ['shelf_life_value'], message: `A shelf life in ${unit.toLowerCase()} is 1 to ${SHELF_LIFE_MAX[unit]}` });
  }
}

/**
 * "Use before" as one SQL expression (the single definition, contract 1.5 / D-4): made at + the item's shelf life
 * now; NULL when the item has none. Asia/Karachi has no daylight saving, so a day is 24 hours either way.
 */
export function useBeforeSql(madeAt: string, value: string, unit: string): string {
  return `(${madeAt} + CASE ${unit} WHEN 'HOURS' THEN make_interval(hours => ${value}) WHEN 'DAYS' THEN make_interval(days => ${value}) END)`;
}
