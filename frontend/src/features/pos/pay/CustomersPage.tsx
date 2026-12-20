import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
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
  SearchField,
  useToast,
} from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import {
  addOpeningBalance,
  collectPayment,
  createCustomer,
  getCustomer,
  listCustomerAddresses,
  listCustomers,
  listDeliveryAreas,
  listLedger,
  listPaymentMethods,
  updateCustomer,
  updateCustomerAddress,
} from '../api';
import { ADDRESS_LABELS, addressLine, AddressPopup } from '../order/AddressPopup';
import { blacklistedByText, blacklistReasonOf } from '../order/BlacklistDialog';
import { CustomerTypeSwitch, ProfileFields, profileDraftOf, profilePatch, profileValues, validateProfile, type ProfileDraft } from '../order/CustomerQuickAdd';
import { BLACKLIST_APPROVAL_TEXT, CUSTOMER_DELIVERY_TEXT, describeBlacklistError, describePosError } from '../messages';
import { pendingFor, usePendingBlacklistRequests } from '../order/blacklist-requests';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { retryable } from '../order/send-utils';
import type { ApprovalRequest, CustomerAddress, CustomerDetail, CustomerInput, CustomerPatch, CustomerRow, DeliveryArea, LedgerEntry, PaymentMethod } from '../types';
import { balanceText } from './CustomerPicker';
import { quickTenders, REFERENCE_MAX, TENDER_GUARD_PAISA } from './pay-plan';
import { autoPrintEnabled, PrintPortal } from './receipt/print';
import { CollectionReceiptView } from './receipt/Receipts';
import { REASON_MAX, REASON_MIN } from './shift-parts';

/**
 * Customers and their credit (`/pos/customers`, docs/engineering/pos-3-contract.md
 * 13.8, 9; `customer.view`): search by phone or name; the list shows the
 * outstanding — or "Advance Rs X" when the balance is below zero (PKQ-38) —,
 * the limit, the available credit and the credit tick. The detail drawer: the
 * contact, credit settings (edit with `customer.credit.manage`, "This change
 * is recorded", PKQ-33), the ledger (a negative running balance is an
 * advance), Receive payment (`customer.credit.collect`, own open shift; above
 * the outstanding "Rs X will be kept as advance") and Opening balance (only
 * while the customer has no ledger entry, MINOR-1).
 */
export const CUSTOMER_PAGE_SIZE = 50;
export const LEDGER_PAGE_SIZE = 20;
const NAME_MAX = 60;
const NOTE_MAX = 200;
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

