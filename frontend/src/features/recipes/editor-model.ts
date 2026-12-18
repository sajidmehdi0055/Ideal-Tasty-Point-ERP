import type { PickedItem } from './RecipeItemPicker';
import { baseOf, checkLineQuantity, CHANGE_NOTE_MAX, CHANGE_NOTE_MIN, multiplyText } from './lines';
import { parseQuantity } from '../stock/quantity';
import { cleanFreeText, freeTextError } from './text';
import type { Money, RecipeLine, RecipeSaveBody } from './types';
import type { OrderType } from '../pos/order-types';
import { normaliseOrderTypes } from './line-order-types';

/** One editable line of the recipe editor (contract 12.2). */
export interface EditorLine {
  key: string;
  item: PickedItem | null;
  /** null = the item's base unit. */
  packId: string | null;
  quantity: string;
  /** Mahir 5.1: the order types the line is deducted for; null = all. */
  orderTypes: OrderType[] | null;
  /**
   * QA M1: a pack line of the version being edited, as stored (its pack,
   * factor and base quantity). Cleared as soon as the user edits the line.
   */
  stored?: { packId: string; factor: string; quantityBase: string } | undefined;
}

/** A unit choice of an item: its base unit (factor 1) or an active pack. */
export interface PackOption {
  id: string;
  label: string;
  factor: string;
}

export interface LineErrors {
  item?: string;
  quantity?: string;
  unit?: string;
  orderTypes?: string;
}

/** A rate per base unit of an item (5.5): from the detail's saved lines or `GET /recipe-rates`. */
export interface Rate {
  rate_per_base: Money | null;
  rate_date: string | null;
}

let counter = 0;
export function newLine(partial: Partial<EditorLine> = {}): EditorLine {
  counter += 1;
  return { key: `recipe-line-${counter}`, item: null, packId: null, quantity: '', orderTypes: null, ...partial };
}

export function pickedOf(line: Pick<RecipeLine, 'item_id' | 'item_code' | 'item_name' | 'item_type' | 'base_uom'>): PickedItem {
  return { id: line.item_id, code: line.item_code, name: line.item_name, type: line.item_type, base_uom: line.base_uom };
}

/**
 * Lines of a saved version, optionally × a multiplier (5.4 "Copy from…").
 * `keepStored`: the version being edited — its pack lines remember their
 * stored factor and base quantity (QA M1, packChangeOf).
 */
export function linesFromVersion(lines: RecipeLine[], multiplier: bigint | null = null, keepStored = false): EditorLine[] {
  return lines.map(line =>
    newLine({
      item: pickedOf(line),
      packId: line.pack_variant_id,
      orderTypes: normaliseOrderTypes(line.order_types),
      quantity: multiplier === null ? trimQuantity(line.quantity) : multiplyText(line.quantity, multiplier),
      ...(keepStored && line.pack_variant_id
        ? { stored: { packId: line.pack_variant_id, factor: line.conversion_factor, quantityBase: line.quantity_base } }
        : {}),
    }),
  );
}

/**
 * QA M1: an untouched pack line of the version being edited whose pack has
 * another factor now. The editor shows its stored base quantity and saves it
 * in the item's base unit with that quantity, so nothing changes unless the
 * user edits the line. Null while the pack's current factor is unknown or
 * equal.
 */
export function packChangeOf(line: EditorLine, packs: PackOption[] | undefined): { was: string; now: string; quantityBase: string } | null {
  const stored = line.stored;
  if (!stored || line.packId !== stored.packId) return null;
  const now = packs?.find(pack => pack.id === stored.packId)?.factor;
  if (now === undefined) return null;
  const current = parseQuantity(now);
  const saved = parseQuantity(stored.factor);
  if (current === null || saved === null || current === saved) return null;
  return { was: stored.factor, now, quantityBase: stored.quantityBase };
}

/** "0.180000" → "0.18" for the input. */
export function trimQuantity(quantity: string): string {
  return quantity.includes('.') ? quantity.replace(/0+$/, '').replace(/\.$/, '') : quantity;
}

