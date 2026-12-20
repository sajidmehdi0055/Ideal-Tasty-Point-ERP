import { useEffect, useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { addDays, formatQuantity, karachiToday, unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { INACTIVE_MASTER_MESSAGES } from '../../../lib/inactive-masters';
import type { Item } from '../../items/types';
import { packOptionsFor, usePackCatalog } from '../../purchasing/lookups';
import { listLocations } from '../api';
import { codeSuffix, describeStockError } from '../format';
import { ItemPicker } from '../ledger/ItemPicker';
import { checkPositiveDecimal, lineIndexFromMessage } from '../receiving/helpers';
import type { StockLocation } from '../types';
import { createPurchaseDemand, getPurchaseDemandItemLevels } from './api';
import {
  MAX_PURCHASE_DEMAND_LINE_NOTE_CHARS,
  MAX_PURCHASE_DEMAND_LINES,
  MAX_PURCHASE_DEMAND_NOTE_CHARS,
  type PurchaseDemandView,
} from './types';

/** Stock figures shown next to a line (base unit), never a price. */
export interface DemandLineLevels {
  store_stock: string;
  reorder_qty: string | null;
  suggested_qty: string | null;
}

/** A line handed in by the Reorder list's "Make demand" (same selection and suggested quantity as "Make PO"). */
export interface DemandPrefillLine {
  item: DemandItem;
  /** The item's last pack when still active; null = the base unit. */
  pack_variant_id: string | null;
  quantity: string;
  levels?: DemandLineLevels | undefined;
}

interface DemandItem {
  id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
}

type LevelsState = DemandLineLevels | 'loading' | 'error' | null;

interface Line {
  key: string;
  item: DemandItem;
  packId: string;
  quantity: string;
  note: string;
  levels: LevelsState;
}

interface LineErrors {
  item?: string;
  pack?: string;
  quantity?: string;
  note?: string;
}

interface FieldErrors {
  location?: string | undefined;
  neededBy?: string | undefined;
  note?: string | undefined;
  lines?: string | undefined;
  add?: string | undefined;
  line?: Record<string, LineErrors>;
}

const FORM_ID = 'new-purchase-demand-form';
let lineCounter = 0;
const nextKey = () => `purchase-demand-line-${++lineCounter}`;

/** A store location (STORE, or a FREEZER under a STORE) the demand can be for (contract 4.2). */
export function storeLocations(locations: StockLocation[]): StockLocation[] {
  const byId = new Map(locations.map(location => [location.id, location]));
  return locations.filter(
    location =>
      location.active &&
      (location.location_type === 'STORE' ||
        (location.location_type === 'FREEZER' && location.parent_id !== null && byId.get(location.parent_id)?.location_type === 'STORE')),
  );
}

interface NewPurchaseDemandDialogProps {
  prefill?: DemandPrefillLine[] | undefined;
  onCreated: (demand: PurchaseDemandView) => void;
  onClose: () => void;
}

/**
 * New purchase demand (Mahir 4.3 F-2, contract D-1/D-2; PKQ-140): the store
 * location, an optional needed-by date, a note, and 1–100 lines (item,
 * optional brand / pack, quantity, note). No rate — the rate belongs to the
 * PO. A saved demand is never edited. Stock / reorder level / suggested are
 * shown for the items on the form to holders of `stock.view` or
 * `purchase.demand.create` (PKQ-146; `…/purchase-demands/item-levels`, no price).
 */
export function NewPurchaseDemandDialog({ prefill, onCreated, onClose }: NewPurchaseDemandDialogProps) {
  const can = useCan();
  const user = useCurrentUser();
  // PKQ-146 (owner confirmed): the demand's writer sees the levels of the items on the form, no price.
  const canLevels = can('stock.view') || can('purchase.demand.create');
  const catalog = usePackCatalog(can('pack_variant.view'));
  const catalogData = catalog.state.status === 'live' ? catalog.state.data : null;
  const [today] = useState(() => karachiToday());
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [locations, setLocations] = useState<StockLocation[] | 'loading' | 'error'>('loading');
  const [locationId, setLocationId] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>(() =>
    (prefill ?? []).map(line => ({
      key: nextKey(),
      item: line.item,
      packId: line.pack_variant_id ?? '',
      quantity: line.quantity,
      note: '',
      levels: line.levels ?? null,
    })),
  );
  const [addItem, setAddItem] = useState<Item | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let ignore = false;
    listLocations()
      .then(list => {
        if (ignore) return;
        const stores = storeLocations(list);
        setLocations(stores);
        if (stores.length === 1) setLocationId(stores[0]!.id);
      })
      .catch(() => {
        if (!ignore) setLocations('error');
      });
    return () => {
      ignore = true;
    };
  }, []);

  const full = lines.length >= MAX_PURCHASE_DEMAND_LINES;
  const dirty = (prefill?.length ?? 0) > 0 || neededBy !== '' || note.trim() !== '' || lines.length > 0 || addItem !== null;

  function setLineError(key: string, patch: LineErrors | null) {
    setErrors(current => {
      const next = { ...(current.line ?? {}) };
      if (patch) next[key] = patch;
      else delete next[key];
      return { ...current, line: next };
    });
  }

  function updateLine(key: string, patch: Partial<Line>) {
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
    setLineError(key, null);
  }

  function loadLevels(key: string, itemId: string) {
    getPurchaseDemandItemLevels([itemId])
      .then(rows => {
        const row = rows.find(entry => entry.item_id === itemId);
        const levels: DemandLineLevels | null = row
          ? { store_stock: row.store_stock, reorder_qty: row.reorder_qty, suggested_qty: row.suggested_qty }
          : null;
        setLines(current => current.map(line => (line.key === key ? { ...line, levels } : line)));
      })
      .catch(() => setLines(current => current.map(line => (line.key === key ? { ...line, levels: 'error' } : line))));
  }

  function addLine() {
    if (!addItem) {
      setErrors(current => ({ ...current, add: 'Choose an item first.' }));
      return;
    }
    const existing = lines.findIndex(line => line.item.id === addItem.id);
    if (existing >= 0) {
      setErrors(current => ({ ...current, add: `${addItem.item_name} is already on line ${existing + 1} — change that line's quantity instead.` }));
      return;
    }
    const key = nextKey();
    const line: Line = {
      key,
      item: { id: addItem.id, item_code: addItem.item_code, item_name: addItem.item_name, base_uom: addItem.base_uom },
      packId: '',
      quantity: '',
      note: '',
      levels: canLevels ? 'loading' : null,
    };
    setLines(current => [...current, line]);
    setAddItem(null);
    setPickerKey(value => value + 1);
    setErrors(current => ({ ...current, add: undefined, lines: undefined }));
    if (canLevels) loadLevels(key, line.item.id);
  }

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    if (!locationId) next.location = 'Choose the store this demand is for.';
    if (neededBy && neededBy < today) next.neededBy = 'Use today or a later date, or leave it empty.';
    if (note.trim().length > MAX_PURCHASE_DEMAND_NOTE_CHARS) next.note = `Use at most ${MAX_PURCHASE_DEMAND_NOTE_CHARS} characters.`;
    if (lines.length === 0) next.lines = 'Add at least one item.';
    const lineErrors: Record<string, LineErrors> = {};
    for (const line of lines) {
      const errs: LineErrors = {};
      const quantity = checkPositiveDecimal(line.quantity, 'Enter the quantity needed.');
      if ('error' in quantity) errs.quantity = quantity.error;
      if (line.note.trim().length > MAX_PURCHASE_DEMAND_LINE_NOTE_CHARS) errs.note = `Use at most ${MAX_PURCHASE_DEMAND_LINE_NOTE_CHARS} characters.`;
      if (Object.keys(errs).length > 0) lineErrors[line.key] = errs;
    }
    if (Object.keys(lineErrors).length > 0) next.line = lineErrors;
    return next;
  }

  function handleServerError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    const detailIndex = error.details?.line_index;
    const index = typeof detailIndex === 'number' ? detailIndex : lineIndexFromMessage(error.message);
    const line = index === null ? undefined : lines[index];
    if (error.code === 'INVALID_DEMAND') {
      const reason = typeof error.details?.reason === 'string' ? error.details.reason : '';
      if (reason === 'LOCATION_NOT_STORE') {
        setErrors({ location: `Choose a store location (a store or a freezer in a store). ${suffix}` });
        return;
      }
      const text: Record<string, [keyof LineErrors, string]> = {
        DUPLICATE_ITEM: ['item', 'This item is on the demand twice — keep one line.'],
        ITEM_INACTIVE: ['item', INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE],
        PACK_INACTIVE: ['pack', INACTIVE_MASTER_MESSAGES.PACK_VARIANT_INACTIVE],
        PACK_NOT_OF_ITEM: ['pack', 'This pack belongs to another item — choose again.'],
      };
      const mapped = text[reason];
      if (mapped && line) {
        setErrors({ line: { [line.key]: { [mapped[0]]: `${mapped[1]} ${suffix}` } } });
        return;
      }
      setFormError(`${error.message} ${suffix}`);
      return;
    }
    if (error.code === 'IDEMPOTENCY_CONFLICT') {
      setFormError(`This form already saved a demand with other details. Close it and check the demands list before saving again. ${suffix}`);
      return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: FieldErrors = {};
      const lineMap: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        if (field === 'location_id') mapped.location = issue.message;
        else if (field === 'needed_by') mapped.neededBy = issue.message;
        else if (field === 'note') mapped.note = issue.message;
        else if (field === 'lines' && typeof position === 'number' && lines[position]) {
          const key = lines[position].key;
          const target: keyof LineErrors =
            lineField === 'item_id' ? 'item' : lineField === 'pack_variant_id' ? 'pack' : lineField === 'note' ? 'note' : 'quantity';
          lineMap[key] = { ...lineMap[key], [target]: issue.message };
        } else if (field === 'lines') mapped.lines = issue.message;
        else setFormError(issue.message);
      }
      if (Object.keys(lineMap).length > 0) mapped.line = lineMap;
      setErrors(mapped);
      return;
    }
    if (error.status === 404) {
      setFormError(`The store or an item no longer exists in your branch — close this form, refresh and try again. ${suffix}`);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0) return;
    setSubmitting(true);
    try {
      const created = await createPurchaseDemand(
        {
          location_id: locationId,
          ...(neededBy ? { needed_by: neededBy } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          lines: lines.map(line => ({
            item_id: line.item.id,
            ...(line.packId ? { pack_variant_id: line.packId } : {}),
            quantity: line.quantity.trim(),
            ...(line.note.trim() ? { note: line.note.trim() } : {}),
          })),
        },
        idempotencyKey,
      );
      onCreated(created);
    } catch (error) {
      setSubmitting(false);
      handleServerError(error);
    }
  }

  const locationOptions = Array.isArray(locations) ? locations.map(location => ({ value: location.id, label: location.name })) : [];
  const packHint =
    catalog.state.status === 'not-allowed'
      ? 'Choosing a brand and pack needs the “List pack variants” permission; quantities are then in the base unit.'
      : catalog.state.status === 'error'
      ? catalog.state.message
      : null;

  return (
    <Modal
      open
      size="medium"
      title="New purchase demand"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting} className="font-semibold">
            Save demand
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-3">
          <Select
            label="Store"
            required
            placeholder={locations === 'loading' ? 'Loading stores…' : locationOptions.length > 0 ? 'Choose a store' : 'No active store'}
            options={locationOptions}
            value={locationId}
            onChange={event => {
              setLocationId(event.target.value);
              setErrors(current => ({ ...current, location: undefined }));
            }}
            error={errors.location ?? (locations === 'error' ? 'Could not load the stores. Close and try again.' : undefined)}
            disabled={submitting || !Array.isArray(locations)}
          />
          <Input
            label="Needed by (optional)"
            type="date"
            min={today}
            value={neededBy}
            onChange={event => setNeededBy(event.target.value)}
            hint={`e.g. ${addDays(today, 2)}`}
            error={errors.neededBy}
            disabled={submitting}
          />
          <Input label="Written by" value={user.display_name} readOnly disabled />
        </div>
        <Input
          label="Note (optional)"
          value={note}
          maxLength={MAX_PURCHASE_DEMAND_NOTE_CHARS}
          onChange={event => setNote(event.target.value)}
          placeholder="e.g. Weekend stock"
          error={errors.note}
          disabled={submitting}
        />

        <section aria-label="Demand lines" className="flex flex-col gap-2.5">
          <h3 className="text-xs font-semibold text-ink">
            Items <span className="ml-1 font-normal text-ink-muted">({lines.length})</span>
          </h3>
          {errors.lines ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.lines}
            </p>
          ) : null}
          {lines.map((line, index) => (
            <DemandLineRow
              key={line.key}
              index={index}
              line={line}
              errors={errors.line?.[line.key]}
              packOptions={catalogData ? packOptionsFor(catalogData, { ...line.item, active: true }, true) : []}
              packsLoaded={catalogData !== null}
              showLevels={canLevels || line.levels !== null}
              disabled={submitting}
              onChange={patch => updateLine(line.key, patch)}
              onRemove={() => setLines(current => current.filter(entry => entry.key !== line.key))}
            />
          ))}

          <fieldset className="flex flex-col gap-2 rounded-card border border-dashed border-line-strong p-3">
            <legend className="px-1 text-xs font-semibold text-ink">Add an item</legend>
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_auto]">
              <ItemPicker
                key={pickerKey}
                value={addItem}
                onChange={next => {
                  setAddItem(next);
                  setErrors(current => ({ ...current, add: undefined }));
                }}
                disabled={submitting || full}
              />
              <Button variant="secondary" onClick={addLine} disabled={submitting || full} className="sm:mt-[22px]">
                <PlusIcon className="h-4 w-4" />
                Add item
              </Button>
            </div>
            {errors.add ? (
              <p role="alert" className="text-xs font-medium text-danger-600">
                {errors.add}
              </p>
            ) : null}
            {full ? <p className="text-[11px] text-ink-muted">A demand can have at most {MAX_PURCHASE_DEMAND_LINES} lines.</p> : null}
            {packHint ? <p className="text-[11px] text-ink-muted">{packHint}</p> : null}
          </fieldset>
        </section>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {canLevels
            ? '“Suggested” is the Reorder list quantity (base unit); change it as needed. Inactive items cannot be chosen. A demand has no rate — the rate is set on the purchase order. A saved demand cannot be edited.'
            : 'Inactive items cannot be chosen. A demand has no rate — the rate is set on the purchase order. A saved demand cannot be edited.'}
        </p>
      </form>
    </Modal>
  );
}

