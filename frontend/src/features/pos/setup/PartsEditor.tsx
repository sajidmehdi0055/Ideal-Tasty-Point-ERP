import { useEffect, useState } from 'react';
import { Badge, Button, Input, SearchField, Select } from '../../../design-system/components';
import { XIcon } from '../../../design-system/icons';
import { useDebouncedValue } from '../../../lib/paging';
import { listPrices } from '../api';
import { describePosError } from '../messages';
import { extraInputError, formatMoney, formatRs, normalizeExtra, paisaOf, toPaisa } from '../money';
import type { DealPart, DealPartInput, Money, PriceRow } from '../types';
import { UrduInput, urduValue } from './shared';

/**
 * Deal parts editor (docs/engineering/pos-1-contract.md 8.2): label, Urdu
 * label, quantity, FIXED / CHOICE, options chosen with the option picker
 * (`GET /prices?target=SIZE&item_kind=ITEM&active=true&search=`). FIXED takes
 * exactly one option, CHOICE two or more — checked before sending.
 * Mahir 3.2 (D-3): an option of a CHOICE part may carry an extra amount
 * ("Extra Rs", per unit, default 0), typed only by `menu.price` holders.
 */
export interface OptionDraft {
  size_id: string;
  item_name: string;
  size_name: string;
  price: Money;
  /** From the saved deal; null for an option picked here (the picker offers active sizes only). */
  offered: boolean | null;
  /** Mahir 3.2 (D-3): the extra amount as typed ("" = 0); sent for a CHOICE part only. */
  extra: string;
}

export interface PartDraft {
  key: string;
  /** Saved part (its kind cannot change, contract 5.5). */
  id?: string;
  label: string;
  labelUr: string;
  quantity: string;
  kind: 'FIXED' | 'CHOICE';
  options: OptionDraft[];
}

export const MAX_PARTS = 20;
export const MAX_CHOICE_OPTIONS = 30;
export const PICKER_LIMIT = 20;
const PICKER_DEBOUNCE_MS = 300;

let nextKey = 0;
export function newPartKey(): string {
  nextKey += 1;
  return `part-${nextKey}`;
}

export function emptyPart(kind: 'FIXED' | 'CHOICE' = 'FIXED'): PartDraft {
  return { key: newPartKey(), label: '', labelUr: '', quantity: '1', kind, options: [] };
}

export function partsFromDeal(parts: DealPart[] | null): PartDraft[] {
  return (parts ?? []).map(part => ({
    key: part.id,
    id: part.id,
    label: part.label,
    labelUr: part.label_ur ?? '',
    quantity: String(part.quantity),
    kind: part.kind,
    options: part.options.map(option => ({
      size_id: option.size_id,
      item_name: option.item_name,
      size_name: option.size_name,
      price: option.price,
      offered: option.offered,
      extra: extraText(option.extra_price),
    })),
  }));
}

/** A saved extra as an input text ("50.00" → "50", "49.50" stays, "0.00" → "0"). */
function extraText(value: Money): string {
  return value.endsWith('.00') ? value.slice(0, -3) : value;
}

/** The extra amount a part's option is sent with: a FIXED part has none (D-3). */
function optionExtra(part: PartDraft, option: OptionDraft): Money | null {
  return part.kind === 'CHOICE' ? normalizeExtra(option.extra) : '0.00';
}

/** What a save would send, as text: equal signatures = nothing to save (the "Save parts" button stays disabled). */
export function partsSignature(parts: PartDraft[]): string {
  return JSON.stringify(
    parts.map(part => [
      part.id ?? null,
      part.label.trim(),
      part.labelUr.trim(),
      part.quantity.trim(),
      part.kind,
      part.options.map(option => [option.size_id, optionExtra(part, option) ?? option.extra]),
    ]),
  );
}