export const isBlank = (line: EditorLine) => line.item === null && line.quantity.trim() === '';

/** The factor of the line's unit: 1 for the base unit, the pack's (from the options or the saved line). */
export function factorOf(line: EditorLine, packs: PackOption[] | undefined, saved: Map<string, string>): string | null {
  if (!line.packId) return '1';
  return packs?.find(pack => pack.id === line.packId)?.factor ?? saved.get(line.packId) ?? null;
}

export function previewBase(line: EditorLine, packs: PackOption[] | undefined, saved: Map<string, string>): bigint | null {
  const factor = factorOf(line, packs, saved);
  return factor === null ? null : baseOf(line.quantity, factor);
}

/** Line errors before saving: an item, a quantity, each item once (12.2 "Duplicate items are flagged at once"). */
export function lineErrors(lines: EditorLine[], { includeEmpty }: { includeEmpty: boolean }): Record<string, LineErrors> {
  const errors: Record<string, LineErrors> = {};
  const seen = new Map<string, number>();
  lines.forEach((line, index) => {
    if (isBlank(line)) return;
    const errs: LineErrors = {};
    if (!line.item) {
      if (includeEmpty) errs.item = 'Choose a stock item.';
    } else if (seen.has(line.item.id)) {
      errs.item = `${line.item.name} is already on line ${(seen.get(line.item.id) ?? 0) + 1} — one line per item.`;
    } else seen.set(line.item.id, index);
    if (line.quantity.trim() !== '' || includeEmpty) {
      const quantity = checkLineQuantity(line.quantity);
      if ('error' in quantity) errs.quantity = quantity.error;
    }
    if (line.orderTypes !== null && line.orderTypes.length === 0) errs.orderTypes = 'Choose at least one order type, or "Sab order types".';
    if (Object.keys(errs).length > 0) errors[line.key] = errs;
  });
  return errors;
}

export interface FormState {
  lines: EditorLine[];
  usesNoStock: boolean;
  note: string;
}

export interface FormErrors {
  lines?: Record<string, LineErrors>;
  form?: string;
  note?: string;
}

/**
 * The PUT body (8.2 `RecipeSaveBody`), or the errors to show. `keptBase`:
 * line key -> stored base quantity of an untouched line whose pack changed
 * (packChangeOf), sent in the item's base unit.
 */
export function buildBody(
  state: FormState, baseVersionId: string | null, keptBase: ReadonlyMap<string, string> = new Map(),
): { body: RecipeSaveBody } | { errors: FormErrors } {
  const filled = state.lines.filter(line => !isBlank(line));
  const errors: FormErrors = {};
  const perLine = lineErrors(state.lines, { includeEmpty: true });
  if (Object.keys(perLine).length > 0) errors.lines = perLine;
  if (filled.length === 0 && !state.usesNoStock) errors.form = 'Add at least one line, or tick "This item uses no stock".';
  if (filled.length > 40) errors.form = 'A recipe has at most 40 lines.';
  if (baseVersionId !== null) {
    const noteError = freeTextError(state.note, 'Reason for the change', CHANGE_NOTE_MIN, CHANGE_NOTE_MAX, true);
    if (noteError) errors.note = noteError;
  } else {
    const noteError = freeTextError(state.note, 'Note', CHANGE_NOTE_MIN, CHANGE_NOTE_MAX);
    if (noteError) errors.note = noteError;
  }
  if (Object.keys(errors).length > 0) return { errors };
  const note = cleanFreeText(state.note);
  return {
    body: {
      base_version_id: baseVersionId,
      lines: filled.map(line => {
        const kept = keptBase.get(line.key);
        const orderTypes = normaliseOrderTypes(line.orderTypes);
        return kept === undefined
          ? { item_id: line.item?.id ?? '', pack_variant_id: line.packId, quantity: line.quantity.trim(), order_types: orderTypes }
          : { item_id: line.item?.id ?? '', pack_variant_id: null, quantity: trimQuantity(kept), order_types: orderTypes };
      }),
      ...(filled.length === 0 ? { uses_no_stock: true } : {}),
      ...(note ? { change_note: note } : {}),
    },
  };
}
