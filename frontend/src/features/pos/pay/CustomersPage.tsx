import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ActiveStatusBadge,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  LoadMore,
  Modal,
  NoAccessState,
  PageIntro,
  Select,
  useToast,
} from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, plural } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useCsvDownload } from '../../../lib/use-csv-download';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import {
  addOpeningBalance,
  collectPayment,
  createCustomer,
  downloadCustomersCsv,
  getCustomer,
  listCustomerAddresses,
  listCustomers,
  listDeliveryAreas,
  listLedger,
  listPaymentMethods,
  setCustomersGroup,
  updateCustomer,
  updateCustomerAddress,
  type CustomerListQuery,
  type CustomerSort,
} from '../api';
import { LABELS_NOTE, LevelBadge, useCustomerLabels } from '../customer-labels';
import { ADDRESS_LABELS, addressLine, AddressPopup } from '../order/AddressPopup';
import { blacklistedByText, blacklistReasonOf } from '../order/BlacklistDialog';
import { CustomerTypeSwitch, ProfileFields, profileDraftOf, profilePatch, profileValues, validateProfile, type ProfileDraft } from '../order/CustomerQuickAdd';
import { DaysFields, daysDraftOf, daysValues, validateDays } from './CustomerDays';
import { BLACKLIST_APPROVAL_TEXT, CUSTOMER_DELIVERY_TEXT, describeBlacklistError, describePosError } from '../messages';
import { pendingFor, usePendingBlacklistRequests } from '../order/blacklist-requests';
import { billNumberText, formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { retryable } from '../order/send-utils';
import type { ApprovalRequest, CustomerAddress, CustomerDetail, CustomerFigures, CustomerInput, CustomerPatch, CustomerRow, DeliveryArea, LedgerEntry, PaymentMethod } from '../types';
import { count, dayMonth } from '../reports/sales-format';
import { CustomerFilters, lastOrderText, NO_CUSTOMER_FILTERS, type CustomerFilterValues } from './CustomerFilters';
import { CustomerGroupDialog, GROUP_MAX_CUSTOMERS, withGroup } from './CustomerGroupDialog';
import { balanceText } from './CustomerPicker';
import { quickTenders, REFERENCE_MAX, TENDER_GUARD_PAISA } from './pay-plan';
import { autoPrintEnabled, PrintPortal } from './receipt/print';
import { CollectionReceiptView } from './receipt/Receipts';
import { REASON_MAX, REASON_MIN } from './shift-parts';

/**
 * Mahir 9.4 (docs/engineering/mahir-9.4-groups-levels-contract.md 7): the list also shows group, level, orders, spend
 * and last order, with filters, sort, CSV and a group for the ticked customers.
 *
 * Customers and their credit (`/pos/customers`, docs/engineering/pos-3-contract.md
 * 13.8, 9; `customer.view`): search by phone or name; the list shows the
 * outstanding — or "Advance Rs X" when the balance is below zero (PKQ-38) —,
 * the limit, the available credit and the credit tick. A row opens the customer's
 * page (CRM-1, CustomerPage.tsx), which shows from here (useCustomerRecord): the
 * contact, credit settings (edit with `customer.credit.manage`, "This change
 * is recorded", PKQ-33), the ledger (a negative running balance is an
 * advance), Receive payment (`customer.credit.collect`, own open shift; above
 * the outstanding "Rs X will be kept as advance") and Opening balance (only
 * while the customer has no ledger entry, MINOR-1).
 */
export const customerPath = (id: string) => `/pos/customers/${encodeURIComponent(id)}`;
export const CUSTOMER_PAGE_SIZE = 50;
export const LEDGER_PAGE_SIZE = 20;
const NAME_MAX = 60;
const NOTE_MAX = 200;
const ALLERGY_MAX = 100;
const PREFERENCE_MAX = 200;
const PHONE_PATTERN = /^[+]?[0-9][0-9 -]{5,18}[0-9]$/;

export function CustomersPage() {
  const user = useCurrentUser();
  if (!can(user, 'customer.view')) {
    return <NoAccessState title="You don't have access to Customers" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <CustomersScreen />;
}

/** "Outstanding 0 · Advance Rs 300" / "Rs 600". */
function OutstandingCell({ customer }: { customer: Pick<CustomerRow, 'outstanding' | 'advance'> }) {
  if (paisaOf(customer.advance) > 0n) {
    return (
      <span data-testid="advance">
        Outstanding 0 · <strong className="text-success-700">Advance {formatRs(customer.advance)}</strong>
      </span>
    );
  }
  return <span className="tabular-nums">{formatRs(customer.outstanding)}</span>;
}

const RIGHT = 'px-3 py-2.5 text-right tabular-nums';

function CustomersScreen() {
  const user = useCurrentUser();
  const canManage = can(user, 'customer.credit.manage');
  const navigate = useNavigate();
  // CRM-1 (AC-9): coming back from a customer's page shows the list as it was left. Not in the address: it can hold a name or a phone.
  const kept = (useLocation().state as { list?: { search: string; filters: CustomerFilterValues; sort: CustomerSort } } | null)?.list;
  const [search, setSearch] = useState(kept?.search ?? '');
  const [filters, setFilters] = useState<CustomerFilterValues>(kept?.filters ?? NO_CUSTOMER_FILTERS);
  const [sort, setSort] = useState<CustomerSort>(kept?.sort ?? 'name');
  const settled = useDebouncedValue(search.trim(), 300);
  const { who } = filters;
  const creditOnly = who === 'CREDIT';
  // Mahir 9.4 (6): the list and the CSV ask with the same filters and sort.
  const query: CustomerListQuery = {
    ...(settled ? { search: settled } : {}),
    ...(filters.group ? { group: filters.group } : {}),
    ...(filters.level ? { level: filters.level } : {}),
    ...(who === 'CREDIT' ? { credit_allowed: true } : who ? { who } : {}),
    ...(sort !== 'name' ? { sort } : {}),
  };
  const key = JSON.stringify(query);
  const { state, loadMore, retry, patch } = usePagedList<CustomerRow>(
    key,
    cursor => listCustomers({ ...query, figures: true, limit: CUSTOMER_PAGE_SIZE, cursor }),
    describePosError,
  );
  const { labels, error: labelsError } = useCustomerLabels();
  const csv = useCsvDownload(() => downloadCustomersCsv(query), describePosError, 'CSV nahi bani');
  const [adding, setAdding] = useState(false);
  // The ticked customers of this list; another filter or sort starts without ticks.
  const [ticked, setTicked] = useState<{ key: string; ids: readonly string[] }>({ key, ids: [] });
  const [grouping, setGrouping] = useState<'SET' | 'REMOVE' | null>(null);
  const rows = state.status === 'live' ? state.rows : [];
  const ids = ticked.key === key ? ticked.ids : [];
  const tick = (next: readonly string[]) => setTicked({ key, ids: next });
  const allTicked = rows.length > 0 && ids.length === rows.length;
  const filtered = settled !== '' || Object.values(filters).some(Boolean);

  // One page per visit of the list, also for a second click before the page is there (else "back" needs two).
  const opening = useRef(false);
  async function open(id: string) {
    if (opening.current) return;
    opening.current = true;
    await navigate('/pos/customers', { replace: true, state: { list: { search, filters, sort } } });
    await navigate(customerPath(id), { state: { fromList: true } });
  }

  const addButton = <Button onClick={() => setAdding(true)}>+ Customer</Button>;
  const sortHead = (label: string, by: CustomerSort) => (
    <th scope="col" className="px-3 py-2 text-right" aria-sort={sort === by ? 'descending' : undefined}>
      <button type="button" className="font-bold hover:underline" title={sort === by ? 'Naam se tarteeb' : 'Zyada wale pehle'} onClick={() => setSort(sort === by ? 'name' : by)}>
        {label}
        {sort === by ? ' ▼' : ''}
      </button>
    </th>
  );

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading customers…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load customers" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = (
      <EmptyState
        title={filtered ? 'Koi customer nahi mila' : 'Abhi koi customer nahi'}
        message={filtered ? 'Naam ya phone ke hindse likhein, ya filter badlein.' : 'Customer Counter par ya yahan se likha jata hai.'}
        action={canManage ? addButton : undefined}
      />
    );
  else
    body = (
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[900px] text-[13.5px]" aria-label="Customers">
          <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
            <tr>
              {canManage ? (
                <th scope="col" className="w-10 px-3 py-2">
                  <TickBox label="Sab customers chunein" checked={allTicked} onChange={next => tick(next ? rows.map(row => row.id) : [])} />
                </th>
              ) : null}
              <th scope="col" className="px-3 py-2">Customer</th>
              <th scope="col" className="px-3 py-2">Group</th>
              <th scope="col" className="px-3 py-2">Level</th>
              {sortHead('Orders', 'orders')}
              {canManage ? sortHead('Khareedari (kul)', 'spend') : null}
              <th scope="col" className="px-3 py-2">Aakhri order</th>
              <th scope="col" className="px-3 py-2">Outstanding</th>
              {creditOnly ? (
                <>
                  <th scope="col" className="px-3 py-2 text-right">Limit</th>
                  <th scope="col" className="px-3 py-2 text-right">Available</th>
                  <th scope="col" className="px-3 py-2">Credit</th>
                </>
              ) : null}
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">Kholein</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(row => (
              <tr key={row.id} className="cursor-pointer hover:bg-canvas-hover" onClick={() => void open(row.id)} data-testid={`customer-${row.id}`}>
                {canManage ? (
                  <td className="px-3 py-2.5" onClick={event => event.stopPropagation()}>
                    <TickBox label={`${row.name} chunein`} checked={ids.includes(row.id)} onChange={next => tick(next ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
                  </td>
                ) : null}
                <th scope="row" className="px-3 py-2.5 text-left font-normal">
                  <span className="flex flex-wrap items-center gap-2">
                    <button type="button" className="text-left font-semibold text-ink hover:underline" onClick={() => void open(row.id)}>
                      {row.name}
                    </button>
                    {row.active ? null : <Badge>Band</Badge>}
                  </span>
                  <span className="block tabular-nums text-ink-secondary">{row.phone}</span>
                </th>
                <td className="px-3 py-2.5">{row.group?.name ?? '—'}</td>
                <td className="px-3 py-2.5">{row.level ? <LevelBadge level={row.level} /> : '—'}</td>
                <td className={RIGHT}>{row.figures ? count(row.figures.order_count) : '—'}</td>
                {canManage ? <td className={RIGHT}>{row.figures?.spend !== undefined ? formatRs(row.figures.spend) : '—'}</td> : null}
                <td className="whitespace-nowrap px-3 py-2.5">{lastOrderText(row.figures?.last_order_at)}</td>
                <td className="px-3 py-2.5" data-testid="outstanding">
                  <OutstandingCell customer={row} />
                </td>
                {creditOnly ? (
                  <>
                    <td className={RIGHT}>{formatRs(row.credit_limit)}</td>
                    <td className={RIGHT}>{formatRs(row.available_credit)}</td>
                    <td className="px-3 py-2.5">{row.credit_allowed ? <Badge tone="success">✓ Credit</Badge> : <span className="text-ink-muted">No credit</span>}</td>
                  </>
                ) : null}
                <td className="px-3 py-2.5 text-right">
                  <Button size="sm" variant="secondary" aria-label={`${row.name} kholein`} onClick={() => void open(row.id)}>
                    Kholein
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Customers"
        actions={
          <>
            {can(user, 'customer.export') ? (
              <Button variant="secondary" loading={csv.downloading} onClick={() => void csv.exportCsv()}>
                CSV
              </Button>
            ) : null}
            {canManage ? addButton : null}
          </>
        }
      />
      <section aria-label="Customers" className="min-w-0 rounded-card border border-line bg-canvas shadow-card">
        <CustomerFilters search={search} onSearch={setSearch} values={filters} onChange={setFilters} labels={labels} error={labelsError} />
        {ids.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line bg-canvas-muted px-3 py-2" data-testid="ticked-bar">
            <span role="status" className="mr-auto text-[13px] font-semibold text-ink">
              {plural(ids.length, 'customer', 'customers')} chune{ids.length > GROUP_MAX_CUSTOMERS ? ` · aik baar mein zyada se zyada ${GROUP_MAX_CUSTOMERS}` : ''}
            </span>
            <Button size="sm" disabled={ids.length > GROUP_MAX_CUSTOMERS} onClick={() => setGrouping('SET')}>
              Group lagayein
            </Button>
            <Button size="sm" variant="secondary" disabled={ids.length > GROUP_MAX_CUSTOMERS} onClick={() => setGrouping('REMOVE')}>
              Group hatayein
            </Button>
            <Button size="sm" variant="ghost" onClick={() => tick([])}>
              Chunao khatam
            </Button>
          </div>
        ) : null}
        <div className="border-t border-line">{body}</div>
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="customers" state={state.more} onLoadMore={loadMore} /> : null}
      </section>
      <p className="text-[13px] text-ink-secondary">{LABELS_NOTE}</p>
      {grouping ? (
        <CustomerGroupDialog
          customerIds={ids}
          remove={grouping === 'REMOVE'}
          groups={labels.groups}
          onSaved={group => {
            patch(current => current.map(row => (ids.includes(row.id) ? { ...row, group } : row)));
            tick([]);
            setGrouping(null);
          }}
          onClose={() => setGrouping(null)}
        />
      ) : null}
      {adding ? (
        <CustomerFormDialog
          customer={null}
          onSaved={row => void open(row.id)}
          onOpenExisting={id => void open(id)}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
}

function TickBox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <input type="checkbox" aria-label={label} checked={checked} onChange={event => onChange(event.target.checked)} className="h-5 w-5 cursor-pointer rounded accent-action align-middle" />;
}

// --- Record -----------------------------------------------------------------------------------------
const absPaisa = (amount: string): bigint => {
  const paisa = paisaOf(amount);
  return paisa < 0n ? -paisa : paisa;
};

const LEDGER_LABELS: Record<LedgerEntry['kind'], string> = { OPENING: 'Opening balance', CHARGE: 'Credit bill', COLLECTION: 'Payment received' };

function balanceAfter(value: string): ReactNode {
  const paisa = paisaOf(value);
  return paisa < 0n ? <span className="font-semibold text-success-700">Advance {formatRs(-paisa)}</span> : formatRs(paisa);
}

/**
 * One customer's record (CRM-1, docs/engineering/crm-1-customer-page-contract.md 4): his figures, address book, ledger and
 * dialogs, once for his page (CustomerPage.tsx) and for the drawer of the Counter's Due orders. `drawer`: with the labels
 * summary and wide figures; the page shows the labels in its head.
 */
export function useCustomerRecord(customerId: string, { onOpen, onSaved, drawer = false }: { onOpen: (id: string) => void; onSaved?: (row: CustomerRow) => void; drawer?: boolean }) {
  const user = useCurrentUser();
  const toast = useToast();
  const canManage = can(user, 'customer.credit.manage');
  const canCollect = can(user, 'customer.credit.collect');
  const [detail, setDetail] = useState<CustomerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  // `cursor`: the X-Next-Cursor of the last ledger page read (6.1 paging); null until the first "More" (the detail's newest 20 carry none).
  const [ledger, setLedger] = useState<{ rows: LedgerEntry[]; more: 'idle' | 'loading' | 'error'; done: boolean; cursor: string | null }>({ rows: [], more: 'idle', done: false, cursor: null });
  const [dialog, setDialog] = useState<'EDIT' | 'COLLECT' | 'OPENING' | null>(null);
  // Mahir 1.11 amendment 1 (13.5): this customer's waiting BLACKLIST request (read when the customer opens).
  const pendingBlacklist = usePendingBlacklistRequests(customerId);
  const [printing, setPrinting] = useState<ReactNode | null>(null);
  const donePrinting = useCallback(() => setPrinting(null), []);

  useEffect(() => {
    let ignore = false;
    getCustomer(customerId).then(
      answer => {
        if (ignore) return;
        setDetail(answer);
        setLedger({ rows: answer.ledger, more: 'idle', done: answer.ledger.length < LEDGER_PAGE_SIZE, cursor: null });
      },
      (failure: unknown) => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [customerId, token]);

  function changed(row: CustomerRow) {
    onSaved?.(row);
    setDetail(current => (current ? { ...current, ...row } : current));
  }

  function loadMoreLedger() {
    if (ledger.rows.length === 0) return;
    setLedger(current => ({ ...current, more: 'loading' }));
    // The server's cursor is opaque (X-Next-Cursor, 6.1): the first "More" reads the newest rows again with one page more
    // (those already shown are skipped), later ones continue from the cursor of the page before.
    const query = ledger.cursor ? { limit: LEDGER_PAGE_SIZE, cursor: ledger.cursor } : { limit: ledger.rows.length + LEDGER_PAGE_SIZE };
    listLedger(customerId, query).then(
      page =>
        setLedger(current => ({
          rows: [...current.rows, ...page.rows.filter(row => !current.rows.some(known => known.entry_no === row.entry_no))],
          more: 'idle',
          done: page.nextCursor === null,
          cursor: page.nextCursor,
        })),
      () => setLedger(current => ({ ...current, more: 'error' })),
    );
  }

  const record = detail ? (
      <>
        <dl className={`grid grid-cols-2 gap-3 ${drawer ? 'sm:grid-cols-4' : ''}`}>
          <div className="rounded-control border border-line px-3 py-2">
            <dt className="text-[12px] font-semibold text-ink-muted">Outstanding</dt>
            <dd className="text-[20px] font-extrabold tabular-nums text-ink" data-testid="detail-outstanding">
              {formatRs(detail.outstanding)}
            </dd>
          </div>
          <div className="rounded-control border border-line px-3 py-2">
            <dt className="text-[12px] font-semibold text-ink-muted">Advance</dt>
            <dd className={`text-[20px] font-extrabold tabular-nums ${paisaOf(detail.advance) > 0n ? 'text-success-700' : 'text-ink'}`} data-testid="detail-advance">
              {formatRs(detail.advance)}
            </dd>
          </div>
          <div className="rounded-control border border-line px-3 py-2">
            <dt className="text-[12px] font-semibold text-ink-muted">Limit</dt>
            <dd className="text-[20px] font-extrabold tabular-nums text-ink">{formatRs(detail.credit_limit)}</dd>
          </div>
          <div className="rounded-control border border-line px-3 py-2">
            <dt className="text-[12px] font-semibold text-ink-muted">Available credit</dt>
            <dd className="text-[20px] font-extrabold tabular-nums text-ink">{formatRs(detail.available_credit)}</dd>
          </div>
        </dl>
        <p className="text-[13px] text-ink-secondary">{balanceText(detail)}{detail.note ? ` · ${detail.note}` : ''}</p>
        {drawer && detail.figures ? <LabelSummary detail={detail} figures={detail.figures} /> : null}
        <ProfileSummary customer={detail} withDateOfBirth={drawer} pending={pendingFor(pendingBlacklist.state, detail.id)} />
        <AddressBook customerId={detail.id} customerName={detail.name} canManage={canManage} />
        {paisaOf(detail.advance) > 0n && (!detail.credit_allowed || !detail.active) ? (
          <p className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700" data-testid="advance-blocked">
            Advance {formatRs(detail.advance)} cannot be used while credit is off.
          </p>
        ) : null}
        {detail.pending_credit_requests.length > 0 ? (
          <div className="rounded-control bg-warning-50 px-3 py-2 text-[13px] text-warning-700">
            {detail.pending_credit_requests.map(request => (
              <p key={request.id}>
                Waiting for approval: CR-{request.request_number} · {formatRs(request.credit_amount)} · {request.requested_by_name} at {request.counter_name}
              </p>
            ))}
          </div>
        ) : null}
      </>
  ) : null;

  const ledgerList = (
        <section aria-label="Ledger" className="flex flex-col gap-1">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Ledger (newest first)</h3>
          {ledger.rows.length === 0 ? (
            <p className="text-[13px] text-ink-muted">No entry yet.</p>
          ) : (
            <table className="w-full text-[13px]" aria-label="Ledger entries">
              <thead className="text-left text-[11.5px] font-semibold text-ink-muted">
                <tr>
                  <th className="py-1 pr-2">#</th>
                  <th className="py-1 pr-2">When</th>
                  <th className="py-1 pr-2">Entry</th>
                  <th className="py-1 pr-2 text-right">Amount</th>
                  <th className="py-1 text-right">Balance after</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ledger.rows.map(entry => (
                  <tr key={entry.entry_no} data-testid={`ledger-${entry.entry_no}`}>
                    <td className="py-1.5 pr-2 text-ink-muted tabular-nums">{entry.entry_no}</td>
                    <td className="py-1.5 pr-2 tabular-nums">{formatDateTime(entry.created_at)}</td>
                    <td className="py-1.5 pr-2">
                      <span className="font-semibold text-ink">{LEDGER_LABELS[entry.kind]}</span>{' '}
                      <span className="text-ink-secondary">
                        {[
                          entry.bill_number !== null ? `Bill ${billNumberText(entry)}` : null,
                          entry.order_number !== null ? `Order #${entry.order_number}` : null,
                          entry.credit_request_number !== null ? `CR-${entry.credit_request_number}` : null,
                          entry.collection_number !== null ? `Collection ${entry.collection_number}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        {entry.note ? ` · ${entry.note}` : ''} · {entry.created_by_name}
                      </span>
                    </td>
                    <td className={`py-1.5 pr-2 text-right tabular-nums ${entry.kind === 'COLLECTION' ? 'text-success-700' : 'text-ink'}`}>
                      {/* The ledger amount is signed (a COLLECTION is stored negative, contract 2.2): the sign comes from the kind. */}
                      {entry.kind === 'COLLECTION' ? '−' : '+'}
                      {formatRs(absPaisa(entry.amount))}
                    </td>
                    <td className="py-1.5 text-right tabular-nums" data-testid="balance-after">
                      {balanceAfter(entry.balance_after)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!ledger.done && ledger.rows.length > 0 ? <LoadMore noun="entries" state={ledger.more} onLoadMore={loadMoreLedger} /> : null}
        </section>
  );

  const dialogs = (
    <>
      {detail && dialog === 'EDIT' ? (
        <CustomerFormDialog
          customer={detail}
          onSaved={(row, daysChanged) => {
            changed(row);
            setDialog(null);
            if (daysChanged) setToken(value => value + 1);
            toast.success({ title: 'Customer saved', detail: 'The change is recorded.' });
          }}
          onOpenExisting={id => {
            setDialog(null);
            onOpen(id);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {detail && dialog === 'OPENING' ? (
        <OpeningBalanceDialog
          customer={detail}
          onSaved={row => {
            changed(row);
            setDialog(null);
            setToken(value => value + 1);
            toast.success({ title: 'Opening balance entered' });
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {detail && dialog === 'COLLECT' ? (
        <CollectionDialog
          customer={detail}
          onSaved={answer => {
            changed(answer.customer);
            setDialog(null);
            setToken(value => value + 1);
            toast.success({ title: `Collection ${answer.collection.collection_number} received`, detail: balanceText(answer.customer) });
            if (autoPrintEnabled()) setPrinting(<CollectionReceiptView receipt={answer.receipt} />);
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {printing ? <PrintPortal onDone={donePrinting}>{printing}</PrintPortal> : null}
    </>
  );

  return {
    detail,
    error,
    retry: () => {
      setError(null);
      setToken(value => value + 1);
    },
    record,
    ledgerList,
    dialogs,
    dialogOpen: dialog !== null,
    /** Each only with its right (and the opening balance only while the ledger is empty), else absent. */
    edit: detail && canManage ? () => setDialog('EDIT') : undefined,
    openingBalance: detail && canManage && detail.opening_balance_allowed ? () => setDialog('OPENING') : undefined,
    receive: detail && canCollect ? () => setDialog('COLLECT') : undefined,
  };
}

/** The record over another screen: the Counter's Due orders (Mahir 2.5), where leaving the page would lose the cart. */
export function CustomerDrawer({ customerId, onSaved, onClose, onOpen }: {
  customerId: string;
  onSaved: (row: CustomerRow) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const { detail, error, retry, record, ledgerList, dialogs, dialogOpen, edit, openingBalance, receive } = useCustomerRecord(customerId, { onOpen, onSaved, drawer: true });
  let body;
  if (error && !detail) body = <ErrorState title="Couldn't load the customer" message={error} onRetry={retry} />;
  else if (!detail) body = <LoadingState label="Loading the customer…" rows={4} />;
  else
    body = (
      <div className="flex flex-col gap-4" data-testid="customer-detail">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[18px] font-extrabold text-ink">{detail.name}</span>
          <span className="tabular-nums text-ink-secondary">{detail.phone}</span>
          <ActiveStatusBadge active={detail.active} />
          {detail.credit_allowed ? <Badge tone="success">Credit allowed</Badge> : <Badge>No credit</Badge>}
        </div>
        {record}
        {ledgerList}
      </div>
    );
  return (
    <>
      <Modal
        open={!dialogOpen}
        size="medium"
        title="Customer"
        onClose={onClose}
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            {openingBalance ? (
              <Button variant="secondary" onClick={openingBalance}>
                Opening balance
              </Button>
            ) : null}
            {edit ? (
              <Button variant="secondary" onClick={edit}>
                Edit
              </Button>
            ) : null}
            {receive ? <Button onClick={receive}>Receive payment</Button> : null}
          </>
        }
      >
        {body}
      </Modal>
      {dialogs}
    </>
  );
}

/** Mahir 9.4 (7): group, level with its end ("Gold, 12 Jan tak") and the figures; the Rs only when the server sent them. */
function LabelSummary({ detail, figures }: { detail: CustomerDetail; figures: CustomerFigures }) {
  const level = detail.level;
  const cells: [string, ReactNode][] = [
    ['Group', detail.group?.name ?? '—'],
    ['Level', level ? <span className="inline-flex flex-wrap items-center gap-1.5"><LevelBadge level={level} />{level.held_until ? `${dayMonth(level.held_until)} tak` : null}</span> : '—'],
    ['Orders', count(figures.order_count)],
    ...(figures.spend !== undefined ? [['Khareedari (kul)', formatRs(figures.spend)] as [string, ReactNode]] : []),
    ['Aakhri order', lastOrderText(figures.last_order_at)],
  ];
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2 rounded-control border border-line px-3 py-2" data-testid="customer-labels">
      {cells.map(([label, value]) => (
        <div key={label}>
          <dt className="text-[12px] font-semibold text-ink-muted">{label}</dt>
          <dd className="text-[14px] font-semibold tabular-nums text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// --- Add / edit (6.8, PKQ-33) ----------------------------------------------------------------------
export function CustomerFormDialog({
  customer,
  onSaved: onSavedWith,
  onOpenExisting,
  onClose,
}: {
  customer: (CustomerRow & Partial<Pick<CustomerDetail, 'birthday' | 'special_days'>>) | null;
  /** `daysChanged`: also the birthday or a named day, which the answer does not carry (CRM-4). */
  onSaved: (row: CustomerRow, daysChanged: boolean) => void;
  onOpenExisting: (id: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(customer?.name ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [creditAllowed, setCreditAllowed] = useState(customer?.credit_allowed ?? false);
  const [limit, setLimit] = useState(customer ? String(Number.parseFloat(customer.credit_limit)) : '0');
  const [note, setNote] = useState(customer?.note ?? '');
  // CRM-2: only here, not in the draft the Counter's quick add shares.
  const [allergy, setAllergy] = useState(customer?.allergy ?? '');
  const [preference, setPreference] = useState(customer?.preference ?? '');
  const [active, setActive] = useState(customer?.active ?? true);
  // Mahir 1.2 (contract 4, 6.7): the profile fields, shared with the Counter's quick add.
  const [profile, setProfile] = useState<ProfileDraft>(() => profileDraftOf(customer));
  // CRM-4: the birthday and the named days; those only for who may write them.
  const writesNamedDays = can(useCurrentUser(), 'crm.followup.manage');
  const [days, setDays] = useState(() => daysDraftOf(customer));
  const daysErrors = validateDays(days);
  const onSaved = (row: CustomerRow) => onSavedWith(row, JSON.stringify(daysValues(days)) !== JSON.stringify(daysValues(daysDraftOf(customer))));
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<{ id: string; name: string } | null>(null);
  // Mahir 9.4 (7): the group is its own call after the save; `half` = the customer is saved, the group is not yet.
  const { labels, error: labelsError } = useCustomerLabels();
  const [groupId, setGroupId] = useState(customer?.group?.id ?? '');
  const [half, setHalf] = useState<CustomerRow | null>(null);
  const groupChanged = groupId !== (customer?.group?.id ?? '');
  const groupChoices = withGroup(labels.groups, customer?.group);

  const nameError = name.trim() === '' ? 'Type the name.' : name.trim().length > NAME_MAX ? `At most ${NAME_MAX} characters.` : undefined;
  const phoneError = !PHONE_PATTERN.test(phone.trim()) ? 'Type the phone like 0300-1234567.' : undefined;
  const limitPaisa = parseAmount(limit);
  const limitError = limitPaisa === null ? 'Type the limit like 5000 (0 = no credit).' : undefined;
  const noteLength = note.trim().length;
  const noteError = noteLength > 0 && (noteLength < REASON_MIN || noteLength > NOTE_MAX) ? `A note has ${REASON_MIN} to ${NOTE_MAX} characters (or none).` : undefined;
  const allergyError = allergy.trim().length > ALLERGY_MAX ? `At most ${ALLERGY_MAX} characters.` : undefined;
  const preferenceError = preference.trim().length > PREFERENCE_MAX ? `At most ${PREFERENCE_MAX} characters.` : undefined;
  const profileErrors = validateProfile({ ...profile, dateOfBirth: '' });
  const valid = !nameError && !phoneError && !limitError && !noteError && !allergyError && !preferenceError && Object.keys(profileErrors).length === 0
    && !daysErrors.birthday && !(writesNamedDays && daysErrors.named.some(Boolean));
  const advance = customer ? paisaOf(customer.advance) : 0n;

  function body(): CustomerInput | CustomerPatch {
    const values = {
      name: name.trim(),
      phone: phone.trim(),
      credit_allowed: creditAllowed,
      credit_limit: fromPaisa(limitPaisa ?? 0n),
      note: note.trim() || null,
    };
    const texts = { allergy: allergy.trim() || null, preference: preference.trim() || null };
    const { date_of_birth, birthday, special_days } = daysValues(days);
    const full = { ...profile, dateOfBirth: date_of_birth ?? '' };
    if (!customer) return { ...values, ...(birthday ? { birthday } : {}), ...(writesNamedDays && special_days.length > 0 ? { special_days } : {}), ...(texts.allergy ? { allergy: texts.allergy } : {}), ...(texts.preference ? { preference: texts.preference } : {}), ...profileValues(full) };
    const patch: CustomerPatch = { ...profilePatch(full, customer) };
    // A date with its year takes the place of a birthday without one by itself (contract R-3).
    if (!date_of_birth && birthday !== (customer.birthday ?? null)) patch.birthday = birthday;
    if (writesNamedDays && JSON.stringify(special_days) !== JSON.stringify((customer.special_days ?? []).map(({ name: label, day }) => ({ name: label, day })))) patch.special_days = special_days;
    if (values.name !== customer.name) patch.name = values.name;
    if (values.phone !== customer.phone) patch.phone = values.phone;
    if (values.credit_allowed !== customer.credit_allowed) patch.credit_allowed = values.credit_allowed;
    if (paisaOf(values.credit_limit) !== paisaOf(customer.credit_limit)) patch.credit_limit = values.credit_limit;
    if (values.note !== customer.note) patch.note = values.note;
    if (texts.allergy !== (customer.allergy ?? null)) patch.allergy = texts.allergy;
    if (texts.preference !== (customer.preference ?? null)) patch.preference = texts.preference;
    if (active !== customer.active) patch.active = active;
    return patch;
  }

  /** The customer is saved: now the group, when it changed. */
  async function saveGroup(row: CustomerRow, savedNow: boolean) {
    if (!groupChanged) {
      onSaved(row);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await setCustomersGroup([row.id], groupId || null);
    } catch (failure) {
      if (savedNow) setHalf(row);
      setError(describePosError(failure));
      setConfirming(false);
      setSaving(false);
      return;
    }
    onSaved({ ...row, group: groupChoices.find(group => group.id === groupId) ?? null });
  }

  async function save() {
    if (half) {
      await saveGroup(half, true);
      return;
    }
    if (!valid) return;
    const payload = body();
    if (customer && Object.keys(payload).length === 0) {
      if (groupChanged) await saveGroup(customer, false);
      else onClose();
      return;
    }
    // PKQ-33: every change is recorded; credit allowed and the limit are confirmed first.
    if (customer && !confirming && ('credit_allowed' in payload || 'credit_limit' in payload || 'active' in payload)) {
      setConfirming(true);
      return;
    }
    setSaving(true);
    setError(null);
    setExisting(null);
    let row: CustomerRow;
    try {
      row = customer ? await updateCustomer(customer.id, payload) : await createCustomer(payload as CustomerInput);
    } catch (failure) {
      setConfirming(false);
      if (failure instanceof ApiError && failure.code === 'DUPLICATE_CUSTOMER_PHONE') {
        const other = failure.details?.customer as CustomerRow | undefined;
        if (other) setExisting({ id: other.id, name: other.name });
      }
      // Amendment 1 (E-6): a set while a Cashier's BLACKLIST request waits → 409 APPROVAL_PENDING with the blacklist's text.
      setError(describeBlacklistError(failure));
      setSaving(false);
      return;
    }
    setSaving(false);
    await saveGroup(row, true);
  }

  const groupSelect = (
    <Select
      label="Group"
      value={groupId}
      options={[{ value: '', label: 'Koi group nahi' }, ...groupChoices.map(group => ({ value: group.id, label: group.name }))]}
      onChange={event => setGroupId(event.target.value)}
      disabled={saving}
      hint={labelsError ?? undefined}
    />
  );
  if (half) {
    return (
      <Modal
        open
        size="small"
        title={half.name}
        onClose={() => onSaved(half)}
        dismissible={!saving}
        footer={
          <>
            <Button variant="secondary" onClick={() => onSaved(half)} disabled={saving}>
              Group ke baghair band karein
            </Button>
            <Button onClick={() => void save()} loading={saving}>
              Dobara koshish
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p role="alert" className="rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700">
            Customer save ho gaya, group nahi laga.{error ? ` ${error}` : ''}
          </p>
          {groupSelect}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      size="small"
      title={customer ? `Edit ${customer.name}` : 'Add customer'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={confirming ? () => setConfirming(false) : onClose} disabled={saving}>
            {confirming ? 'Back' : 'Cancel'}
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!valid}>
            {confirming ? 'Yes, save' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        {confirming ? (
          <p role="alert" className="rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700" data-testid="credit-confirm">
            This change is recorded (who, when, before and after). Credit {creditAllowed ? 'allowed' : 'not allowed'}, limit {formatRs(fromPaisa(limitPaisa ?? 0n))}
            {customer && active !== customer.active ? `, ${active ? 'switched on' : 'switched off'}` : ''}. Save it?
          </p>
        ) : null}
        <Input label="Name" value={name} maxLength={NAME_MAX + 10} onChange={event => setName(event.target.value)} error={name !== '' ? nameError : undefined} required autoFocus data-autofocus />
        <Input label="Phone" value={phone} inputMode="tel" onChange={event => setPhone(event.target.value)} error={phone !== '' ? phoneError : undefined} required />
        <Checkbox label="Credit allowed (udhaar)" checked={creditAllowed} onChange={setCreditAllowed} />
        <Input label="Credit limit (Rs)" value={limit} inputMode="decimal" onChange={event => setLimit(event.target.value)} error={limitError} required />
        {customer ? <Checkbox label="Active" checked={active} onChange={setActive} /> : null}
        {advance > 0n && (!creditAllowed || !active) ? (
          <p className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700" data-testid="advance-blocked">
            Advance {formatRs(advance)} cannot be used while credit is off.
          </p>
        ) : null}
        <Input label="Note (optional)" value={note} maxLength={NOTE_MAX + 10} onChange={event => setNote(event.target.value)} error={noteError} />
        <Input label="Allergy (optional)" value={allergy} maxLength={ALLERGY_MAX + 10} onChange={event => setAllergy(event.target.value)} error={allergyError} hint="Jaise: mungphali, anda. Khali = koi allergy nahi likhi." />
        <Input label="Pasand (optional)" value={preference} maxLength={PREFERENCE_MAX + 10} onChange={event => setPreference(event.target.value)} error={preferenceError} hint="Jaise: mirch kam, raita saath." />
        <DaysFields draft={days} onChange={setDays} errors={daysErrors} named={writesNamedDays} disabled={saving} />
        {groupSelect}
        <CustomerTypeSwitch value={profile.customerType} onChange={customerType => setProfile(current => ({ ...current, customerType }))} />
        <details className="rounded-control border border-line px-3 py-2" open={Object.keys(profileErrors).length > 0 || undefined}>
          <summary className="cursor-pointer text-[13.5px] font-bold">Mazeed (optional)</summary>
          <div className="mt-3">
            <ProfileFields draft={profile} onChange={change => setProfile(current => ({ ...current, ...change }))} errors={profileErrors} withDateOfBirth={false} />
          </div>
        </details>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        {existing ? (
          <Button size="sm" variant="secondary" onClick={() => onOpenExisting(existing.id)}>
            Open {existing.name}
          </Button>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

// --- Mahir 1.2: profile and address book (contract 6.7) ------------------------------------------
function ProfileSummary({ customer, withDateOfBirth, pending }: { customer: CustomerRow; withDateOfBirth: boolean; pending: ApprovalRequest | null }) {
  const rows: [string, string | null | undefined][] = [
    ['Doosra number', customer.alt_phone],
    ['Landline', customer.landline],
    ['Email', customer.email],
    // On the page it stands under "Khaas din" (CRM-4).
    ['Date of birth', withDateOfBirth ? customer.date_of_birth : null],
    ['City', customer.city],
    ['NTN', customer.ntn],
  ];
  const shown = rows.filter((row): row is [string, string] => typeof row[1] === 'string' && row[1] !== '');
  return (
    <div className="flex flex-col gap-1.5" data-testid="customer-profile">
      <div className="flex flex-wrap gap-2">
        <Badge>{customer.customer_type === 'BUSINESS' ? 'Business' : 'Individual'}</Badge>
        {customer.blacklisted ? <Badge tone="danger">Blacklist</Badge> : null}
        {!customer.blacklisted && pending ? <Badge tone="warning">{BLACKLIST_APPROVAL_TEXT.pendingTag}</Badge> : null}
      </div>
      {!customer.blacklisted && pending ? (
        // Mahir 1.11 amendment 1 (13.5): a Cashier's blacklist waits for a Manager / Owner (decided under Blacklist or Approvals).
        <p className="text-[13px] font-medium text-warning-700" data-testid="customer-blacklist-pending">
          {BLACKLIST_APPROVAL_TEXT.asked(pending.request_number)} · {pending.reason} · {BLACKLIST_APPROVAL_TEXT.askedBy}: {pending.requested_by_name}
        </p>
      ) : null}
      {customer.blacklisted ? (
        // Mahir 1.11 (F-8): the reason, by and when ("—" for a customer blacklisted before 1.11, D-5).
        <p className="text-[13px] font-semibold text-danger-700" data-testid="customer-blacklist">
          {CUSTOMER_DELIVERY_TEXT.flag(blacklistReasonOf(customer))} · {blacklistedByText(customer)}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]">
          {shown.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-ink-muted">{label}</dt>
              <dd className="text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/**
 * The customer's active addresses (A3); edit and switch off (A5) with `customer.credit.manage`. Mahir 1.11 (F-3): also
 * the Counter's "Customer addresses" window — `areas` adds each address's area charge, `refreshToken` reads the list again.
 */
export function AddressBook({
  customerId,
  customerName,
  canManage,
  areas: chargeAreas,
  refreshToken = 0,
}: {
  customerId: string;
  customerName: string;
  canManage: boolean;
  areas?: readonly DeliveryArea[] | undefined;
  refreshToken?: number;
}) {
  const toast = useToast();
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: CustomerAddress[] }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [editing, setEditing] = useState<CustomerAddress | null>(null);
  const [removing, setRemoving] = useState<CustomerAddress | null>(null);
  const [areas, setAreas] = useState<DeliveryArea[]>([]);
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    listCustomerAddresses(customerId).then(
      rows => {
        if (!ignore) setState({ status: 'live', rows });
      },
      (failure: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePosError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [customerId, token, refreshToken]);

  function edit(address: CustomerAddress) {
    setEditing(address);
    // The area list for the select; when it cannot be read the saved area stays as it is.
    listDeliveryAreas({ active: true }).then(setAreas, () => setAreas([]));
  }

  function replace(address: CustomerAddress) {
    setState(current => (current.status === 'live' ? { status: 'live', rows: current.rows.map(row => (row.id === address.id ? address : row)).filter(row => row.active) } : current));
  }

  async function remove(address: CustomerAddress) {
    setBusy(true);
    setRemoveError(null);
    try {
      replace(await updateCustomerAddress(customerId, address.id, { active: false }));
      setRemoving(null);
      toast.success({ title: 'Address switched off', detail: 'The change is recorded.' });
    } catch (failure) {
      setRemoveError(describePosError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Addresses" className="flex flex-col gap-1">
      <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Addresses</h3>
      {state.status === 'loading' ? <p className="text-[13px] text-ink-muted">Loading…</p> : null}
      {state.status === 'error' ? (
        <p role="alert" className="text-[13px] text-danger-700">
          {state.message}{' '}
          <button type="button" className="font-semibold underline" onClick={() => setToken(value => value + 1)}>
            Try again
          </button>
        </p>
      ) : null}
      {state.status === 'live' && state.rows.length === 0 ? <p className="text-[13px] text-ink-muted">No saved address.</p> : null}
      {state.status === 'live' && state.rows.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line text-[13px]">
          {state.rows.map(address => (
            <li key={address.id} className="flex items-center gap-2 py-1.5" data-testid={`address-${address.id}`}>
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-ink">{ADDRESS_LABELS[address.label]}</span> · {addressLine(address)}
                {address.delivery_area_name ? <span className="text-ink-secondary"> · {address.delivery_area_name}{address.delivery_area_active === false ? ' (switched off)' : ''}</span> : null}
              </span>
              {chargeAreas ? <AreaChargeOf areas={chargeAreas} areaId={address.delivery_area_id} /> : null}
              {canManage ? (
                <>
                  <Button size="xs" variant="secondary" onClick={() => edit(address)}>
                    Change
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => setRemoving(address)}>
                    Switch off
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <AddressPopup
          customer={{ id: customerId, name: customerName }}
          address={editing}
          areas={areas}
          onSaved={address => {
            replace(address);
            setEditing(null);
            toast.success({ title: 'Address saved', detail: 'The change is recorded.' });
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {removing ? (
        <Modal
          open
          size="small"
          title="Switch off this address?"
          onClose={() => setRemoving(null)}
          dismissible={!busy}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRemoving(null)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void remove(removing)} loading={busy}>
                Switch off
              </Button>
            </>
          }
        >
          <p className="text-[13.5px] text-ink">
            {ADDRESS_LABELS[removing.label]} · {addressLine(removing)} will no longer be offered at the Counter. Past orders keep their address.
          </p>
          {removeError ? (
            <p role="alert" className="mt-2 text-[13px] font-medium text-danger-700">
              {removeError}
            </p>
          ) : null}
        </Modal>
      ) : null}
    </section>
  );
}

/** Mahir 1.11 (F-3): the address's area charge ("Rs 150"), when the area is on. */
function AreaChargeOf({ areas, areaId }: { areas: readonly DeliveryArea[]; areaId: string | null }) {
  const area = areaId ? areas.find(entry => entry.id === areaId && entry.active) : undefined;
  if (!area) return null;
  return <span className="shrink-0 text-[13px] font-bold tabular-nums text-ink" data-testid="address-charge">{formatRs(area.delivery_charge)}</span>;
}

// --- Opening balance (9.4) ------------------------------------------------------------------------
function OpeningBalanceDialog({ customer, onSaved, onClose }: { customer: CustomerRow; onSaved: (row: CustomerRow) => void; onClose: () => void }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amountPaisa = amount.trim() === '' ? null : parseAmount(amount);
  const amountError = amount.trim() !== '' && (amountPaisa === null || amountPaisa === 0n) ? 'Type the amount owed, above 0.' : undefined;
  const noteText = note.trim();
  const valid = amountPaisa !== null && amountPaisa > 0n && noteText.length >= REASON_MIN && noteText.length <= REASON_MAX;

  async function save() {
    if (!valid || amountPaisa === null) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await addOpeningBalance(customer.id, { amount: fromPaisa(amountPaisa), note: noteText }));
    } catch (failure) {
      setError(describePosError(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Opening balance · ${customer.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={!valid}>
            Enter opening balance
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-ink-secondary">
          The amount the customer owes from the old register, entered once. It cannot be changed afterwards. An old advance from the register cannot be entered in POS-3 (it waits for an owner decision).
        </p>
        <Input label="Amount owed (Rs)" value={amount} inputMode="decimal" onChange={event => setAmount(event.target.value)} error={amountError} required autoFocus data-autofocus />
        <Input label="Note" value={note} maxLength={REASON_MAX + 10} onChange={event => setNote(event.target.value)} hint='e.g. "Register page 12" (at least 3 characters)' required />
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

// --- Receive payment (9.3, PKQ-34, PKQ-38) -----------------------------------------------------------
export function CollectionDialog({
  customer,
  onSaved,
  onClose,
}: {
  customer: CustomerRow;
  onSaved: (answer: Awaited<ReturnType<typeof collectPayment>>) => void;
  onClose: () => void;
}) {
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null);
  const [methodId, setMethodId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ReactNode | null>(null);
  const [retry, setRetry] = useState(false);
  const keyRef = useRef<{ key: string; body: string } | null>(null);

  useEffect(() => {
    let ignore = false;
    listPaymentMethods({ active: true }).then(
      rows => {
        if (ignore) return;
        const usable = rows.filter(method => method.active && method.kind !== 'CREDIT');
        setMethods(usable);
        setMethodId(usable.find(method => method.kind === 'CASH')?.id ?? usable[0]?.id ?? null);
      },
      (failure: unknown) => {
        if (!ignore) setError(describePosError(failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  const method = methods?.find(entry => entry.id === methodId) ?? null;
  const amountPaisa = amount.trim() === '' ? null : parseAmount(amount);
  const outstanding = paisaOf(customer.outstanding);
  const mayKeepAdvance = customer.active && customer.credit_allowed;
  const extra = amountPaisa !== null && amountPaisa > outstanding ? amountPaisa - outstanding : 0n;
  const tenderedPaisa = tendered.trim() === '' ? null : parseAmount(tendered);
  let problem: string | null = null;
  if (amountPaisa === null || amountPaisa === 0n) problem = amount.trim() === '' ? 'Type the amount.' : 'Type an amount above 0, like 1500.';
  else if (extra > 0n && !mayKeepAdvance) problem = `This customer can pay at most the outstanding (${formatRs(outstanding)}): credit is off, so no advance can be kept.`;
  else if (method?.kind === 'CASH' && (tenderedPaisa === null || tenderedPaisa < amountPaisa)) problem = 'Type the amount given (at least the amount).';
  else if (method?.kind === 'CASH' && tenderedPaisa !== null && tenderedPaisa > amountPaisa + TENDER_GUARD_PAISA) problem = 'The amount given is too large — check the number.';
  else if (method && method.reference_required && reference.trim() === '') problem = `${method.name} needs a reference.`;
  const noteText = note.trim();
  if (!problem && noteText.length > 0 && (noteText.length < REASON_MIN || noteText.length > REASON_MAX)) problem = `A note has ${REASON_MIN} to ${REASON_MAX} characters.`;
  const change = method?.kind === 'CASH' && tenderedPaisa !== null && amountPaisa !== null && tenderedPaisa >= amountPaisa ? tenderedPaisa - amountPaisa : null;

  async function save() {
    if (problem || !method || amountPaisa === null) return;
    const body = {
      method_id: method.id,
      amount: fromPaisa(amountPaisa),
      ...(method.kind === 'CASH' && tenderedPaisa !== null ? { tendered: fromPaisa(tenderedPaisa) } : {}),
      ...(method.kind !== 'CASH' && reference.trim() ? { reference: reference.trim() } : {}),
      ...(noteText ? { note: noteText } : {}),
    };
    const text = JSON.stringify(body);
    if (!keyRef.current || keyRef.current.body !== text) keyRef.current = { key: newIdempotencyKey(), body: text };
    setSaving(true);
    setError(null);
    setRetry(false);
    try {
      onSaved(await collectPayment(customer.id, body, keyRef.current.key));
    } catch (failure) {
      if (retryable(failure)) {
        setRetry(true);
        setError('The payment did not reach the server (or its answer was lost). Retry saves it once — never twice.');
      } else {
        keyRef.current = null;
        setError(
          failure instanceof ApiError && failure.code === 'NO_OPEN_SHIFT' ? (
            <>
              {describePosError(failure)}{' '}
              <Link to="/pos/shift" className="underline">
                Open my shift
              </Link>
            </>
          ) : (
            describePosError(failure)
          ),
        );
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Receive payment · ${customer.name}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={saving} disabled={problem !== null || !method}>
            {retry ? 'Retry' : amountPaisa ? `Receive ${formatRs(amountPaisa)}` : 'Receive'}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
        data-testid="collection-dialog"
      >
        <p className="text-[13.5px] text-ink">{balanceText(customer)}</p>
        {methods === null && !error ? <p className="text-[13px] text-ink-muted">Loading payment methods…</p> : null}
        {methods ? (
          <div role="group" aria-label="Method" className="grid grid-cols-3 gap-2">
            {methods.map(entry => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={entry.id === methodId}
                onClick={() => setMethodId(entry.id)}
                className={`min-h-12 rounded-control border px-2 text-[14px] font-bold ${entry.id === methodId ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
              >
                {entry.name}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Input label="Amount" value={amount} inputMode="decimal" onChange={event => setAmount(event.target.value)} required autoFocus data-autofocus />
          </div>
          {outstanding > 0n ? (
            <Button variant="secondary" className="mb-0.5" onClick={() => setAmount(fromPaisa(outstanding).replace(/\.00$/, ''))}>
              Full outstanding
            </Button>
          ) : null}
        </div>
        {extra > 0n && mayKeepAdvance ? (
          <p className="rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700" data-testid="advance-line">
            {formatRs(extra)} more than the outstanding will be kept as advance
          </p>
        ) : null}
        {method?.kind === 'CASH' ? (
          <>
            <Input label="Amount given" value={tendered} inputMode="decimal" onChange={event => setTendered(event.target.value)} required />
            {amountPaisa ? (
              <div className="flex flex-wrap gap-1.5">
                {quickTenders(amountPaisa).map((value, index) => (
                  <Button key={String(value)} size="sm" variant="secondary" onClick={() => setTendered(fromPaisa(value).replace(/\.00$/, ''))}>
                    {index === 0 ? 'Exact' : formatRs(value)}
                  </Button>
                ))}
              </div>
            ) : null}
            {change !== null && change > 0n ? (
              <p className="rounded-control bg-success-50 px-3 py-2 text-center text-[22px] font-extrabold text-success-700" data-testid="collection-change">
                Change due {formatRs(change)}
              </p>
            ) : null}
          </>
        ) : method ? (
          <Input
            label={method.reference_required ? 'Reference' : 'Reference (optional)'}
            value={reference}
            maxLength={REFERENCE_MAX}
            onChange={event => setReference(event.target.value)}
            required={method.reference_required}
          />
        ) : null}
        <Input label="Note (optional)" value={note} maxLength={REASON_MAX + 10} onChange={event => setNote(event.target.value)} />
        {problem && amount.trim() !== '' ? <p className="text-[12.5px] font-medium text-warning-700">{problem}</p> : null}
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