interface DemandLineRowProps {
  index: number;
  line: Line;
  errors: LineErrors | undefined;
  packOptions: ReturnType<typeof packOptionsFor>;
  packsLoaded: boolean;
  showLevels: boolean;
  disabled: boolean;
  onChange: (patch: Partial<Line>) => void;
  onRemove: () => void;
}

function DemandLineRow({ index, line, errors, packOptions, packsLoaded, showLevels, disabled, onChange, onRemove }: DemandLineRowProps) {
  const base = unitLabel(line.item.base_uom);
  const chosen = packOptions.find(option => option.pack.id === line.packId);
  const unit = line.packId ? (chosen ? chosen.sizeLabel : 'packs') : base;
  const qty = (value: string | null) => (value === null ? '—' : `${formatQuantity(value).text} ${base}`);
  const levels = line.levels;
  return (
    <fieldset aria-label={`Line ${index + 1}: ${line.item.item_name}`} className="flex flex-col gap-2.5 rounded-control border border-line px-3.5 pb-3 pt-2.5">
      <legend className="sr-only">Line {index + 1}</legend>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[13px] font-semibold text-ink">
          {line.item.item_name}
          <span className="ml-1.5 text-xs font-medium text-ink-muted">{line.item.item_code}</span>
        </span>
        <Button variant="danger-text" size="xs" onClick={onRemove} disabled={disabled} aria-label={`Remove ${line.item.item_name}`}>
          Remove
        </Button>
      </div>
      {errors?.item ? (
        <p role="alert" className="text-xs font-medium text-danger-600">
          {errors.item}
        </p>
      ) : null}
      {showLevels ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-secondary" data-testid={`levels-${line.item.id}`}>
          {levels === 'loading' ? (
            <span className="text-ink-muted">Loading stock…</span>
          ) : levels === 'error' ? (
            <span className="text-ink-muted">Stock figures could not be loaded.</span>
          ) : (
            <>
              <span>
                Stock abhi <span className="font-semibold tabular-nums text-ink">{levels ? qty(levels.store_stock) : '—'}</span>
              </span>
              <span>
                Reorder level <span className="font-semibold tabular-nums text-ink">{levels ? qty(levels.reorder_qty) : '—'}</span>
              </span>
              <span>
                Suggested <span className="font-semibold tabular-nums text-ink">{levels ? qty(levels.suggested_qty) : '—'}</span>
              </span>
            </>
          )}
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.3fr_0.8fr_1.2fr]">
        <Select
          label="Brand / pack (optional)"
          options={[
            { value: '', label: `Any brand (in ${base})` },
            ...packOptions.map(option => ({ value: option.pack.id, label: option.label })),
            // A prefilled pack the catalog does not list (still loading) stays chosen.
            ...(line.packId && !chosen ? [{ value: line.packId, label: packsLoaded ? 'Pack no longer offered' : 'Loading packs…' }] : []),
          ]}
          value={line.packId}
          onChange={event => onChange({ packId: event.target.value })}
          error={errors?.pack}
          disabled={disabled || (!packsLoaded && !line.packId)}
        />
        <Input
          label={`Qty (${unit})`}
          inputMode="decimal"
          autoComplete="off"
          value={line.quantity}
          onChange={event => onChange({ quantity: event.target.value })}
          error={errors?.quantity}
          disabled={disabled}
        />
        <Input
          label="Note (optional)"
          value={line.note}
          maxLength={MAX_PURCHASE_DEMAND_LINE_NOTE_CHARS}
          onChange={event => onChange({ note: event.target.value })}
          error={errors?.note}
          disabled={disabled}
        />
      </div>
    </fieldset>
  );
}
