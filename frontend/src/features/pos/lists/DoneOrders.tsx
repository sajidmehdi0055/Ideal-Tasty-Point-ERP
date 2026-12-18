import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Button, EmptyState, ErrorState, Input, LoadingState, LoadMore, Select, useToast } from '../../../design-system/components';
import { DownloadIcon, PrinterIcon, SlidersHorizontalIcon } from '../../../design-system/icons';
import { formatDateTime, formatTime, karachiDayKey } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { usePagedList } from '../../../lib/paging';
import { ActionMenu, type ActionMenuItem } from '../../stock/components/ActionMenu';
import { downloadOrdersCsv, getOrder, getOrderSummary, listOrderRows, listShifts, type OrderListFilters } from '../api';
import { RefundDialog } from '../approvals/RefundDialog';
import { orderClosed } from '../approvals/OrderMoney';
import { describePosError, ORDER_RANGE_MESSAGE } from '../messages';
import { formatMoney, formatRs, paisaOf } from '../money';
import { ORDER_TYPES } from '../order-types';
import { ResizableHeader } from '../order/OrderBoard';
import { ORDER_TYPE_LABELS, orderHandle, PaymentBadge, PendingApprovalBadge, ReferenceNote } from '../order/shared';
import { A4Print } from '../reports/DayReportPage';
import type { OrderListSummary, OrderType, PaymentState, PosOrder, PosOrderListRow, PosOrderRow, PosStart, ShiftSummary } from '../types';
import { ColumnChooser, usePersistedColumns, type ChoosableColumn } from './ColumnChooser';
import { ItemHistoryDialog } from './ItemHistory';
import { billPrintAllowed, editable, receivable, refundOffered, riderAssignable, useOrderPrints } from './order-actions';

/**
 * Mahir parity 2.3 — Done orders (docs/requirements/mahir-parity/2.2-2.8-order-lists.md; contract
 * docs/engineering/mahir-2-order-lists-contract.md). Replaces the Counter's Order history: any time range (default
 * today, Asia/Karachi), server-side filters, `view=full` rows paged with Load more, a column chooser kept on this
 * computer, totals of every matching order (`/summary`), the CSV file (`/export.csv`, pos.report.view) and a
 * browser print (Save as PDF). Each row's Action menu holds the existing actions; Part B (2.4) adds Item history,
 * Refund (the existing refund dialog and rules, paid orders only) and Edit order (owner answer 2: only before
 * payment — the existing Add items flow; Cancel items opens the order detail's existing cancel). Live POS_ORDER rows re-read
 * the first page and the totals (debounced), merged into the rows shown — never a page reload (ADR-0021).
 */

export const DONE_ORDERS_PAGE_SIZE = 50;
export const DONE_COLUMNS_KEY = 'pos.done_orders.columns';
/** A burst of live rows gives one re-read, this long after the last. */
export const DONE_LIVE_DEBOUNCE_MS = 400;
const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
/** Asia/Karachi has no daylight saving: the offset of every local time the cashier types. */
const KARACHI_OFFSET = '+05:00';

type ColumnId =
  | 'type' | 'order' | 'bill' | 'token' | 'order_time' | 'paid_time' | 'waiter' | 'customer' | 'payment' | 'subtotal' | 'discount' | 'tax'
  | 'delivery' | 'grand_total' | 'received_by' | 'rider' | 'area' | 'table' | 'covers' | 'reference' | 'shift' | 'methods' | 'due';

export const DONE_COLUMNS: readonly ChoosableColumn<ColumnId>[] = [
  { id: 'type', label: 'Type', default: true },
  { id: 'order', label: 'Order', default: true },
  { id: 'bill', label: 'Bill', default: true },
  { id: 'token', label: 'Token', default: true },
  { id: 'order_time', label: 'Order time', default: true },
  { id: 'paid_time', label: 'Paid time', default: true },
  { id: 'waiter', label: 'Waiter', default: true },
  { id: 'customer', label: 'Customer', default: true },
  { id: 'payment', label: 'Payment', default: true },
  { id: 'subtotal', label: 'Subtotal', default: true },
  { id: 'discount', label: 'Discount', default: true },
  { id: 'tax', label: 'Tax', default: true },
  { id: 'delivery', label: 'Delivery', default: true },
  { id: 'grand_total', label: 'Grand total', default: true },
  { id: 'received_by', label: 'Received by', default: true },
  { id: 'rider', label: 'Rider', default: false },
  { id: 'area', label: 'Area', default: false },
  { id: 'table', label: 'Table', default: false },
  { id: 'covers', label: 'Covers', default: false },
  { id: 'reference', label: 'Reference', default: false },
  { id: 'shift', label: 'Shift', default: false },
  { id: 'methods', label: 'Method', default: false },
  { id: 'due', label: 'Due', default: false },
];
const MONEY_COLUMNS = new Set<ColumnId>(['subtotal', 'discount', 'tax', 'delivery', 'grand_total', 'due']);

