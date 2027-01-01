import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, Input, LoadingState, LoadMore, Modal, Select, useToast } from '../../../design-system/components';
import { BanknoteIcon, DownloadIcon, EyeIcon, LockIcon, PencilIcon, PrinterIcon, XIcon } from '../../../design-system/icons';
import { ApiError, saveDownload } from '../../../lib/api-client';
import { formatDateTime, formatTime, karachiDayKey } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { useDebouncedValue } from '../../../lib/paging';
import { downloadOrdersCsv, getDeliveryCounts, listDeliveryRows, setPlannedRider, type OrderListFilters } from '../api';
import { describePosError } from '../messages';
import { billNumberText, formatMoney } from '../money';
import { orderHandle, PaymentBadge, PendingApprovalBadge } from '../order/shared';
import { planOptions } from '../riders/RiderAreaDialog';
import { localDayRange, MAX_RANGE_MS, rangeErrors, rangeQuery, todayRange, type LocalRange } from '../time-range';
import type { BusinessDay, DeliveryArea, DeliveryCounts, DeliveryListRow, DeliveryStep, KitchenStep, PaymentMethod, PosOrderRow, RiderRow } from '../types';
import { BulkPaymentDialog } from './BulkPaymentDialog';
import type { BulkItem, PayWay } from './bulk-payment';
import { ColumnChooser, usePersistedColumns, type ChoosableColumn } from './ColumnChooser';
import { Clock, Minutes, timesOf } from './delivery-times';
import { useMarkDelivered } from './delivered';
import { OrderListPrint } from './OrderListPrint';
import { billPrintAllowed, billPrintNode, dueOffered, editable, PrintPages, receivable, riderAssignable, riderSlipNode, useOrderPrints, useRiderSlipPrint } from './order-actions';
import { useOrderList } from './use-order-list';

/**
 * UI Counter 5 — the Delivery orders table (docs/engineering/ui-counter-5-delivery-table-contract.md; owner PKQ-335 /
 * 336 / 337): the Counter's Delivery tab as one row per order: filters, status chips with counts, search, the rider
 * chosen on the row (the existing "Rider tay" plan) and handed over (the existing hand-over dialog), the times, and
 * the row's buttons — each one the existing action with its existing permission; the server checks them all again.
 * Replaces the cards of Mahir 2.7. Live POS_ORDER / POS_RIDER rows re-read the first page, the totals and the chips.
 */
export const DELIVERY_COLUMNS_KEY = 'pos.delivery_orders.columns';
const PAGE_SIZES = [50, 100, 200] as const;
/** Cancelled and written-off orders are not in this table (Orders → Cancelled has them). */
const SHOWN_STATES = ['UNPAID', 'APPROVAL_PENDING', 'WITH_RIDER', 'PAID'] as const;

type ColumnId = 'bill' | 'user' | 'customer' | 'rider' | 'ot' | 'iht' | 'rot' | 'dt' | 'sos' | 'adt' | 'ret' | 'rtt' | 'rat' | 'gt';
interface Column extends ChoosableColumn<ColumnId> {
  /** What the short name means (under it, and as the title). */
  note?: string;
  align?: 'center' | 'right';
}
/** The owner's names and meanings (2026-12-30 19:03 to 19:24). */
export const DELIVERY_COLUMNS: readonly Column[] = [
  { id: 'bill', label: 'Bill / order', default: true },
  { id: 'user', label: 'User', default: true },
  { id: 'customer', label: 'Customer detail', default: true },
  { id: 'rider', label: 'Rider', default: true },
  { id: 'ot', label: 'O.T', note: 'order time', align: 'center', default: true },
  { id: 'iht', label: 'I.H.T', note: 'in-house', align: 'center', default: true },
  { id: 'rot', label: 'R.O.T', note: 'rider out', align: 'center', default: true },
  { id: 'dt', label: 'D.T', note: 'delivery', align: 'center', default: true },
  { id: 'sos', label: 'S.O.S', note: 'speed', align: 'center', default: true },
  { id: 'adt', label: 'A.D.T', note: 'target, clock', align: 'center', default: true },
  { id: 'ret', label: 'R.E.T', note: 'rider enter', align: 'center', default: true },
  { id: 'rtt', label: 'R.T.T', note: 'total', align: 'center', default: true },
  { id: 'rat', label: 'R.A.T', note: 'average', align: 'center', default: true },
  { id: 'gt', label: 'G.T', note: 'total Rs', align: 'right', default: true },
];

