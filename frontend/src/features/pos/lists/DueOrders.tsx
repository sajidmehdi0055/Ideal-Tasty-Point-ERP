import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, Modal, SummaryTiles, useToast } from '../../../design-system/components';
import { PrinterIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDateTime, formatTime, karachiDayKey } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { getCustomer, getDueAging, getDueSummary, listDueGroups, takeOrderOutOfDue } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatRs, sumMoney } from '../money';
import { orderHandle, ORDER_TYPE_LABELS } from '../order/shared';
import { balanceText, CustomerPicker } from '../pay/CustomerPicker';
import { CollectionDialog, CustomerDrawer } from '../pay/CustomersPage';
import { autoPrintEnabled } from '../pay/receipt/print';
import { CollectionReceiptView } from '../pay/receipt/Receipts';
import { A4Print } from '../reports/DayReportPage';
import { receivable } from './order-actions';
import type { CustomerDetail, CustomerType, DueAging, DueBucketKey, DueGroup, DueGroupRow, DueGroups, DueOpenOrder, DueSummary, OrderType, PosOrderRow } from '../types';

/**
 * Mahir parity 2.5 — Due orders (docs/requirements/mahir-parity/2.2-2.8-order-lists.md "Due Orders"; contract
 * docs/engineering/mahir-2-order-lists-contract.md): five cards (GET /api/pos/due-orders/summary), tabs Orders (UI Counter 7:
 * the orders put here with the Due button, from the customer rows; "Due se nikalein") · Customer wise ·
 * Order type wise · Customer type wise (GET /api/pos/due-orders?group=…) · Summary (aging, /aging) · Customer
 * ledger (the existing customer drawer with its ledger). No new money path: "Paisay lo" leads each due to its own existing
 * window — credit (bills on credit, opening balance) to the credit collection (customer.credit.collect), an unpaid order
 * to its bill payment or, out with a rider, to the rider's return; with more than one due the cashier picks which. An
 * unpaid order is never taken as a collection: it would become an advance and stay due. Print / PDF prints the tab shown.
 * Live POS_ORDER rows re-read the cards and the tab (debounced).
 */
export const DUE_LIVE_DEBOUNCE_MS = 600;

type Tab = 'orders' | DueGroup | 'summary' | 'ledger';
const TABS: { id: Tab; label: string }[] = [
  { id: 'orders', label: 'Orders' },
  { id: 'customer', label: 'Customer wise' },
  { id: 'order_type', label: 'Order type wise' },
  { id: 'customer_type', label: 'Customer type wise' },
  { id: 'summary', label: 'Summary' },
  { id: 'ledger', label: 'Customer ledger' },
];
const BUCKETS: { key: DueBucketKey; label: string }[] = [
  { key: '0-7', label: '0–7 days' },
  { key: '8-30', label: '8–30 days' },
  { key: '31-60', label: '31–60 days' },
  { key: '60+', label: '60+ days' },
];
const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = { INDIVIDUAL: 'Individual', BUSINESS: 'Business' };

/** The name of a row of a group (a missing key is "no customer" / "opening balance" / "no type"). */
export function dueRowLabel(group: DueGroup, row: Pick<DueGroupRow, 'key' | 'label'>): string {
  if (group === 'customer') return row.label ?? 'Without a customer';
  if (group === 'order_type') return row.key ? (ORDER_TYPE_LABELS[row.key as OrderType] ?? row.key) : 'Opening balance';
  return row.key ? (CUSTOMER_TYPE_LABELS[row.key as CustomerType] ?? row.key) : 'Without a customer';
}