const PAYMENT_STATE_OPTIONS: { id: PaymentState; label: string }[] = [
  { id: 'PAID', label: 'Paid' },
  { id: 'UNPAID', label: 'Unpaid' },
  { id: 'APPROVAL_PENDING', label: 'Waiting for approval' },
  { id: 'WITH_RIDER', label: 'With rider' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'WRITTEN_OFF', label: 'Written off' },
];

/** The filter form as typed (local Karachi times "2026-12-18T00:00", numbers as text). */
export interface DoneFilterDraft {
  from: string;
  to: string;
  orderTypes: OrderType[];
  paymentStates: PaymentState[];
  method: string;
  shift: string;
  customer: string;
  item: string;
  table: string;
  waiter: string;
  rider: string;
  receivedBy: string;
  placedBy: string;
  area: string;
  token: string;
  billNo: string;
  orderNo: string;
  reference: string;
}

/** Today, 00:00 to 23:59 in Asia/Karachi. */
export function todayDraft(now: Date = new Date()): DoneFilterDraft {
  const day = karachiDayKey(now);
  return {
    from: `${day}T00:00`,
    to: `${day}T23:59`,
    orderTypes: [],
    paymentStates: [],
    method: '',
    shift: '',
    customer: '',
    item: '',
    table: '',
    waiter: '',
    rider: '',
    receivedBy: '',
    placedBy: '',
    area: '',
    token: '',
    billNo: '',
    orderNo: '',
    reference: '',
  };
}

const NUMBER = /^[0-9]{1,15}$/;

/** The form's mistakes (field → message); none means it can be shown. */
export function draftErrors(draft: DoneFilterDraft): Partial<Record<keyof DoneFilterDraft, string>> {
  const errors: Partial<Record<keyof DoneFilterDraft, string>> = {};
  const from = Date.parse(`${draft.from}:00${KARACHI_OFFSET}`);
  const to = Date.parse(`${draft.to}:59${KARACHI_OFFSET}`);
  if (Number.isNaN(from)) errors.from = 'Pick a From time.';
  if (Number.isNaN(to)) errors.to = 'Pick a To time.';
  else if (!Number.isNaN(from) && (to <= from || to - from > MAX_RANGE_MS)) errors.to = ORDER_RANGE_MESSAGE;
  for (const key of ['token', 'billNo', 'orderNo'] as const) {
    if (draft[key].trim() !== '' && !NUMBER.test(draft[key].trim())) errors[key] = 'Numbers only.';
  }
  return errors;
}

/** The server filters of a valid form (to: the whole last minute). */
export function filtersOf(draft: DoneFilterDraft): OrderListFilters {
  const text = (value: string) => (value.trim() === '' ? undefined : value.trim());
  return {
    from: `${draft.from}:00${KARACHI_OFFSET}`,
    to: `${draft.to}:59.999${KARACHI_OFFSET}`,
    order_type: draft.orderTypes.length > 0 ? draft.orderTypes : undefined,
    payment_state: draft.paymentStates.length > 0 ? draft.paymentStates : undefined,
    method: text(draft.method),
    shift_id: text(draft.shift),
    customer: text(draft.customer),
    item_id: text(draft.item),
    table_id: text(draft.table),
    waiter_id: text(draft.waiter),
    rider_id: text(draft.rider),
    received_by: text(draft.receivedBy),
    placed_by: text(draft.placedBy),
    area_id: text(draft.area),
    token: text(draft.token),
    bill_no: text(draft.billNo),
    order_no: text(draft.orderNo),
    reference: text(draft.reference),
  };
}

