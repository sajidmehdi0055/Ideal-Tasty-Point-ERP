import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, Modal, NoAccessState, useToast } from '../../../design-system/components';
import { CheckIcon, CircleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatQuantity, formatTime, unitLabel } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { getItem } from '../../items/api';
import type { Item } from '../../items/types';
import { cleanFreeText, freeTextError } from '../../recipes/text';
import { listLocations } from '../api';
import { multiplyQuantities, todayKarachi } from '../receiving/helpers';
import { newIdempotencyKey } from '../receiving/idempotency';
import { parseQuantity, toDecimalString } from '../quantity';
import { SendTransferDialog } from '../transfers/SendTransferDialog';
import type { StockLocation } from '../types';
import { listBatches, listBatchItems, recordBatch, reverseBatch } from './api';
import { BATCH_TEXT, describeBatchError } from './messages';
import type { BatchItem, BatchRow } from './types';

/**
 * Batches `/stock/batches` (docs/engineering/rcp-1-prd-0-contract.md 12.6, 7;
 * owner PKQ-25 "20 dough ball bane", PKQ-76): phone-first (360 – 414 px).
 * Kitchen chip (Owner / Manager / Store Keeper; a Kitchen login always
 * records at his own kitchen); big tiles of the prepared (WIP) items, recently
 * used first, with a search; a large keypad with the unit toggle and the base
 * preview; one `Idempotency-Key` per open form, kept for Retry; success with
 * "Send to department" (the transfer dialog filled) and "New batch"; the
 * day's list with Reverse when `can_reverse` (a reason; never edited).
 * Owner / Manager also filter by date range, kitchen and item.
 * The ledger's batch link (contract 20) opens `?kitchen=&date=&batch=`: that
 * kitchen and that day (Owner / Manager; others see today), the batch marked.
 */
