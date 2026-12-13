import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, ErrorState, Input, LoadingState, Modal, NoAccessState, Spinner, useToast } from '../../design-system/components';
import { PlusIcon, XIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { newIdempotencyKey } from '../../lib/idempotency';
import { useDebouncedValue } from '../../lib/paging';
import { describeStockError } from '../stock/format';
import { cancelPurchase, createPurchase, getMyOrder, getPurchase, saveDraft, searchShops, submitDraft } from './api';
import {
  addDays,
  checkQuantity,
  checkRate,
  formatDay,
  formatShortDay,
  karachiToday,
  lineAmount,
  money,
  moneyFromMillionths,
  purchaseDateWindow,
  qty,
} from './format';
import { clearStoredForm, loadStoredForm, saveStoredForm, type StoredForm, type StoredLine } from './form-store';
import { recall, remember } from './memory';
import { FORM_TEXT, ORDER_TEXT, ORDERS_TEXT } from './messages';
import { packText } from './OrderPage';
import { CAMERA_ACCEPT, GALLERY_ACCEPT, MAX_PHOTOS } from './photo-pipeline';
import { checkFreeText, checkNameText, oneLine } from './text';
import type { AssignedOrder, AssignedOrderLine, Purchase, PurchaseCreateInput, PurchaseLineInput, PurchaseSaveInput, ShopInput, ShopOption } from './types';
import { Banner, ItemName, PhotoThumb, PhotoViewer } from './ui';
import { usePhotoSlots, type PhotoSlot } from './use-photo-slots';
import { formatQuantityValue, parseQuantity, toDecimalString } from '../stock/quantity';

/** Typing pause before the shop search asks the server (13.4). */
export const SHOP_SEARCH_DEBOUNCE_MS = 250;

// ---------------------------------------------------------------------------
// Pages: `/buy/orders/:poId/new` and `/buy/purchases/:id/edit` (13.4).
// ---------------------------------------------------------------------------

export function NewPurchasePage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  const { poId = '' } = useParams<{ poId: string }>();
  if (!can('purchaser.purchase.record')) return <NoAccessState title="No access to record purchases" who="" message={NO_PERMISSION_MESSAGE} />;
  return <FormLoader key={`new-${poId}`} poId={poId} purchaseId={null} now={now} />;
}

export function EditPurchasePage({ now }: { now?: Date | undefined } = {}) {
  const can = useCan();
  const { id = '' } = useParams<{ id: string }>();
  if (!can('purchaser.purchase.record')) return <NoAccessState title="No access to record purchases" who="" message={NO_PERMISSION_MESSAGE} />;
  return <FormLoader key={`edit-${id}`} poId={null} purchaseId={id} now={now} />;
}

type Loaded =
  | { status: 'loading' }
  | { status: 'error'; message: string; retry: boolean }
  | { status: 'live'; order: AssignedOrder | null; purchase: Purchase | null; offline: boolean };