/** "18:23", with the date when it is not the server's day. */
const shortTime = (iso: string, now: string) => (karachiDayKey(new Date(iso)) === karachiDayKey(new Date(now)) ? formatTime(iso) : formatDateTime(iso));
/** "5 min", "1 ghanta 5 min", "3 din". */
export function howLong(from: string, to: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)} din`;
  return hours === 0 ? `${minutes} min` : `${hours} ${hours === 1 ? 'ghanta' : 'ghante'} ${minutes % 60} min`;
}

const days = (value: number) => `${value} day${value === 1 ? '' : 's'}`;
const dash = (value: string | null | undefined) => (value ? value : '—');
const aging = (value: string) => (value === '0.00' ? '—' : formatMoney(value));

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: T };

export function DueOrders({
  print,
  refreshKey = 0,
  canPay = false,
  onPay,
  onReceive,
  onCollected,
  openDayId = null,
  onTakeOut,
}: {
  print: (node: ReactNode) => void;
  /** Changes after a save on this Counter: the dues are read again. */
  refreshKey?: number;
  /** `pos.payment.take` and an open shift: the payment of an unpaid order. */
  canPay?: boolean;
  onPay?: ((order: DueOpenOrder) => void) | undefined;
  /** The rider's return with only this bill ticked, for an order out with him. */
  onReceive?: ((riderId: string, orderId: string) => void) | undefined;
  /** A credit collection went into the drawer. */
  onCollected?: (() => void) | undefined;
  /** The open business day: only its own orders are taken out of Due. */
  openDayId?: string | null;
  /** `pos.payment.take`: "Due se nikalein"; called with the order's row after it. */
  onTakeOut?: ((row: PosOrderRow) => void) | undefined;
}) {
  const user = useCurrentUser();
  const toast = useToast();
  const canCollect = can(user, 'customer.credit.collect');
  const [tab, setTab] = useState<Tab>('orders');
  const [summary, setSummary] = useState<Load<DueSummary>>({ status: 'loading' });
  const [groups, setGroups] = useState<{ group: DueGroup; load: Load<DueGroups> } | null>(null);
  const [agingState, setAging] = useState<Load<DueAging>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [ledgerOf, setLedgerOf] = useState<string | null>(null);
  const [collectFor, setCollectFor] = useState<CustomerDetail | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  /** The row (its key) whose dues are listed to pick one. */
  const [choosing, setChoosing] = useState<string | null>(null);
  /** The order being taken out of Due. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [printing, setPrinting] = useState<{ id: number; at: string } | null>(null);

  const keep = <T,>(current: Load<T>, message: string): Load<T> => (current.status === 'live' ? current : { status: 'error', message });

  useEffect(() => {
    let ignore = false;
    getDueSummary().then(
      data => !ignore && setSummary({ status: 'live', data }),
      (error: unknown) => !ignore && setSummary(current => keep(current, describePosError(error))),
    );
    return () => {
      ignore = true;
    };
  }, [token, refreshKey]);

  const group: DueGroup | null = tab === 'customer' || tab === 'order_type' || tab === 'customer_type' ? tab : null;
  // The customer rows also feed the Orders tab and the ledger tab's quick list.
  const groupToRead: DueGroup | null = group ?? (tab === 'ledger' || tab === 'orders' ? 'customer' : null);
  useEffect(() => {
    if (!groupToRead) return undefined;
    let ignore = false;
    listDueGroups(groupToRead).then(
      data => !ignore && setGroups({ group: groupToRead, load: { status: 'live', data } }),
      (error: unknown) =>
        !ignore && setGroups(current => ({ group: groupToRead, load: current?.group === groupToRead ? keep(current.load, describePosError(error)) : { status: 'error', message: describePosError(error) } })),
    );
    return () => {
      ignore = true;
    };
  }, [groupToRead, token, refreshKey]);

  useEffect(() => {
    if (tab !== 'summary') return undefined;
    let ignore = false;
    getDueAging().then(
      data => !ignore && setAging({ status: 'live', data }),
      (error: unknown) => !ignore && setAging(current => keep(current, describePosError(error))),
    );
    return () => {
      ignore = true;
    };
  }, [tab, token, refreshKey]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setToken(value => value + 1);
    }, DUE_LIVE_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  async function collect(customerId: string, name: string) {
    setOpening(customerId);
    try {
      setCollectFor(await getCustomer(customerId));
    } catch (error) {
      toast.error({ title: `Couldn't open ${name}`, detail: describePosError(error) });
    } finally {
      setOpening(null);
    }
  }

  /** The window that takes the money of an unpaid order, or null (no right, no shift, an approval waiting). */
  function payOrder(order: DueOpenOrder): (() => void) | null {
    if (order.pending_approval) return null;
    if (order.payment_state === 'WITH_RIDER') return onReceive && order.rider_id ? () => onReceive(order.rider_id!, order.id) : null;
    return onPay && receivable(order, canPay) ? () => onPay(order) : null;
  }
  /** The dues of a customer row, each with the way it is paid. */
  function duesOf(row: DueGroupRow) {
    const credit = row.credit_due ?? '0.00';
    return [
      ...(row.customer_id && credit !== '0.00'
        ? [{ id: 'credit', label: 'Udhaar (credit bills)', amount: credit, take: canCollect ? () => void collect(row.customer_id!, dueRowLabel('customer', row)) : null }]
        : []),
      ...(row.unpaid_orders ?? []).map(order => ({
        id: order.id,
        label: `${orderHandle(order)} · #${order.order_number} · ${ORDER_TYPE_LABELS[order.order_type]}${
          order.payment_state === 'WITH_RIDER' ? ' · with the rider' : ''
        }${order.payment_state === 'APPROVAL_PENDING' || order.pending_approval ? ' · waiting for approval' : ''}`,
        amount: order.due,
        take: payOrder(order),
      })),
    ];
  }

  const retry = () => setToken(value => value + 1);

  async function takeOut(order: DueOpenOrder) {
    setRemoving(order.id);
    try {
      const { order: row } = await takeOrderOutOfDue(order.id);
      toast.success({ title: `${orderHandle(order)} Due se nikal gaya`, detail: 'Ab yeh aam unpaid order hai.' });
      onTakeOut?.(row);
    } catch (error) {
      toast.error({ title: `${orderHandle(order)} Due se nahi nikla`, detail: describePosError(error) });
    } finally {
      setRemoving(null);
      retry();
    }
  }
  const donePrinting = useCallback(() => setPrinting(null), []);
  const shownGroups = groupToRead && groups?.group === groupToRead ? groups.load : null;
  /** The orders put here with the Due button, the newest first. */
  const dueRows = tab === 'orders' && shownGroups?.status === 'live'
    ? shownGroups.data.rows.flatMap(row => row.unpaid_orders ?? []).filter(order => order.in_due_since !== null).sort((a, b) => (a.in_due_since! < b.in_due_since! ? 1 : -1))
    : null;

  const tiles =
    summary.status === 'live'
      ? [
          { id: 'orders', label: 'Unpaid bills', value: summary.data.orders_due, note: 'unpaid, Due and udhaar' },
          { id: 'customers', label: 'Customers', value: summary.data.customers_due, note: 'with money due' },
          { id: 'amount', label: 'Total due', value: formatRs(summary.data.amount_due), note: 'unpaid, Due and udhaar, till now' },
          { id: 'old', label: 'Older than 30 days', value: formatRs(summary.data.older_than_30_amount), note: `${summary.data.older_than_30_count} bills` },
          {
            id: 'oldest',
            label: 'Oldest bill',
            value: summary.data.oldest ? days(summary.data.oldest.days) : '—',
            note: summary.data.oldest
              ? [summary.data.oldest.order_number !== null ? `#${summary.data.oldest.order_number}` : summary.data.oldest.kind === 'OPENING_BALANCE' ? 'Opening balance' : 'Credit bill', summary.data.oldest.customer_name]
                  .filter(Boolean)
                  .join(' · ')
              : 'none',
          },
        ]
      : null;

  function groupTable(g: DueGroup, data: DueGroups, forPrint = false) {
    const customer = g === 'customer';
    const cellClass = forPrint ? '' : 'whitespace-nowrap px-3 py-2';
    const right = forPrint ? { textAlign: 'right' as const } : undefined;
    return (
      <table className={forPrint ? undefined : 'w-full border-collapse text-left text-[13px]'} style={forPrint ? { width: '100%', borderCollapse: 'collapse' } : undefined} aria-label={forPrint ? 'Due orders print' : 'Due orders'}>
        <thead className={forPrint ? undefined : 'bg-canvas-sunken text-[12px] font-semibold text-ink-secondary'}>
          <tr>
            <th className={cellClass}>{customer ? 'Customer' : g === 'order_type' ? 'Order type' : 'Customer type'}</th>
            {customer ? (
              <>
                <th className={cellClass}>Phone</th>
                <th className={cellClass}>Type</th>
              </>
            ) : null}
            <th className={`${cellClass} text-right`} style={right}>
              Bills
            </th>
            <th className={`${cellClass} text-right`} style={right}>
              Due
            </th>
            {customer ? (
              <th className={`${cellClass} text-right`} style={right}>
                Limit
              </th>
            ) : null}
            <th className={`${cellClass} text-right`} style={right}>
              Oldest
            </th>
            {BUCKETS.map(bucket => (
              <th key={bucket.key} className={`${cellClass} text-right`} style={right}>
                {bucket.label}
              </th>
            ))}
            {customer && !forPrint ? <th className={`${cellClass} text-right`}>Actions</th> : null}
          </tr>
        </thead>
        <tbody className={forPrint ? undefined : 'divide-y divide-line'}>
          {data.rows.map(row => {
            const name = dueRowLabel(g, row);
            const dues = customer && !forPrint ? duesOf(row) : [];
            const only = dues.length === 1 ? dues[0]!.take : null;
            return (
              <tr key={row.key ?? 'none'} data-testid={forPrint ? undefined : `due-row-${row.key ?? 'none'}`} className={forPrint ? undefined : 'hover:bg-canvas-hover'}>
                <td className={`${cellClass} font-semibold text-ink`}>{name}</td>
                {customer ? (
                  <>
                    <td className={`${cellClass} tabular-nums`}>{dash(row.phone)}</td>
                    <td className={cellClass}>{row.customer_type ? CUSTOMER_TYPE_LABELS[row.customer_type] : '—'}</td>
                  </>
                ) : null}
                <td className={`${cellClass} text-right tabular-nums`} style={right}>
                  {row.orders}
                </td>
                <td className={`${cellClass} text-right font-bold tabular-nums text-ink`} style={right}>
                  {formatMoney(row.amount_due)}
                </td>
                {customer ? (
                  <td className={`${cellClass} text-right tabular-nums`} style={right}>
                    {row.credit_limit ? formatMoney(row.credit_limit) : '—'}
                  </td>
                ) : null}
                <td className={`${cellClass} text-right tabular-nums ${row.oldest_days > 30 ? 'font-bold text-danger-700' : ''}`} style={right}>
                  {days(row.oldest_days)}
                </td>
                {BUCKETS.map(bucket => (
                  <td key={bucket.key} className={`${cellClass} text-right tabular-nums ${bucket.key === '60+' && row.aging['60+'] !== '0.00' ? 'text-danger-700' : ''}`} style={right}>
                    {aging(row.aging[bucket.key])}
                  </td>
                ))}
                {customer && !forPrint ? (
                  <td className={`${cellClass} text-right`}>
                    <span className="inline-flex gap-1.5">
                      {dues.some(due => due.take) ? (
                        <Button size="xs" onClick={only ?? (() => setChoosing(row.key ?? ''))} loading={opening !== null && opening === row.customer_id} aria-label={`Paisay lo: ${name}`}>
                          Paisay lo
                        </Button>
                      ) : null}
                      {row.customer_id ? (
                        <Button size="xs" variant="secondary" onClick={() => setLedgerOf(row.customer_id)} aria-label={`Ledger: ${name}`}>
                          Ledger
                        </Button>
                      ) : null}
                    </span>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
        <tfoot className={forPrint ? undefined : 'border-t-2 border-line-strong bg-canvas-sunken'}>
          <tr>
            <td className={`${cellClass} font-bold text-ink`} colSpan={customer ? 3 : 1}>
              Total
            </td>
            <td className={`${cellClass} text-right font-bold tabular-nums`} style={right}>
              {data.total.orders}
            </td>
            <td className={`${cellClass} text-right font-bold tabular-nums`} style={right} data-testid={forPrint ? undefined : 'due-total'}>
              {formatMoney(data.total.amount_due)}
            </td>
            <td colSpan={(customer ? 2 : 1) + BUCKETS.length + (customer && !forPrint ? 1 : 0)} />
          </tr>
        </tfoot>
      </table>
    );
  }

  function ordersTable(rows: readonly DueOpenOrder[], serverTime: string, forPrint = false) {
    const cellClass = forPrint ? '' : 'whitespace-nowrap px-2.5 py-2 align-middle';
    const right = forPrint ? { textAlign: 'right' as const } : undefined;
    return (
      <table className={forPrint ? undefined : 'w-full border-collapse text-left text-[13px]'} style={forPrint ? { width: '100%', borderCollapse: 'collapse' } : undefined} aria-label={forPrint ? 'Due orders print' : 'Due orders'}>
        <thead className={forPrint ? undefined : 'bg-canvas-sunken text-[12px] font-semibold text-ink-secondary'}>
          <tr>
            {['Token', 'Order', 'Customer', 'Order type', 'Order time', 'Due kis ne kiya', 'Kitni der se'].map(label => (
              <th key={label} scope="col" className={cellClass}>
                {label}
              </th>
            ))}
            <th scope="col" className={`${cellClass} text-right`} style={right}>
              Baqi Rs
            </th>
            {forPrint ? null : <th scope="col" className={cellClass} aria-label="Actions" />}
          </tr>
        </thead>
        <tbody className={forPrint ? undefined : 'divide-y divide-line tabular-nums'}>
          {rows.map(order => {
            const take = payOrder(order);
            const handle = `${orderHandle(order)} #${order.order_number}`;
            return (
              <tr key={order.id} data-testid={forPrint ? undefined : `due-order-${order.id}`} className={forPrint ? undefined : 'hover:bg-canvas-hover'}>
                <td className={`${cellClass} text-[15px] font-extrabold text-ink`}>{order.token_no ?? '—'}</td>
                <td className={cellClass}>#{order.order_number}</td>
                <td className={cellClass}>
                  <span className="block font-bold text-ink">{order.customer_name ?? '—'}</span>
                  {order.customer_phone ? <span className="block text-[12px] text-ink-secondary">{order.customer_phone}</span> : null}
                </td>
                <td className={cellClass}>{ORDER_TYPE_LABELS[order.order_type]}</td>
                <td className={cellClass}>{shortTime(order.at, serverTime)}</td>
                <td className={cellClass}>
                  {order.due_by_name ?? '—'} · {shortTime(order.in_due_since!, serverTime)}
                </td>
                <td className={cellClass}>{howLong(order.in_due_since!, serverTime)}</td>
                <td className={`${cellClass} text-right text-[14px] font-extrabold text-ink`} style={right}>
                  {formatMoney(order.due)}
                </td>
                {forPrint ? null : (
                  <td className={`${cellClass} text-right`}>
                    <span className="inline-flex gap-1.5">
                      <Button size="xs" onClick={take ?? undefined} disabled={!take} title={take ? undefined : 'Paisay lene ke liye shift kholein (ya approval ka intezar hai)'} aria-label={`Paisay lo: ${handle}`}>
                        Paisay lo
                      </Button>
                      {onTakeOut && order.business_day_id === openDayId ? (
                        <Button size="xs" variant="secondary" onClick={() => void takeOut(order)} loading={removing === order.id} disabled={removing !== null} aria-label={`Due se nikalein: ${handle}`}>
                          Due se nikalein
                        </Button>
                      ) : null}
                    </span>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
        <tfoot className={forPrint ? undefined : 'border-t-2 border-line-strong bg-canvas-sunken'}>
          <tr>
            <td className={`${cellClass} font-bold text-ink`} colSpan={7}>
              Kul {rows.length} {rows.length === 1 ? 'order' : 'orders'}
            </td>
            <td className={`${cellClass} text-right font-bold tabular-nums`} style={right} data-testid={forPrint ? undefined : 'due-orders-total'}>
              {formatMoney(sumMoney(rows.map(order => order.due)))}
            </td>
            {forPrint ? null : <td />}
          </tr>
        </tfoot>
      </table>
    );
  }

  let body: ReactNode;
  if (group || tab === 'orders') {
    if (!shownGroups || shownGroups.status === 'loading') body = <LoadingState label="Loading due orders…" rows={5} />;
    else if (shownGroups.status === 'error') body = <ErrorState title="Couldn't load the due orders" message={shownGroups.message} onRetry={retry} />;
    else if (dueRows) {
      body =
        dueRows.length === 0 ? (
          <EmptyState title="Koi order Due mein nahi" message="Delivery orders ya order ki tafseel mein Due ka button dabane se order yahan aata hai. Baqi unpaid orders aur udhaar Customer wise mein hain." />
        ) : (
          <div className="overflow-x-auto rounded-card border border-line">{ordersTable(dueRows, shownGroups.data.server_time)}</div>
        );
    } else if (shownGroups.data.rows.length === 0) body = <EmptyState title="Nothing is due" message="Unpaid orders and credit bills appear here by themselves." />;
    else body = <div className="overflow-x-auto rounded-card border border-line">{groupTable(group!, shownGroups.data)}</div>;
  } else if (tab === 'summary') {
    if (agingState.status === 'loading') body = <LoadingState label="Loading the summary…" rows={4} />;
    else if (agingState.status === 'error') body = <ErrorState title="Couldn't load the summary" message={agingState.message} onRetry={retry} />;
    else
      body = (
        <div className="flex flex-col gap-2">
          <SummaryTiles
            ariaLabel="Due by age"
            tiles={agingState.data.buckets.map(bucket => ({
              id: bucket.key,
              label: BUCKETS.find(entry => entry.key === bucket.key)?.label ?? bucket.key,
              value: formatRs(bucket.amount),
              note: `${bucket.count} bills`,
            }))}
          />
          <p className="text-[13px] font-bold text-ink" data-testid="due-aging-total">
            Total {formatRs(agingState.data.total)} · {agingState.data.count} bills
          </p>
          <p className="text-[12px] text-ink-muted">A customer's payments are counted against his oldest bills first.</p>
        </div>
      );
  } else {
    const due = groups?.group === 'customer' && groups.load.status === 'live' ? groups.load.data.rows.filter(row => row.customer_id) : [];
    body = (
      <div className="flex flex-col gap-3">
        <div className="max-w-md">
          <CustomerPicker onPick={customer => setLedgerOf(customer.id)} />
        </div>
        {due.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-[12.5px] font-semibold text-ink-secondary">Customers with money due</p>
            <div className="flex flex-wrap gap-1.5" aria-label="Customers with money due">
              {due.map(row => (
                <Button key={row.customer_id} size="xs" variant="secondary" onClick={() => setLedgerOf(row.customer_id)}>
                  {row.label ?? 'Customer'} · {formatRs(row.amount_due)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <p className="text-[12px] text-ink-muted">Pick a customer to open the ledger.</p>
      </div>
    );
  }

  const chosen = choosing !== null && group === 'customer' && shownGroups?.status === 'live' ? shownGroups.data.rows.find(row => (row.key ?? '') === choosing) : undefined;
  // The row is gone (paid elsewhere): the list closes for good, it does not come back with the customer's next due.
  if (choosing !== null && !chosen) setChoosing(null);
  const printable = dueRows ? dueRows.length > 0 : group ? shownGroups?.status === 'live' && shownGroups.data.rows.length > 0 : tab === 'summary' && agingState.status === 'live';

  return (
    <section aria-label="Due orders" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[16px] font-extrabold text-ink">Due orders</h2>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setPrinting(current => ({ id: (current?.id ?? 0) + 1, at: new Date().toISOString() }))}
          disabled={!printable}
        >
          <PrinterIcon className="h-4 w-4" /> Print / PDF
        </Button>
      </div>

      {summary.status === 'loading' ? (
        <LoadingState label="Loading the totals…" rows={1} />
      ) : summary.status === 'error' ? (
        <ErrorState title="Couldn't load the totals" message={summary.message} onRetry={retry} />
      ) : (
        <SummaryTiles ariaLabel="Due totals" tiles={tiles!} />
      )}

      <div role="tablist" aria-label="Due orders" className="flex flex-wrap gap-1.5 border-b border-line">
        {TABS.map(entry => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            onClick={() => setTab(entry.id)}
            className={`-mb-px min-h-9 border-b-2 px-3 text-[13.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
              tab === entry.id ? 'border-action text-action' : 'border-transparent text-ink-secondary hover:text-ink'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {body}
      <p className="text-[12px] text-ink-muted">"Paisay lo" opens the bill of an unpaid order, or the credit payment for udhaar.</p>

      {chosen ? (
        <Modal
          open
          size="small"
          title={`Paisay lo · ${dueRowLabel('customer', chosen)}`}
          onClose={() => setChoosing(null)}
          footer={
            <Button variant="secondary" onClick={() => setChoosing(null)}>
              Close
            </Button>
          }
        >
          <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto rounded-control border border-line" aria-label="Dues">
            {duesOf(chosen).map(due => (
              <li key={due.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <span className="min-w-0 flex-1 text-ink">{due.label}</span>
                <span className="font-extrabold tabular-nums text-ink">{formatRs(due.amount)}</span>
                <Button
                  size="xs"
                  disabled={!due.take}
                  aria-label={`Paisay lo: ${due.label}`}
                  onClick={() => {
                    setChoosing(null);
                    due.take?.();
                  }}
                >
                  Paisay lo
                </Button>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}

      {ledgerOf ? <CustomerDrawer customerId={ledgerOf} onSaved={() => {
          retry();
          onCollected?.();
        }} onClose={() => setLedgerOf(null)} onOpen={id => setLedgerOf(id)} /> : null}
      {collectFor ? (
        <CollectionDialog
          customer={collectFor}
          onSaved={answer => {
            setCollectFor(null);
            retry();
            onCollected?.();
            toast.success({ title: `Collection ${answer.collection.collection_number} received`, detail: balanceText(answer.customer) });
            if (autoPrintEnabled()) print(<CollectionReceiptView receipt={answer.receipt} />);
          }}
          onClose={() => setCollectFor(null)}
        />
      ) : null}
      {printing ? (
        <A4Print key={printing.id} onDone={donePrinting}>
          <h1 style={{ fontSize: '14px', fontWeight: 800 }}>Due orders · {TABS.find(entry => entry.id === tab)?.label}</h1>
          <p>printed {formatDateTime(printing.at)}</p>
          {group && shownGroups?.status === 'live' ? groupTable(group, shownGroups.data, true) : null}
          {dueRows && shownGroups?.status === 'live' ? ordersTable(dueRows, shownGroups.data.server_time, true) : null}
          {tab === 'summary' && agingState.status === 'live' ? (
            <table style={{ width: '100%', borderCollapse: 'collapse' }} aria-label="Due orders print">
              <tbody>
                {agingState.data.buckets.map(bucket => (
                  <tr key={bucket.key}>
                    <td>{BUCKETS.find(entry => entry.key === bucket.key)?.label}</td>
                    <td style={{ textAlign: 'right' }}>{formatMoney(bucket.amount)}</td>
                    <td style={{ textAlign: 'right' }}>{bucket.count} bills</td>
                  </tr>
                ))}
                <tr>
                  <td>Total</td>
                  <td style={{ textAlign: 'right' }}>{formatMoney(agingState.data.total)}</td>
                  <td style={{ textAlign: 'right' }}>{agingState.data.count} bills</td>
                </tr>
              </tbody>
            </table>
          ) : null}
        </A4Print>
      ) : null}
    </section>
  );
}