/** Problems per part index (and one for the whole list), or an empty result when the parts can be sent. */
export function validateParts(parts: PartDraft[]): { list?: string; parts: Record<number, string> } {
  const result: { list?: string; parts: Record<number, string> } = { parts: {} };
  if (parts.length === 0) result.list = 'A deal needs at least one part.';
  if (parts.length > MAX_PARTS) result.list = `A deal has at most ${MAX_PARTS} parts.`;
  parts.forEach((part, index) => {
    const quantity = part.quantity.trim();
    const ids = part.options.map(option => option.size_id);
    let problem: string | undefined;
    if (part.label.trim() === '') problem = 'Enter a label (e.g. "Drink").';
    else if (part.label.trim().length > 80 || part.labelUr.trim().length > 80) problem = 'Use at most 80 characters.';
    else if (!/^\d{1,2}$/.test(quantity) || Number(quantity) < 1) problem = 'Quantity is a whole number from 1 to 99.';
    else if (new Set(ids).size !== ids.length) problem = 'An option is chosen twice.';
    else if (part.kind === 'FIXED' && ids.length !== 1) problem = 'A fixed part needs exactly one option.';
    else if (part.kind === 'CHOICE' && ids.length < 2) problem = 'A choice part needs at least two options.';
    else if (part.kind === 'CHOICE' && ids.length > MAX_CHOICE_OPTIONS) problem = `A choice part has at most ${MAX_CHOICE_OPTIONS} options.`;
    else if (part.kind === 'CHOICE') problem = part.options.map(option => extraInputError(option.extra)).find(entry => entry !== null) ?? undefined;
    if (problem) result.parts[index] = problem;
  });
  return result;
}

export function partsToInput(parts: PartDraft[]): DealPartInput[] {
  return parts.map(part => ({
    ...(part.id ? { id: part.id } : {}),
    label: part.label.trim(),
    label_ur: urduValue(part.labelUr),
    quantity: Number(part.quantity.trim()),
    kind: part.kind,
    // Mahir 3.2: always `options` (validateParts has checked every extra).
    options: part.options.map(option => ({ size_id: option.size_id, extra_price: optionExtra(part, option)! })),
  }));
}

// ---------------------------------------------------------------------------
// Mahir 3.2 (D-1, D-2): the deal's "normal price" (setup only, never on a bill)
// ---------------------------------------------------------------------------
/** The part's quantity × its cheapest option's size price (FIXED: its one option); null without a readable option. */
export function partNormalPaisa(part: PartDraft): bigint | null {
  const quantity = /^\d{1,2}$/.test(part.quantity.trim()) ? BigInt(part.quantity.trim()) : null;
  let cheapest: bigint | null = null;
  for (const option of part.options) {
    const price = toPaisa(option.price);
    if (price !== null && (cheapest === null || price < cheapest)) cheapest = price;
  }
  return quantity === null || cheapest === null ? null : cheapest * quantity;
}

/** Σ over the parts of partNormalPaisa (parts without a readable option add nothing). */
export function dealNormalPaisa(parts: PartDraft[]): bigint {
  return parts.reduce((total, part) => total + (partNormalPaisa(part) ?? 0n), 0n);
}

/** "Customer saves": normal − deal price and its whole percent of normal (half up); null when it is not above 0. */
export function dealSaving(normal: bigint, dealPrice: Money | null): { amount: bigint; percent: bigint } | null {
  if (dealPrice === null) return null;
  const amount = normal - paisaOf(dealPrice);
  if (amount <= 0n || normal <= 0n) return null;
  return { amount, percent: (amount * 200n + normal) / (normal * 2n) };
}

