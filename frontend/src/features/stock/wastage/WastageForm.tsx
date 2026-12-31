import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Button, Input, Select, useToast } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { formatRs } from '../../pos/money';
import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../../pos/order-types';
import { checkLineQuantity } from '../../recipes/lines';
import { RecipeItemPicker, type PickedItem } from '../../recipes/RecipeItemPicker';
import { RecipeTargetSearch } from '../../recipes/RecipeTargetSearch';
import { cleanFreeText, freeTextError } from '../../recipes/text';
import type { RecipeListRow } from '../../recipes/types';
import { NoRateNote } from '../components/RateNotes';
import { parseQuantity } from '../quantity';
import { usePackLookup } from '../receiving/pack-lookup';
import type { StockLocation } from '../types';
import { createWastage, previewWastage } from './api';
import { describeWastageError, FOOD_MAX_PLATES, KIND_LABELS, KINDS, NOTE_MAX, REASON_LABELS, REASONS, WASTAGE_TEXT } from './messages';
import type { Reason, WastageCreate, WastageDetail, WastageKind, WastagePreview } from './types';

/** Tayyar cheez = a WIP item; Kacha maal = any other stock item (contract 1.1). Module constants: stable for the picker. */
const ONLY_WIP = (type: PickedItem['type']) => type === 'WIP_SEMI_FINISHED';
const NOT_WIP = (type: PickedItem['type']) => type !== 'WIP_SEMI_FINISHED';
const PLATES_PATTERN = /^[0-9]{1,4}$/;
const PREVIEW_DELAY_MS = 300;

export interface WastageFormProps {
  /** Where this login may write: a Kitchen login its kitchen and its freezers; others every active store, kitchen and freezer. */
  locations: StockLocation[];
  /** A Kitchen login: its main kitchen (preselected; `location_id` may be left out). */
  defaultLocationId: string | null;
  /** Owner / Manager holding `wastage.approve`: the save approves at once (contract 1.2, D-3). */
  selfApprove: boolean;
  /** `purchase.view`: Rs in the preview. */
  showCost: boolean;
  /** `stock.view`: "Stock abhi" in the preview. */
  showStock: boolean;
  /** `pack_variant.view`: packs as units (else the base unit only). */
  showPacks: boolean;
  onSaved: (saved: WastageDetail) => void;
}

function quantityError(kind: WastageKind, text: string): string | null {
  if (kind === 'FOOD') {
    const trimmed = text.trim();
    if (trimmed === '') return 'Enter the number of plates.';
    if (!PLATES_PATTERN.test(trimmed)) return 'Whole plates only, e.g. 2.';
    const value = Number(trimmed);
    if (value < 1 || value > FOOD_MAX_PLATES) return `1 to ${FOOD_MAX_PLATES.toLocaleString('en-US')} plates.`;
    return null;
  }
  const checked = checkLineQuantity(text);
  return 'error' in checked ? checked.error : null;
}

/**
 * "Wastage likhein" (docs/engineering/mahir-5.5-wastage-contract.md 5; design
 * Wastage.dc.html): three kinds; location; stock item (+ unit or pack) or menu
 * size (+ order type); quantity; reason; note (required for Doosri). The
 * server's preview shows what will leave stock; Rs only with `purchase.view`,
 * "Stock abhi" only with `stock.view`, red with a warning when the entry would
 * take the stock below zero (allowed by default, Q-2). One `Idempotency-Key`
 * per entry, kept for Retry while the entry is unchanged.
 */