function FormLoader({ poId, purchaseId, now }: { poId: string | null; purchaseId: string | null; now: Date | undefined }) {
  const user = useCurrentUser();
  const [state, setState] = useState<Loaded>({ status: 'loading' });
  const [token, setToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        const purchase = purchaseId ? await getPurchase(purchaseId) : null;
        if (purchase && purchase.status !== 'DRAFT') {
          if (!ignore) setState({ status: 'error', message: FORM_TEXT.notDraft, retry: false });
          return;
        }
        const orderId = purchase ? purchase.purchase_order_id : (poId ?? '');
        const memoryKey = `order:${user.id}:${orderId}`;
        try {
          const order = await getMyOrder(orderId);
          remember(memoryKey, order);
          if (!ignore) setState({ status: 'live', order, purchase, offline: false });
        } catch (error) {
          if (ignore) return;
          if (error instanceof ApiError && error.status === 404) {
            // The PO left his list or is final: a draft can only be discarded (6.7).
            if (purchase) setState({ status: 'live', order: null, purchase, offline: false });
            else setState({ status: 'error', message: FORM_TEXT.poGone, retry: false });
            return;
          }
          const remembered = recall<AssignedOrder>(memoryKey)?.value;
          if (error instanceof ApiError && error.code === 'NETWORK_ERROR' && remembered) {
            setState({ status: 'live', order: remembered, purchase, offline: true });
            return;
          }
          throw error;
        }
      } catch (error) {
        if (ignore) return;
        const message =
          error instanceof ApiError && error.code === 'NETWORK_ERROR'
            ? ORDERS_TEXT.offlineNoList
            : error instanceof ApiError && error.status === 404
              ? 'This purchase was not found.'
              : describeStockError(error);
        setState({ status: 'error', message, retry: !(error instanceof ApiError && error.status === 404) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [poId, purchaseId, user.id, token]);

  if (state.status === 'loading') {
    return (
      <div className="rounded-card border border-line bg-canvas">
        <LoadingState label={ORDER_TEXT.loading} />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="flex flex-col gap-3">
        <Link to={purchaseId ? '/buy/purchases' : poId ? `/buy/orders/${poId}` : '/buy'} className="flex min-h-11 items-center text-[14px] font-semibold text-ink-secondary">
          ← Back
        </Link>
        <div className="rounded-card border border-line bg-canvas">
          <ErrorState message={state.message} onRetry={state.retry ? () => setToken(value => value + 1) : undefined} />
        </div>
      </div>
    );
  }
  return <PurchaseForm order={state.order} purchase={state.purchase} offline={state.offline} now={now} />;
}

// ---------------------------------------------------------------------------
// The form.
// ---------------------------------------------------------------------------

interface Errors {
  shop?: string | undefined;
  date?: string | undefined;
  billNo?: string | undefined;
  lines?: string | undefined;
  line?: Record<string, { quantity?: string; rate?: string }> | undefined;
  photos?: string | undefined;
  reason?: string | undefined;
  note?: string | undefined;
}

interface Notice {
  text: string;
  /** Offer "Discard draft" with the message (O-3: a draft out of the window; too many photos). */
  discard?: boolean;
}

function initialForm(userId: string, purchase: Purchase | null, today: string): StoredForm {
  const lines: Record<string, StoredLine> = {};
  if (purchase) {
    for (const line of purchase.lines) lines[line.pack_variant_id] = { quantity: plain(line.quantity), rate: plain(line.rate) };
  }
  return {
    v: 1,
    userId,
    formKey: newIdempotencyKey(),
    purchaseId: purchase?.id ?? null,
    revision: purchase?.revision ?? null,
    shopMode: purchase && purchase.shop_typed ? 'typed' : 'list',
    supplier: purchase?.supplier_id && purchase.shop_name ? { id: purchase.supplier_id, name: purchase.shop_name } : null,
    shopName: purchase?.shop_typed ? (purchase.shop_name ?? '') : '',
    purchasedOn: purchase?.purchased_on ?? today,
    billNo: purchase?.bill_no ?? '',
    payment: purchase?.payment ?? 'CASH',
    lines,
    noBill: purchase?.no_bill ?? false,
    noBillReason: purchase?.no_bill_reason ?? '',
    note: purchase?.note ?? '',
    photos: purchase ? [...purchase.photos].sort((a, b) => a.position - b.position).map(photo => ({ key: `stored-${photo.id}`, photoId: photo.id })) : [],
  };
}

/** "10.000000" → "10" for the input boxes. */
function plain(value: string): string {
  const parsed = parseQuantity(value);
  return parsed === null ? value : toDecimalString(parsed);
}

function PurchaseForm({ order: loadedOrder, purchase, offline, now }: { order: AssignedOrder | null; purchase: Purchase | null; offline: boolean; now: Date | undefined }) {
  const user = useCurrentUser();
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  const [today] = useState(() => karachiToday(now));
  const storeId = purchase ? purchase.id : (loadedOrder?.purchase_order_id ?? '');
  const [restored] = useState(() => loadStoredForm(storeId, user.id));
  const [form, setForm] = useState<StoredForm>(() => restored ?? initialForm(user.id, purchase, today));
  const [order, setOrder] = useState<AssignedOrder | null>(loadedOrder);
  const photos = usePhotoSlots(form.photos);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [saving, setSaving] = useState<'submit' | 'draft' | 'discard' | null>(null);
  const [overBuy, setOverBuy] = useState<string | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  /** QA MINOR-1 (21): how many picked photos did not fit, until the next pick. */
  const [notAdded, setNotAdded] = useState(0);
  const formId = useId();
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  const poId = order?.purchase_order_id ?? purchase?.purchase_order_id ?? '';
  const orderDate = order?.order_date ?? '0001-01-01';
  const dateWindow = purchaseDateWindow(orderDate, now);
  const windowEmpty = dateWindow.earliest > dateWindow.latest;
  const allowedDates = useMemo(() => {
    const list: string[] = [];
    for (let day = dateWindow.latest; day >= dateWindow.earliest; day = addDays(day, -1)) list.push(day);
    return list;
  }, [dateWindow.earliest, dateWindow.latest]);
  const dateOutside = !windowEmpty && (form.purchasedOn < dateWindow.earliest || form.purchasedOn > dateWindow.latest);

  // Keep the form in sessionStorage on every change (photo ids and keys included).
  const storedPhotos = JSON.stringify(photos.stored);
  useEffect(() => {
    if (!storeId) return;
    saveStoredForm(storeId, { ...form, photos: JSON.parse(storedPhotos) as StoredForm['photos'] });
  }, [form, storedPhotos, storeId]);

  function patch(next: Partial<StoredForm>) {
    setForm(current => ({ ...current, ...next }));
  }

  function setLine(packId: string, change: Partial<StoredLine>) {
    setForm(current => ({ ...current, lines: { ...current.lines, [packId]: { quantity: '', rate: '', ...current.lines[packId], ...change } } }));
    setErrors(current => {
      if (!current.line?.[packId] && !current.lines) return current;
      const line = { ...current.line };
      delete line[packId];
      return { ...current, line, lines: undefined };
    });
  }

  const lines = useMemo(() => order?.lines ?? [], [order]);
  const totals = useMemo(() => {
    let total = 0n;
    const amounts: Record<string, bigint | null> = {};
    for (const line of lines) {
      const entry = form.lines[line.pack_variant_id];
      const quantity = checkQuantity(entry?.quantity ?? '');
      const rate = checkRate(entry?.rate ?? '');
      const amount = quantity && 'value' in quantity && rate && 'value' in rate ? lineAmount(quantity.value, rate.value) : null;
      amounts[line.pack_variant_id] = amount;
      if (amount !== null) total += amount;
    }
    return { total, amounts };
  }, [lines, form.lines]);

  /** Client checks mirroring 6.2 (the server stays the final check). */
  function build(submit: boolean): { errors: Errors; body?: Omit<PurchaseCreateInput, 'purchase_order_id' | 'submit'> } {
    const next: Errors = {};
    let shop: ShopInput | null = null;
    if (form.shopMode === 'list') {
      if (form.supplier) shop = { supplier_id: form.supplier.id };
    } else {
      const name = checkNameText(form.shopName, 'Shop name', { min: 2, max: 100, optional: true });
      if ('error' in name) next.shop = name.error;
      else if (name.value) shop = { name: name.value };
    }
    if (submit && !shop && !next.shop) next.shop = FORM_TEXT.needShop;

    const billNo = checkNameText(form.billNo, 'Bill no.', { max: 60, optional: true });
    if ('error' in billNo) next.billNo = billNo.error;

    if (submit) {
      if (windowEmpty) next.date = FORM_TEXT.poNotStarted(formatDay(orderDate));
      else if (dateOutside) next.date = FORM_TEXT.dateOutside(formatDay(dateWindow.earliest), formatDay(dateWindow.latest));
    }

    const lineErrors: Record<string, { quantity?: string; rate?: string }> = {};
    const bodyLines: PurchaseLineInput[] = [];
    for (const line of lines) {
      const entry = form.lines[line.pack_variant_id];
      const quantityText = entry?.quantity.trim() ?? '';
      const rateText = entry?.rate.trim() ?? '';
      if (!quantityText && !rateText) continue; // a line with an empty quantity is not sent
      const quantity = checkQuantity(quantityText);
      const rate = checkRate(rateText);
      const errs: { quantity?: string; rate?: string } = {};
      if (!quantity) errs.quantity = FORM_TEXT.needQuantity;
      else if ('error' in quantity) errs.quantity = quantity.error;
      if (!rate) errs.rate = FORM_TEXT.needRate;
      else if ('error' in rate) errs.rate = rate.error;
      if (errs.quantity || errs.rate) {
        lineErrors[line.pack_variant_id] = errs;
        continue;
      }
      bodyLines.push({ purchase_order_line_id: line.purchase_order_line_id, quantity: quantityText, rate: rateText });
    }
    if (Object.keys(lineErrors).length > 0) next.line = lineErrors;
    else if (submit && bodyLines.length === 0) next.lines = FORM_TEXT.needLine;

    let reason: string | null = null;
    if (form.noBill) {
      const checked = checkFreeText(form.noBillReason, 'Reason', { min: 3, max: 300, optional: true });
      if ('error' in checked) next.reason = checked.error;
      else reason = checked.value;
      if (submit && !reason && !next.reason) next.reason = FORM_TEXT.needReason;
    }
    const note = checkFreeText(form.note, 'Note', { max: 500, optional: true });
    if ('error' in note) next.note = note.error;

    if (photos.failed) next.photos = 'Remove or retry the photo that failed.';
    else if (submit && !form.noBill && photos.photoIds.length === 0) next.photos = FORM_TEXT.needPhoto;

    if (Object.keys(next).length > 0) return { errors: next };
    return {
      errors: next,
      body: {
        shop,
        bill_no: 'value' in billNo ? billNo.value : null,
        purchased_on: form.purchasedOn,
        payment: form.payment,
        no_bill: form.noBill,
        no_bill_reason: form.noBill ? reason : null,
        note: 'value' in note ? note.value : null,
        lines: bodyLines,
        photo_ids: photos.photoIds.slice(0, MAX_PHOTOS),
      },
    };
  }

  /** Lines that would make bought (incl. this purchase) > ordered: "Rice 12 of 10". */
  function overBuyText(body: { lines: PurchaseLineInput[] }): string | null {
    const parts: string[] = [];
    for (const entry of body.lines) {
      const line = lines.find(candidate => candidate.purchase_order_line_id === entry.purchase_order_line_id);
      if (!line) continue;
      const after = (parseQuantity(line.bought_quantity) ?? 0n) + (parseQuantity(entry.quantity) ?? 0n);
      const ordered = parseQuantity(line.ordered_quantity) ?? 0n;
      if (after > ordered) parts.push(`${line.item_name} ${formatQuantityValue(after)} of ${qty(line.ordered_quantity)}`);
    }
    return parts.length > 0 ? parts.join(', ') : null;
  }

  function finish(saved: Purchase, submitted: boolean) {
    clearStoredForm(storeId, saved.id, poId);
    toast.success({ title: submitted ? FORM_TEXT.saved(saved.purchase_number) : FORM_TEXT.draftSaved(saved.purchase_number) });
    navigate(order ? `/buy/orders/${saved.purchase_order_id}` : '/buy/purchases', { replace: true });
  }

  function handleError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setNotice({ text: describeStockError(error) });
      return;
    }
    const details = error.details ?? {};
    const hasDraft = form.purchaseId !== null;
    switch (error.code) {
      case 'PO_CHANGED': {
        const current = Array.isArray(details.lines) ? (details.lines as AssignedOrderLine[]) : null;
        if (current && order) setOrder({ ...order, lines: current });
        // Read the order again for the prices and stock (the error's lines carry neither); entries stay by pack.
        if (poId) {
          getMyOrder(poId)
            .then(fresh => setOrder(fresh))
            .catch(() => undefined);
        }
        setNotice({ text: FORM_TEXT.poChanged });
        return;
      }
      case 'PURCHASE_DATE_INVALID':
        if (details.reason === 'PO_NOT_STARTED') {
          setErrors({ date: error.message });
          return;
        }
        if (hasDraft) {
          setNotice({ text: FORM_TEXT.draftTooOld, discard: true });
          return;
        }
        setErrors({
          date: FORM_TEXT.dateOutside(
            formatDay(typeof details.earliest === 'string' ? details.earliest : dateWindow.earliest),
            formatDay(typeof details.latest === 'string' ? details.latest : dateWindow.latest),
          ),
        });
        return;
      case 'PHOTO_ATTACH_LIMIT':
        setNotice({ text: FORM_TEXT.attachLimit, discard: hasDraft });
        return;
      case 'PHOTO_REQUIRED':
        setErrors({ photos: FORM_TEXT.needPhoto });
        return;
      case 'NO_BILL_REASON_REQUIRED':
        setErrors({ reason: FORM_TEXT.needReason });
        return;
      case 'SHOP_REQUIRED':
        setErrors({ shop: FORM_TEXT.needShop });
        return;
      case 'INVALID_SHOP':
        setErrors({ shop: FORM_TEXT.invalidShop });
        return;
      case 'PHOTO_NOT_USABLE': {
        const ids = Array.isArray(details.photo_ids) ? (details.photo_ids as string[]) : [];
        photos.markUnusable(ids, FORM_TEXT.photoNotUsable);
        setErrors({ photos: FORM_TEXT.photoNotUsable });
        return;
      }
      case 'TOO_MANY_PHOTOS':
        setErrors({ photos: `At most ${MAX_PHOTOS} photos.` });
        return;
      case 'PURCHASE_STALE':
        setNotice({ text: FORM_TEXT.stale });
        return;
      case 'PURCHASE_NOT_DRAFT':
        clearStoredForm(storeId);
        setNotice({ text: FORM_TEXT.notDraft });
        return;
      case 'PO_NOT_OPEN':
        setNotice({ text: FORM_TEXT.poNotOpen, discard: hasDraft });
        return;
      case 'PURCHASE_ORDER_NOT_FOUND':
        setNotice({ text: FORM_TEXT.poGone, discard: hasDraft });
        return;
      case 'IDEMPOTENCY_CONFLICT':
        setNotice({ text: FORM_TEXT.idempotencyConflict });
        return;
      case 'PO_LINE_NOT_ON_PO':
      case 'DUPLICATE_PO_LINE':
        setNotice({ text: FORM_TEXT.poChanged });
        return;
      case 'AMOUNT_TOO_LARGE':
        setErrors({ lines: error.message });
        return;
      case 'NETWORK_ERROR':
        setNotice({ text: FORM_TEXT.networkSave });
        return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: Errors = {};
      for (const issue of error.issues) {
        const field = issue.path[0];
        if (field === 'shop') mapped.shop = issue.message;
        else if (field === 'bill_no') mapped.billNo = issue.message;
        else if (field === 'purchased_on') mapped.date = issue.message;
        else if (field === 'no_bill_reason') mapped.reason = issue.message;
        else if (field === 'note') mapped.note = issue.message;
        else if (field === 'photo_ids') mapped.photos = issue.message;
        else mapped.lines = issue.message;
      }
      setErrors(mapped);
      return;
    }
    setNotice({ text: describeStockError(error) });
  }

  async function send(submit: boolean) {
    const result = build(submit);
    setErrors(result.errors);
    setNotice(null);
    if (!result.body) return;
    if (submit) {
      const text = overBuyText(result.body);
      if (text && overBuy === null) {
        setOverBuy(text);
        return;
      }
    }
    setOverBuy(null);
    setSaving(submit ? 'submit' : 'draft');
    try {
      let saved: Purchase;
      if (form.purchaseId === null) {
        saved = await createPurchase({ purchase_order_id: poId, submit, ...result.body }, form.formKey);
      } else {
        const input: PurchaseSaveInput = { ...result.body, revision: form.revision ?? 1 };
        saved = await saveDraft(form.purchaseId, input);
        patch({ revision: saved.revision });
        if (submit) saved = await submitDraft(saved.id, saved.revision);
      }
      finish(saved, submit);
    } catch (error) {
      setSaving(null);
      handleError(error);
    }
  }

  async function discard() {
    if (!form.purchaseId) return;
    setSaving('discard');
    try {
      await cancelPurchase(form.purchaseId, null);
      clearStoredForm(storeId, form.purchaseId, poId);
      toast.success({ title: FORM_TEXT.discarded });
      navigate(order ? `/buy/orders/${poId}` : '/buy/purchases', { replace: true });
    } catch (error) {
      setSaving(null);
      setNotice({ text: error instanceof ApiError && error.code === 'NETWORK_ERROR' ? FORM_TEXT.networkSave : describeStockError(error) });
    }
  }

  function onFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files ? [...event.target.files] : [];
    event.target.value = '';
    setErrors(current => ({ ...current, photos: undefined }));
    setNotAdded(photos.add(files));
  }

  const busy = saving !== null;
  const photoBusy = photos.busy;
  const canSubmit = order !== null && !windowEmpty;
  const doneIds = photos.slots.filter(slot => slot.status === 'done' && slot.photoId).map(slot => slot.photoId as string);
  const outOfWindowDraft = form.purchaseId !== null && dateOutside;

  return (
    <form id={formId} noValidate onSubmit={(event: FormEvent) => event.preventDefault()} className="flex flex-col gap-4" aria-label={purchase ? FORM_TEXT.editTitle(purchase.purchase_number) : FORM_TEXT.newTitle}>
      <Link to={order ? `/buy/orders/${poId}` : '/buy/purchases'} className="flex min-h-11 items-center self-start text-[14px] font-semibold text-ink-secondary hover:text-ink">
        ← {order ? order.po_number : 'My purchases'}
      </Link>
      <header className="flex flex-col gap-0.5">
        <h2 className="text-[18px] font-extrabold text-ink">{purchase ? FORM_TEXT.editTitle(purchase.purchase_number) : FORM_TEXT.newTitle}</h2>
        {order ? <p className="text-[13px] text-ink-secondary">{order.po_number} · {order.supplier_name}</p> : null}
      </header>

      {offline ? <Banner>{ORDERS_TEXT.offlineNoList}</Banner> : null}
      {restored ? <Banner tone="info">{FORM_TEXT.restored}</Banner> : null}
      {!order && purchase ? <Banner tone="danger">{FORM_TEXT.poGone}</Banner> : null}
      {notice ? (
        <div className="flex flex-col gap-2">
          <Banner tone="danger">{notice.text}</Banner>
          {notice.discard && form.purchaseId ? (
            <Button variant="danger" className="h-11" loading={saving === 'discard'} disabled={busy} onClick={() => void discard()}>
              {FORM_TEXT.discard}
            </Button>
          ) : null}
        </div>
      ) : null}
      {outOfWindowDraft && !notice ? (
        <div className="flex flex-col gap-2">
          <Banner>{FORM_TEXT.draftTooOld}</Banner>
          <Button variant="danger" className="h-11" loading={saving === 'discard'} disabled={busy} onClick={() => void discard()}>
            {FORM_TEXT.discard}
          </Button>
        </div>
      ) : null}

      <ShopField form={form} error={errors.shop} disabled={busy} onChange={next => { patch(next); setErrors(current => ({ ...current, shop: undefined })); }} />

      <fieldset className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3">
        <legend className="px-1 text-[13px] font-semibold text-ink">{FORM_TEXT.date}</legend>
        {windowEmpty ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">{FORM_TEXT.poNotStarted(formatDay(orderDate))}</p>
        ) : (
          <div role="radiogroup" aria-label={FORM_TEXT.date} className="flex flex-wrap gap-2">
            {allowedDates.map(day => {
              const selected = form.purchasedOn === day;
              const label = day === today ? `Today, ${formatShortDay(day)}` : day === addDays(today, -1) ? `Yesterday, ${formatShortDay(day)}` : formatShortDay(day);
              return (
                <button
                  key={day}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-date={day}
                  disabled={busy}
                  onClick={() => {
                    patch({ purchasedOn: day });
                    setErrors(current => ({ ...current, date: undefined }));
                  }}
                  className={`min-h-11 rounded-control border px-3 text-[14px] font-semibold ${selected ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {!windowEmpty ? <p className="text-[12px] text-ink-muted">{FORM_TEXT.dateHint(formatDay(dateWindow.earliest), formatDay(dateWindow.latest))}</p> : null}
        {form.purchasedOn < today && !dateOutside ? (
          <p className="text-[13px] font-semibold text-info-700" data-testid="back-dated-note">{FORM_TEXT.backDated}</p>
        ) : null}
        {dateOutside ? <p className="text-[13px] text-ink-secondary">{formatDay(form.purchasedOn)}</p> : null}
        {errors.date ? <p role="alert" className="text-[13px] font-medium text-danger-700">{errors.date}</p> : null}
      </fieldset>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input
          label={FORM_TEXT.billNo}
          autoComplete="off"
          value={form.billNo}
          onChange={event => {
            patch({ billNo: oneLine(event.target.value) });
            setErrors(current => ({ ...current, billNo: undefined }));
          }}
          error={errors.billNo}
          disabled={busy}
          className="h-11 text-[15px]"
        />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-xs font-semibold text-ink">{FORM_TEXT.payment}</legend>
          <div role="radiogroup" aria-label={FORM_TEXT.payment} className="flex rounded-control border border-line bg-canvas-sunken p-[3px]">
            {(['CASH', 'CREDIT'] as const).map(value => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.payment === value}
                disabled={busy}
                onClick={() => patch({ payment: value })}
                className={`h-10 flex-1 rounded-[4px] text-[14px] ${form.payment === value ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-muted'}`}
              >
                {value === 'CASH' ? FORM_TEXT.cash : FORM_TEXT.credit}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <section aria-label={FORM_TEXT.lines} className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5 px-1">
          <h3 className="text-[13px] font-bold text-ink">{FORM_TEXT.lines}</h3>
          <p className="text-[12px] text-ink-muted">{FORM_TEXT.linesHint}</p>
        </div>
        {errors.lines ? <p role="alert" className="px-1 text-[13px] font-medium text-danger-700">{errors.lines}</p> : null}
        {lines.map(line => (
          <LineInputs
            key={line.purchase_order_line_id}
            line={line}
            value={form.lines[line.pack_variant_id]}
            amount={totals.amounts[line.pack_variant_id] ?? null}
            errors={errors.line?.[line.pack_variant_id]}
            disabled={busy}
            onChange={change => setLine(line.pack_variant_id, change)}
          />
        ))}
        <p className="flex items-center justify-between rounded-card border border-line bg-canvas px-4 py-3 text-[15px]">
          <span className="font-semibold text-ink-secondary">{FORM_TEXT.total}</span>
          <span className="font-extrabold tabular-nums text-ink" data-testid="purchase-total">Rs {moneyFromMillionths(totals.total)}</span>
        </p>
      </section>

      <section aria-label={FORM_TEXT.photos} className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-bold text-ink">{FORM_TEXT.photos}</h3>
          <span className="text-[12px] text-ink-muted">{FORM_TEXT.photosHint}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {photos.slots.map((slot, index) => (
            <PhotoSlotView
              key={slot.localId}
              slot={slot}
              index={index}
              disabled={busy}
              onRetry={() => photos.retry(slot.localId)}
              onRemove={() => photos.remove(slot.localId)}
              onOpen={() => {
                const at = doneIds.indexOf(slot.photoId ?? '');
                if (at >= 0 && !slot.previewUrl) setViewer(at);
              }}
            />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" className="h-12 text-[15px]" disabled={busy || photos.slots.length >= MAX_PHOTOS} onClick={() => cameraRef.current?.click()}>
            <PlusIcon className="h-4 w-4" />
            {FORM_TEXT.camera}
          </Button>
          <Button variant="secondary" className="h-12 text-[15px]" disabled={busy || photos.slots.length >= MAX_PHOTOS} onClick={() => galleryRef.current?.click()}>
            <PlusIcon className="h-4 w-4" />
            {FORM_TEXT.gallery}
          </Button>
        </div>
        <input ref={cameraRef} type="file" accept={CAMERA_ACCEPT} capture="environment" className="sr-only" tabIndex={-1} aria-label={`${FORM_TEXT.camera} file`} onChange={onFiles} data-testid="camera-input" />
        <input ref={galleryRef} type="file" accept={GALLERY_ACCEPT} multiple className="sr-only" tabIndex={-1} aria-label={`${FORM_TEXT.gallery} file`} onChange={onFiles} data-testid="gallery-input" />
        {notAdded > 0 ? <p role="status" className="text-[13px] font-medium text-warning-700">{FORM_TEXT.photosNotAdded(notAdded)}</p> : null}
        {errors.photos ? <p role="alert" className="text-[13px] font-medium text-danger-700">{errors.photos}</p> : null}

        <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 text-[15px] font-semibold text-ink">
          <input
            type="checkbox"
            checked={form.noBill}
            disabled={busy}
            onChange={event => {
              patch({ noBill: event.target.checked });
              setErrors(current => ({ ...current, photos: undefined, reason: undefined }));
            }}
            className="h-5 w-5 accent-action"
          />
          {FORM_TEXT.noBill}
        </label>
        {form.noBill ? (
          <TextArea
            label={FORM_TEXT.noBillReason}
            required
            hint={FORM_TEXT.noBillReasonHint}
            value={form.noBillReason}
            error={errors.reason}
            disabled={busy}
            onChange={value => {
              patch({ noBillReason: value });
              setErrors(current => ({ ...current, reason: undefined }));
            }}
          />
        ) : null}
      </section>

      <TextArea
        label={FORM_TEXT.note}
        placeholder={FORM_TEXT.notePlaceholder}
        value={form.note}
        error={errors.note}
        disabled={busy}
        onChange={value => {
          patch({ note: value });
          setErrors(current => ({ ...current, note: undefined }));
        }}
      />

      <div className="sticky bottom-[72px] z-10 -mx-3 flex flex-col gap-2 border-t border-line bg-canvas/95 px-3 py-2 backdrop-blur">
        {photoBusy ? <p className="text-center text-[12px] text-ink-muted">{FORM_TEXT.waitPhotos}</p> : null}
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <Button variant="secondary" className="h-12 text-[15px]" loading={saving === 'draft'} disabled={busy || photoBusy || !order} onClick={() => void send(false)}>
            {FORM_TEXT.saveDraft}
          </Button>
          <Button className="h-12 text-[15px]" loading={saving === 'submit'} disabled={busy || photoBusy || !canSubmit || !can('purchaser.purchase.record')} onClick={() => void send(true)}>
            {FORM_TEXT.save}
          </Button>
        </div>
        {form.purchaseId && !outOfWindowDraft && !notice?.discard ? (
          <Button variant="danger-text" className="h-11" loading={saving === 'discard'} disabled={busy} onClick={() => void discard()}>
            {FORM_TEXT.discard}
          </Button>
        ) : null}
      </div>

      {overBuy !== null ? (
        <Modal
          open
          title={FORM_TEXT.overBuyTitle}
          onClose={() => setOverBuy(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setOverBuy(null)}>
                {FORM_TEXT.goBack}
              </Button>
              <Button onClick={() => void send(true)}>{FORM_TEXT.saveAnyway}</Button>
            </>
          }
        >
          <p className="text-[14px] text-ink">{FORM_TEXT.confirmOverBuy(overBuy)}</p>
        </Modal>
      ) : null}
      {viewer !== null ? <PhotoViewer ids={doneIds} start={viewer} onClose={() => setViewer(null)} /> : null}
    </form>
  );
}

function TextArea({
  label,
  value,
  onChange,
  error,
  hint,
  placeholder,
  required,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-ink">
        {label}
        {required ? <span className="text-danger-600"> *</span> : null}
      </label>
      <textarea
        id={id}
        rows={2}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        onChange={event => onChange(oneLine(event.target.value))}
        className={`rounded-control border px-3 py-2 text-[15px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${error ? 'border-danger-600' : 'border-line-strong'}`}
      />
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger-600">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function LineInputs({
  line,
  value,
  amount,
  errors,
  disabled,
  onChange,
}: {
  line: AssignedOrderLine;
  value: StoredLine | undefined;
  amount: bigint | null;
  errors: { quantity?: string; rate?: string } | undefined;
  disabled: boolean;
  onChange: (change: Partial<StoredLine>) => void;
}) {
  const hints: string[] = [];
  if (line.prices?.po_rate) hints.push(FORM_TEXT.rateHintPo(money(line.prices.po_rate)));
  const last = line.prices?.last[0];
  if (last) hints.push(FORM_TEXT.rateHintLast(money(last.rate), formatShortDay(last.date)));
  return (
    <fieldset className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-3 pb-3 pt-2" aria-label={`Line ${line.line_no}: ${line.item_name}`}>
      <legend className="sr-only">
        Line {line.line_no}: {line.item_name}
      </legend>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <ItemName name={line.item_name} nameUr={line.item_name_ur} />
          <span className="text-[12.5px] text-ink-secondary">
            {line.brand_name} · {packText(line)}
          </span>
        </div>
        <span className="shrink-0 text-right text-[12px] text-ink-muted tabular-nums">
          {ORDER_TEXT.toBuy} <span className="font-bold text-ink">{qty(line.to_buy_quantity)}</span>
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Input
          label={`${FORM_TEXT.quantity} (${line.pack_uom_name})`}
          inputMode="decimal"
          autoComplete="off"
          value={value?.quantity ?? ''}
          onChange={event => onChange({ quantity: event.target.value })}
          error={errors?.quantity}
          disabled={disabled}
          className="h-11 text-[16px]"
        />
        <Input
          label={FORM_TEXT.rate}
          inputMode="decimal"
          autoComplete="off"
          value={value?.rate ?? ''}
          onChange={event => onChange({ rate: event.target.value })}
          hint={hints.length > 0 ? hints.join(' · ') : undefined}
          error={errors?.rate}
          disabled={disabled}
          className="h-11 text-[16px]"
        />
      </div>
      {amount !== null ? (
        <p className="text-right text-[13px] text-ink-secondary">
          {FORM_TEXT.amount} <span className="font-bold tabular-nums text-ink">Rs {moneyFromMillionths(amount)}</span>
        </p>
      ) : null}
    </fieldset>
  );
}

function PhotoSlotView({ slot, index, disabled, onRetry, onRemove, onOpen }: { slot: PhotoSlot; index: number; disabled: boolean; onRetry: () => void; onRemove: () => void; onOpen: () => void }) {
  const label = `Bill photo ${index + 1}`;
  let body;
  if (slot.previewUrl) body = <img src={slot.previewUrl} alt={label} className="h-full w-full object-cover" />;
  else if (slot.status === 'done' && slot.photoId) body = <PhotoThumb id={slot.photoId} label={label} onOpen={onOpen} />;
  else body = <span className="h-full w-full bg-canvas-sunken" />;
  const working = slot.status === 'preparing' || slot.status === 'uploading' || slot.status === 'retrying';
  return (
    <div className="flex w-24 flex-col items-center gap-1" data-testid={`photo-slot-${index}`} data-status={slot.status}>
      <div className="relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-control border border-line bg-canvas-sunken">
        {body}
        {working ? (
          <span className="absolute inset-0 flex items-center justify-center bg-canvas/60" role="status" aria-label={slot.status === 'retrying' ? FORM_TEXT.waitingRetry : FORM_TEXT.uploading}>
            <Spinner />
          </span>
        ) : null}
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          aria-label={FORM_TEXT.removePhoto(index + 1)}
          className="absolute right-0.5 top-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-canvas/90 text-ink shadow-card"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
      {slot.status === 'retrying' ? <span className="text-center text-[10.5px] text-ink-muted">{FORM_TEXT.waitingRetry}</span> : null}
      {slot.status === 'error' || slot.status === 'refused' ? (
        <span role="alert" className="text-center text-[10.5px] leading-tight text-danger-700">
          {slot.message}
        </span>
      ) : null}
      {slot.status === 'error' ? (
        <button type="button" onClick={onRetry} disabled={disabled} className="min-h-9 text-[13px] font-semibold text-action hover:underline">
          {FORM_TEXT.retryPhoto}
        </button>
      ) : null}
    </div>
  );
}

function ShopField({ form, error, disabled, onChange }: { form: StoredForm; error: string | undefined; disabled: boolean; onChange: (next: Partial<StoredForm>) => void }) {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<ShopOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  const applied = useDebouncedValue(search.trim(), SHOP_SEARCH_DEBOUNCE_MS);
  const choosing = form.shopMode === 'list' && !form.supplier;

  useEffect(() => {
    if (!choosing || applied === '') return undefined;
    let ignore = false;
    searchShops(applied)
      .then(list => {
        if (!ignore) {
          setResults(list);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!ignore) setFailed(true);
      });
    return () => {
      ignore = true;
    };
  }, [applied, choosing]);

  return (
    <fieldset className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3">
      <legend className="px-1 text-[13px] font-semibold text-ink">{FORM_TEXT.shop}</legend>
      {form.shopMode === 'list' ? (
        form.supplier ? (
          <div className="flex min-h-11 items-center justify-between gap-2">
            <span className="text-[15px] font-semibold text-ink">{form.supplier.name}</span>
            <Button variant="secondary" size="sm" className="min-h-11" disabled={disabled} onClick={() => onChange({ supplier: null })}>
              {FORM_TEXT.shopChange}
            </Button>
          </div>
        ) : (
          <>
            <Input
              label={FORM_TEXT.shopSearch}
              type="search"
              autoComplete="off"
              value={search}
              onChange={event => setSearch(oneLine(event.target.value))}
              error={error}
              disabled={disabled}
              className="h-11 text-[15px]"
            />
            {applied !== '' && results && applied === search.trim() ? (
              results.length > 0 ? (
                <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Shops">
                  {results.map(option => (
                    <li key={option.id}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          onChange({ supplier: { id: option.id, name: option.name } });
                          setSearch('');
                          setResults(null);
                        }}
                        className="flex min-h-11 w-full items-center px-3 text-left text-[15px] text-ink hover:bg-canvas-hover"
                      >
                        {option.name}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-ink-muted">{FORM_TEXT.shopNoMatch}</p>
              )
            ) : null}
            {failed ? <p className="text-[13px] text-danger-700">Could not search the supplier list.</p> : null}
          </>
        )
      ) : (
        <Input
          label={FORM_TEXT.shopTyped}
          autoComplete="off"
          value={form.shopName}
          onChange={event => onChange({ shopName: oneLine(event.target.value) })}
          hint={FORM_TEXT.shopTypedHint}
          error={error}
          disabled={disabled}
          className="h-11 text-[15px]"
        />
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange(form.shopMode === 'list' ? { shopMode: 'typed', supplier: null } : { shopMode: 'list', shopName: '' })}
        className="min-h-11 self-start text-[14px] font-semibold text-action hover:underline"
      >
        {form.shopMode === 'list' ? FORM_TEXT.shopNotInList : FORM_TEXT.shopBackToList}
      </button>
    </fieldset>
  );
}
