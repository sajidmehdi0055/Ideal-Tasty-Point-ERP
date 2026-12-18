import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, ErrorState, LoadingState, SummaryTiles, useToast } from '../../../design-system/components';
import { PrinterIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { useLiveRows } from '../../../lib/live';
import { getCustomer, getDueAging, getDueSummary, listDueGroups } from '../api';
import { describePosError } from '../messages';
import { formatMoney, formatRs } from '../money';
import { ORDER_TYPE_LABELS } from '../order/shared';
import { balanceText, CustomerPicker } from '../pay/CustomerPicker';
import { CollectionDialog, CustomerDrawer } from '../pay/CustomersPage';
import { autoPrintEnabled } from '../pay/receipt/print';
import { CollectionReceiptView } from '../pay/receipt/Receipts';
import { A4Print } from '../reports/DayReportPage';
import type { CustomerDetail, CustomerType, DueAging, DueBucketKey, DueGroup, DueGroupRow, DueGroups, DueSummary, OrderType } from '../types';

/**
 * Mahir parity 2.5 — Due orders (docs/requirements/mahir-parity/2.2-2.8-order-lists.md "Due Orders"; contract
 * docs/engineering/mahir-2-order-lists-contract.md): five cards (GET /api/pos/due-orders/summary), tabs Customer wise ·
 * Order type wise · Customer type wise (GET /api/pos/due-orders?group=…) · Summary (aging, /aging) · Customer
 * ledger (the existing customer drawer with its ledger). Read only: "Paisay lo" opens the existing credit collection
 * dialog with its own permission (customer.credit.collect); no new money path. Print / PDF prints the tab shown.
 * Live POS_ORDER rows re-read the cards and the tab (debounced).
 */
export const DUE_LIVE_DEBOUNCE_MS = 600;

type Tab = DueGroup | 'summary' | 'ledger';
const TABS: { id: Tab; label: string }[] = [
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

const days = (value: number) => `${value} day${value === 1 ? '' : 's'}`;
const dash = (value: string | null | undefined) => (value ? value : '—');
const aging = (value: string) => (value === '0.00' ? '—' : formatMoney(value));

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: T };

export function DueOrders({ print }: { print: (node: ReactNode) => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const canCollect = can(user, 'customer.credit.collect');
  const [tab, setTab] = useState<Tab>('customer');
  const [summary, setSummary] = useState<Load<DueSummary>>({ status: 'loading' });
  const [groups, setGroups] = useState<{ group: DueGroup; load: Load<DueGroups> } | null>(null);
  const [agingState, setAging] = useState<Load<DueAging>>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [ledgerOf, setLedgerOf] = useState<string | null>(null);
  const [collectFor, setCollectFor] = useState<CustomerDetail | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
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
  }, [token]);

  const group: DueGroup | null = tab === 'customer' || tab === 'order_type' || tab === 'customer_type' ? tab : null;
  // The customer rows also feed the ledger tab's quick list.
  const groupToRead: DueGroup | null = group ?? (tab === 'ledger' ? 'customer' : null);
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
  }, [groupToRead, token]);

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
  }, [tab, token]);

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

  const retry = () => setToken(value => value + 1);
  const donePrinting = useCallback(() => setPrinting(null), []);
  const shownGroups = group && groups?.group === group ? groups.load : null;

  const tiles =
    summary.status === 'live'
      ? [
          { id: 'orders', label: 'Due orders', value: summary.data.orders_due, note: 'bills still due' },
          { id: 'customers', label: 'Customers', value: summary.data.customers_due, note: 'with money due' },
          { id: 'amount', label: 'Total due', value: formatRs(summary.data.amount_due), note: 'till now' },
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
                    {row.customer_id ? (
                      <span className="inline-flex gap-1.5">
                        {canCollect ? (
                          <Button size="xs" onClick={() => void collect(row.customer_id!, name)} loading={opening === row.customer_id} aria-label={`Paisay lo: ${name}`}>
                            Paisay lo
                          </Button>
                        ) : null}
                        <Button size="xs" variant="secondary" onClick={() => setLedgerOf(row.customer_id)} aria-label={`Ledger: ${name}`}>
                          Ledger
                        </Button>
                      </span>
                    ) : null}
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

  let body: ReactNode;
  if (group) {
    if (!shownGroups || shownGroups.status === 'loading') body = <LoadingState label="Loading due orders…" rows={5} />;
    else if (shownGroups.status === 'error') body = <ErrorState title="Couldn't load the due orders" message={shownGroups.message} onRetry={retry} />;
    else if (shownGroups.data.rows.length === 0) body = <EmptyState title="Nothing is due" message="Unpaid orders and credit bills appear here by themselves." />;
    else body = <div className="overflow-x-auto rounded-card border border-line">{groupTable(group, shownGroups.data)}</div>;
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

  const printable = group ? shownGroups?.status === 'live' && shownGroups.data.rows.length > 0 : tab === 'summary' && agingState.status === 'live';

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
      <p className="text-[12px] text-ink-muted">"Paisay lo" is the existing credit collection, with its own permission. Unpaid orders are received with Receive bill.</p>

      {ledgerOf ? <CustomerDrawer customerId={ledgerOf} onSaved={() => retry()} onClose={() => setLedgerOf(null)} onOpen={id => setLedgerOf(id)} /> : null}
      {collectFor ? (
        <CollectionDialog
          customer={collectFor}
          onSaved={answer => {
            setCollectFor(null);
            retry();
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