/** How many filters besides the time range are set ("Filters (3)"). */
const TEXT_FILTERS = ['method', 'shift', 'customer', 'item', 'table', 'waiter', 'rider', 'receivedBy', 'placedBy', 'area', 'token', 'billNo', 'orderNo', 'reference'] as const;
function activeCount(draft: DoneFilterDraft): number {
  return (draft.orderTypes.length > 0 ? 1 : 0) + (draft.paymentStates.length > 0 ? 1 : 0) + TEXT_FILTERS.filter(name => draft[name].trim() !== '').length;
}

/**
 * Merges a fresh first page into the rows shown (newest created first): rows in the page are replaced or added; a
 * shown row newer than the page's last row that the page no longer has (it left the filters) is dropped; older rows
 * (later pages) stay. A last page (no next cursor) is the whole list.
 */
export function mergeFirstPage(shown: readonly PosOrderListRow[], page: readonly PosOrderListRow[], hasMore: boolean): PosOrderListRow[] {
  if (!hasMore) return [...page];
  const fresh = new Map(page.map(row => [row.id, row]));
  const boundary = page.length > 0 ? page[page.length - 1]!.created_at : null;
  const kept = shown.filter(row => !fresh.has(row.id) && boundary !== null && row.created_at < boundary);
  return [...page, ...kept];
}

interface Person {
  name: string;
  received: boolean;
  placed: boolean;
}
/** The people of some rows added to those seen before (who took the money, who placed the order). */
function notePeople(seen: ReadonlyMap<string, Person>, rows: readonly PosOrderListRow[]): ReadonlyMap<string, Person> {
  const next = new Map(seen);
  const note = (id: string, name: string, which: 'received' | 'placed') => {
    const known = next.get(id);
    next.set(id, { received: known?.received ?? false, placed: known?.placed ?? false, name, [which]: true });
  };
  for (const row of rows) {
    if (row.received_by && row.received_by_name) note(row.received_by, row.received_by_name, 'received');
    note(row.placed_by, row.placed_by_name, 'placed');
  }
  return next;
}

const plain = (value: string | null | undefined) => (value ? value : '—');
/** A discount shown as taken off ("-150"); none "0". */
const minus = (value: string) => (paisaOf(value) > 0n ? `-${formatMoney(value)}` : formatMoney(value));

/** Mahir 2.4: the refund of a paid order (absent: `start.can.refund` is null). */
export interface DoneRefund {
  mode: NonNullable<PosStart['can']['refund']>;
  hasShift: boolean;
  openDate: string | null;
  onSaved: (order: PosOrder) => void;
}

export interface DoneOrdersOptions {
  methods: readonly { id: string; name: string }[];
  tables: readonly { id: string; name: string }[];
  waiters: readonly { id: string; name: string }[];
  /** Null without pos.rider.view (no rider filter). */
  riders: readonly { id: string; name: string }[] | null;
  areas: readonly { id: string; name: string }[];
  items: readonly { id: string; name: string }[];
}