export function WastageForm({ locations, defaultLocationId, selfApprove, showCost, showStock, showPacks, onSaved }: WastageFormProps) {
  const toast = useToast();
  const packs = usePackLookup(showPacks);
  const [kind, setKind] = useState<WastageKind>('RAW');
  const [locationId, setLocationId] = useState(defaultLocationId ?? '');
  const [item, setItem] = useState<PickedItem | null>(null);
  const [packId, setPackId] = useState('');
  const [size, setSize] = useState<RecipeListRow | null>(null);
  const [orderType, setOrderType] = useState<OrderType>('DINE_IN');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<Reason | ''>('');
  const [note, setNote] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string>();
  // One key per entry: kept for a Retry of the same body, new as soon as the body changes (else 409 IDEMPOTENCY_CONFLICT).
  const [sent, setSent] = useState<{ key: string; body: string } | null>(null);

  const choosable = useMemo(
    () => (kind === 'FOOD' ? locations.filter(location => location.location_type === 'KITCHEN') : locations),
    [kind, locations],
  );
  const location = choosable.find(entry => entry.id === locationId) ?? null;
  const itemPacks = item && showPacks ? packs.activePacksFor({ id: item.id, active: true }) : [];
  const pack = itemPacks.find(entry => entry.id === packId) ?? null;

  const errors = {
    location: location ? null : 'Choose the location.',
    item: kind === 'FOOD' ? (size ? null : 'Choose the menu item size.') : item ? null : 'Choose the stock item.',
    quantity: quantityError(kind, quantity),
    reason: reason ? null : 'Choose the reason.',
    note: freeTextError(note, 'Note', 1, NOTE_MAX, reason === 'OTHER'),
  };
  const valid = Object.values(errors).every(error => error === null);

  const body: WastageCreate | null = valid
    ? {
        kind,
        location_id: locationId,
        ...(kind === 'FOOD' ? { menu_item_size_id: size!.target.id, order_type: orderType } : { item_id: item!.id, pack_variant_id: pack ? pack.id : null }),
        quantity: quantity.trim(),
        reason: reason as Reason,
        ...(cleanFreeText(note) ? { note: cleanFreeText(note) } : {}),
      }
    : null;

  // The preview needs everything but the reason and the note.
  const previewKey =
    location && errors.item === null && errors.quantity === null
      ? JSON.stringify({
          kind,
          location_id: location.id,
          ...(kind === 'FOOD' ? { menu_item_size_id: size!.target.id, order_type: orderType } : { item_id: item!.id, pack_variant_id: pack?.id }),
          quantity: quantity.trim(),
        })
      : '';
  const settledKey = useDebouncedValue(previewKey, PREVIEW_DELAY_MS);
  const [preview, setPreview] = useState<{ key: string; value?: WastagePreview; error?: string } | null>(null);
  useEffect(() => {
    if (!settledKey) return undefined;
    let ignore = false;
    previewWastage(JSON.parse(settledKey) as Parameters<typeof previewWastage>[0]).then(
      value => {
        if (!ignore) setPreview({ key: settledKey, value });
      },
      (error: unknown) => {
        if (!ignore) setPreview({ key: settledKey, error: describeWastageError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [settledKey]);
  const shownPreview = previewKey && preview?.key === previewKey ? preview : null;

  function chooseKind(next: WastageKind) {
    if (next === kind) return;
    setKind(next);
    setItem(null);
    setPackId('');
    setSize(null);
    setQuantity('');
    setFormError(undefined);
    if (next === 'FOOD' && !locations.some(entry => entry.id === locationId && entry.location_type === 'KITCHEN')) {
      setLocationId(locations.find(entry => entry.location_type === 'KITCHEN')?.id ?? '');
    }
  }

  function reset() {
    setItem(null);
    setPackId('');
    setSize(null);
    setQuantity('');
    setReason('');
    setNote('');
    setShowErrors(false);
    setSent(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    if (!body) {
      setShowErrors(true);
      return;
    }
    const text = JSON.stringify(body);
    const key = sent && sent.body === text ? sent.key : newIdempotencyKey();
    setSent({ key, body: text });
    setBusy(true);
    try {
      const saved = await createWastage(body, key);
      toast.success({
        title: saved.status === 'APPROVED' ? `${saved.wastage_number ?? 'Wastage'} approved` : `${saved.wastage_number ?? 'Wastage'} sent for approval`,
        detail: saved.status === 'APPROVED' ? 'Stock was reduced.' : 'Stock goes down when an Owner or Manager approves.',
      });
      reset();
      onSaved(saved);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') setSent(null);
      setFormError(describeWastageError(error));
    } finally {
      setBusy(false);
    }
  }

  const err = (field: keyof typeof errors) => (showErrors ? (errors[field] ?? undefined) : undefined);
  const baseUom = item?.base_uom ?? '';

  return (
    <form noValidate onSubmit={event => void submit(event)} aria-label="Wastage likhein" className="flex flex-col gap-3.5 rounded-card border border-line bg-canvas p-4 shadow-card">
      <h2 className="text-[20px] font-extrabold text-ink">{WASTAGE_TEXT.title[1]}</h2>
      <div role="radiogroup" aria-label="Qism" className="flex flex-wrap gap-1.5">
        {KINDS.map(option => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={kind === option}
            onClick={() => chooseKind(option)}
            disabled={busy}
            className={`min-h-10 rounded-control border px-3 text-[13px] font-bold ${
              kind === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink-secondary hover:bg-canvas-hover'
            }`}
          >
            {KIND_LABELS[option]}
          </button>
        ))}
      </div>

      <Select
        label={`${WASTAGE_TEXT.location[1]} (${WASTAGE_TEXT.location[0]})`}
        value={location?.id ?? ''}
        placeholder={choosable.length === 0 ? (kind === 'FOOD' ? 'No kitchen you can use' : 'No location you can use') : 'Choose…'}
        options={choosable.map(entry => ({ value: entry.id, label: entry.name }))}
        onChange={event => setLocationId(event.target.value)}
        disabled={busy}
        error={err('location')}
      />

      {kind === 'FOOD' ? (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-ink">Menu item + size</span>
          <RecipeTargetSearch
            kind="SIZE"
            chosen={size}
            onChoose={setSize}
            searchLabel="Search menu sizes with a recipe"
            listLabel="Menu sizes with a recipe"
            disabled={busy}
          />
          {err('item') ? <p role="alert" className="text-xs font-medium text-danger-600">{err('item')}</p> : null}
          <div role="radiogroup" aria-label="Order type" className="flex flex-wrap gap-1">
            {ORDER_TYPES.map(type => (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={orderType === type}
                onClick={() => setOrderType(type)}
                disabled={busy}
                className={`rounded-full border px-2.5 py-1 text-[12px] font-semibold ${
                  orderType === type ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink-secondary hover:text-ink'
                }`}
              >
                {ORDER_TYPE_LABELS[type]}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-ink">{kind === 'WIP' ? 'Batch item' : 'Stock item'}</span>
          <RecipeItemPicker
            key={kind}
            label={kind === 'WIP' ? 'Batch item' : 'Stock item'}
            value={item}
            onChange={next => {
              setItem(next);
              setPackId('');
            }}
            accept={kind === 'WIP' ? ONLY_WIP : NOT_WIP}
            disabled={busy}
            error={err('item')}
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Input
          label={kind === 'FOOD' ? `${WASTAGE_TEXT.quantity[1]} (plates)` : WASTAGE_TEXT.quantity[1]}
          inputMode={kind === 'FOOD' ? 'numeric' : 'decimal'}
          value={quantity}
          onChange={event => setQuantity(event.target.value)}
          disabled={busy}
          error={err('quantity')}
        />
        {kind === 'FOOD' ? (
          <ReasonSelect value={reason} onChange={setReason} disabled={busy} error={err('reason')} />
        ) : (
          <Select
            label="Unit"
            value={pack?.id ?? ''}
            options={[{ value: '', label: item ? unitLabel(baseUom) : 'Base unit' }, ...itemPacks.map(entry => ({ value: entry.id, label: packs.packLabel(entry.id, unitLabel(baseUom)) }))]}
            onChange={event => setPackId(event.target.value)}
            disabled={busy || !item}
          />
        )}
      </div>
      {kind === 'FOOD' ? null : <ReasonSelect value={reason} onChange={setReason} disabled={busy} error={err('reason')} />}
      <Input
        label={reason === 'OTHER' ? `${WASTAGE_TEXT.note[1]} (required for Doosri)` : `${WASTAGE_TEXT.note[1]} (optional)`}
        value={note}
        maxLength={NOTE_MAX + 20}
        dir="auto"
        onChange={event => setNote(event.target.value)}
        disabled={busy}
        error={err('note')}
      />

      {shownPreview ? <PreviewPanel kind={kind} plates={quantity.trim()} orderType={orderType} preview={shownPreview} showCost={showCost} showStock={showStock} /> : null}

      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {formError}
        </p>
      ) : null}
      <Button type="submit" loading={busy} className="h-11 w-full text-[15px] font-bold">
        {formError && sent ? 'Retry' : selfApprove ? WASTAGE_TEXT.sendApprove[1] : WASTAGE_TEXT.send[1]}
      </Button>
      <p className="text-[12px] leading-5 text-ink-muted">
        {selfApprove ? 'Aap ki entry foran manzoor ho kar stock kam karegi.' : 'Manager / Owner manzoor kare tab stock kam hoga.'}
      </p>
    </form>
  );
}

function ReasonSelect({ value, onChange, disabled, error }: { value: Reason | ''; onChange: (reason: Reason) => void; disabled: boolean; error: string | undefined }) {
  return (
    <Select
      label={WASTAGE_TEXT.reason[1]}
      value={value}
      placeholder="Choose…"
      options={REASONS.map(reason => ({ value: reason, label: REASON_LABELS[reason] }))}
      onChange={event => onChange(event.target.value as Reason)}
      disabled={disabled}
      error={error}
    />
  );
}

function PreviewPanel({
  kind,
  plates,
  orderType,
  preview,
  showCost,
  showStock,
}: {
  kind: WastageKind;
  plates: string;
  orderType: OrderType;
  preview: { value?: WastagePreview; error?: string };
  showCost: boolean;
  showStock: boolean;
}) {
  if (preview.error) {
    return (
      <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700" data-testid="wastage-preview">
        {preview.error}
      </p>
    );
  }
  const value = preview.value!;
  const short = value.lines.filter(line => {
    if (!showStock || line.stock_now === undefined) return false;
    const now = parseQuantity(line.stock_now);
    const out = parseQuantity(line.quantity_base);
    return now !== null && out !== null && now - out < 0n;
  });
  const heading =
    kind === 'FOOD'
      ? `Recipe se kam hoga (${plates} plate, ${ORDER_TYPE_LABELS[orderType]}):`
      : 'Stock se kam hoga:';
  return (
    <section aria-label="Kya kam hoga" className="flex flex-col gap-1.5 rounded-control bg-canvas-muted px-3 py-2.5 text-[13px] leading-6" data-testid="wastage-preview">
      <b className="text-ink">{heading}</b>
      <ul className="flex flex-col">
        {value.lines.map(line => {
          const isShort = short.includes(line);
          return (
            <li key={line.item.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-ink">
                {line.item.name} {formatQuantity(line.quantity_base).text} {unitLabel(line.item.base_uom)}
              </span>
              <span className="flex gap-3 text-[12px]">
                {showStock && line.stock_now !== undefined ? (
                  <span className={isShort ? 'font-semibold text-danger-700' : 'text-ink-muted'} data-testid={`stock-now-${line.item.id}`}>
                    Stock abhi {formatQuantity(line.stock_now).text} {unitLabel(line.item.base_uom)}
                  </span>
                ) : null}
                {showCost && line.cost !== undefined ? (
                  <span className="tabular-nums text-ink-secondary">{line.cost === null ? 'no rate' : `≈ ${formatRs(line.cost)}`}</span>
                ) : null}
              </span>
            </li>
          );
        })}
        {value.lines.length === 0 ? <li className="text-ink-muted">Nothing is taken out for this order type.</li> : null}
      </ul>
      {showCost && value.total !== undefined ? (
        <p className="flex justify-between font-semibold text-ink" data-testid="wastage-preview-total">
          <span>Rs (aaj ke rate)</span>
          <span>
            {value.total === null
              ? `${value.unpriced_lines ?? 0} ${(value.unpriced_lines ?? 0) === 1 ? 'line' : 'lines'} without rate`
              : `≈ ${formatRs(value.total)}`}
          </span>
        </p>
      ) : null}
      {showCost && value.total === null ? <NoRateNote /> : null}
      {short.length > 0 ? (
        <p role="status" className="flex items-start gap-1.5 font-medium text-warning-700" data-testid="below-zero-warning">
          <TriangleAlertIcon className="mt-1 h-4 w-4 shrink-0" />
          Stock is less than this wastage: approving it takes the stock below zero.
        </p>
      ) : null}
    </section>
  );
}
