import { Fragment, useCallback, useState, type FormEvent } from 'react';
import { Badge, Button, Input, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon, XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { INACTIVE_MASTER_MESSAGES, inactiveMasterMessage } from '../../../lib/inactive-masters';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { codeSuffix, describeStockError } from '../../stock/format';
import { packsNeeded, parseQuantity, toDecimalString } from '../../stock/quantity';
import { createPurchaseOrder, updatePurchaseOrder } from '../api';
import { karachiToday } from '../../../lib/format';
import { packSizeLabel, validateBusinessDate, validatePositiveDecimal } from '../format';
import { packOptionsFor, type CatalogState, type LoadState } from '../lookups';
import { AgreedRateNote, useAgreedRatePrefill, useAgreedRates } from '../price-list/agreed-rate';
import { describeRepeatError } from '../repeating-orders/messages';
import { SupplierSelect } from '../SupplierPicker';
import {
  MAX_PURCHASE_ORDER_LINES,
  type PurchaseOrderView,
  type PurchaseOrderLineInput,
  type PurchaseOrderPatch,
  type Supplier,
} from '../types';

interface LineDraft {
  key: string;
  itemId: string;
  itemName: string;
  itemCode: string;
  brandId: string;
  packId: string;
  packLabel: string;
  packUnit: string | undefined;
  quantity: string;
  rate: string;
  /** Mahir 4.3: the demand lines this PO line covers, and their label ("DM-000030 · 2"). */
  demandLineIds?: string[] | undefined;
  demandLabel?: string | undefined;
  /** Mahir 4.3: a demand line without a pack — the brand and pack are chosen here; packs cover `neededBase`. */
  baseUom?: string | undefined;
  neededBase?: string | undefined;
  /** Mahir 4.4 Part C (D-4): the prefilled rate and where it came from; the chip shows while the rate is unchanged. */
  rateFrom?: { rate: string; label: string } | undefined;
}

interface LineErrors {
  quantity?: string;
  rate?: string;
  general?: string;
}

interface FormErrors {
  supplier?: string | undefined;
  date?: string | undefined;
  lines?: string | undefined;
  add?: string | undefined;
}

/**
 * Mahir 4.1 (contract F-7, 7.4): lines to start a new order with — the Reorder
 * list's "Make PO". A line whose last pack is no longer usable comes with
 * `pack_variant_id: null` and is listed with the inactive-master message
 * instead of being put on the order.
 */
export interface PurchaseOrderDraft {
  supplier_id: string;
  lines: PurchaseOrderDraftLine[];
  /** Mahir 4.3: where the prefill came from, e.g. "From demand DM-000030 · 1 of 2". */
  source_label?: string;
  /** Mahir 4.4 Part C (contract D-8): the repeating order's draft this PO confirms; the supplier is then fixed. */
  repeat_draft_id?: string;
}

export interface PurchaseOrderDraftLine {
  item_id: string;
  item_name: string;
  item_code: string;
  brand_id: string;
  pack_variant_id: string | null;
  /** "Guard · BAG of 25 kg" */
  pack_label: string;
  pack_uom_name?: string | undefined;
  ordered_quantity: string;
  /** Mahir 4.3 (contract D-4): an estimate rate per pack (the last rate). */
  rate?: string | undefined;
  /** Mahir 4.3: sent as `demand_line_ids` of the saved PO line; `demand_label` fills the "Demand line" column. */
  demand_line_ids?: string[] | undefined;
  demand_label?: string | undefined;
  /**
   * Mahir 4.3: the demand line names no pack — the line is kept and its brand
   * and pack are chosen in the dialog (`pack_variant_id: null`); the quantity
   * then covers `needed_base` (base unit) in whole packs.
   */
  choose_pack?: boolean | undefined;
  base_uom?: string | undefined;
  needed_base?: string | undefined;
  /** Mahir 4.4 Part C (D-5): why a line without a pack is left out (default: the inactive pack message). */
  left_out_reason?: string | undefined;
  /** Mahir 4.4 Part C (D-4): the chip of the prefilled rate ("Price list", "Repeating order"). */
  rate_label?: string | undefined;
}

interface PurchaseOrderFormDialogProps {
  /** Edit an ISSUED order (no receipts yet); omitted = create. Its lines carry their names (ADR-0021). */
  order?: PurchaseOrderView | undefined;
  /** Create only: prefilled supplier and lines (Mahir 4.1 Reorder list). Ignored when `order` is given. */
  draft?: PurchaseOrderDraft | undefined;
  suppliers: LoadState<Supplier[]>;
  onRetrySuppliers: () => void;
  catalog: CatalogState;
  onRetryCatalog: () => void;
  onSaved: (order: PurchaseOrderView) => void;
  onClose: () => void;
  /** Mahir 4.4 Part C: the draft was confirmed meanwhile — open that PO. */
  onOpenOrder?: ((id: string) => void) | undefined;
  now?: Date | undefined;
}

/** "10.000000" → "10", so a server value and the same typed value compare equal. */
function normalise(value: string): string {
  const parsed = parseQuantity(value.trim());
  return parsed === null ? value.trim() : toDecimalString(parsed);
}

function linesSignature(lines: { itemId: string; brandId: string; packId: string; quantity: string; rate: string }[]): string {
  return JSON.stringify(lines.map(line => [line.itemId, line.brandId, line.packId, normalise(line.quantity), line.rate.trim() ? normalise(line.rate) : '']));
}

let keySeed = 0;
const nextKey = () => `line-${++keySeed}`;

function initialLines(order: PurchaseOrderView | undefined, draft?: PurchaseOrderDraft): LineDraft[] {
  if (!order) {
    return (draft?.lines ?? [])
      .filter(line => line.pack_variant_id !== null || line.choose_pack)
      .map(line => ({
        key: nextKey(),
        itemId: line.item_id,
        itemName: line.item_name,
        itemCode: line.item_code,
        brandId: line.pack_variant_id === null ? '' : line.brand_id,
        packId: line.pack_variant_id ?? '',
        packLabel: line.pack_variant_id === null ? '' : line.pack_label,
        packUnit: line.pack_variant_id === null ? undefined : line.pack_uom_name,
        quantity: line.ordered_quantity,
        rate: line.rate ?? '',
        demandLineIds: line.demand_line_ids,
        demandLabel: line.demand_label,
        baseUom: line.base_uom,
        neededBase: line.needed_base,
        rateFrom: line.rate && line.rate_label ? { rate: line.rate, label: line.rate_label } : undefined,
      }));
  }
  return order.lines.map(line => ({
    key: nextKey(),
    itemId: line.item_id,
    itemName: line.item_name,
    itemCode: line.item_code,
    brandId: line.brand_id,
    packId: line.pack_variant_id,
    packLabel: `${line.brand_name} · ${packSizeLabel(line.pack_uom_name, line.conversion_factor, line.base_uom)}`,
    packUnit: line.pack_uom_name,
    quantity: normalise(line.ordered_quantity),
    rate: line.rate === null ? '' : normalise(line.rate),
  }));
}

/**
 * Create / edit a purchase order (ADR-0010; po.manage). Saved orders are
 * final and open for receiving (ISSUED) — there is no draft or approval.
 * Editing is allowed only before the first receipt; saving new lines replaces
 * the whole line set as a new revision. Order date: today or earlier on the
 * Asia/Karachi date. 1–100 lines, one pack variant at most once; the rate is
 * an optional estimate.
 */
export function PurchaseOrderFormDialog({
  order,
  draft,
  suppliers,
  onRetrySuppliers,
  catalog,
  onRetryCatalog,
  onSaved,
  onClose,
  onOpenOrder,
  now,
}: PurchaseOrderFormDialogProps) {
  const editing = order !== undefined;
  const fromDraft = editing ? undefined : draft;
  const repeatDraftId = fromDraft?.repeat_draft_id;
  const [today] = useState(() => karachiToday(now));
  const [original] = useState(() => initialLines(order));
  const [draftLines] = useState(() => (fromDraft ? initialLines(undefined, fromDraft) : []));
  const leftOut = fromDraft?.lines.filter(line => line.pack_variant_id === null && !line.choose_pack) ?? [];
  const [supplierId, setSupplierId] = useState(order?.supplier_id ?? fromDraft?.supplier_id ?? '');
  const [date, setDate] = useState(order?.order_date ?? today);
  const [dateUnreadable, setDateUnreadable] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>(fromDraft ? draftLines : original);
  const [addItem, setAddItem] = useState<Item | null>(null);
  const [addPackId, setAddPackId] = useState('');
  const [pickerKey, setPickerKey] = useState(0);
  const [errors, setErrors] = useState<FormErrors>({});
  const [lineErrors, setLineErrors] = useState<Record<string, LineErrors>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  // Mahir 4.4 Part B (contract 5, D-6): the agreed rate fills an empty rate once; the saved lines of an edited order
  // keep what they have, so opening an order to edit changes nothing by itself.
  const agreed = useAgreedRates(supplierId, lines.map(line => line.packId));
  const [savedSlots] = useState(() => new Set(editing ? original.map(line => line.key) : []));
  const fillRate = useCallback((key: string, rate: string) => {
    setLines(current => current.map(line => (line.key === key && !line.rate.trim() ? { ...line, rate } : line)));
  }, []);
  useAgreedRatePrefill(supplierId, agreed, lines.map(line => ({ slot: line.key, packId: line.packId, rate: line.rate })), fillRate, savedSlots);

  // A drafted supplier that is no longer active is left out, with the inactive-master message (contract 7.4).
  const draftSupplierInactive =
    fromDraft?.supplier_id && suppliers.status === 'live'
      ? suppliers.data.some(supplier => supplier.id === fromDraft.supplier_id && !supplier.active)
      : false;
  const [supplierChecked, setSupplierChecked] = useState(false);
  if (draftSupplierInactive && !supplierChecked) {
    setSupplierChecked(true);
    if (supplierId === fromDraft?.supplier_id) setSupplierId('');
    setErrors(current => ({ ...current, supplier: INACTIVE_MASTER_MESSAGES.SUPPLIER_INACTIVE }));
  }

  const catalogData = catalog.status === 'live' ? catalog.data : null;
  const usedPacks = new Set(lines.map(line => line.packId));
  // Inactive pack variants (or their brand / pack unit) cannot go on an order (ADR-0010 A-02, ADR-0016 D-02); one pack variant at most once (A-03).
  const addOptions =
    catalogData && addItem
      ? packOptionsFor(catalogData, addItem, true).filter(option => !usedPacks.has(option.pack.id))
      : [];
  const full = lines.length >= MAX_PURCHASE_ORDER_LINES;
  const showDemand = lines.some(line => line.demandLabel);

  const supplierChanged = supplierId !== (order?.supplier_id ?? '');
  const dateChanged = date !== (order?.order_date ?? today);
  const linesChanged = linesSignature(lines) !== linesSignature(original);
  const dirty = supplierChanged || dateChanged || linesChanged || addItem !== null;

  function addLine() {
    if (!addItem || !catalogData) {
      setErrors(current => ({ ...current, add: 'Choose an item first.' }));
      return;
    }
    const option = addOptions.find(entry => entry.pack.id === addPackId);
    if (!option) {
      setErrors(current => ({ ...current, add: 'Choose the brand and pack.' }));
      return;
    }
    const line: LineDraft = {
      key: nextKey(),
      itemId: addItem.id,
      itemName: addItem.item_name,
      itemCode: addItem.item_code,
      brandId: option.pack.brand_id,
      packId: option.pack.id,
      packLabel: option.label,
      packUnit: catalogData.uomsById.get(option.pack.pack_uom_id)?.name,
      quantity: '',
      rate: '',
    };
    setLines(current => [...current, line]);
    setAddItem(null);
    setAddPackId('');
    setPickerKey(value => value + 1);
    setErrors(current => ({ ...current, add: undefined, lines: undefined }));
  }

  /** Mahir 4.3: a demand line's brand and pack chosen here; an empty quantity becomes the packs that cover the demand. */
  function choosePack(key: string, packId: string) {
    if (!catalogData) return;
    const pack = catalogData.packsById.get(packId);
    setLines(current =>
      current.map(line => {
        if (line.key !== key) return line;
        if (!pack) return { ...line, brandId: '', packId: '', packLabel: '', packUnit: undefined };
        const option = packOptionsFor(catalogData, { id: line.itemId, base_uom: line.baseUom ?? '', active: true }, true).find(entry => entry.pack.id === packId);
        const packs = line.quantity.trim() ? null : packsNeeded(line.neededBase ?? null, pack.conversion_factor);
        return {
          ...line,
          brandId: pack.brand_id,
          packId: pack.id,
          packLabel: option?.label ?? '',
          packUnit: catalogData.uomsById.get(pack.pack_uom_id)?.name,
          quantity: packs === null ? line.quantity : toDecimalString(packs * 1_000_000n),
        };
      }),
    );
    setLineErrors(current => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function updateLine(key: string, patch: Partial<Pick<LineDraft, 'quantity' | 'rate'>>) {
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
  }

  function removeLine(key: string) {
    setLines(current => current.filter(line => line.key !== key));
    setLineErrors(current => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function validate(): { form: FormErrors; perLine: Record<string, LineErrors> } {
    const form: FormErrors = {};
    if (!supplierId) form.supplier = 'Choose a supplier.';
    const dateError = dateUnreadable ? 'Enter a real calendar date (year 0001 or later).' : validateBusinessDate(date, today);
    if (dateError) form.date = dateError;
    if (lines.length === 0) form.lines = 'Add at least one line.';
    const perLine: Record<string, LineErrors> = {};
    for (const line of lines) {
      const quantity = validatePositiveDecimal(line.quantity, 'quantity');
      const rate = validatePositiveDecimal(line.rate, 'rate', false);
      const general = line.packId ? undefined : 'Choose the brand and pack.';
      if (quantity || rate || general) {
        perLine[line.key] = { ...(quantity ? { quantity } : {}), ...(rate ? { rate } : {}), ...(general ? { general } : {}) };
      }
    }
    return { form, perLine };
  }

  function toInput(line: LineDraft): PurchaseOrderLineInput {
    const rate = line.rate.trim();
    return {
      item_id: line.itemId,
      brand_id: line.brandId,
      pack_variant_id: line.packId,
      ordered_quantity: line.quantity.trim(),
      ...(rate ? { rate } : {}),
      ...(line.demandLineIds?.length ? { demand_line_ids: line.demandLineIds } : {}),
    };
  }

  function showServerError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const lineAt = (index: number) => lines[index]?.key;
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const form: FormErrors = {};
      const perLine: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [first, index, field] = issue.path;
        if (first === 'supplier_id') form.supplier = issue.message;
        else if (first === 'order_date') form.date = issue.message;
        else if (first === 'lines' && typeof index === 'number') {
          const key = lineAt(index);
          if (!key) continue;
          const entry = (perLine[key] ??= {});
          if (field === 'ordered_quantity') entry.quantity = issue.message;
          else if (field === 'rate') entry.rate = issue.message;
          else entry.general = issue.message;
        } else if (first === 'lines') form.lines = issue.message;
        else setFormError(issue.message);
      }
      setErrors(form);
      setLineErrors(perLine);
      return;
    }
    const lineMatch = /^lines\[(\d+)\]: (.*)$/.exec(error.message);
    if (lineMatch) {
      const key = lineAt(Number(lineMatch[1]));
      const inactive = inactiveMasterMessage(error);
      if (key) {
        setLineErrors({
          [key]: {
            general: inactive
              ? `${inactive} Remove the line or choose another pack. ${codeSuffix(error)}`
              : `${lineMatch[2]} — remove the line or choose another pack. ${codeSuffix(error)}`,
          },
        });
        return;
      }
    }
    // Mahir 4.4 Part C (contract 5): the draft was decided or lapsed meanwhile; nothing was saved.
    if (error.code.startsWith('REPEAT_DRAFT_')) {
      const poId = typeof error.details?.purchase_order_id === 'string' ? error.details.purchase_order_id : undefined;
      if (error.code === 'REPEAT_DRAFT_DECIDED' && poId && onOpenOrder) {
        onOpenOrder(poId);
        return;
      }
      setFormError(describeRepeatError(error));
      return;
    }
    // Mahir 4.3 (contract 5.2): a demand line closed, cancelled or changed meanwhile.
    if (error.code.startsWith('DEMAND_')) {
      const demandLineId = typeof error.details?.demand_line_id === 'string' ? error.details.demand_line_id : undefined;
      const target = demandLineId ? lines.find(line => line.demandLineIds?.includes(demandLineId)) : undefined;
      const advice =
        error.code === 'DEMAND_LINE_NOT_OPEN'
          ? 'This demand line is no longer open (ordered or rejected meanwhile) — remove the line and save again.'
          : error.code === 'DEMAND_CANCELLED'
          ? 'The demand was cancelled meanwhile — close this dialog; the demand page shows it.'
          : error.code === 'DEMAND_LINE_ITEM_MISMATCH'
          ? 'A demand line can only be ordered as the same item.'
          : error.code === 'DEMAND_LINE_NOT_COVERED'
          ? 'The order quantity of this line does not reach this demand line — raise the quantity and save again.'
          : 'A demand line no longer exists for your branch — close this dialog and open the demand again.';
      if (target) setLineErrors({ [target.key]: { general: `${advice} ${codeSuffix(error)}` } });
      else setFormError(`${advice} ${codeSuffix(error)}`);
      return;
    }
    switch (error.code) {
      case 'SUPPLIER_INACTIVE':
        setErrors({ supplier: `${INACTIVE_MASTER_MESSAGES.SUPPLIER_INACTIVE} ${codeSuffix(error)}` });
        return;
      case 'INVALID_ORDER_DATE':
        setErrors({ date: `The order date cannot be in the future (Asia/Karachi date). ${codeSuffix(error)}` });
        return;
      case 'INVALID_REFERENCE':
        setErrors({ supplier: `${error.message} ${codeSuffix(error)}` });
        return;
      case 'PO_NOT_EDITABLE':
        setFormError(`${error.message}. Close this dialog and refresh the order. ${codeSuffix(error)}`);
        return;
    }
    if (error.status === 404) {
      setFormError(
        error.code === 'PURCHASE_ORDER_NOT_FOUND'
          ? `This purchase order no longer exists for your branch. ${codeSuffix(error)}`
          : `An item on this order no longer exists for your branch — remove it and try again. ${codeSuffix(error)}`,
      );
      return;
    }
    setFormError(describeStockError(error));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const { form, perLine } = validate();
    setErrors(form);
    setLineErrors(perLine);
    setFormError(undefined);
    if (Object.keys(form).length > 0 || Object.keys(perLine).length > 0) return;

    let request: Promise<PurchaseOrderView>;
    if (order) {
      const patch: PurchaseOrderPatch = {
        ...(supplierChanged ? { supplier_id: supplierId } : {}),
        ...(dateChanged ? { order_date: date.trim() } : {}),
        ...(linesChanged ? { lines: lines.map(toInput) } : {}),
      };
      if (Object.keys(patch).length === 0) {
        setFormError('Nothing has changed yet.');
        return;
      }
      request = updatePurchaseOrder(order.id, patch);
    } else {
      request = createPurchaseOrder({
        supplier_id: supplierId,
        order_date: date.trim(),
        lines: lines.map(toInput),
        ...(repeatDraftId ? { repeat_draft_id: repeatDraftId } : {}),
      });
    }
    setSubmitting(true);
    try {
      onSaved(await request);
    } catch (error) {
      setSubmitting(false);
      showServerError(error);
    }
  }

  let addHint: string | undefined;
  if (catalog.status === 'not-allowed') addHint = 'Choosing a brand and pack needs the “List pack variants” permission. Ask an Owner.';
  else if (catalog.status === 'error') addHint = catalog.message;
  else if (catalogData && addItem && addOptions.length === 0) {
    addHint = packOptionsFor(catalogData, addItem, true).length > 0
      ? 'Every active pack of this item is already on the order — change that line’s quantity instead.'
      : 'This item has no active pack variant — add one in Catalog Settings first.';
  }

  return (
    <Modal
      open
      size="medium"
      title={order ? `Edit ${order.po_number}` : 'New purchase order'}
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="purchase-order-form" loading={submitting} className="font-semibold">
            {editing ? 'Save changes' : 'Issue order'}
          </Button>
        </>
      )}
    >
      <form id="purchase-order-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        {fromDraft?.source_label ? <p className="text-xs font-medium text-ink-secondary">{fromDraft.source_label}</p> : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <SupplierSelect
            value={supplierId}
            onChange={id => setSupplierId(id)}
            activeOnly
            state={suppliers}
            onRetry={onRetrySuppliers}
            hint={repeatDraftId ? 'Kache order ka supplier; badla nahi ja sakta.' : 'Active suppliers only.'}
            error={errors.supplier}
            disabled={submitting || Boolean(repeatDraftId)}
          />
          <Input
            label="Order date"
            type="date"
            required
            max={today}
            value={date}
            onChange={event => {
              setDate(event.target.value);
              setDateUnreadable(event.target.validity?.badInput ?? false);
            }}
            hint="Asia/Karachi date. Today or earlier."
            error={errors.date}
            disabled={submitting}
          />
        </div>

        <fieldset className="flex flex-col gap-2.5 rounded-card border border-line p-3">
          <legend className="px-1 text-xs font-semibold text-ink">Add a line</legend>
          <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[1fr_1fr_auto]">
            <ItemPicker
              key={pickerKey}
              value={addItem}
              onChange={next => {
                setAddItem(next);
                setAddPackId('');
                setErrors(current => ({ ...current, add: undefined }));
              }}
              disabled={submitting || full}
            />
            <Select
              label="Brand and pack"
              placeholder={!addItem ? 'Choose an item first' : addOptions.length > 0 ? 'Choose brand and pack' : 'No pack available'}
              options={addOptions.map(option => ({ value: option.pack.id, label: option.label }))}
              value={addPackId}
              onChange={event => {
                setAddPackId(event.target.value);
                setErrors(current => ({ ...current, add: undefined }));
              }}
              disabled={submitting || full || !addItem || catalog.status !== 'live'}
            />
            <Button variant="secondary" onClick={addLine} disabled={submitting || full} className="md:mt-[22px]">
              <PlusIcon className="h-4 w-4" />
              Add line
            </Button>
          </div>
          {errors.add ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.add}
            </p>
          ) : addHint ? (
            <p className="text-[11px] text-ink-muted">{addHint}</p>
          ) : null}
          {catalog.status === 'error' ? (
            <button type="button" onClick={onRetryCatalog} className="self-start text-xs font-semibold text-action hover:underline">
              Retry loading packs
            </button>
          ) : null}
          {full ? (
            <p className="text-[11px] text-ink-muted">A purchase order holds at most {MAX_PURCHASE_ORDER_LINES} lines.</p>
          ) : null}
        </fieldset>

        {leftOut.length > 0 ? (
          <ul role="note" aria-label="Lines left out" className="flex flex-col gap-1 rounded-control bg-warning-50 px-3 py-2 text-xs text-warning-700">
            {leftOut.map(line => (
              <li key={line.item_id}>
                <span className="font-semibold">{line.item_name}</span> ({line.pack_label}):{' '}
                {line.left_out_reason ?? `${INACTIVE_MASTER_MESSAGES.PACK_VARIANT_INACTIVE} Add it above with an active pack.`}
              </li>
            ))}
          </ul>
        ) : null}

        <section aria-label="Order lines" className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-ink">
            Lines <span className="font-normal text-ink-muted">({lines.length})</span>
          </h3>
          {errors.lines ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.lines}
            </p>
          ) : null}
          {lines.length === 0 ? (
            <p className="rounded-control border border-dashed border-line-strong px-3 py-5 text-center text-[13px] text-ink-muted">
              No lines yet — choose an item and its pack above, then Add line.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-control border border-line">
              <table className="w-full table-fixed text-[13px]">
                <colgroup>
                  <col />
                  <col className="w-[110px]" />
                  <col className="w-[120px]" />
                  {showDemand ? <col className="w-[130px]" /> : null}
                  <col className="w-10" />
                </colgroup>
                <thead className="bg-canvas-sunken text-left text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2">Item · brand · pack</th>
                    <th scope="col" className="px-2 py-2 text-right">Quantity</th>
                    <th scope="col" className="px-2 py-2 text-right">Rate (estimate)</th>
                    {showDemand ? <th scope="col" className="px-2 py-2">Demand line</th> : null}
                    <th scope="col" className="px-1 py-2">
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {lines.map(line => {
                    const lineError = lineErrors[line.key];
                    const agreedRate = line.packId ? agreed?.get(line.packId) : undefined;
                    return (
                      <Fragment key={line.key}>
                      <tr className="align-top">
                        <td className="px-3 py-2">
                          <span className="block truncate font-semibold text-ink" title={line.itemName}>
                            {line.itemName}
                            {line.itemCode ? <span className="ml-1.5 text-xs font-medium text-ink-muted">{line.itemCode}</span> : null}
                          </span>
                          {line.packId || !line.demandLabel ? (
                            <span className="block truncate text-xs text-ink-secondary" title={line.packLabel}>
                              {line.packLabel}
                            </span>
                          ) : (
                            <select
                              aria-label={`Brand and pack of ${line.itemName}`}
                              value=""
                              disabled={submitting || !catalogData}
                              onChange={event => choosePack(line.key, event.target.value)}
                              className="mt-1 h-8 w-full rounded-control border border-line-strong bg-canvas px-2 text-xs text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
                            >
                              <option value="">{catalogData ? 'Choose brand and pack' : 'Loading packs…'}</option>
                              {catalogData
                                ? packOptionsFor(catalogData, { id: line.itemId, base_uom: line.baseUom ?? '', active: true }, true)
                                    .filter(option => !usedPacks.has(option.pack.id))
                                    .map(option => (
                                      <option key={option.pack.id} value={option.pack.id}>
                                        {option.label}
                                      </option>
                                    ))
                                : null}
                            </select>
                          )}
                          {lineError?.general ? (
                            <span role="alert" className="mt-1 block text-xs font-medium text-danger-600">
                              {lineError.general}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            aria-label={`Quantity of ${line.itemName}${line.packUnit ? ` (${line.packUnit})` : ''}`}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder={line.packUnit ?? 'packs'}
                            value={line.quantity}
                            disabled={submitting}
                            aria-invalid={lineError?.quantity ? true : undefined}
                            onChange={event => updateLine(line.key, { quantity: event.target.value })}
                            className={`h-9 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                              lineError?.quantity ? 'border-danger-600' : 'border-line-strong'
                            }`}
                          />
                          {lineError?.quantity ? (
                            <span role="alert" className="mt-1 block text-[11px] font-medium text-danger-600">
                              {lineError.quantity}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            aria-label={`Rate of ${line.itemName} (optional)`}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="optional"
                            value={line.rate}
                            disabled={submitting}
                            aria-invalid={lineError?.rate ? true : undefined}
                            onChange={event => updateLine(line.key, { rate: event.target.value })}
                            className={`h-9 w-full rounded-control border bg-canvas px-2 text-right text-[13px] tabular-nums text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
                              lineError?.rate ? 'border-danger-600' : 'border-line-strong'
                            }`}
                          />
                          {lineError?.rate ? (
                            <span role="alert" className="mt-1 block text-[11px] font-medium text-danger-600">
                              {lineError.rate}
                            </span>
                          ) : line.rateFrom && line.rate.trim() === line.rateFrom.rate ? (
                            <Badge tone="info" className="mt-1">{line.rateFrom.label}</Badge>
                          ) : null}
                        </td>
                        {showDemand ? (
                          <td className="px-2 py-2 pt-3 text-xs text-ink-secondary">{line.demandLabel ?? '—'}</td>
                        ) : null}
                        <td className="px-1 py-2 text-center">
                          <button
                            type="button"
                            aria-label={`Remove ${line.itemName}`}
                            onClick={() => removeLine(line.key)}
                            disabled={submitting}
                            className="mt-1.5 rounded-control p-1 text-ink-muted hover:bg-canvas-hover hover:text-danger-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
                          >
                            <XIcon className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                      {agreedRate !== undefined ? (
                        <tr style={{ borderTopWidth: 0 }}>
                          <td colSpan={showDemand ? 5 : 4} className="px-3 pb-2 empty:hidden">
                            <AgreedRateNote agreed={agreedRate} typed={line.rate} quantity={line.quantity} unit={line.packUnit ?? 'pack'} where="po" />
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <p className="flex gap-2 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {editing
            ? 'Changing lines saves them as a new revision; earlier revisions are kept. An order can be edited only until its first receipt.'
            : `The order is final and open for receiving as soon as it is saved — there is no draft or approval step. Quantity is in packs; the rate is an optional estimate (the bill rate is entered when goods are received).${
                showDemand ? ' A lower quantity than the demand leaves the rest of the demand line open.' : ''
              }`}
        </p>
      </form>
    </Modal>
  );
}
