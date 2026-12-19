/**
 * Shelf life of an item (Mahir 5.6, docs/engineering/mahir-5.6-expiry-label-contract.md 1.2, 3.1, 8 D-2):
 * a whole number with a unit, Ghante (HOURS) 1 … 720 or Din (DAYS) 1 … 365; both set or both empty.
 * Client copy of the server's check; the server stays the final guard (400 VALIDATION_ERROR).
 */
export const SHELF_LIFE_UNITS = ['HOURS', 'DAYS'] as const;
export type ShelfLifeUnit = (typeof SHELF_LIFE_UNITS)[number];

export const SHELF_LIFE_MAX: Record<ShelfLifeUnit, number> = { HOURS: 720, DAYS: 365 };
export const SHELF_LIFE_UNIT_LABELS: Record<ShelfLifeUnit, string> = { HOURS: 'Ghante', DAYS: 'Din' };

/** What the form holds: empty text / '' unit = no shelf life. */
export interface ShelfLifeValues {
  value: string;
  unit: ShelfLifeUnit | '';
}

export type ShelfLifeBody = { shelf_life_value: number | null; shelf_life_unit: ShelfLifeUnit | null };

export function shelfLifeValues(value: number | null | undefined, unit: ShelfLifeUnit | null | undefined): ShelfLifeValues {
  return value && unit ? { value: String(value), unit } : { value: '', unit: '' };
}

/** The two body keys, or an error text for the form. */
export function checkShelfLife(values: ShelfLifeValues): { body: ShelfLifeBody } | { error: string } {
  const text = values.value.trim();
  if (text === '' && values.unit === '') return { body: { shelf_life_value: null, shelf_life_unit: null } };
  if (text === '') return { error: 'Enter the shelf life, or choose no unit.' };
  if (values.unit === '') return { error: 'Choose Ghante or Din.' };
  const max = SHELF_LIFE_MAX[values.unit];
  if (!/^\d{1,3}$/.test(text) || Number(text) < 1 || Number(text) > max) return { error: `A whole number from 1 to ${max} ${SHELF_LIFE_UNIT_LABELS[values.unit].toLowerCase()}.` };
  return { body: { shelf_life_value: Number(text), shelf_life_unit: values.unit } };
}

/** "8 ghante", "2 din"; "—" without a shelf life. */
export function shelfLifeText(value: number | null | undefined, unit: ShelfLifeUnit | null | undefined): string {
  if (!value || !unit) return '—';
  return `${value} ${SHELF_LIFE_UNIT_LABELS[unit].toLowerCase()}`;
}