function CustomersScreen() {
  const user = useCurrentUser();
  const canManage = can(user, 'customer.credit.manage');
  const [search, setSearch] = useState('');
  const settled = useDebouncedValue(search.trim(), 300);
  const [creditOnly, setCreditOnly] = useState(false);
  const load = useCallback(
    (cursor: string | null) =>
      listCustomers({ ...(settled ? { search: settled } : {}), ...(creditOnly ? { credit_allowed: true } : {}), limit: CUSTOMER_PAGE_SIZE, cursor }),
    [settled, creditOnly],
  );
  const { state, loadMore, retry, patch } = usePagedList<CustomerRow>(`customers-${settled}-${creditOnly}`, load, describePosError);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const saved = (row: CustomerRow) => patch(rows => upsertRow(rows, row));

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading customers…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load customers" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = (
      <EmptyState
        title={settled ? 'No customer found' : 'No customer yet'}
        message={settled ? 'Search by name or by the digits of the phone.' : 'Credit customers are added by an Owner or Manager.'}
        action={canManage ? <Button onClick={() => setAdding(true)}>Add customer</Button> : undefined}
      />
    );
  else
    body = (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-[13.5px]" aria-label="Customers">
          <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
            <tr>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Phone</th>
              <th className="px-3 py-2">Outstanding</th>
              <th className="px-3 py-2 text-right">Limit</th>
              <th className="px-3 py-2 text-right">Available</th>
              <th className="px-3 py-2">Credit</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {state.rows.map(row => (
              <tr key={row.id} className="cursor-pointer hover:bg-canvas-hover" onClick={() => setOpenId(row.id)} data-testid={`customer-${row.id}`}>
                <td className="px-3 py-2.5 font-semibold text-ink">
                  <button type="button" className="text-left hover:underline" onClick={() => setOpenId(row.id)}>
                    {row.name}
                  </button>
                </td>
                <td className="px-3 py-2.5 tabular-nums">{row.phone}</td>
                <td className="px-3 py-2.5">
                  <OutstandingCell customer={row} />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatRs(row.credit_limit)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatRs(row.available_credit)}</td>
                <td className="px-3 py-2.5">{row.credit_allowed ? <Badge tone="success">✓ Credit</Badge> : <span className="text-ink-muted">No credit</span>}</td>
                <td className="px-3 py-2.5">
                  <ActiveStatusBadge active={row.active} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Customers"
        description="Credit (udhaar) customers: outstanding, limit and ledger. Payments are received at the counter into your shift."
        actions={canManage ? <Button onClick={() => setAdding(true)}>Add customer</Button> : null}
      />
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-full max-w-sm">
          <SearchField label="Search customers" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} placeholder="Phone or name" />
        </div>
        <Checkbox label="Credit customers only" checked={creditOnly} onChange={setCreditOnly} />
      </div>
      <section aria-label="Customers" className="rounded-card border border-line bg-canvas shadow-card">
        {body}
        {state.status === 'live' && state.nextCursor ? <LoadMore noun="customers" state={state.more} onLoadMore={loadMore} /> : null}
      </section>
      {openId ? <CustomerDrawer customerId={openId} onSaved={saved} onClose={() => setOpenId(null)} onOpen={setOpenId} /> : null}
      {adding ? (
        <CustomerFormDialog
          customer={null}
          onSaved={row => {
            saved(row);
            setAdding(false);
            setOpenId(row.id);
          }}
          onOpenExisting={id => {
            setAdding(false);
            setOpenId(id);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
}

// --- Drawer -----------------------------------------------------------------------------------------
const absPaisa = (amount: string): bigint => {
  const paisa = paisaOf(amount);
  return paisa < 0n ? -paisa : paisa;
};

const LEDGER_LABELS: Record<LedgerEntry['kind'], string> = { OPENING: 'Opening balance', CHARGE: 'Credit bill', COLLECTION: 'Payment received' };

function balanceAfter(value: string): ReactNode {
  const paisa = paisaOf(value);
  return paisa < 0n ? <span className="font-semibold text-success-700">Advance {formatRs(-paisa)}</span> : formatRs(paisa);
}

export function CustomerDrawer({
  customerId,
  onSaved,
  onClose,
  onOpen,
}: {
  customerId: string;
  onSaved: (row: CustomerRow) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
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
    onSaved(row);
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

  let body;
  if (error && !detail) body = <ErrorState title="Couldn't load the customer" message={error} onRetry={() => setToken(value => value + 1)} />;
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
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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
        <ProfileSummary customer={detail} pending={pendingFor(pendingBlacklist.state, detail.id)} />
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
                          entry.bill_number !== null ? `Bill ${entry.bill_number}` : null,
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
      </div>
    );

  return (
    <>
      <Modal
        open={dialog === null}
        size="medium"
        title="Customer"
        onClose={onClose}
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            {detail && canManage && detail.opening_balance_allowed ? (
              <Button variant="secondary" onClick={() => setDialog('OPENING')}>
                Opening balance
              </Button>
            ) : null}
            {detail && canManage ? (
              <Button variant="secondary" onClick={() => setDialog('EDIT')}>
                Edit
              </Button>
            ) : null}
            {detail && canCollect ? <Button onClick={() => setDialog('COLLECT')}>Receive payment</Button> : null}
          </>
        }
      >
        {body}
      </Modal>
      {detail && dialog === 'EDIT' ? (
        <CustomerFormDialog
          customer={detail}
          onSaved={row => {
            changed(row);
            setDialog(null);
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
}

// --- Add / edit (6.8, PKQ-33) ----------------------------------------------------------------------
export function CustomerFormDialog({
  customer,
  onSaved,
  onOpenExisting,
  onClose,
}: {
  customer: CustomerRow | null;
  onSaved: (row: CustomerRow) => void;
  onOpenExisting: (id: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(customer?.name ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [creditAllowed, setCreditAllowed] = useState(customer?.credit_allowed ?? false);
  const [limit, setLimit] = useState(customer ? String(Number.parseFloat(customer.credit_limit)) : '0');
  const [note, setNote] = useState(customer?.note ?? '');
  const [active, setActive] = useState(customer?.active ?? true);
  // Mahir 1.2 (contract 4, 6.7): the profile fields, shared with the Counter's quick add.
  const [profile, setProfile] = useState<ProfileDraft>(() => profileDraftOf(customer));
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<{ id: string; name: string } | null>(null);

  const nameError = name.trim() === '' ? 'Type the name.' : name.trim().length > NAME_MAX ? `At most ${NAME_MAX} characters.` : undefined;
  const phoneError = !PHONE_PATTERN.test(phone.trim()) ? 'Type the phone like 0300-1234567.' : undefined;
  const limitPaisa = parseAmount(limit);
  const limitError = limitPaisa === null ? 'Type the limit like 5000 (0 = no credit).' : undefined;
  const noteLength = note.trim().length;
  const noteError = noteLength > 0 && (noteLength < REASON_MIN || noteLength > NOTE_MAX) ? `A note has ${REASON_MIN} to ${NOTE_MAX} characters (or none).` : undefined;
  const profileErrors = validateProfile(profile);
  const valid = !nameError && !phoneError && !limitError && !noteError && Object.keys(profileErrors).length === 0;
  const advance = customer ? paisaOf(customer.advance) : 0n;

  function body(): CustomerInput | CustomerPatch {
    const values = {
      name: name.trim(),
      phone: phone.trim(),
      credit_allowed: creditAllowed,
      credit_limit: fromPaisa(limitPaisa ?? 0n),
      note: note.trim() || null,
    };
    if (!customer) return { ...values, ...profileValues(profile) };
    const patch: CustomerPatch = { ...profilePatch(profile, customer) };
    if (values.name !== customer.name) patch.name = values.name;
    if (values.phone !== customer.phone) patch.phone = values.phone;
    if (values.credit_allowed !== customer.credit_allowed) patch.credit_allowed = values.credit_allowed;
    if (paisaOf(values.credit_limit) !== paisaOf(customer.credit_limit)) patch.credit_limit = values.credit_limit;
    if (values.note !== customer.note) patch.note = values.note;
    if (active !== customer.active) patch.active = active;
    return patch;
  }

  async function save() {
    if (!valid) return;
    const payload = body();
    if (customer && Object.keys(payload).length === 0) {
      onClose();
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
    try {
      onSaved(customer ? await updateCustomer(customer.id, payload) : await createCustomer(payload as CustomerInput));
    } catch (failure) {
      setConfirming(false);
      if (failure instanceof ApiError && failure.code === 'DUPLICATE_CUSTOMER_PHONE') {
        const other = failure.details?.customer as CustomerRow | undefined;
        if (other) setExisting({ id: other.id, name: other.name });
      }
      // Amendment 1 (E-6): a set while a Cashier's BLACKLIST request waits → 409 APPROVAL_PENDING with the blacklist's text.
      setError(describeBlacklistError(failure));
    } finally {
      setSaving(false);
    }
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
        <CustomerTypeSwitch value={profile.customerType} onChange={customerType => setProfile(current => ({ ...current, customerType }))} />
        <details className="rounded-control border border-line px-3 py-2" open={Object.keys(profileErrors).length > 0 || undefined}>
          <summary className="cursor-pointer text-[13.5px] font-bold">Mazeed (optional)</summary>
          <div className="mt-3">
            <ProfileFields draft={profile} onChange={change => setProfile(current => ({ ...current, ...change }))} errors={profileErrors} />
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
function ProfileSummary({ customer, pending }: { customer: CustomerRow; pending: ApprovalRequest | null }) {
  const rows: [string, string | null | undefined][] = [
    ['Doosra number', customer.alt_phone],
    ['Landline', customer.landline],
    ['Email', customer.email],
    ['Date of birth', customer.date_of_birth],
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
