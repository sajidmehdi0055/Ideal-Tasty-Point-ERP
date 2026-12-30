import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ActiveStatusBadge, Badge, Button, EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState, SummaryTiles, type SummaryTile,
} from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, formatDate, formatDateTime, karachiToday } from '../../../lib/format';
import { usePagedList, type PagedState, type PageResult } from '../../../lib/paging';
import { getCustomerPageSummary, listCustomerOrders, type CustomerPeriod } from '../api';
import { listCustomerBookings } from '../bookings/api';
import { KIND_LABELS, STATE_BADGE, tablesText } from '../bookings/labels';
import type { Booking } from '../bookings/types';
import { LevelBadge } from '../customer-labels';
import { listComplaints, listCustomerReviews } from '../feedback/api';
import { CATEGORY, itemText, statusOf } from '../feedback/labels';
import type { ComplaintRow, ReviewRow } from '../feedback/types';
import { ItemHistoryDialog } from '../lists/ItemHistory';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { ORDER_TYPE_LABELS, PaymentBadge } from '../order/shared';
import { count, dayMonth } from '../reports/sales-format';
import { CompactChoice, Sheet, type SheetColumn } from '../reports/sales-parts';
import type { CustomerOrderRow, CustomerPageSummary } from '../types';
import { lastOrderText } from './CustomerFilters';
import { customerPath, useCustomerRecord } from './CustomersPage';

/**
 * One customer `/pos/customers/:id` (CRM-1, docs/engineering/crm-1-customer-page-contract.md; design
 * docs/design/crm/Main.dc.html; `customer.view`): his record and credit, and his orders, ledger, complaints, reviews,
 * bookings and favourite dishes, each part with its own right. The server leaves the Rs he spent out for who may not see it.
 */