function OptionPicker({ onPick, label }: { onPick: (row: PriceRow) => void; label: string }) {
  const [search, setSearch] = useState('');
  const applied = useDebouncedValue(search.trim(), PICKER_DEBOUNCE_MS);
  const [answer, setAnswer] = useState<{ search: string; rows: PriceRow[] } | { search: string; error: string } | null>(null);

  useEffect(() => {
    if (applied === '') return;
    let ignore = false;
    listPrices({ target: 'SIZE', item_kind: 'ITEM', active: true, search: applied, limit: PICKER_LIMIT })
      .then(result => {
        if (!ignore) setAnswer({ search: applied, rows: result.rows });
      })
      .catch((error: unknown) => {
        if (!ignore) setAnswer({ search: applied, error: describePosError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [applied]);

  // A picked option clears the box: the results go away at once (not after the debounce).
  const typed = search.trim() !== '';
  const shown = typed && applied !== '' && answer?.search === applied ? answer : null;
  return (
    <div className="flex flex-col gap-1.5">
      <SearchField
        label={label}
        placeholder="Find an item size to add…"
        value={search}
        onChange={event => setSearch(event.target.value)}
        onClear={() => setSearch('')}
      />
      {typed && !shown ? <p className="px-1 text-[12.5px] text-ink-muted">Searching…</p> : null}
      {shown && 'error' in shown ? (
        <p role="alert" className="px-1 text-[12.5px] text-danger-700">
          {shown.error}
        </p>
      ) : null}
      {shown && 'rows' in shown ? (
        shown.rows.length === 0 ? (
          <p className="px-1 text-[12.5px] text-ink-muted">No active item size matches.</p>
        ) : (
          <ul aria-label={`${label} results`} className="flex max-h-48 flex-col overflow-y-auto rounded-control border border-line">
            {shown.rows.map(row => (
              <li key={row.id}>
                <button
                  type="button"
                  className="flex w-full justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-canvas-hover"
                  onClick={() => {
                    onPick(row);
                    setSearch('');
                  }}
                >
                  <span>
                    {row.parent_name} — {row.name}
                  </span>
                  <span className="tabular-nums text-ink-muted">({formatMoney(row.price)})</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

interface PartsEditorProps {
  parts: PartDraft[];
  onChange: (parts: PartDraft[]) => void;
  /** Problems by part index (local checks or the server's DEAL_PART_OPTIONS_INVALID). */
  errors: Record<number, string>;
  readOnly: boolean;
  /** `menu.price`: the extra amount of a choice option can be typed (else it is shown only). */
  canPrice: boolean;
}

export function PartsEditor({ parts, onChange, errors, readOnly, canPrice }: PartsEditorProps) {
  const update = (index: number, change: Partial<PartDraft>) => onChange(parts.map((part, i) => (i === index ? { ...part, ...change } : part)));
  const move = (index: number, by: -1 | 1) => {
    const target = index + by;
    if (target < 0 || target >= parts.length) return;
    const next = parts.slice();
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-3">
      {parts.map((part, index) => {
        const problem = errors[index];
        const title = `Part ${index + 1}`;
        return (
          <fieldset
            key={part.key}
            aria-label={title}
            aria-invalid={problem ? true : undefined}
            data-testid={`deal-part-${index}`}
            className={`flex flex-col gap-3 rounded-card border p-3 ${problem ? 'border-danger-600' : 'border-line'}`}
          >
            <div className="flex items-center justify-between gap-2">
              <legend className="text-[13px] font-bold text-ink">{title}</legend>
              {!readOnly ? (
                <div className="flex gap-1">
                  <Button size="xs" variant="ghost" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Move ${title} up`}>
                    ↑
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => move(index, 1)} disabled={index === parts.length - 1} aria-label={`Move ${title} down`}>
                    ↓
                  </Button>
                  <Button size="xs" variant="danger-text" onClick={() => onChange(parts.filter((_, i) => i !== index))} aria-label={`Remove ${title}`}>
                    Remove
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="grid gap-3 md:grid-cols-[1fr_1fr_90px_190px]">
              <Input label="Label" required value={part.label} disabled={readOnly} onChange={event => update(index, { label: event.target.value })} />
              <UrduInput label="Label (Urdu)" value={part.labelUr} disabled={readOnly} onChange={event => update(index, { labelUr: event.target.value })} />
              <Input
                label="Quantity"
                inputMode="numeric"
                value={part.quantity}
                disabled={readOnly}
                onChange={event => update(index, { quantity: event.target.value })}
              />
              <Select
                label="Kind"
                options={[
                  { value: 'FIXED', label: 'Fixed (one item)' },
                  { value: 'CHOICE', label: 'Choice (2 or more)' },
                ]}
                value={part.kind}
                // A saved part keeps its kind (contract 5.5): remove it and add a new part instead.
                disabled={readOnly || part.id !== undefined}
                hint={part.id !== undefined && !readOnly ? 'Fixed after saving' : undefined}
                onChange={event => update(index, { kind: event.target.value as 'FIXED' | 'CHOICE' })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-ink">{part.kind === 'FIXED' ? 'Option (exactly one)' : 'Options (at least two)'}</span>
              {part.options.length === 0 ? <p className="text-[12.5px] text-ink-muted">No option chosen yet.</p> : null}
              <ul className="flex flex-wrap gap-2">
                {part.options.map(option => (
                  <li
                    key={option.size_id}
                    className="flex items-center gap-1.5 rounded-full border border-line bg-canvas-sunken py-0.5 pl-3 pr-1 text-[12.5px]"
                  >
                    <span>
                      {option.item_name} — {option.size_name}
                    </span>
                    {option.offered === false ? <Badge tone="warning">Not on POS</Badge> : null}
                    {part.kind === 'CHOICE' && canPrice && !readOnly ? (
                      <label className="flex items-center gap-1 text-[11.5px] text-ink-muted">
                        Extra Rs
                        <input
                          aria-label={`Extra Rs for ${option.item_name} — ${option.size_name}`}
                          inputMode="decimal"
                          value={option.extra}
                          aria-invalid={extraInputError(option.extra) ? true : undefined}
                          onChange={event =>
                            update(index, {
                              options: part.options.map(entry => (entry.size_id === option.size_id ? { ...entry, extra: event.target.value } : entry)),
                            })
                          }
                          className={`h-6 w-16 rounded-control border bg-canvas px-1.5 text-right text-[12px] tabular-nums text-ink outline-none focus:border-primary-500 ${
                            extraInputError(option.extra) ? 'border-danger-600' : 'border-line-strong'
                          }`}
                        />
                      </label>
                    ) : part.kind === 'CHOICE' && (toPaisa(option.extra) ?? 0n) > 0n ? (
                      <span className="text-[11.5px] font-semibold tabular-nums text-ink-secondary">+{formatRs(normalizeExtra(option.extra) ?? '0.00')}</span>
                    ) : null}
                    {!readOnly ? (
                      <button
                        type="button"
                        aria-label={`Remove ${option.item_name} — ${option.size_name}`}
                        className="rounded-full p-0.5 text-ink-muted hover:bg-canvas-hover hover:text-ink"
                        onClick={() => update(index, { options: part.options.filter(entry => entry.size_id !== option.size_id) })}
                      >
                        <XIcon className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
              {!readOnly ? (
                <OptionPicker
                  label={`Add option to ${title}`}
                  onPick={row => {
                    const option: OptionDraft = { size_id: row.id, item_name: row.parent_name, size_name: row.name, price: row.price, offered: null, extra: '0' };
                    if (part.options.some(entry => entry.size_id === row.id)) return;
                    // FIXED holds one option: picking another replaces it.
                    update(index, { options: part.kind === 'FIXED' ? [option] : [...part.options, option] });
                  }}
                />
              ) : null}
            </div>
            {problem ? (
              <p role="alert" className="text-xs font-medium text-danger-600">
                {problem}
              </p>
            ) : null}
          </fieldset>
        );
      })}
      {!readOnly ? (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => onChange([...parts, emptyPart('FIXED')])} disabled={parts.length >= MAX_PARTS}>
            Add fixed part
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onChange([...parts, emptyPart('CHOICE')])} disabled={parts.length >= MAX_PARTS}>
            Add choice part
          </Button>
        </div>
      ) : null}
    </div>
  );
}
