import type { PickedItem } from './RecipeItemPicker';
import { baseOf, checkExtraCost, checkLineQuantity, checkWaste, CHANGE_NOTE_MAX, CHANGE_NOTE_MIN, INSTRUCTIONS_MAX, multiplyText } from './lines';
import { parseQuantity } from '../stock/quantity';
import { cleanFreeText, cleanInstructions, freeTextError, instructionsError } from './text';
import type { BatchHeader, BatchRecipeSaveBody, Money, RecipeLine, RecipeSaveBody } from './types';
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
  /** Mahir 5.3: waste % of a batch recipe line ("0" by default; unused on menu lines). */
  waste: string;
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
  waste?: string;
}

/** A rate per base unit of an item (5.5): from the detail's saved lines or `GET /recipe-rates`. */
export interface Rate {
  rate_per_base: Money | null;
  rate_date: string | null;
  /** Mahir 5.3: where a saved line's rate came from (a nested WIP line: its batch recipe). */
  source?: 'PURCHASE' | 'BATCH_RECIPE' | null | undefined;
}

let counter = 0;
export function newLine(partial: Partial<EditorLine> = {}): EditorLine {
  counter += 1;
  return { key: `recipe-line-${counter}`, item: null, packId: null, quantity: '', orderTypes: null, waste: '0', ...partial };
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
      waste: line.waste_pct ? trimQuantity(line.waste_pct) : '0',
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

/** Mahir 5.2: a line of a batch recipe naming the item the batch makes (e.g. after "Copy from…"). */
export const SELF_ITEM_ERROR = 'This is the item being made — a batch recipe cannot use its own item.';

/**
 * Line errors before saving: an item, a quantity, each item once (12.2
 * "Duplicate items are flagged at once"); on a batch recipe (`outputItemId`)
 * not the item being made.
 */
export function lineErrors(
  lines: EditorLine[],
  { includeEmpty, batch = false, outputItemId }: { includeEmpty: boolean; batch?: boolean; outputItemId?: string | undefined },
): Record<string, LineErrors> {
  const errors: Record<string, LineErrors> = {};
  const seen = new Map<string, number>();
  lines.forEach((line, index) => {
    if (isBlank(line)) return;
    const errs: LineErrors = {};
    if (!line.item) {
      if (includeEmpty) errs.item = 'Choose a stock item.';
    } else if (outputItemId !== undefined && line.item.id === outputItemId) {
      errs.item = SELF_ITEM_ERROR;
    } else if (seen.has(line.item.id)) {
      errs.item = `${line.item.name} is already on line ${(seen.get(line.item.id) ?? 0) + 1} — one line per item.`;
    } else seen.set(line.item.id, index);
    if (line.quantity.trim() !== '' || includeEmpty) {
      const quantity = checkLineQuantity(line.quantity);
      if ('error' in quantity) errs.quantity = quantity.error;
    }
    if (batch) {
      const waste = checkWaste(line.waste);
      if ('error' in waste) errs.waste = waste.error;
    }
    if (line.orderTypes !== null && line.orderTypes.length === 0) errs.orderTypes = 'Choose at least one order type, or "Sab order types".';
    if (Object.keys(errs).length > 0) errors[line.key] = errs;
  });
  return errors;
}

/** Mahir 5.3: the batch header as typed (output in the item's base unit, extra cost in Rs). */
export interface BatchForm {
  output: string;
  extraCost: string;
  instructions: string;
}

export function batchFormOf(header: BatchHeader | null | undefined): BatchForm {
  return header
    ? { output: trimQuantity(header.output_quantity), extraCost: trimQuantity(header.extra_cost), instructions: header.instructions ?? '' }
    : { output: '', extraCost: '0', instructions: '' };
}

export interface FormState {
  lines: EditorLine[];
  usesNoStock: boolean;
  note: string;
  /** Present on a batch recipe (the body becomes `BatchRecipeSaveBody`). */
  batch?: BatchForm | undefined;
  /** Mahir 5.2: the WIP item a batch recipe makes (a line naming it is refused). */
  outputItemId?: string | undefined;
}

export interface FormErrors {
  lines?: Record<string, LineErrors>;
  form?: string;
  note?: string;
  output?: string;
  extraCost?: string;
  instructions?: string;
}

/** Errors of the batch header fields (empty when fine). */
export function batchErrors(batch: BatchForm): Pick<FormErrors, 'output' | 'extraCost' | 'instructions'> {
  const errors: Pick<FormErrors, 'output' | 'extraCost' | 'instructions'> = {};
  const output = checkLineQuantity(batch.output);
  if ('error' in output) errors.output = output.error === 'Enter the quantity.' ? 'Enter how much one batch makes.' : output.error;
  const extra = checkExtraCost(batch.extraCost);
  if ('error' in extra) errors.extraCost = extra.error;
  const instructions = instructionsError(batch.instructions, INSTRUCTIONS_MAX);
  if (instructions) errors.instructions = instructions;
  return errors;
}

/**
 * The PUT body (8.2 `RecipeSaveBody`), or the errors to show. `keptBase`:
 * line key -> stored base quantity of an untouched line whose pack changed
 * (packChangeOf), sent in the item's base unit.
 */
export function buildBody(
  state: FormState, baseVersionId: string | null, keptBase: ReadonlyMap<string, string> = new Map(),
): { body: RecipeSaveBody | BatchRecipeSaveBody } | { errors: FormErrors } {
  const filled = state.lines.filter(line => !isBlank(line));
  const batch = state.batch;
  const errors: FormErrors = batch ? batchErrors(batch) : {};
  const perLine = lineErrors(state.lines, { includeEmpty: true, batch: Boolean(batch), outputItemId: state.outputItemId });
  if (Object.keys(perLine).length > 0) errors.lines = perLine;
  if (filled.length === 0 && batch) errors.form = 'Add at least one line — a batch recipe uses stock.';
  else if (filled.length === 0 && !state.usesNoStock) errors.form = 'Add at least one line, or tick "This item uses no stock".';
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
  if (batch) {
    const instructions = cleanInstructions(batch.instructions);
    return {
      body: {
        base_version_id: baseVersionId,
        lines: filled.map(line => {
          const kept = keptBase.get(line.key);
          const waste = line.waste.trim() === '' ? '0' : line.waste.trim();
          return kept === undefined
            ? { item_id: line.item?.id ?? '', pack_variant_id: line.packId, quantity: line.quantity.trim(), waste_pct: waste }
            : { item_id: line.item?.id ?? '', pack_variant_id: null, quantity: trimQuantity(kept), waste_pct: waste };
        }),
        output_quantity: batch.output.trim(),
        extra_cost: batch.extraCost.trim() === '' ? '0' : batch.extraCost.trim(),
        instructions: instructions === '' ? null : instructions,
        ...(note ? { change_note: note } : {}),
      },
    };
  }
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

/**
 * Mahir 5.2 "Scale %": every filled quantity × the multiplier (half up to 6
 * decimals, as "Copy from…"); pack lines keep their pack. A scaled line is
 * the user's own (no stored base, QA M1). A result of 0 or above 100 000
 * shows as that line's usual error.
 */
export function scaleLines(lines: EditorLine[], multiplier: bigint): EditorLine[] {
  return lines.map(line =>
    line.quantity.trim() === '' ? line : { ...line, quantity: multiplyText(line.quantity.trim(), multiplier), stored: undefined },
  );
}

/** Mahir 5.2 "Scale %" on a batch recipe: output per batch scales too; extra cost and waste % stay. */
export function scaleBatchForm(form: BatchForm, multiplier: bigint): BatchForm {
  return form.output.trim() === '' ? form : { ...form, output: multiplyText(form.output.trim(), multiplier) };
}

/**
 * Mahir 5.2 "Copy from…" any recipe into the editor: item, pack, quantity ×
 * multiplier; waste % only batch → batch (else 0); order types only menu →
 * menu (else all).
 */
export function copiedLines(source: RecipeLine[], sourceBatch: boolean, editorBatch: boolean, multiplier: bigint): EditorLine[] {
  return linesFromVersion(source, multiplier).map(line => ({
    ...line,
    waste: sourceBatch && editorBatch ? line.waste : '0',
    orderTypes: !sourceBatch && !editorBatch ? line.orderTypes : null,
  }));
}

/** Batch → batch: the header is copied, output × multiplier. */
export function copiedBatchForm(header: BatchHeader, multiplier: bigint): BatchForm {
  const form = batchFormOf(header);
  return { ...form, output: multiplyText(header.output_quantity, multiplier) };
}