export function BatchesPage() {
  const can = useCan();
  if (!can('production.batch.view')) {
    return <NoAccessState title="You don't have access to Batches" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <BatchesScreen />;
}

const KITCHEN_KEY = 'itp-batch-kitchen';
const NOTE_MAX = 200;
const QUANTITY_PATTERN = /^[0-9]{1,6}(\.[0-9]{1,6})?$/;
const MAX_QUANTITY = 100_000n * 1_000_000n;
const TILES = 8;
const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

function Bi({ text, className = '' }: { text: readonly [string, string]; className?: string }) {
  return (
    <span className={className}>
      {text[0]} <span className="text-[0.85em] font-normal opacity-70">· {text[1]}</span>
    </span>
  );
}

function BatchesScreen() {
  const user = useCurrentUser();
  const can = useCan();
  const isKitchen = user.role === 'KITCHEN';
  const mayRecord = can('production.batch.record');
  const mayFilter = user.role === 'OWNER' || user.role === 'MANAGER';
  const [params] = useSearchParams();
  const linkedDate = params.get('date');
  const linked = {
    date: linkedDate && PLAIN_DATE.test(linkedDate) ? linkedDate : null,
    batch: params.get('batch'),
  };
  const [locations, setLocations] = useState<StockLocation[] | null>(null);
  const [chosenKitchen, setChosenKitchen] = useState(() => params.get('kitchen') ?? safeStorageGet(localStorage, KITCHEN_KEY) ?? '');
  const [listToken, setListToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows);
      },
      () => {
        if (!ignore) setLocations([]);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  const kitchens = useMemo(() => (locations ?? []).filter(location => location.location_type === 'KITCHEN' && location.active), [locations]);
  const kitchen: { id: string; name: string } | null = isKitchen
    ? (user.kitchen_location ?? null)
    : (kitchens.find(location => location.id === chosenKitchen) ?? kitchens[0] ?? null);

  if (isKitchen && !user.kitchen_location) {
    return <EmptyState title="No kitchen is set for your login" message="Ask the Owner to set your main kitchen on Users." />;
  }

  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[20px] font-extrabold text-ink">
          <Bi text={BATCH_TEXT.title} />
        </h1>
        {isKitchen ? (
          <span className="rounded-full border border-line-strong bg-canvas px-3 py-1.5 text-[13px] font-semibold text-ink" data-testid="kitchen-fixed">
            {kitchen?.name}
          </span>
        ) : locations === null ? (
          <span className="text-[13px] text-ink-muted">Loading kitchens…</span>
        ) : kitchens.length === 0 ? (
          <span className="text-[13px] text-danger-700">No active kitchen location.</span>
        ) : (
          <label className="flex items-center gap-2 rounded-full border border-line-strong bg-canvas py-1 pl-3 pr-1 text-[13px] font-semibold text-ink">
            <Bi text={BATCH_TEXT.kitchen} />
            <select
              aria-label="Kitchen"
              value={kitchen?.id ?? ''}
              onChange={event => {
                setChosenKitchen(event.target.value);
                safeStorageSet(localStorage, KITCHEN_KEY, event.target.value);
              }}
              className="h-8 rounded-full bg-canvas-muted px-2 text-[13px] font-semibold"
            >
              {kitchens.map(location => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {mayRecord && kitchen ? (
        <BatchEntry
          key={kitchen.id}
          sendLocationId={isKitchen ? undefined : kitchen.id}
          locations={locations ?? []}
          onSaved={() => setListToken(value => value + 1)}
        />
      ) : null}

      {kitchen ? (
        <BatchList kitchen={kitchen} sendLocation={!isKitchen} mayFilter={mayFilter} token={listToken} linkedDate={linked.date} linkedBatch={linked.batch} />
      ) : null}
    </div>
  );
}

/** A large numeric keypad (12.6): digits, the decimal point, delete. */
export function Keypad({ value, onChange, disabled }: { value: string; onChange: (next: string) => void; disabled?: boolean }) {
  const press = (key: string) => {
    if (key === 'del') onChange(value.slice(0, -1));
    else if (key === '.') onChange(value.includes('.') ? value : `${value || '0'}.`);
    else {
      const next = value === '0' ? key : `${value}${key}`;
      const [whole = '', fraction = ''] = next.split('.');
      if (whole.length <= 6 && fraction.length <= 6) onChange(next);
    }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'];
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Keypad">
      {keys.map(key => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          onClick={() => press(key)}
          aria-label={key === 'del' ? 'Delete' : key === '.' ? 'Decimal point' : key}
          className="h-14 rounded-control border border-line-strong bg-canvas text-[22px] font-bold text-ink active:bg-canvas-hover disabled:opacity-50"
        >
          {key === 'del' ? '⌫' : key}
        </button>
      ))}
    </div>
  );
}

type Saving = { status: 'idle' } | { status: 'saving' } | { status: 'error'; message: string; retry: boolean } | { status: 'done'; batch: BatchRow };

function BatchEntry({
  sendLocationId,
  locations,
  onSaved,
}: {
  /** Owner / Manager / Store Keeper name the kitchen; a Kitchen login sends none (his main kitchen, 8.8). */
  sendLocationId: string | undefined;
  locations: StockLocation[];
  onSaved: () => void;
}) {
  const can = useCan();
  const toast = useToast();
  const [items, setItems] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; items: BatchItem[] }>({ status: 'loading' });
  const [itemsToken, setItemsToken] = useState(0);
  const [search, setSearch] = useState('');
  const [item, setItem] = useState<BatchItem | null>(null);
  const [packId, setPackId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState<Saving>({ status: 'idle' });
  /** One key per open form (8.1); a change of the form makes a new one, a retry keeps it. */
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [sending, setSending] = useState<{ item: Item; quantity: string } | null>(null);

  useEffect(() => {
    let ignore = false;
    listBatchItems(sendLocationId).then(
      list => {
        if (!ignore) setItems({ status: 'live', items: list });
      },
      (error: unknown) => {
        if (!ignore) setItems({ status: 'error', message: describeBatchError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [sendLocationId, itemsToken]);

  const changed = () => {
    setKey(newIdempotencyKey());
    if (saving.status === 'error') setSaving({ status: 'idle' });
  };

  const pack = item?.packs.find(entry => entry.id === packId) ?? null;
  const value = QUANTITY_PATTERN.test(quantity) ? parseQuantity(quantity) : null;
  const factor = pack ? parseQuantity(pack.conversion_factor) : 1_000_000n;
  const base = value !== null && factor !== null ? multiplyQuantities(value, factor) : null;
  const quantityError = quantity === '' ? null : value === null ? 'Up to 6 decimals.' : value <= 0n ? 'Must be above zero.' : value > MAX_QUANTITY ? 'At most 100,000.' : null;
  const noteError = freeTextError(note, 'Note', 1, NOTE_MAX);
  const ready = item !== null && value !== null && value > 0n && quantityError === null && noteError === null;

  async function save() {
    if (!ready || !item || saving.status === 'saving') return;
    setSaving({ status: 'saving' });
    const text = cleanFreeText(note);
    try {
      const batch = await recordBatch(
        {
          ...(sendLocationId ? { location_id: sendLocationId } : {}),
          item_id: item.item_id,
          ...(pack ? { pack_variant_id: pack.id } : {}),
          quantity,
          ...(text ? { note: text } : {}),
        },
        key,
      );
      setSaving({ status: 'done', batch });
      onSaved();
    } catch (error) {
      // A network error keeps the key: Retry sends the same entry again and the server writes it once.
      const network = error instanceof ApiError && error.code === 'NETWORK_ERROR';
      setSaving({ status: 'error', message: describeBatchError(error), retry: network });
    }
  }

  function reset() {
    setItem(null);
    setPackId(null);
    setQuantity('');
    setNote('');
    setSearch('');
    setKey(newIdempotencyKey());
    setSaving({ status: 'idle' });
    setItemsToken(value => value + 1);
  }

  async function openSend(batch: BatchRow) {
    try {
      const full = await getItem(batch.item.id);
      setSending({ item: full, quantity: batch.quantity_base });
    } catch (error) {
      toast.error({ title: describeBatchError(error) });
    }
  }

  if (saving.status === 'done') {
    const batch = saving.batch;
    return (
      <section aria-label="Batch saved" className="flex flex-col gap-3 rounded-card border-2 border-success-600 bg-success-50 p-4">
        <p role="status" className="flex items-center gap-2 text-[17px] font-extrabold text-success-700" data-testid="batch-saved">
          <CheckIcon className="h-5 w-5" />
          {batch.batch_number} · {formatQuantity(batch.quantity).text} {batch.pack_label ?? unitLabel(batch.item.base_uom)} {batch.item.name} · {batch.location.name}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {can('transfer.send') ? (
            <Button className="min-h-12 text-[15px]" onClick={() => void openSend(batch)}>
              <Bi text={BATCH_TEXT.send} />
            </Button>
          ) : null}
          <Button variant="secondary" className="min-h-12 text-[15px]" onClick={reset}>
            <Bi text={BATCH_TEXT.newBatch} />
          </Button>
        </div>
        {sending ? (
          <SendTransferDialog
            locations={locations}
            canViewStock={can('stock.view')}
            prefill={{ fromId: batch.location.id, lines: [{ item: sending.item, quantity: sending.quantity }] }}
            onClose={() => setSending(null)}
            onSent={sent => {
              setSending(null);
              toast.success({ title: `Sent to ${sent.toLabel}`, detail: `Transfer ${sent.transfer.transfer_number ?? ''}`.trim() });
            }}
          />
        ) : null}
      </section>
    );
  }

  const all = items.status === 'live' ? items.items : [];
  const term = search.trim().toLowerCase();
  const shown = term ? all.filter(entry => entry.name.toLowerCase().includes(term) || entry.code.toLowerCase().includes(term)) : all.slice(0, TILES);
  const busy = saving.status === 'saving';

  return (
    <section aria-label="New batch" className="flex flex-col gap-4 rounded-card border border-line bg-canvas p-3 shadow-card sm:p-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-[15px] font-bold text-ink">
          <Bi text={BATCH_TEXT.item} />
        </h2>
        {items.status === 'loading' ? <p className="text-[13px] text-ink-muted">Loading items…</p> : null}
        {items.status === 'error' ? (
          <p role="alert" className="text-[13px] text-danger-700">
            {items.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => setItemsToken(value => value + 1)}>
              Retry
            </button>
          </p>
        ) : null}
        {items.status === 'live' && all.length === 0 ? <p className="text-[13px] text-ink-muted">No prepared (WIP) item yet — add one in Item Master.</p> : null}
        {all.length > TILES || term ? (
          <input
            type="search"
            aria-label="Search prepared items"
            placeholder={`${BATCH_TEXT.search[0]} · ${BATCH_TEXT.search[1]}`}
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="h-11 rounded-control border border-line-strong bg-canvas px-3 text-[15px]"
          />
        ) : null}
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Prepared items">
          {shown.map(entry => (
            <button
              key={entry.item_id}
              type="button"
              aria-pressed={item?.item_id === entry.item_id}
              onClick={() => {
                setItem(entry);
                setPackId(null);
                changed();
              }}
              disabled={busy}
              className={`flex min-h-16 flex-col items-start justify-center rounded-control border-2 px-3 py-2 text-left ${
                item?.item_id === entry.item_id ? 'border-action bg-primary-50' : 'border-line bg-canvas hover:bg-canvas-hover'
              }`}
            >
              <span className="text-[15px] font-bold leading-5 text-ink">{entry.name}</span>
              <span className="text-[12px] text-ink-muted">
                {entry.code} · {unitLabel(entry.base_uom)}
              </span>
            </button>
          ))}
        </div>
      </div>

      {item ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-[15px] font-bold text-ink">
            <Bi text={BATCH_TEXT.quantity} />
          </h2>
          <div role="radiogroup" aria-label="Unit" className="flex flex-wrap gap-1.5">
            {[{ id: null as string | null, label: unitLabel(item.base_uom) }, ...item.packs.map(entry => ({ id: entry.id as string | null, label: entry.label }))].map(entry => (
              <button
                key={entry.id ?? 'base'}
                type="button"
                role="radio"
                aria-checked={packId === entry.id}
                onClick={() => {
                  setPackId(entry.id);
                  changed();
                }}
                disabled={busy}
                className={`min-h-10 rounded-full border px-3.5 text-[14px] font-semibold ${packId === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div className="flex items-baseline justify-between gap-3 rounded-control border border-line-strong bg-canvas-muted px-4 py-2">
            <output aria-label="Quantity" className="text-[32px] font-extrabold tabular-nums text-ink" data-testid="quantity-display">
              {quantity || '0'}
            </output>
            <span className="text-[14px] text-ink-secondary" data-testid="base-preview">
              {pack && base !== null ? `= ${formatQuantity(toDecimalString(base)).text} ${unitLabel(item.base_uom)}` : pack ? pack.label : unitLabel(item.base_uom)}
            </span>
          </div>
          {quantityError ? <p role="alert" className="text-[13px] font-medium text-danger-700">{quantityError}</p> : null}
          <Keypad
            value={quantity}
            onChange={next => {
              setQuantity(next);
              changed();
            }}
            disabled={busy}
          />
          <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink">
            <Bi text={BATCH_TEXT.note} />
            <input
              dir="auto"
              value={note}
              maxLength={NOTE_MAX + 20}
              onChange={event => {
                setNote(event.target.value);
                changed();
              }}
              disabled={busy}
              className="h-11 rounded-control border border-line-strong bg-canvas px-3 text-[15px] font-normal"
            />
            {noteError ? <span role="alert" className="font-medium text-danger-700">{noteError}</span> : null}
          </label>
        </div>
      ) : null}

      {saving.status === 'error' ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13.5px] font-medium text-danger-700">
          <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          {/* The code suffix ("403 · APPROVAL_ITEM_…") is one long word: let it wrap on a 360 px phone. */}
          <span className="min-w-0 [overflow-wrap:anywhere]">{saving.message}</span>
        </p>
      ) : null}
      <Button className="min-h-14 text-[16px]" onClick={() => void save()} loading={busy} disabled={!ready || busy}>
        {saving.status === 'error' && saving.retry ? <Bi text={BATCH_TEXT.retry} /> : <Bi text={BATCH_TEXT.save} />}
      </Button>
    </section>
  );
}

interface BatchListProps {
  kitchen: { id: string; name: string };
  sendLocation: boolean;
  mayFilter: boolean;
  token: number;
  /** From the ledger's batch link: the movement's day, and the batch to mark. */
  linkedDate: string | null;
  linkedBatch: string | null;
}

function BatchList({ kitchen, sendLocation, mayFilter, token, linkedDate, linkedBatch }: BatchListProps) {
  const today = todayKarachi();
  const start = mayFilter && linkedDate && linkedDate <= today ? linkedDate : today;
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(start);
  const [itemId, setItemId] = useState('');
  const [reversing, setReversing] = useState<BatchRow | null>(null);
  const query = {
    ...(sendLocation ? { location_id: kitchen.id } : {}),
    date_from: mayFilter ? from : today,
    date_to: mayFilter ? to : today,
    ...(mayFilter && itemId ? { item_id: itemId } : {}),
  };
  const key = `${JSON.stringify(query)}:${token}`;
  const load = useCallback((cursor: string | null) => listBatches({ ...(JSON.parse(key.slice(0, key.lastIndexOf(':'))) as typeof query), limit: 50, cursor }), [key]);
  const { state, loadMore, retry, patch } = usePagedList<BatchRow>(key, load, describeBatchError);
  const rows = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);
  const itemOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) seen.set(row.item.id, row.item.name);
    return [...seen];
  }, [rows]);
  const isToday = from === today && to === today;

  return (
    <section aria-label="Batches list" className="flex flex-col gap-2">
      <h2 className="text-[15px] font-bold text-ink">
        {isToday ? <Bi text={BATCH_TEXT.today} /> : `${from} – ${to}`} · {kitchen.name}
      </h2>
      {mayFilter ? (
        <div className="flex flex-wrap items-end gap-2 text-[12.5px]">
          <label className="flex flex-col gap-0.5 font-semibold text-ink">
            From
            <input type="date" value={from} max={to} onChange={event => setFrom(event.target.value || today)} className="h-9 rounded-control border border-line-strong px-2" />
          </label>
          <label className="flex flex-col gap-0.5 font-semibold text-ink">
            To
            <input type="date" value={to} min={from} onChange={event => setTo(event.target.value || today)} className="h-9 rounded-control border border-line-strong px-2" />
          </label>
          <label className="flex flex-col gap-0.5 font-semibold text-ink">
            Item
            <select aria-label="Item filter" value={itemId} onChange={event => setItemId(event.target.value)} className="h-9 rounded-control border border-line-strong px-2">
              <option value="">All items</option>
              {itemOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {state.status === 'loading' ? <LoadingState label="Loading batches…" rows={3} /> : null}
      {state.status === 'error' ? <ErrorState title="Couldn't load batches" message={state.message} onRetry={retry} /> : null}
      {state.status === 'live' && rows.length === 0 ? <p className="rounded-card border border-line bg-canvas px-4 py-6 text-center text-[13px] text-ink-muted">No batch recorded yet.</p> : null}
      {rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas">
          {rows.map(row => (
            <li
              key={row.id}
              className={`flex items-start gap-3 px-3 py-2.5 ${row.batch_number === linkedBatch ? 'bg-primary-50' : ''}`}
              aria-current={row.batch_number === linkedBatch ? 'true' : undefined}
              data-testid={`batch-${row.batch_number}`}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[14px] font-bold text-ink">{row.batch_number}</span>
                  {row.kind === 'REVERSAL' ? <Badge tone="danger">Reversal of {row.reversal_of?.batch_number}</Badge> : null}
                  {row.reversed_by ? <Badge tone="neutral">Reversed by {row.reversed_by.batch_number}</Badge> : null}
                </span>
                <span className={`text-[14px] text-ink ${row.reversed_by ? 'line-through' : ''}`}>
                  {row.kind === 'REVERSAL' ? '−' : ''}
                  {formatQuantity(row.quantity).text} {row.pack_label ?? unitLabel(row.item.base_uom)} {row.item.name}
                  {row.pack_label ? <span className="text-ink-muted"> (= {formatQuantity(row.quantity_base).text} {unitLabel(row.item.base_uom)})</span> : null}
                </span>
                <span className="text-[12px] text-ink-muted">
                  {formatTime(row.created_at)} · {row.recorded_by.name}
                  {mayFilter && !isToday ? ` · ${row.business_date}` : ''}
                </span>
                {row.note ? (
                  <span dir="auto" className="text-[12.5px] text-ink-secondary">
                    {row.note}
                  </span>
                ) : null}
                {row.reason ? (
                  <span dir="auto" className="text-[12.5px] text-ink-secondary">
                    {BATCH_TEXT.reason[0]}: {row.reason}
                  </span>
                ) : null}
              </div>
              {row.can_reverse ? (
                <Button size="sm" variant="secondary" className="min-h-10" onClick={() => setReversing(row)} aria-label={`Reverse ${row.batch_number}`}>
                  {BATCH_TEXT.reverse[0]}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="batches" state={state.more} onLoadMore={loadMore} /> : null}
      {reversing ? (
        <ReverseBatchDialog
          batch={reversing}
          onClose={() => setReversing(null)}
          onReversed={reversal => {
            setReversing(null);
            patch(current => [
              reversal,
              ...current.map(row =>
                row.id === reversing.id
                  ? { ...row, can_reverse: false, reversed_by: { id: reversal.id, batch_number: reversal.batch_number, at: reversal.created_at, by_name: reversal.recorded_by.name } }
                  : row,
              ),
            ]);
          }}
        />
      ) : null}
    </section>
  );
}

/** 7.3: a wrong batch is taken back as a whole with a reason (3 … 200); never edited or deleted. */
export function ReverseBatchDialog({ batch, onClose, onReversed }: { batch: BatchRow; onClose: () => void; onReversed: (reversal: BatchRow) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState<{ key: string; reason: string } | null>(null);
  const reasonError = freeTextError(reason, 'Reason', 3, NOTE_MAX, true);

  async function submit() {
    if (reasonError) {
      setError(reasonError);
      return;
    }
    const text = cleanFreeText(reason);
    const current = attempt && attempt.reason === text ? attempt : { key: newIdempotencyKey(), reason: text };
    setAttempt(current);
    setBusy(true);
    setError(undefined);
    try {
      onReversed(await reverseBatch(batch.id, { reason: text }, current.key));
    } catch (failure) {
      setError(describeBatchError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Reverse ${batch.batch_number}`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} loading={busy}>
            {BATCH_TEXT.reverse[0]}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] text-ink">
          Takes back {formatQuantity(batch.quantity).text} {batch.pack_label ?? unitLabel(batch.item.base_uom)} {batch.item.name} at {batch.location.name}. Then enter the correct
          quantity as a new batch.
        </p>
        <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink">
          <Bi text={BATCH_TEXT.reason} />
          <textarea
            data-autofocus
            dir="auto"
            rows={2}
            value={reason}
            maxLength={NOTE_MAX + 20}
            onChange={event => setReason(event.target.value)}
            className="rounded-control border border-line-strong px-3 py-2 text-[15px] font-normal"
          />
        </label>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700 [overflow-wrap:anywhere]">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
