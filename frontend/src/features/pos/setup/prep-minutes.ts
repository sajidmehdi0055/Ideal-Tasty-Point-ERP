import { useCan } from '../../../lib/auth';
import { getPosSettings } from '../api';
import { useReference } from './item-form-shared';

/**
 * Minutes typed on the setup pages: the kitchen and delivery limits ("Waqt ki hadein") and the preparation time of an
 * item (docs/engineering/item-preparation-time-contract.md), which has the range of the general kitchen limit.
 */
export const KITCHEN_RANGE = { min: 1, max: 240 } as const;

/** A whole number inside the range, or what is wrong with the text. */
export function parseMinutes(text: string, { min, max }: { min: number; max: number }): { value: number } | { error: string } {
  const trimmed = text.trim();
  if (!/^[0-9]{1,4}$/.test(trimmed) || Number(trimmed) < min || Number(trimmed) > max) return { error: `${min} se ${max} tak poora number likhein.` };
  return { value: Number(trimmed) };
}

/** An item's preparation time: empty = none of its own (null). */
export const parsePrepMinutes = (text: string): { value: number | null } | { error: string } => (text.trim() === '' ? { value: null } : parseMinutes(text, KITCHEN_RANGE));
export const prepText = (minutes: number | null): string => (minutes === null ? '' : String(minutes));

export const GENERAL_LIMIT_TEXT = 'Khali chhorein to aam had lagti hai';

/** The general kitchen limit for the texts and placeholders: read with `pos.setup` only; null = not known, and the texts name no number. */
export function useGeneralKitchenLimit(): number | null {
  const can = useCan();
  const [limit] = useReference(() => getPosSettings().then(settings => ({ rows: [settings.late_after_minutes] })), can('pos.setup'));
  return limit ?? null;
}