const KITCHEN: Record<KitchenStep, { label: string; tone: string }> = {
  PROCESSING: { label: 'Processing', tone: 'border-transparent bg-[#c2410c] text-white' },
  READY: { label: 'Ready', tone: 'border-transparent bg-[#7b2cbf] text-white' },
  ITEM_UPDATE: { label: 'Item update', tone: 'border-transparent bg-[#f2a900] text-[#212529]' },
  SERVED: { label: 'Served', tone: 'border-transparent bg-[#1864ab] text-white' },
  PARTIAL: { label: 'Partially served', tone: 'border-transparent bg-[#0b7285] text-white' },
};
const DELIVERY: Record<DeliveryStep, { label: string; tone: string }> = {
  AWAITING_RIDER: { label: 'Awaiting rider', tone: 'border-transparent bg-[#ffe8a3] text-[#212529]' },
  RIDER_ASSIGNED: { label: 'Rider assigned', tone: 'border-transparent bg-[#fbd0df] text-[#212529]' },
  NOT_HANDED_OVER: { label: 'Not handed over', tone: 'border-info-600 bg-canvas text-info-700' },
  HANDED_OVER: { label: 'Handed over', tone: 'border-transparent bg-[#d0d6f7] text-[#212529]' },
  NOT_DELIVERED: { label: 'Not delivered', tone: 'border-success-600 bg-canvas text-success-700' },
  DELIVERED: { label: 'Delivered', tone: 'border-transparent bg-[#cdebd3] text-[#212529]' },
  NOT_ENTERED: { label: 'Not entered', tone: 'border-line-strong bg-canvas text-ink' },
  ENTERED: { label: 'Entered', tone: 'border-transparent bg-[#bfe5ea] text-[#212529]' },
  PAID: { label: 'Paid', tone: 'border-transparent bg-[#4c7a0b] text-white' },
};
const PILL = 'inline-flex items-center whitespace-nowrap rounded-full border font-bold';
const KITCHEN_ORDER = Object.keys(KITCHEN) as KitchenStep[];
const DELIVERY_ORDER = Object.keys(DELIVERY) as DeliveryStep[];

/** A rider receipt takes at most 50 orders; the same limit for a bulk print (each print is recorded). */
const BULK_MAX = 50;
type Bulk = { kind: 'DELIVER' } | { kind: 'PAY'; items: BulkItem[]; skipped: number; print: boolean };

const DATE_KINDS = [
  { value: 'ORDER', label: 'Order date' },
  { value: 'RIDER_OUT', label: 'Rider out date' },
  { value: 'DELIVERED', label: 'Delivered date' },
  { value: 'PAID', label: 'Payment date' },
];

/** Not offered without pos.rider.view. */
const RIDER_DATES = new Set(['RIDER_OUT', 'DELIVERED']);
const RIDER_STEPS = new Set<DeliveryStep>(['DELIVERED', 'NOT_DELIVERED', 'ENTERED', 'NOT_ENTERED']);

interface Draft {
  /** Null: the opening range (today), which moves on by itself at midnight; else the dates the user chose. */
  range: LocalRange | null;
  dateOf: string;
  user: string;
  rider: string;
  area: string;
  customer: string;
}

/**
 * The first range: today, from the open business day's start when that was earlier (an order of 23:50 must not leave
 * the list at midnight), never longer than the server's 31 days.
 */
export function openingRange(day: Pick<BusinessDay, 'status' | 'opened_at'> | null, now: Date = new Date()): LocalRange {
  const today = todayRange(now);
  if (day?.status !== 'OPEN') return today;
  const from = `${karachiDayKey(new Date(day.opened_at))}T00:00`;
  return from < today.from && Date.parse(`${today.to}Z`) - Date.parse(`${from}Z`) < MAX_RANGE_MS - 60_000 ? { from, to: today.to } : today;
}
const EMPTY: Draft = { range: null, dateOf: 'ORDER', user: '', rider: '', area: '', customer: '' };

/** Today's date in Karachi by the server's clock; changes at midnight while the table is open. */
function useKarachiDay(offsetMs: number): string {
  const read = () => karachiDayKey(new Date(Date.now() + offsetMs));
  const [key, setKey] = useState(read);
  useEffect(() => {
    const timer = setInterval(() => setKey(karachiDayKey(new Date(Date.now() + offsetMs))), 10_000);
    return () => clearInterval(timer);
  }, [offsetMs]);
  return key;
}