export function DoneOrders({
  options,
  carServiceEnabled = false,
  myShift,
  canListShifts,
  canExport,
  canReprint,
  print,
  canPay,
  onPay,
  onRider,
  onView,
  onEdit,
  canCancel = false,
  refund,
}: {
  options: DoneOrdersOptions;
  carServiceEnabled?: boolean;
  myShift: ShiftSummary | null;
  /** `pos.shift.manage`: every shift of the branch in the Shift filter (else only the caller's own). */
  canListShifts: boolean;
  /** `pos.report.view`: the CSV file. */
  canExport: boolean;
  /** `pos.bill.reprint` (a paid order's bill print is the counted reprint). */
  canReprint: boolean;
  print: (node: ReactNode) => void;
  /** `pos.payment.take` and an open shift. */
  canPay: boolean;
  onPay: (row: PosOrderRow) => void;
  /** `pos.delivery.handover` with `pos.rider.view` (absent otherwise). */
  onRider?: ((row: PosOrderRow) => void) | undefined;
  onView: (row: PosOrderRow) => void;
  /** `pos.order.create`: Edit order (the Add items flow; owner answer 2: only before payment). */
  onEdit?: ((row: PosOrderRow) => void) | undefined;
  /** `start.can.cancel` set: "Cancel items" opens the order detail (its existing cancel) on an unpaid order. */
  canCancel?: boolean;
  refund?: DoneRefund | undefined;
}) {
  const toast = useToast();
  const [historyOf, setHistoryOf] = useState<PosOrderListRow | null>(null);
  const [refundOf, setRefundOf] = useState<PosOrder | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [draft, setDraft] = useState<DoneFilterDraft>(() => todayDraft());
  const [applied, setApplied] = useState<DoneFilterDraft>(draft);
  const [showErrors, setShowErrors] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [columns, setColumns] = usePersistedColumns(DONE_COLUMNS_KEY, DONE_COLUMNS);
  const [downloading, setDownloading] = useState(false);
  const [printing, setPrinting] = useState<{ id: number; at: string } | null>(null);
  const prints = useOrderPrints(print);

  const filters = useMemo(() => filtersOf(applied), [applied]);
  const key = useMemo(() => JSON.stringify(filters), [filters]);
  const list = usePagedList<PosOrderListRow>(key, cursor => listOrderRows(filters, { limit: DONE_ORDERS_PAGE_SIZE, cursor }), describePosError);
  const { patch } = list;

  const [summary, setSummary] = useState<{ key: string; status: 'live'; data: OrderListSummary } | { key: string; status: 'error' } | null>(null);
  const [summaryToken, setSummaryToken] = useState(0);
  useEffect(() => {
    let ignore = false;
    getOrderSummary(filters).then(
      data => !ignore && setSummary({ key, status: 'live', data }),
      () => !ignore && setSummary(current => (current?.key === key && current.status === 'live' ? current : { key, status: 'error' })),
    );
    return () => {
      ignore = true;
    };
  }, [filters, key, summaryToken]);
  const shownSummary = summary?.key === key ? summary : null;

  // ADR-0021: a live order row re-reads the first page and the totals (debounced), merged into the rows shown.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  });
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const forFilters = filtersRef.current;
      listOrderRows(forFilters, { limit: DONE_ORDERS_PAGE_SIZE }).then(
        page => {
          if (filtersRef.current !== forFilters) return;
          patch(rows => mergeFirstPage(rows, page.rows, page.nextCursor !== null));
        },
        () => undefined, // the next live row or Dikhao brings it
      );
      setSummaryToken(value => value + 1);
    }, DONE_LIVE_DEBOUNCE_MS);
  }, [patch]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  // Received by / Placed by: the people seen in the rows read (no staff list is open to the Counter); kept across filters.
  const rows = list.state.status === 'live' ? list.state.rows : null;
  const [people, setPeople] = useState<{ from: readonly PosOrderListRow[] | null; seen: ReadonlyMap<string, Person> }>({ from: null, seen: new Map() });
  if (rows && rows !== people.from) setPeople({ from: rows, seen: notePeople(people.seen, rows) });
  const peopleOptions = (which: 'received' | 'placed') =>
    [...people.seen]
      .filter(([, entry]) => entry[which])
      .map(([id, entry]) => ({ value: id, label: entry.name }))
      .sort((a, b) => a.label.localeCompare(b.label));

  const [shifts, setShifts] = useState<ShiftSummary[]>([]);
  useEffect(() => {
    if (!canListShifts) return undefined;
    let ignore = false;
    listShifts({ limit: 50 }).then(
      page => !ignore && setShifts(page.rows),
      () => undefined,
    );
    return () => {
      ignore = true;
    };
  }, [canListShifts]);
  const shiftOptions = useMemo(() => {
    const all = new Map<string, ShiftSummary>();
    if (myShift) all.set(myShift.id, myShift);
    for (const shift of shifts) all.set(shift.id, shift);
    return [...all.values()].map(shift => ({ value: shift.id, label: `${shift.counter_name} · ${shift.cashier_name} · ${formatDateTime(shift.opened_at)}` }));
  }, [myShift, shifts]);
  const shiftName = (id: string | null) => (id ? (shiftOptions.find(option => option.value === id)?.label ?? 'Shift') : '—');

  const errors = draftErrors(draft);
  function show(event?: FormEvent) {
    event?.preventDefault();
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    setApplied(draft);
  }
  function clear() {
    const fresh = todayDraft();
    setDraft(fresh);
    setApplied(fresh);
    setShowErrors(false);
  }

  async function downloadCsv() {
    setDownloading(true);
    try {
      const { blob, filename } = await downloadOrdersCsv(filters);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) {
      toast.error({ title: "Couldn't download the CSV", detail: describePosError(error) });
    } finally {
      setDownloading(false);
    }
  }
  const donePrinting = useCallback(() => setPrinting(null), []);

  const visible = DONE_COLUMNS.filter(column => columns.has(column.id));
  const typeChoices = ORDER_TYPES.filter(type => type !== 'CAR_SERVICE' || carServiceEnabled || draft.orderTypes.includes('CAR_SERVICE'));
  const rangeText = `${formatDateTime(filters.from!)} – ${formatDateTime(filters.to!)}`;
  const count = shownSummary?.status === 'live' ? shownSummary.data.count : null;

  function cell(row: PosOrderListRow, id: ColumnId): ReactNode {
    switch (id) {
      case 'type':
        return <Badge tone="info">{ORDER_TYPE_LABELS[row.order_type]}</Badge>;
      case 'order':
        return (
          <span className="flex flex-col">
            <span className="font-bold text-ink">#{row.order_number}</span>
            <ReferenceNote type={row.order_type} reference={row.order_reference} />
          </span>
        );
      case 'bill':
        return row.bill_number !== null ? `B-${row.bill_number}` : '—';
      case 'token':
        return orderHandle(row);
      case 'order_time':
        return formatTime(row.created_at);
      case 'paid_time':
        return row.paid_at ? formatTime(row.paid_at) : '—';
      case 'waiter':
        return plain(row.waiter_name);
      case 'customer':
        return plain(row.customer_name);
      case 'payment':
        return (
          <span className="flex flex-wrap items-center gap-1">
            <PaymentBadge state={row.payment_state} riderName={row.rider_name ?? undefined} />
            <PendingApprovalBadge kind={row.pending_approval} />
          </span>
        );
      case 'subtotal':
        return formatMoney(row.subtotal);
      case 'discount':
        return minus(row.discount_total);
      case 'tax':
        return formatMoney(row.tax_amount);
      case 'delivery':
        return formatMoney(row.delivery_charge);
      case 'grand_total':
        return <span className="font-bold text-ink">{formatMoney(row.grand_total)}</span>;
      case 'due':
        return formatMoney(row.due);
      case 'received_by':
        return plain(row.received_by_name);
      case 'rider':
        return plain(row.rider_name);
      case 'area':
        return plain(row.area_name);
      case 'table':
        return plain(row.table_name);
      case 'covers':
        return row.covers ?? '—';
      case 'reference':
        return plain(row.order_reference);
      case 'shift':
        return shiftName(row.shift_id);
      case 'methods':
        return row.payment_methods.length > 0 ? row.payment_methods.join(', ') : '—';
    }
  }

  function total(id: ColumnId, data: OrderListSummary): ReactNode {
    switch (id) {
      case 'subtotal':
        return formatMoney(data.subtotal);
      case 'discount':
        return minus(data.discount_total);
      case 'tax':
        return formatMoney(data.tax_amount);
      case 'delivery':
        return formatMoney(data.delivery_charge);
      case 'grand_total':
        return formatMoney(data.grand_total);
      case 'due':
        return formatMoney(data.due);
      default:
        return null;
    }
  }

  function actions(row: PosOrderListRow): ActionMenuItem[] {
    const items: ActionMenuItem[] = [{ label: 'View', onSelect: () => onView(row) }];
    if (billPrintAllowed(row, canReprint)) items.push({ label: 'Bill print', onSelect: () => void prints.printBill(row) });
    items.push({ label: 'Kitchen slip (KOT)', onSelect: () => void prints.printKitchenSlip(row) });
    if (receivable(row, canPay)) items.push({ label: 'Receive bill', onSelect: () => onPay(row) });
    if (onRider && riderAssignable(row)) items.push({ label: 'Rider chunein', onSelect: () => onRider(row) });
    items.push({ label: 'Item history', onSelect: () => setHistoryOf(row) });
    if (refund && refundOffered(row)) items.push({ label: refund.mode === 'DIRECT' ? 'Refund' : 'Ask for refund', onSelect: () => void openRefund(row) });
    if (onEdit && editable(row) && row.kitchen_status !== 'DONE') items.push({ label: 'Edit order', onSelect: () => onEdit(row) });
    if (canCancel && editable(row)) items.push({ label: 'Cancel items', onSelect: () => onView(row) });
    return items;
  }

  /** The refund dialog needs the whole order (its bill and what is still refundable). */
  async function openRefund(row: PosOrderListRow) {
    setOpening(row.id);
    try {
      const order = await getOrder(row.id);
      if (order.payment_state !== 'PAID' || orderClosed(order) || paisaOf(order.figures.refundable) <= 0n) {
        toast.error({ title: `Nothing left to refund on ${orderHandle(row)}` });
      } else if (order.approval_request?.status === 'PENDING') {
        toast.error({ title: `A request is waiting on ${orderHandle(row)}`, detail: 'Open the order to see it.' });
      } else setRefundOf(order);
    } catch (error) {
      toast.error({ title: `Couldn't load ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setOpening(null);
    }
  }

  let body;
  if (list.state.status === 'loading') body = <LoadingState label="Loading orders…" rows={5} />;
  else if (list.state.status === 'error') body = <ErrorState title="Couldn't load the orders" message={list.state.message} onRetry={list.retry} />;
  else if (list.state.rows.length === 0) body = <EmptyState title="No order matches" message="Change the dates or filters, then press Dikhao." />;
  else {
    const rowsShown = list.state.rows;
    body = (
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full border-collapse text-left text-[13px]" aria-label="Done orders">
          <thead className="bg-canvas-sunken">
            <tr>
              {visible.map(column => (
                <ResizableHeader key={column.id} align={MONEY_COLUMNS.has(column.id) ? 'right' : 'left'}>
                  {column.label}
                </ResizableHeader>
              ))}
              <ResizableHeader align="right">Actions</ResizableHeader>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rowsShown.map(row => (
              <tr key={row.id} data-testid={`done-row-${row.id}`} className="hover:bg-canvas-hover" aria-busy={prints.busy?.endsWith(row.id) || opening === row.id || undefined}>
                {visible.map(column => (
                  <td
                    key={column.id}
                    className={`whitespace-nowrap px-3 py-2 align-middle text-ink ${MONEY_COLUMNS.has(column.id) ? 'text-right tabular-nums' : ''}`}
                    data-column={column.id}
                  >
                    {cell(row, column.id)}
                  </td>
                ))}
                <td className="px-3 py-2 text-right align-middle">
                  <span className="inline-flex justify-end">
                    <ActionMenu label={`Actions: ${orderHandle(row)} #${row.order_number}`} items={actions(row)} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-line-strong bg-canvas-sunken" data-testid="done-totals">
            <TotalsRow visible={visible} summary={shownSummary} total={total} />
          </tfoot>
        </table>
      </div>
    );
  }

  const set = <K extends keyof DoneFilterDraft>(name: K, value: DoneFilterDraft[K]) => setDraft(current => ({ ...current, [name]: value }));
  const toggle = <T extends string>(list: readonly T[], value: T): T[] => (list.includes(value) ? list.filter(entry => entry !== value) : [...list, value]);
  const error = (name: keyof DoneFilterDraft) => (showErrors ? errors[name] : undefined);
  const select = (name: keyof DoneFilterDraft, label: string, choices: readonly { value: string; label: string }[]) => (
    <Select label={label} value={draft[name] as string} onChange={event => set(name, event.target.value as never)} options={[{ value: '', label: 'All' }, ...choices]} />
  );
  const idName = (entries: readonly { id: string; name: string }[]) => entries.map(entry => ({ value: entry.id, label: entry.name }));

  return (
    <section aria-label="Done orders" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <h2 className="text-[16px] font-extrabold text-ink">Done orders</h2>
          <p className="text-[12.5px] text-ink-secondary" data-testid="done-range">
            {rangeText}
            {count !== null ? ` · ${count} orders` : ''}
          </p>
        </div>
        <Button variant="secondary" size="sm" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}>
          <SlidersHorizontalIcon className="h-4 w-4" /> Filters{activeCount(applied) > 0 ? ` (${activeCount(applied)})` : ''}
        </Button>
        <ColumnChooser columns={DONE_COLUMNS} shown={columns} onChange={setColumns} />
        {canExport ? (
          <Button variant="secondary" size="sm" onClick={() => void downloadCsv()} loading={downloading}>
            <DownloadIcon className="h-4 w-4" /> Excel (CSV)
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setPrinting(current => ({ id: (current?.id ?? 0) + 1, at: new Date().toISOString() }))}
          disabled={list.state.status !== 'live' || list.state.rows.length === 0}
        >
          <PrinterIcon className="h-4 w-4" /> Print / PDF
        </Button>
      </div>

      {filtersOpen ? (
        <form aria-label="Done order filters" onSubmit={show} className="flex flex-col gap-3 rounded-card border border-line bg-canvas-sunken p-3" noValidate>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Input label="From" type="datetime-local" value={draft.from} onChange={event => set('from', event.target.value)} error={error('from')} />
            <Input label="To" type="datetime-local" value={draft.to} onChange={event => set('to', event.target.value)} error={error('to')} />
            {select('method', 'Method', idName(options.methods))}
            {select('shift', 'Shift', shiftOptions)}
            <Input label="Customer (name / phone)" value={draft.customer} maxLength={60} onChange={event => set('customer', event.target.value)} />
            {select('item', 'Item', idName(options.items))}
            {select('table', 'Table', idName(options.tables))}
            {select('waiter', 'Waiter', idName(options.waiters))}
            {options.riders ? select('rider', 'Rider', idName(options.riders)) : null}
            {select('receivedBy', 'Received by', peopleOptions('received'))}
            {select('placedBy', 'Placed by', peopleOptions('placed'))}
            {select('area', 'Area', idName(options.areas))}
            <Input label="Token" inputMode="numeric" value={draft.token} onChange={event => set('token', event.target.value)} error={error('token')} />
            <Input label="Bill no." inputMode="numeric" value={draft.billNo} onChange={event => set('billNo', event.target.value)} error={error('billNo')} />
            <Input label="Order no." inputMode="numeric" value={draft.orderNo} onChange={event => set('orderNo', event.target.value)} error={error('orderNo')} />
            <Input label="Reference" value={draft.reference} maxLength={30} onChange={event => set('reference', event.target.value)} />
          </div>
          <ChipGroup
            label="Order type"
            choices={typeChoices.map(type => ({ id: type, label: ORDER_TYPE_LABELS[type] }))}
            chosen={draft.orderTypes}
            onToggle={type => set('orderTypes', toggle(draft.orderTypes, type))}
          />
          <ChipGroup label="Payment" choices={PAYMENT_STATE_OPTIONS} chosen={draft.paymentStates} onToggle={state => set('paymentStates', toggle(draft.paymentStates, state))} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={clear}>
              Saaf karo
            </Button>
            <Button type="submit">Dikhao</Button>
          </div>
        </form>
      ) : null}

      {body}
      {list.state.status === 'live' && list.state.nextCursor ? <LoadMore noun="orders" state={list.state.more} onLoadMore={list.loadMore} /> : null}
      {prints.overlay}
      {historyOf ? <ItemHistoryDialog order={historyOf} onClose={() => setHistoryOf(null)} /> : null}
      {refundOf && refund ? (
        <RefundDialog
          order={refundOf}
          mode={refund.mode}
          hasShift={refund.hasShift}
          openDate={refund.openDate}
          print={print}
          onClose={() => setRefundOf(null)}
          onDone={outcome => {
            setRefundOf(null);
            refund.onSaved(outcome.order);
            refresh();
            if (outcome.kind === 'ASKED') {
              toast.success({ title: `Asked for approval (AR-${outcome.request.request_number})`, detail: 'An Owner or Manager decides it; this order waits until then.' });
            } else {
              toast.success({ title: `Refund ${outcome.refund.refund_number} · ${formatRs(outcome.refund.amount)}`, detail: 'The refund slip is printing (two copies).' });
            }
          }}
        />
      ) : null}
      {printing && list.state.status === 'live' ? (
        <A4Print key={printing.id} onDone={donePrinting}>
          <h1 style={{ fontSize: '14px', fontWeight: 800 }}>Done orders</h1>
          <p>
            {rangeText} · printed {formatDateTime(printing.at)}
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }} aria-label="Done orders print">
            <thead>
              <tr>
                {visible.map(column => (
                  <th key={column.id} style={{ textAlign: MONEY_COLUMNS.has(column.id) ? 'right' : 'left', borderBottom: '1px solid #000', padding: '2px 4px' }}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.state.rows.map(row => (
                <tr key={row.id}>
                  {visible.map(column => (
                    <td key={column.id} style={{ textAlign: MONEY_COLUMNS.has(column.id) ? 'right' : 'left', padding: '2px 4px' }}>
                      {printText(row, column.id, shiftName)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {shownSummary?.status === 'live' ? (
              <tfoot>
                <TotalsRow visible={visible} summary={shownSummary} total={total} />
              </tfoot>
            ) : null}
          </table>
        </A4Print>
      ) : null}
    </section>
  );
}

/** The footer: "Total · n orders · Paid … · Due …" and the money columns' sums of every matching order. */
function TotalsRow({
  visible,
  summary,
  total,
}: {
  visible: readonly ChoosableColumn<ColumnId>[];
  summary: { status: 'live'; data: OrderListSummary } | { status: 'error' } | null;
  total: (id: ColumnId, data: OrderListSummary) => ReactNode;
}) {
  const firstMoney = visible.findIndex(column => MONEY_COLUMNS.has(column.id));
  const labelSpan = firstMoney === -1 ? visible.length + 1 : Math.max(1, firstMoney);
  const label =
    summary === null ? (
      'Totals loading…'
    ) : summary.status === 'error' ? (
      <span className="text-danger-700">Couldn't load the totals.</span>
    ) : (
      `Total · ${summary.data.count} orders · Paid ${formatMoney(summary.data.paid)} · Due ${formatMoney(summary.data.due)}`
    );
  return (
    <tr>
      <td colSpan={labelSpan} className="px-3 py-2 text-[12.5px] font-bold text-ink" data-testid="done-totals-label">
        {label}
      </td>
      {firstMoney === -1
        ? null
        : [
            ...visible.slice(labelSpan).map(column => (
              <td key={column.id} className="whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums text-ink" data-total={column.id}>
                {summary?.status === 'live' ? total(column.id, summary.data) : ''}
              </td>
            )),
            <td key="actions" />,
          ]}
    </tr>
  );
}

/** A cell as plain text for the A4 print (no badges). */
function printText(row: PosOrderListRow, id: ColumnId, shiftName: (id: string | null) => string): string {
  switch (id) {
    case 'type':
      return ORDER_TYPE_LABELS[row.order_type];
    case 'order':
      return `#${row.order_number}`;
    case 'bill':
      return row.bill_number !== null ? `B-${row.bill_number}` : '—';
    case 'token':
      return orderHandle(row);
    case 'order_time':
      return formatTime(row.created_at);
    case 'paid_time':
      return row.paid_at ? formatTime(row.paid_at) : '—';
    case 'waiter':
      return plain(row.waiter_name);
    case 'customer':
      return plain(row.customer_name);
    case 'payment':
      return PAYMENT_STATE_OPTIONS.find(option => option.id === row.payment_state)?.label ?? row.payment_state;
    case 'subtotal':
      return formatMoney(row.subtotal);
    case 'discount':
      return minus(row.discount_total);
    case 'tax':
      return formatMoney(row.tax_amount);
    case 'delivery':
      return formatMoney(row.delivery_charge);
    case 'grand_total':
      return formatMoney(row.grand_total);
    case 'due':
      return formatMoney(row.due);
    case 'received_by':
      return plain(row.received_by_name);
    case 'rider':
      return plain(row.rider_name);
    case 'area':
      return plain(row.area_name);
    case 'table':
      return plain(row.table_name);
    case 'covers':
      return row.covers === null ? '—' : String(row.covers);
    case 'reference':
      return plain(row.order_reference);
    case 'shift':
      return shiftName(row.shift_id);
    case 'methods':
      return row.payment_methods.length > 0 ? row.payment_methods.join(', ') : '—';
  }
}

/** A multi-choice filter as toggle chips ("All" = none chosen). */
function ChipGroup<T extends string>({
  label,
  choices,
  chosen,
  onToggle,
}: {
  label: string;
  choices: readonly { id: T; label: string }[];
  chosen: readonly T[];
  onToggle: (id: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-[12px] font-bold text-ink-secondary">{label}</span>
      {choices.map(choice => {
        const on = chosen.includes(choice.id);
        return (
          <button
            key={choice.id}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(choice.id)}
            className={`min-h-8 rounded-full border px-3 text-[12.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
              on ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {choice.label}
          </button>
        );
      })}
    </div>
  );
}