export function CustomerPage() {
  const { id = '' } = useParams();
  if (!can(useCurrentUser(), 'customer.view')) {
    return <NoAccessState title="You don't have access to Customers" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <CustomerScreen key={id} customerId={id} />;
}

const PERIODS = [
  { value: 'D90', label: 'Pichle 90 din' },
  { value: 'D30', label: 'Pichle 30 din' },
  { value: 'YEAR', label: 'Is saal' },
  { value: 'ALL', label: 'Shuru se' },
];
/** R-3: "Pichle 30 din" = today and the 29 days before, in Karachi. */
export function periodOf(choice: string, today: string): CustomerPeriod {
  if (choice === 'ALL') return {};
  return { from: choice === 'YEAR' ? `${today.slice(0, 4)}-01-01` : addDays(today, choice === 'D30' ? -29 : -89), to: today };
}

const TABS = [
  { id: 'ORDERS', label: 'Orders', permission: 'pos.order.view', count: null },
  { id: 'LEDGER', label: 'Udhaar ka khata', permission: 'customer.view', count: null },
  { id: 'COMPLAINTS', label: 'Shikayat', permission: 'complaint.view', count: 'complaints' },
  { id: 'REVIEWS', label: 'Reviews', permission: 'review.view', count: 'reviews' },
  { id: 'BOOKINGS', label: 'Bookings', permission: 'booking.view', count: 'bookings' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const CARD = 'min-w-0 rounded-card border border-line bg-canvas shadow-card';

function CustomerScreen({ customerId }: { customerId: string }) {
  const user = useCurrentUser();
  const navigate = useNavigate();
  // `backTo`: the list he came from when it is not the Customers page (CRM-2).
  const { fromList = false, backTo } = (useLocation().state ?? {}) as { fromList?: boolean; backTo?: string };
  const { detail, error, retry, record, ledgerList, dialogs, edit, openingBalance, receive } =
    useCustomerRecord(customerId, { onOpen: other => void navigate(customerPath(other), { replace: true, state: { fromList, backTo } }) });
  const [choice, setChoice] = useState('D90');
  const period = periodOf(choice, karachiToday());
  const tabs = TABS.filter(tab => can(user, tab.permission));
  const [tab, setTab] = useState<TabId>(tabs[0]?.id ?? 'LEDGER');
  const summary = usePagedList<CustomerPageSummary>(
    `summary-${JSON.stringify(period)}`, async () => ({ rows: [await getCustomerPageSummary(customerId, period)], nextCursor: null }), describePosError,
  );
  const parts = summary.state.status === 'live' ? summary.state.rows[0] : undefined;

  const back = (
    <Button variant="secondary" onClick={() => void (fromList ? navigate(-1) : navigate('/pos/customers'))}>
      ← {(fromList && backTo) || 'Customers'}
    </Button>
  );
  if (!detail) {
    return (
      <div className="flex flex-col items-start gap-4">
        {back}
        <div className={`w-full ${CARD}`}>
          {error ? <ErrorState title="Customer nahi khul saka" message={error} onRetry={retry} /> : <LoadingState label="Customer khul raha hai…" rows={5} />}
        </div>
      </div>
    );
  }

  const { level, group, figures } = detail;
  return (
    <section aria-label="Customer" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {back}
          <h2 className="min-w-0 text-[22px] font-extrabold break-words text-ink">{detail.name}</h2>
          {detail.active ? null : <ActiveStatusBadge active={false} />}
          {detail.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
          <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary" data-testid="customer-labels">
            {level ? <span className="inline-flex items-center gap-1.5"><LevelBadge level={level} />{level.held_until ? `${dayMonth(level.held_until)} tak` : null}</span> : null}
            {group ? <Badge>{`Group: ${group.name}`}</Badge> : null}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {edit ? <Button variant="secondary" onClick={edit}>Edit</Button> : null}
          {can(user, 'complaint.manage') ? (
            <Link to="/pos/complaints/new" state={{ contact: { name: detail.name, phone: detail.phone } }} className={getButtonClassName({ variant: 'secondary' })}>
              Shikayat likhein
            </Link>
          ) : null}
        </div>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className={`flex flex-col gap-4 p-4 ${CARD}`}>
          <div>
            <div className="text-[12px] font-semibold text-ink-muted">Phone</div>
            <div className="text-[16px] font-bold tabular-nums text-ink">{detail.phone}</div>
            <div className="mt-1">{detail.credit_allowed ? <Badge tone="success">Credit allowed</Badge> : <Badge>No credit</Badge>}</div>
          </div>
          {/* CRM-2: seen first; at the Counter and in the kitchen only from CRM-6. */}
          {detail.allergy ? (
            <div className="rounded-control border border-danger-600 bg-danger-50 px-3 py-2 text-danger-700" data-testid="customer-allergy">
              <div className="text-[12px] font-extrabold tracking-wide">ALLERGY</div>
              <div className="text-[15px] font-bold break-words">{detail.allergy}</div>
            </div>
          ) : null}
          {detail.preference ? (
            <div data-testid="customer-preference">
              <div className="text-[12px] font-semibold text-ink-muted">Pasand</div>
              <div className="text-[14px] break-words text-ink">{detail.preference}</div>
            </div>
          ) : null}
          {receive || openingBalance ? (
            <div className="flex flex-wrap gap-2">
              {receive ? <Button onClick={receive}>Receive payment</Button> : null}
              {openingBalance ? <Button variant="secondary" onClick={openingBalance}>Opening balance</Button> : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-4" data-testid="customer-detail">{record}</div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-ink-muted">Orders, khareedari aur dishes is muddat ki hain.</p>
            <CompactChoice label="Muddat" value={choice} options={PERIODS} onChange={setChoice} />
          </div>
          {summary.state.status === 'error' ? (
            <div className={CARD}><ErrorState title="Khulasa nahi aa saka" message={summary.state.message} onRetry={summary.retry} /></div>
          ) : (
            <SummaryTiles ariaLabel="Khulasa" tiles={tilesOf(parts, figures)} phonePairs />
          )}

          <section aria-label="Tafseel" className={`overflow-hidden ${CARD}`}>
            <div role="tablist" aria-label="Customer ki tafseel" className="flex overflow-x-auto border-b border-line px-2">
              {tabs.map(option => {
                const total = option.count ? parts?.[option.count]?.count : undefined;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="tab"
                    id={`tab-${option.id}`}
                    aria-selected={tab === option.id}
                    aria-controls="customer-tab"
                    onClick={() => setTab(option.id)}
                    className={`-mb-px min-h-11 border-b-2 px-3 text-[13.5px] font-semibold whitespace-nowrap ${tab === option.id ? 'border-action text-ink' : 'border-transparent text-ink-secondary hover:text-ink'}`}
                  >
                    {option.label}
                    {total !== undefined ? ` (${count(total)})` : ''}
                  </button>
                );
              })}
            </div>
            <div role="tabpanel" id="customer-tab" aria-labelledby={`tab-${tab}`}>
              {tab === 'ORDERS' ? <OrdersTab key={choice} customerId={customerId} period={period} /> : null}
              {tab === 'LEDGER' ? <div className="p-4">{ledgerList}</div> : null}
              {tab === 'COMPLAINTS' ? <ComplaintsTab customerId={customerId} /> : null}
              {tab === 'REVIEWS' ? <ReviewsTab customerId={customerId} /> : null}
              {tab === 'BOOKINGS' ? <BookingsTab customerId={customerId} /> : null}
            </div>
          </section>

          {parts?.orders ? <Dishes dishes={parts.orders.dishes} /> : null}
        </div>
      </div>
      {dialogs}
    </section>
  );
}

/** The four tiles; the two with Rs only when the server sent them. Without the orders' right: what the customer list shows. */
function tilesOf(parts: CustomerPageSummary | undefined, figures: { order_count: number; last_order_at: string | null; spend?: string } | undefined): SummaryTile[] {
  const orders = parts?.orders;
  const period = parts === undefined || orders !== null;
  const spend = period ? orders?.spend : figures?.spend;
  const seesSpend = figures?.spend !== undefined;
  return [
    { id: 'orders', label: period ? 'Orders' : 'Orders (shuru se)', value: period ? (orders ? count(orders.order_count) : '—') : count(figures?.order_count ?? 0),
      note: period && figures ? `Shuru se: ${count(figures.order_count)}` : undefined },
    ...(seesSpend ? [{ id: 'spend', label: period ? 'Khareedari' : 'Khareedari (kul)', value: spend === undefined ? '—' : formatRs(spend),
      note: period ? `Shuru se: ${formatRs(figures.spend!)}` : undefined }] : []),
    ...(seesSpend && period ? [{ id: 'average', label: 'Ausat bill', value: orders?.average ? formatRs(orders.average) : '—' }] : []),
    { id: 'last', label: 'Aakhri order', value: lastOrderText(orders ? orders.last_order_at : figures?.last_order_at),
      note: orders?.first_order_at ? `Pehla: ${formatDate(orders.first_order_at)}` : undefined },
  ];
}

function Dishes({ dishes }: { dishes: NonNullable<CustomerPageSummary['orders']>['dishes'] }) {
  return (
    <section aria-label="Pasand ki dishes" className={`p-4 ${CARD}`}>
      <h3 className="text-[15px] font-bold text-ink">Pasand ki dishes</h3>
      <p className="mb-2 text-[13px] text-ink-muted">Is muddat mein sab se zyada orders mein</p>
      {dishes.length === 0 ? (
        <p className="text-[13.5px] text-ink-secondary">Is muddat mein koi order nahi.</p>
      ) : (
        <ol className="flex flex-col gap-2 text-[14px]">
          {dishes.map((dish, index) => (
            <li key={dish.menu_item_id} className="flex flex-wrap justify-between gap-2">
              <span className="min-w-0 font-semibold break-words text-ink">{index + 1}. {dish.name}</span>
              <span className="tabular-nums text-ink-secondary">{count(dish.orders)} orders · {count(dish.quantity)} adad</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// --- Tabs: each reads when it is opened ----------------------------------------------------------------------

function TabList<T>({ label, noun, empty, list, rowKey, columns, note }: {
  label: string;
  noun: string;
  empty: string;
  list: { state: PagedState<T>; loadMore: () => void; retry: () => void };
  rowKey: (row: T) => string;
  columns: SheetColumn<T>[];
  note?: ReactNode;
}) {
  const { state } = list;
  if (state.status === 'loading') return <LoadingState label={`${label} aa rahe hain…`} rows={4} />;
  if (state.status === 'error') return <ErrorState title={`${label} nahi khul sake`} message={state.message} onRetry={list.retry} />;
  return (
    <>
      {state.rows.length === 0 ? <EmptyState title={empty} message="" /> : <Sheet<T> label={label} rows={state.rows} rowKey={rowKey} columns={columns} minWidth="min-w-[720px]" />}
      {state.nextCursor ? <LoadMore noun={noun} state={state.more} onLoadMore={list.loadMore} /> : null}
      {note ? <p className="border-t border-line px-3 py-2.5 text-[13px] text-ink-muted">{note}</p> : null}
    </>
  );
}
const useTab = <T,>(load: (cursor: string | null) => Promise<PageResult<T>>) => usePagedList<T>('tab', load, describePosError);

function OrdersTab({ customerId, period }: { customerId: string; period: CustomerPeriod }) {
  const list = useTab<CustomerOrderRow>(cursor => listCustomerOrders(customerId, period, cursor));
  const [open, setOpen] = useState<CustomerOrderRow | null>(null);
  return (
    <>
      <TabList<CustomerOrderRow>
        label="Orders"
        noun="orders"
        empty="Is muddat mein koi order nahi"
        list={list}
        rowKey={row => row.id}
        note="Dine-in ke orders par abhi customer nahi lagta, is liye woh yahan nahi aate."
        columns={[
          { label: 'Kab', width: '18%', render: row => <span className="whitespace-nowrap">{formatDateTime(row.created_at)}</span> },
          { label: 'Order', width: '11%', render: row => (
            <button type="button" className="font-bold text-action hover:underline" onClick={() => setOpen(row)}>#{row.order_number}</button>
          ) },
          { label: 'Qisam', width: '13%', render: row => ORDER_TYPE_LABELS[row.order_type] },
          { label: 'Kya mangwaya', width: '32%', render: row => <span className="break-words">{row.items.map(itemText).join(', ') || '—'}</span> },
          { label: 'Bill', width: '11%', numeric: true, render: row => formatRs(row.grand_total) },
          { label: 'Halat', width: '15%', render: row => (
            <span className="flex flex-wrap gap-1">
              <PaymentBadge state={row.payment_state} />
              {row.on_credit ? <Badge tone="warning">Udhaar</Badge> : null}
              {paisaOf(row.refunded) > 0n ? <Badge>{`Wapas ${formatRs(row.refunded)}`}</Badge> : null}
            </span>
          ) },
        ]}
      />
      {open ? <ItemHistoryDialog order={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function ComplaintsTab({ customerId }: { customerId: string }) {
  const list = useTab<ComplaintRow>(cursor => listComplaints({ customer_id: customerId }, cursor));
  return (
    <TabList<ComplaintRow>
      label="Shikayatein"
      noun="complaints"
      empty="Koi shikayat nahi"
      list={list}
      rowKey={row => row.id}
      columns={[
        { label: 'Number', width: '14%', render: row => (
          <Link to={`/pos/complaints?id=${encodeURIComponent(row.id)}`} className="font-bold text-action hover:underline">{row.complaint_no}</Link>
        ) },
        { label: 'Kab', width: '18%', render: row => formatDate(row.created_at) },
        { label: 'Qisam', width: '18%', render: row => CATEGORY[row.category] },
        { label: 'Baat', width: '34%', render: row => <span className="break-words">{row.subject}</span> },
        { label: 'Halat', width: '16%', render: row => <Badge tone={statusOf(row).tone}>{statusOf(row).label}</Badge> },
      ]}
    />
  );
}

const rating = (value: number | null) => (value === null ? '—' : `${value} / 5`);

function ReviewsTab({ customerId }: { customerId: string }) {
  const list = useTab<ReviewRow>(cursor => listCustomerReviews(customerId, cursor));
  return (
    <TabList<ReviewRow>
      label="Reviews"
      noun="reviews"
      empty="Koi review nahi"
      list={list}
      rowKey={row => row.id}
      columns={[
        { label: 'Kab', width: '16%', render: row => formatDate(row.created_at) },
        { label: 'Order', width: '12%', render: row => (row.order ? `#${row.order.order_number}` : '—') },
        { label: 'Khana', width: '11%', render: row => rating(row.food) },
        { label: 'Delivery', width: '11%', render: row => rating(row.delivery) },
        { label: 'Staff', width: '11%', render: row => rating(row.staff) },
        { label: 'Baat', width: '39%', render: row => <span className="break-words">{row.remark ?? '—'}</span> },
      ]}
    />
  );
}

function BookingsTab({ customerId }: { customerId: string }) {
  const list = useTab<Booking>(cursor => listCustomerBookings(customerId, cursor));
  return (
    <TabList<Booking>
      label="Bookings"
      noun="bookings"
      empty="Koi booking nahi"
      list={list}
      rowKey={row => row.id}
      columns={[
        { label: 'Kab', width: '24%', render: row => <span className="whitespace-nowrap">{formatDateTime(row.starts_at)}</span> },
        { label: 'Mehman', width: '12%', numeric: true, render: row => count(row.guests) },
        { label: 'Qisam', width: '14%', render: row => KIND_LABELS[row.kind] },
        { label: 'Table', width: '18%', render: row => (row.tables.length > 0 ? tablesText(row.tables) : '—') },
        { label: 'Farmaish', width: '18%', render: row => <span className="break-words">{row.request ?? '—'}</span> },
        { label: 'Halat', width: '14%', render: row => <Badge tone={STATE_BADGE[row.state].tone}>{STATE_BADGE[row.state].label}</Badge> },
      ]}
    />
  );
}