/** The day before the range's first day. */
function previousDay(range: LocalRange): LocalRange {
  const day = new Date(`${range.from.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return localDayRange(karachiDayKey(new Date(Date.now() - 86_400_000)));
  day.setUTCDate(day.getUTCDate() - 1);
  return localDayRange(day.toISOString().slice(0, 10));
}

/** Where the row stands, for its colour: back, delivered, out, rider named, waiting. */
function rowTone(row: DeliveryListRow): string {
  if (row.back_at) return 'border-l-[#0b7285] bg-canvas';
  if (row.delivered_at) return 'border-l-success-600 bg-success-50';
  if (row.rider_id) return 'border-l-info-600 bg-info-50';
  if (row.planned_rider_id) return 'border-l-[#d6336c] bg-[color-mix(in_srgb,#d6336c_12%,var(--color-canvas))]';
  return 'border-l-warning-600 bg-warning-50';
}

export function DeliveryOrders({
  day,
  offsetMs,
  riders,
  areas,
  canExport,
  canReprint,
  print,
  receiptText,
  canPlanRider,
  onHandOver,
  onReturn,
  canMarkDelivered,
  canPay,
  methods,
  hasShift,
  onPaid,
  onPay,
  onReceive,
  onView,
  onEdit,
  canCancel,
  onDue,
}: {
  day: BusinessDay | null;
  offsetMs: number;
  /** Null without pos.rider.view (no rider names, filter or select). */
  riders: readonly RiderRow[] | null;
  areas: readonly DeliveryArea[];
  /** `pos.report.view`: the CSV file. */
  canExport: boolean;
  canReprint: boolean;
  print: (node: ReactNode) => void;
  receiptText: { header: string | null; footer: string | null };
  /** `pos.delivery.handover` with `pos.rider.view`: the rider select (the plan). */
  canPlanRider: boolean;
  /** The existing hand-over dialog, the row's rider preselected. */
  onHandOver?: ((row: PosOrderRow) => void) | undefined;
  canMarkDelivered: boolean;
  /** `pos.payment.take` and an open shift: the payment of an order not with a rider. */
  canPay: boolean;
  /** The branch's payment methods and the caller's open shift, for the bulk payment. */
  methods: readonly PaymentMethod[];
  hasShift: boolean;
  onPaid: (orders: readonly PosOrderRow[], rider: RiderRow | null) => void;
  onPay: (row: PosOrderRow) => void;
  /** `pos.rider.receive`: the payment (or, paid before, the return) of an order out with a rider (the receive dialog, only this bill ticked). */
  onReceive?: ((rider: { id: string; name: string }, orderId: string) => void) | undefined;
  /** `pos.delivery.handover` with `pos.rider.view`: the window "Rider wapas" (UI Counter 8). */
  onReturn?: ((rider: { id: string; name: string }) => void) | undefined;
  onView: (row: PosOrderRow) => void;
  onEdit?: ((row: PosOrderRow) => void) | undefined;
  canCancel: boolean;
  /** `pos.payment.take`: the Due window (UI Counter 7). */
  onDue?: ((row: DeliveryListRow) => void) | undefined;
}) {
  const toast = useToast();
  const dayKey = useKarachiDay(offsetMs);
  const opening = useMemo(() => openingRange(day, new Date(`${dayKey}T12:00:00+05:00`)), [day, dayKey]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [applied, setApplied] = useState<Draft>(draft);
  const [showErrors, setShowErrors] = useState(false);
  const [kitchen, setKitchen] = useState<KitchenStep | null>(null);
  const [step, setStep] = useState<DeliveryStep | null>(null);
  const [search, setSearch] = useState('');
  const find = useDebouncedValue(search.trim(), 400);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [columns, setColumns] = usePersistedColumns(DELIVERY_COLUMNS_KEY, DELIVERY_COLUMNS);
  const [downloading, setDownloading] = useState(false);
  const [printing, setPrinting] = useState<{ id: number; at: string } | null>(null);
  const [planning, setPlanning] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState<Bulk | null>(null);
  const [bulkPrinting, setBulkPrinting] = useState(false);
  const prints = useOrderPrints(print);
  const printRiderSlip = useRiderSlipPrint(print, receiptText);

  const range = applied.range ?? opening;
  const filters = useMemo<OrderListFilters>(
    () => ({
      ...rangeQuery(range),
      order_type: ['DELIVERY', 'MARKET_DELIVERY'],
      payment_state: [...SHOWN_STATES],
      date_of: applied.dateOf === 'ORDER' ? undefined : (applied.dateOf as OrderListFilters['date_of']),
      placed_by: applied.user || undefined,
      assigned_rider_id: applied.rider || undefined,
      area_id: applied.area || undefined,
      customer: applied.customer.trim() || undefined,
      find: find || undefined,
      kitchen_step: kitchen ?? undefined,
      delivery_step: step ?? undefined,
    }),
    [applied, range, find, kitchen, step],
  );
  const { list, summary, refresh, people, version } = useOrderList<DeliveryListRow>(filters, listDeliveryRows, pageSize);
  // A hand-over, a Delivered or a receipt also changes the rider's row.
  useLiveRows('POS_RIDER', { onData: refresh, onReset: refresh });

  const [counts, setCounts] = useState<DeliveryCounts | null>(null);
  useEffect(() => {
    let ignore = false;
    getDeliveryCounts(filters).then(
      data => !ignore && setCounts(data),
      () => !ignore && setCounts(null),
    );
    return () => {
      ignore = true;
    };
  }, [filters, version]);

  const patchRow = (id: string, change: Partial<DeliveryListRow>) => list.patch(rows => rows.map(row => (row.id === id ? { ...row, ...change } : row)));
  const deliver = useMarkDelivered(handover => patchRow(handover.order_id, { delivered_at: handover.delivered_at }));

  const shownRange = draft.range ?? opening;
  const errors = rangeErrors(shownRange);
  function apply(next: Draft) {
    setDraft(next);
    setApplied(next);
    setShowErrors(false);
  }
  function show(event: FormEvent) {
    event.preventDefault();
    if (Object.keys(errors).length > 0) setShowErrors(true);
    else apply(draft);
  }
  function clear() {
    apply(EMPTY);
    setKitchen(null);
    setStep(null);
    setSearch('');
  }
  const setRange = (change: Partial<LocalRange>) => setDraft(current => ({ ...current, range: { ...shownRange, ...change } }));
  const set = (name: Exclude<keyof Draft, 'range'>, value: string) => setDraft(current => ({ ...current, [name]: value }));

  async function planRider(row: DeliveryListRow, riderId: string) {
    setPlanning(row.id);
    const nameOf = (id: string | null) => riders?.find(rider => rider.id === id)?.name ?? null;
    try {
      const answer = await setPlannedRider(row.id, { rider_id: riderId || null, expected_rider_id: row.planned_rider_id ?? null });
      patchRow(row.id, { planned_rider_id: answer.planned_rider_id ?? null, planned_rider_name: nameOf(answer.planned_rider_id ?? null), live_version: answer.live_version });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PLANNED_RIDER_CHANGED') {
        const now = typeof error.details?.planned_rider_id === 'string' ? error.details.planned_rider_id : null;
        patchRow(row.id, { planned_rider_id: now, planned_rider_name: nameOf(now) });
      }
      toast.error({ title: `Couldn't set the rider of ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setPlanning(null);
    }
  }

  async function downloadCsv() {
    setDownloading(true);
    try {
      saveDownload(await downloadOrdersCsv(filters));
    } catch (error) {
      toast.error({ title: "Couldn't download the CSV", detail: describePosError(error) });
    } finally {
      setDownloading(false);
    }
  }
  const donePrinting = useCallback(() => setPrinting(null), []);
  // The server refuses these without pos.rider.view (the delivered time is hidden on the row).
  const deliverySteps = riders ? DELIVERY_ORDER : DELIVERY_ORDER.filter(id => !RIDER_STEPS.has(id));
  const visible = DELIVERY_COLUMNS.filter(column => columns.has(column.id));

  function riderCell(row: DeliveryListRow): ReactNode {
    if (row.rider_id) {
      return (
        <span className="flex flex-col">
          <span className="font-bold text-ink">{row.rider_name ?? 'With a rider'}</span>
          {row.rider_phone ? <span className="text-[11px] text-ink-secondary">{row.rider_phone}</span> : null}
        </span>
      );
    }
    if (!canPlanRider || !riders) return <span className="text-ink-secondary">{row.planned_rider_name ?? '—'}</span>;
    const ready = riderAssignable(row) && Boolean(row.planned_rider_id);
    return (
      <span className="flex w-[136px] flex-col gap-1">
        <select
          aria-label={`Rider: ${orderHandle(row)}`}
          value={row.planned_rider_id ?? ''}
          disabled={planning !== null}
          onChange={event => void planRider(row, event.target.value)}
          className="h-7 w-full rounded-control border border-line-strong bg-canvas px-1.5 text-[12px] text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          {planOptions(riders, row.planned_rider_id).map(option => (
            <option key={option.value} value={option.value}>
              {option.value === '' ? 'Select rider' : option.label}
            </option>
          ))}
        </select>
        {onHandOver ? (
          <button
            type="button"
            disabled={!ready}
            title={ready ? undefined : row.planned_rider_id ? 'This order cannot be handed over now' : 'Select a rider first'}
            onClick={() => onHandOver(row)}
            aria-label={`Handover: ${orderHandle(row)}`}
            className="pos-3d h-6 w-full rounded-control border border-danger-600 bg-danger-50 text-[11.5px] font-bold text-danger-700 disabled:border-line disabled:bg-canvas-muted disabled:text-ink-muted disabled:shadow-none"
          >
            Handover ✓
          </button>
        ) : null}
      </span>
    );
  }

  const open = (label: string) => <span className={`${PILL} border-line-strong bg-canvas px-2 py-px text-[10.5px] text-ink-secondary`}>{label}</span>;

  const smallButton = (text: string, label: string, onClick: () => void, tone: string) => (
    <button type="button" onClick={onClick} aria-label={label} className={`pos-3d h-6 whitespace-nowrap rounded-control border bg-canvas px-2 text-[11px] font-bold ${tone}`}>
      {text}
    </button>
  );

  function cell(row: DeliveryListRow, id: ColumnId): ReactNode {
    const times = timesOf(row);
    switch (id) {
      case 'bill':
        return (
          <span className="flex flex-col">
            <span className="font-bold">{row.bill_number === null ? '—' : billNumberText(row, 'B-')}</span>
            <span className="text-[11px] text-ink-secondary">#{row.order_number}</span>
          </span>
        );
      case 'user':
        return <span className="block max-w-[96px] whitespace-normal">{printText(row, id)}</span>;
      case 'customer':
        return (
          <span className="flex max-w-[220px] flex-col whitespace-normal">
            <span className="font-bold">{row.customer_name ?? '—'}</span>
            {row.customer_phone ? <span>{row.customer_phone}</span> : null}
            <span className="text-[11px] leading-tight text-ink-secondary">{[row.delivery_address, row.area_name].filter(Boolean).join(' · ')}</span>
          </span>
        );
      case 'rider':
        return riderCell(row);
      case 'iht':
        return times.known ? <Minutes from={row.created_at} to={row.handed_at ?? times.end} offsetMs={offsetMs} /> : '—';
      case 'rot':
        return (
          <span className="flex flex-col items-center gap-1">
            <span className={`${PILL} px-2 py-px text-[10.5px] ${KITCHEN[row.kitchen_step].tone}`}>{KITCHEN[row.kitchen_step].label}</span>
            {row.handed_at ? <span className="font-bold">{formatTime(row.handed_at)}</span> : times.known ? open('Not handed over') : '—'}
          </span>
        );
      case 'dt': {
        if (row.delivered_at) return <span className="font-bold">{formatTime(row.delivered_at)}</span>;
        const handoverId = row.handover_id;
        if (canMarkDelivered && handoverId && row.handover_status === 'OUT' && !row.back_at) {
          return (
            <button
              type="button"
              disabled={deliver.busyId !== null}
              onClick={() => void deliver.mark(handoverId, orderHandle(row))}
              aria-label={`Delivered: ${orderHandle(row)}`}
              className="pos-3d h-6 whitespace-nowrap rounded-control border border-success-600 bg-canvas px-2 text-[11px] font-bold text-success-700"
            >
              Delivered ✓
            </button>
          );
        }
        return times.known ? open('Not delivered') : '—';
      }
      case 'sos':
        return times.known ? <Minutes from={row.created_at} to={times.end} offsetMs={offsetMs} /> : '—';
      case 'adt':
        return times.known ? (
          <span className="flex flex-col items-center gap-0.5">
            <span className="text-[11px]">{row.target_minutes === null ? '—' : `${row.target_minutes} min`}</span>
            <Clock from={row.handed_at ?? row.created_at} to={times.end} target={row.target_minutes} offsetMs={offsetMs} />
          </span>
        ) : (
          '—'
        );
      case 'ret': {
        const back = row.back_at ? <span className="font-bold">{formatTime(row.back_at)}</span> : null;
        if (row.handover_status === 'OUT' && row.rider_id) {
          const rider = { id: row.rider_id, name: row.rider_name ?? 'Rider' };
          if (!back && onReturn) return smallButton('Rider wapas ✓', `Rider wapas: ${rider.name}, ${orderHandle(row)}`, () => onReturn(rider), 'border-info-700 text-info-700');
          // Paid before he left: nothing to collect, but his slip still ends with the receive dialog (Rs 0).
          if (row.payment_state === 'PAID' && onReceive) {
            return (
              <span className="inline-flex flex-col items-center gap-1">
                {back}
                {smallButton('Rider enter ✓', `Rider enter: ${orderHandle(row)}`, () => onReceive(rider, row.id), 'border-line-strong text-ink')}
              </span>
            );
          }
        }
        if (back) return back;
        // He brought nothing for it: the customer owes it, or paid it himself since.
        if (row.handover_status === 'DUE') return row.in_due_since ? open('Due') : '—';
        return times.known ? open('Not entered') : '—';
      }
      case 'rtt':
        return row.handed_at && (row.back_at || row.handover_status !== 'DUE') ? <Minutes from={row.handed_at} to={row.back_at} offsetMs={offsetMs} /> : '—';
      case 'rat':
        return row.rider_avg_minutes === null ? '—' : <span title={`${row.rider_orders ?? 0} orders`}>{row.rider_avg_minutes} min</span>;
      case 'gt':
        return <span className="text-[13px] font-extrabold">{formatMoney(row.grand_total)}</span>;
      default:
        return printText(row, id);
    }
  }

  /** How the row's money is taken: from its rider (the receive dialog's request), as a bill payment, or not at all. */
  function payWay(row: DeliveryListRow): PayWay | null {
    if (row.payment_state === 'WITH_RIDER') return onReceive && row.rider_id && row.handover_id && !row.pending_approval ? 'RIDER' : null;
    return receivable(row, canPay) ? 'BILL' : null;
  }

  function rowButtons(row: DeliveryListRow): ReactNode {
    const handle = orderHandle(row);
    const rider = row.rider_id;
    const slip = row.slip_id;
    const way = payWay(row);
    const pay = way === 'RIDER' && onReceive && rider ? () => onReceive({ id: rider, name: row.rider_name ?? 'Rider' }, row.id) : way === 'BILL' ? () => onPay(row) : null;
    return (
      <span className="inline-flex items-center gap-1">
        <RowButton label={`Cancel order: ${handle}`} tone="bg-danger-50 text-danger-700" onClick={canCancel && editable(row) ? () => onView(row) : null}>
          <XIcon className="h-4 w-4" />
        </RowButton>
        <RowButton label={`View order: ${handle}`} tone="bg-[#0c8599] text-white" onClick={() => onView(row)}>
          <EyeIcon className="h-4 w-4" />
        </RowButton>
        <RowButton label={`Edit order: ${handle}`} tone="bg-[#3b5566] text-white" onClick={onEdit && editable(row) && !row.in_due_since && row.kitchen_status !== 'DONE' ? () => onEdit(row) : null}>
          <PencilIcon className="h-4 w-4" />
        </RowButton>
        <RowButton
          label={`Print bill: ${handle}`}
          tone="bg-[#3b5566] text-white"
          onClick={
            row.payment_state === 'WITH_RIDER' && slip
              ? () => void printRiderSlip(slip, `the rider slip of ${handle}`)
              : billPrintAllowed(row, canReprint) && prints.busy === null
                ? () => void prints.printBill(row)
                : null
          }
        >
          <PrinterIcon className="h-4 w-4" />
        </RowButton>
        <RowButton label={`Make payment: ${handle}`} tone="bg-[#2b7a3b] text-white" onClick={pay}>
          <BanknoteIcon className="h-4 w-4" />
        </RowButton>
        <RowButton label={`${row.in_due_since ? 'In Due orders' : 'Due'}: ${handle}`} tone="bg-[#f2a900] text-[#212529]" onClick={onDue && dueOffered(row, true) ? () => onDue(row) : null}>
          <LockIcon className="h-4 w-4" />
        </RowButton>
      </span>
    );
  }

  const state = list.state;
  // Only ticked rows that are on the screen count: a row a filter hides is never paid, printed or marked.
  const shownRows = state.status === 'live' ? state.rows : [];
  const tickedRows = shownRows.filter(row => ticked.has(row.id));
  const toDeliver = canMarkDelivered ? tickedRows.filter(row => row.handover_id && row.handover_status === 'OUT' && !row.delivered_at && !row.back_at) : [];
  const toPay = tickedRows.flatMap(row => {
    // Market Delivery is paid on the partner's account only (PKQ-104): the row's own button, never cash here.
    const way = row.order_type === 'MARKET_DELIVERY' ? null : payWay(row);
    return way ? [{ row, way }] : [];
  });
  const tooMany = tickedRows.length > BULK_MAX;
  const allTicked = shownRows.length > 0 && tickedRows.length === shownRows.length;
  const tickAll = () => setTicked(allTicked ? new Set() : new Set(shownRows.map(row => row.id)));

  /** Bulk print: each ticked order's paper (its rider slip while out unpaid, one slip once), in one print job. */
  async function bulkPrint() {
    const papers = new Map<string, { label: string; make: () => Promise<ReactNode> }>();
    const problems: string[] = [];
    for (const row of tickedRows) {
      const slip = row.slip_id;
      if (row.payment_state === 'WITH_RIDER' && slip) papers.set(slip, { label: orderHandle(row), make: () => riderSlipNode(slip, receiptText) });
      else if (row.payment_state !== 'WITH_RIDER' && billPrintAllowed(row, canReprint)) papers.set(row.id, { label: orderHandle(row), make: () => billPrintNode(row) });
      else problems.push(`${orderHandle(row)}: no bill you may print`);
    }
    setBulkPrinting(true);
    const pages: ReactNode[] = [];
    for (const paper of papers.values()) {
      try {
        pages.push(await paper.make());
      } catch (error) {
        problems.push(`${paper.label}: ${describePosError(error)}`);
      }
    }
    setBulkPrinting(false);
    if (pages.length > 0) print(<PrintPages pages={pages} />);
    if (problems.length > 0) toast.error({ title: `${problems.length} not printed`, detail: problems.join(' · ') });
  }
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading delivery orders…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the delivery orders" message={state.message} onRetry={list.retry} />;
  else if (state.rows.length === 0) body = <EmptyState title="No delivery order here" message="New delivery orders appear by themselves. Or change the dates, filters or status." />;
  else {
    body = (
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-left text-[12px] tabular-nums text-ink" aria-label="Delivery orders">
          <thead className="bg-canvas-sunken text-[11.5px]">
            <tr>
              <th scope="col" className="w-8 px-2 py-1.5 text-center">
                <input type="checkbox" aria-label="Tick all orders shown" checked={allTicked} onChange={tickAll} className="h-4 w-4 accent-action" />
              </th>
              <th scope="col" className="px-2 py-1.5 text-center font-extrabold">
                Token
              </th>
              {visible.map(column => (
                <th key={column.id} scope="col" className={`whitespace-nowrap px-1.5 py-1.5 font-extrabold ${ALIGN[column.align ?? 'left']}`}>
                  {column.label}
                  {column.note ? <span className="block text-[10px] font-medium text-ink-secondary">{column.note}</span> : null}
                </th>
              ))}
              <th scope="col" className="sticky right-0 bg-canvas-sunken px-2 py-1.5 text-right font-extrabold">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {state.rows.map(row => {
              const tone = rowTone(row);
              return (
                <tr key={row.id} data-testid={`delivery-row-${row.id}`} className={`border-l-4 ${tone}`} aria-busy={planning === row.id || undefined}>
                  <td className="px-2 py-1.5 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Tick ${orderHandle(row)}`}
                      checked={ticked.has(row.id)}
                      onChange={() =>
                        setTicked(current => {
                          const next = new Set(current);
                          if (!next.delete(row.id)) next.add(row.id);
                          return next;
                        })
                      }
                      className="h-4 w-4 accent-action"
                    />
                  </td>
                  <td className="px-2 py-1.5 text-center text-[15px] font-extrabold">{row.token_no ?? '—'}</td>
                  {visible.map(column => (
                    <td key={column.id} data-column={column.id} className={`whitespace-nowrap px-1.5 py-1.5 align-middle ${ALIGN[column.align ?? 'left']}`}>
                      {cell(row, column.id)}
                    </td>
                  ))}
                  <td className={`sticky right-0 px-2 py-1.5 text-right ${tone}`}>
                    <span className="flex flex-col items-end gap-1">
                      {rowButtons(row)}
                      <PendingApprovalBadge kind={row.pending_approval} />
                      {row.in_due_since ? <PaymentBadge state={row.payment_state} due /> : null}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const field = 'h-8! text-[12px]!';
  const select = (name: Exclude<keyof Draft, 'range'>, label: string, options: { value: string; label: string }[], width: string) => (
    <div className={width}>
      <Select label={label} value={draft[name]} onChange={event => set(name, event.target.value)} options={options} className={field} />
    </div>
  );
  const all = { value: '', label: 'All' };
  const rangeText = `${formatDateTime(filters.from!)} – ${formatDateTime(filters.to!)}`;

  return (
    <div className="flex flex-col gap-2">
      <form aria-label="Delivery order filters" onSubmit={show} noValidate className="flex flex-wrap items-end gap-2 rounded-card border border-line bg-canvas px-3 py-2 shadow-card">
        {select('dateOf', 'Date type', riders ? DATE_KINDS : DATE_KINDS.filter(kind => !RIDER_DATES.has(kind.value)), 'w-[128px]')}
        <div className="w-[136px]">
          <Select
            label="Delivery status"
            value={step ?? ''}
            onChange={event => setStep((event.target.value || null) as DeliveryStep | null)}
            options={[{ value: '', label: 'All statuses' }, ...deliverySteps.map(id => ({ value: id, label: DELIVERY[id].label }))]}
            className={field}
          />
        </div>
        {select('user', 'User', [all, ...people('placed')], 'w-[124px]')}
        {riders ? select('rider', 'Rider', [all, ...riders.map(rider => ({ value: rider.id, label: rider.name }))], 'w-[130px]') : null}
        {select('area', 'Area', [all, ...areas.map(area => ({ value: area.id, label: area.name }))], 'w-[124px]')}
        <div className="w-[160px]">
          <Input label="Customer (name / phone)" value={draft.customer} maxLength={60} onChange={event => set('customer', event.target.value)} className={field} />
        </div>
        <div className="w-[166px]">
          <Input label="From" type="datetime-local" value={shownRange.from} onChange={event => setRange({ from: event.target.value })} error={showErrors ? errors.from : undefined} className={field} />
        </div>
        <div className="w-[166px]">
          <Input label="To" type="datetime-local" value={shownRange.to} onChange={event => setRange({ to: event.target.value })} error={showErrors ? errors.to : undefined} className={field} />
        </div>
        <Button type="button" size="xs" variant="secondary" onClick={() => apply({ ...draft, range: previousDay(shownRange) })}>
          Previous day
        </Button>
        <Button type="button" size="xs" variant="secondary" onClick={() => apply({ ...draft, range: null })}>
          Today
        </Button>
        <Button type="submit" size="xs">
          Show
        </Button>
        <Button type="button" size="xs" variant="secondary" onClick={clear}>
          Clear
        </Button>
      </form>

      <section aria-label="Delivery orders" className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-3 py-2.5 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[16px] font-extrabold text-ink">Delivery orders</h2>
          <span className="mr-auto text-[12px] text-ink-secondary" data-testid="delivery-total">
            {summary?.status === 'live'
              ? `${summary.data.count} orders · Rs ${formatMoney(summary.data.grand_total)} · Due Rs ${formatMoney(summary.data.due)}`
              : summary?.status === 'error'
                ? "Couldn't load the totals."
                : 'Totals loading…'}
          </span>
          <label className="flex items-center gap-1 text-[12px] text-ink">
            Show
            <select
              value={pageSize}
              onChange={event => setPageSize(Number(event.target.value))}
              className="h-7 rounded-control border border-line-strong bg-canvas px-1 text-[12px] text-ink"
              aria-label="Entries per page"
            >
              {PAGE_SIZES.map(size => (
                <option key={size}>{size}</option>
              ))}
            </select>
            entries
          </label>
          {canExport ? (
            <Button variant="secondary" size="xs" onClick={() => void downloadCsv()} loading={downloading}>
              <DownloadIcon className="h-4 w-4" /> Excel (CSV)
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => setPrinting(current => ({ id: (current?.id ?? 0) + 1, at: new Date().toISOString() }))}
            disabled={state.status !== 'live' || state.rows.length === 0}
          >
            <PrinterIcon className="h-4 w-4" /> Print / PDF
          </Button>
          <ColumnChooser columns={DELIVERY_COLUMNS} shown={columns} onChange={setColumns} />
          <input
            type="search"
            aria-label="Search delivery orders"
            placeholder="Token, bill, name, phone, address"
            value={search}
            maxLength={60}
            onChange={event => setSearch(event.target.value)}
            className="h-8 w-[230px] rounded-control border border-line-strong bg-canvas px-2.5 text-[12px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
        </div>
        <div role="group" aria-label="Ticked orders" className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] font-bold text-ink" aria-live="polite">
            {tickedRows.length === 0 ? 'Tick orders for:' : `${tickedRows.length} ticked`}
          </span>
          <Button size="xs" variant="secondary" disabled={tickedRows.length === 0 || tooMany} loading={bulkPrinting} onClick={() => void bulkPrint()}>
            Bulk print
          </Button>
          {canMarkDelivered ? (
            <Button size="xs" variant="secondary" disabled={toDeliver.length === 0 || deliver.busyId !== null} onClick={() => setBulk({ kind: 'DELIVER' })}>
              Bulk deliver{toDeliver.length > 0 ? ` (${toDeliver.length})` : ''}
            </Button>
          ) : null}
          {canPay || onReceive ? (
            <>
              <Button size="xs" disabled={toPay.length === 0 || tooMany} onClick={() => setBulk({ kind: 'PAY', items: toPay, skipped: tickedRows.length - toPay.length, print: false })}>
                Bulk payment{toPay.length > 0 ? ` (${toPay.length})` : ''}
              </Button>
              <Button size="xs" disabled={toPay.length === 0 || tooMany} onClick={() => setBulk({ kind: 'PAY', items: toPay, skipped: tickedRows.length - toPay.length, print: true })}>
                Bulk payment &amp; print
              </Button>
            </>
          ) : null}
          <Button size="xs" variant="secondary" disabled={shownRows.length === 0} onClick={tickAll}>
            {allTicked ? 'Untick all' : 'Select all'}
          </Button>
          {tooMany ? <span className="text-[12px] text-warning-700">At most {BULK_MAX} orders in one bulk print or payment.</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <Chips label="Kitchen" order={KITCHEN_ORDER} looks={KITCHEN} counts={counts} chosen={kitchen} onChoose={setKitchen} />
          <Chips label="Delivery" order={deliverySteps} looks={DELIVERY} counts={counts} chosen={step} onChoose={setStep} />
        </div>
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="orders" state={state.more} onLoadMore={list.loadMore} /> : null}
      </section>
      {prints.overlay}
      {bulk?.kind === 'DELIVER' ? (
        <Modal
          open
          size="small"
          title={`Mark ${toDeliver.length} ${toDeliver.length === 1 ? 'order' : 'orders'} delivered?`}
          onClose={() => setBulk(null)}
          footer={({ requestClose }) => (
            <>
              <Button variant="secondary" onClick={requestClose}>
                Cancel
              </Button>
              <Button
                disabled={toDeliver.length === 0}
                onClick={() => {
                  setBulk(null);
                  void deliver.markMany(toDeliver.map(row => ({ handoverId: row.handover_id!, label: orderHandle(row) })));
                }}
              >
                Delivered
              </Button>
            </>
          )}
        >
          <p className="text-[14px] text-ink">{toDeliver.map(row => orderHandle(row)).join(', ')}</p>
          <p className="mt-1 text-[13px] text-ink-secondary">The delivered time is now. No money is taken here.</p>
        </Modal>
      ) : null}
      {bulk?.kind === 'PAY' ? (
        <BulkPaymentDialog
          items={bulk.items}
          skipped={bulk.skipped}
          methods={methods}
          printAfter={bulk.print}
          print={print}
          receiptText={receiptText}
          hasShift={hasShift}
          onPaid={(orders, rider) => {
            onPaid(orders, rider);
            setTicked(current => new Set([...current].filter(id => !orders.some(order => order.id === id))));
            refresh();
          }}
          onClose={() => setBulk(null)}
        />
      ) : null}
      {printing && state.status === 'live' ? (
        <OrderListPrint
          key={printing.id}
          title="Delivery orders"
          subtitle={`${rangeText} · printed ${formatDateTime(printing.at)}`}
          columns={[{ id: 'token', label: 'Token' }, ...visible.map(column => ({ id: column.id, label: column.label, right: column.align === 'right' }))]}
          rows={state.rows}
          text={(row, id) => (id === 'token' ? String(row.token_no ?? '—') : printText(row, id as ColumnId))}
          onDone={donePrinting}
        />
      ) : null}
    </div>
  );
}

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const;

/** One icon button of a row; `onClick` null: not possible for this order or this user (shown, not pressable). */
function RowButton({ label, tone, onClick, children }: { label: string; tone: string; onClick: (() => void) | null; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={onClick === null}
      onClick={onClick ?? undefined}
      className={`pos-3d inline-flex h-7 w-7 items-center justify-center rounded-control border border-line focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-30 disabled:shadow-none ${tone}`}
    >
      {children}
    </button>
  );
}

/** A row of status chips with their counts; pressing one filters the table, pressing it again shows all. */
function Chips<Step extends KitchenStep | DeliveryStep>({
  label,
  order,
  looks,
  counts,
  chosen,
  onChoose,
}: {
  label: string;
  order: readonly Step[];
  looks: Record<Step, { label: string; tone: string }>;
  counts: DeliveryCounts | null;
  chosen: Step | null;
  onChoose: (step: Step | null) => void;
}) {
  return (
    <div role="group" aria-label={`${label} status`} className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-extrabold uppercase text-ink-secondary">{label}</span>
      {order.map(step => (
        <button
          key={step}
          type="button"
          aria-pressed={chosen === step}
          onClick={() => onChoose(chosen === step ? null : step)}
          className={`${PILL} h-6 px-2.5 text-[11.5px] ${looks[step].tone} focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
            chosen === step ? 'ring-2 ring-ink ring-offset-1' : chosen === null ? '' : 'opacity-60'
          }`}
        >
          {looks[step].label}
          {counts && counts[step] !== null ? <span className="ml-1 tabular-nums">{counts[step]}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** A cell as plain text for the print. */
function printText(row: DeliveryListRow, id: ColumnId): string {
  const { known, end } = timesOf(row);
  const between = (from: string | null, to: string | null) => (from && to ? `${Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000))} min` : '—');
  switch (id) {
    case 'bill':
      return `${row.bill_number === null ? '' : `${billNumberText(row, 'B-')} `}#${row.order_number}`;
    case 'user':
      return row.placed_by_name;
    case 'customer':
      return [row.customer_name, row.customer_phone, row.delivery_address, row.area_name].filter(Boolean).join(', ') || '—';
    case 'rider':
      return row.rider_name ?? row.planned_rider_name ?? '—';
    case 'ot':
      return formatTime(row.created_at);
    case 'iht':
      return between(row.created_at, row.handed_at ?? end);
    case 'rot':
      return row.handed_at ? formatTime(row.handed_at) : KITCHEN[row.kitchen_step].label;
    case 'dt':
      return row.delivered_at ? formatTime(row.delivered_at) : '—';
    case 'sos':
      return known ? between(row.created_at, end) : '—';
    case 'adt':
      return known ? between(row.handed_at ?? row.created_at, end) : '—';
    case 'ret':
      return row.back_at ? formatTime(row.back_at) : '—';
    case 'rtt':
      return between(row.handed_at, row.back_at);
    case 'rat':
      return row.rider_avg_minutes === null ? '—' : `${row.rider_avg_minutes} min`;
    case 'gt':
      return formatMoney(row.grand_total);
  }
}
