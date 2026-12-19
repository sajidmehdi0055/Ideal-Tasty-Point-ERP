import { useEffect, useState } from 'react';
import { Button, Input, Modal, SearchField, Spinner, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDate } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listCustomers, setCustomerBlacklist, withdrawApprovalRequest } from '../api';
import { ApproverDialog } from '../approvals/ApproverDialog';
import { decideRequest } from '../approvals/DecisionDialog';
import { BLACKLIST_APPROVAL_TEXT as A, CUSTOMER_DELIVERY_TEXT as T, describeBlacklistApproverError, describeBlacklistError, describePosError } from '../messages';
import { CUSTOMER_SEARCH_DELAY_MS } from '../pay/CustomerPicker';
import { reasonError } from '../riders/DeliveryChargeDialog';
import type { ApprovalRequest, BlacklistResult, CounterCustomer, CustomerRow } from '../types';
import { usePendingBlacklistRequests } from './blacklist-requests';
import { CustomerSearch } from './CustomerQuickAdd';

/** B1 page size; "Aur dikhayein" reads the next page. */
export const BLACKLIST_PAGE_SIZE = 50;

type Rows = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: CustomerRow[]; next: string | null; search: string };

/** The reason shown for a blacklisted customer: his blacklist reason, or (blacklisted before 1.11) his note (D-5). */
export function blacklistReasonOf(customer: Pick<CustomerRow, 'note' | 'blacklist_reason'>): string | null {
  return customer.blacklist_reason ?? customer.note ?? null;
}

/** "Bilal · 12 Dec 2026", or "—" for a customer blacklisted before 1.11 (no by / when, D-5). */
export function blacklistedByText(customer: Pick<CustomerRow, 'blacklisted_by_name' | 'blacklisted_at'>): string {
  if (!customer.blacklisted_by_name || !customer.blacklisted_at) return '—';
  return T.badgeBy(customer.blacklisted_by_name, formatDate(customer.blacklisted_at));
}

/** The Counter customer (B2 answer) as a list row: only the fields the list shows are taken from it. */
function listRowOf(customer: CounterCustomer, before?: CustomerRow): CustomerRow {
  return {
    ...(before ?? {
      credit_allowed: false, credit_limit: '0.00', outstanding: '0.00', advance: '0.00', available_credit: '0.00',
      has_opening_balance: false, opening_balance_allowed: false,
    }),
    id: customer.id,
    name: customer.name,
    phone: customer.phone,
    active: customer.active,
    note: customer.note,
    blacklisted: customer.blacklisted,
    blacklist_reason: customer.blacklist_reason ?? null,
    blacklisted_by_name: customer.blacklisted_by_name ?? null,
    blacklisted_at: customer.blacklisted_at ?? null,
  };
}

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-2; design `dBl`): "Blacklist customers" —
 * the branch's blacklisted customers (B1 `GET /api/pos/customers?blacklisted=true`, search after 250 ms, the last
 * answer wins) with Customer, Phone, Wajah (red) and Kis ne / kab; "Hatayen (Manager)" only with
 * `customer.credit.manage` (confirm, B2 false); "Naya blacklist": a customer from the A1 search and a required reason
 * → B2 true (with `COUNTER_CUSTOMER_ADD` or `customer.credit.manage`). Every save updates the list in place.
 *
 * Amendment 1 (contract 13.5, PKQ-150): a Cashier (without `customer.credit.manage`) has "Manzoori ke liye bhejein"
 * (B2 → 202, the request waits) and "Manager password abhi" (the 1.8 ApproverDialog → B2 with `approver`, set at once);
 * a Manager / Owner keeps "Blacklist karein". The "Manzoori ka intezar" block lists the PENDING BLACKLIST requests:
 * an approver decides them (Approve / Reject), the Cashier withdraws his own. Read on open and after each action.
 */
export function BlacklistDialog({ onClose }: { onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const canManage = can(user, 'customer.credit.manage');
  const canSet = canManage || (can(user, 'pos.order.create') && can(user, 'customer.view'));
  const [search, setSearch] = useState('');
  const query = useDebouncedValue(search.trim(), CUSTOMER_SEARCH_DELAY_MS);
  const [rows, setRows] = useState<Rows>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; busy: boolean; error: string | null } | null>(null);
  // Naya blacklist.
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<CounterCustomer | null>(null);
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [approverOpen, setApproverOpen] = useState(false);
  // Amendment 1: the waiting BLACKLIST requests and the one being decided / withdrawn.
  const pending = usePendingBlacklistRequests();
  const [acting, setActing] = useState<{ id: string; busy: boolean; message: string | null; tone: 'danger' | 'neutral' } | null>(null);

  useEffect(() => {
    let ignore = false;
    listCustomers({ blacklisted: true, ...(query ? { search: query } : {}), limit: BLACKLIST_PAGE_SIZE }).then(
      page => {
        if (!ignore) setRows({ status: 'live', rows: page.rows, next: page.nextCursor, search: query });
      },
      (error: unknown) => {
        if (!ignore) setRows({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [query, token]);

  async function loadMore() {
    if (rows.status !== 'live' || !rows.next || moreBusy) return;
    setMoreBusy(true);
    try {
      const page = await listCustomers({ blacklisted: true, ...(rows.search ? { search: rows.search } : {}), limit: BLACKLIST_PAGE_SIZE, cursor: rows.next });
      setRows(current =>
        current.status === 'live' && current.search === rows.search
          ? { ...current, rows: [...current.rows, ...page.rows.filter(row => !current.rows.some(known => known.id === row.id))], next: page.nextCursor }
          : current,
      );
    } catch (error) {
      toast.error({ title: describePosError(error) });
    } finally {
      setMoreBusy(false);
    }
  }

  async function remove(customer: CustomerRow) {
    setRemoving({ id: customer.id, busy: true, error: null });
    try {
      await setCustomerBlacklist(customer.id, { blacklisted: false });
      setRows(current => (current.status === 'live' ? { ...current, rows: current.rows.filter(row => row.id !== customer.id) } : current));
      setRemoving(null);
      toast.success({ title: T.blacklistRemoved, detail: customer.name });
    } catch (error) {
      setRemoving({ id: customer.id, busy: false, error: describePosError(error) });
    }
  }

  const reasonProblem = reasonError(reason) ? T.reasonRequired : null;
  const alreadyListed = picked?.blacklisted === true;

  /** B2's answer: 200 set (the row goes on the list) or 202 asked (the request goes on the waiting block). */
  function applied(result: BlacklistResult) {
    if (result.kind === 'SET') {
      const saved = result.customer;
      setRows(current =>
        current.status === 'live'
          ? { ...current, rows: [listRowOf(saved, current.rows.find(row => row.id === saved.id)), ...current.rows.filter(row => row.id !== saved.id)] }
          : current,
      );
      toast.success({ title: T.blacklistSaved, detail: saved.name });
      setAsked(null);
    } else {
      pending.add(result.request);
      pending.reload();
      const text = A.asked(result.request.request_number);
      setAsked(`${result.customer.name}: ${text}`);
      toast.success({ title: text, detail: result.customer.name });
    }
    setPicked(null);
    setTyped('');
    setReason('');
    setShown(false);
  }

  function failed(error: unknown) {
    if (error instanceof ApiError && error.code === 'ALREADY_BLACKLISTED') {
      const current = error.details?.customer as CounterCustomer | undefined;
      if (current) setPicked(current);
    }
    setSaveError(describeBlacklistError(error));
  }

  /** Manager / Owner: "Blacklist karein" (set at once); Cashier: "Manzoori ke liye bhejein" (202, waits). */
  async function save() {
    setShown(true);
    if (!picked || reasonProblem || saving || alreadyListed) return;
    setSaving(true);
    setSaveError(null);
    try {
      applied(await setCustomerBlacklist(picked.id, { blacklisted: true, reason: reason.trim() }));
    } catch (error) {
      failed(error);
    } finally {
      setSaving(false);
    }
  }

  /** Cashier: "Manager password abhi" — the 1.8 approver popup (E-3 b). */
  function askPassword() {
    setShown(true);
    if (!picked || reasonProblem || saving || alreadyListed) return;
    setSaveError(null);
    setApproverOpen(true);
  }

  async function saveWithApprover(approver: { username: string; password: string }) {
    if (!picked) return;
    try {
      applied(await setCustomerBlacklist(picked.id, { blacklisted: true, reason: reason.trim(), approver }));
      setApproverOpen(false);
    } catch (error) {
      // An approver refusal stays in the popup (useApproverEntry); anything else closes it and shows here.
      if (describeBlacklistApproverError(error) !== null) throw error;
      setApproverOpen(false);
      failed(error);
    }
  }

  async function decide(request: ApprovalRequest, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE') {
    setActing({ id: request.id, busy: true, message: null, tone: 'neutral' });
    const outcome = await decideRequest(request, decision, '', user.display_name);
    if (outcome.result.tone === 'success') {
      setActing(null);
      pending.drop(request.id);
      toast.success({ title: decision === 'APPROVE' ? A.approved : A.rejected, detail: request.customer?.name ?? '' });
    } else {
      setActing({ id: request.id, busy: false, message: outcome.result.text, tone: outcome.result.tone });
    }
    pending.reload();
    if (decision === 'APPROVE') setToken(value => value + 1);
  }

  async function withdraw(request: ApprovalRequest) {
    setActing({ id: request.id, busy: true, message: null, tone: 'neutral' });
    try {
      await withdrawApprovalRequest(request.id);
      setActing(null);
      pending.drop(request.id);
      toast.success({ title: A.withdrawn, detail: request.customer?.name ?? '' });
    } catch (error) {
      setActing({ id: request.id, busy: false, message: describeBlacklistError(error), tone: 'danger' });
    }
    pending.reload();
  }

  let body;
  if (rows.status === 'loading') {
    body = (
      <p className="flex items-center gap-2 py-3 text-[13px] text-ink-muted" role="status">
        <Spinner size="sm" /> Loading…
      </p>
    );
  } else if (rows.status === 'error') {
    body = (
      <p role="alert" className="py-3 text-[13px] text-danger-700">
        {rows.message}{' '}
        <button type="button" className="font-semibold underline" onClick={() => setToken(value => value + 1)}>
          {T.tryAgain}
        </button>
      </p>
    );
  } else if (rows.rows.length === 0) {
    body = <p className="py-3 text-[13px] text-ink-muted">{rows.search ? T.noMatch : T.noBlacklisted}</p>;
  } else {
    body = (
      <div className="max-h-[320px] overflow-auto rounded-control border border-line">
        <table className="w-full text-[13.5px]" aria-label={T.blacklistTitle}>
          <thead className="sticky top-0 bg-canvas-muted text-left text-[12px] font-bold uppercase tracking-wide text-ink-secondary">
            <tr>
              <th className="px-3 py-2">{T.colCustomer}</th>
              <th className="px-3 py-2">{T.colPhone}</th>
              <th className="px-3 py-2">{T.colReason}</th>
              <th className="px-3 py-2">{T.colWho}</th>
              {canManage ? <th className="px-3 py-2"><span className="sr-only">Hatayen</span></th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.rows.map(row => (
              <tr key={row.id} data-testid={`blacklist-row-${row.id}`}>
                <td className="px-3 py-2 font-bold text-ink">{row.name}</td>
                <td className="px-3 py-2 tabular-nums text-ink">{row.phone}</td>
                <td className="px-3 py-2 text-danger-700">{blacklistReasonOf(row) ?? '—'}</td>
                <td className="px-3 py-2 text-ink-secondary">{blacklistedByText(row)}</td>
                {canManage ? (
                  <td className="px-3 py-2 text-right">
                    {removing?.id === row.id ? (
                      <div className="flex flex-col items-end gap-1" role="group" aria-label={T.removeConfirm(row.name)}>
                        <span className="text-[12.5px] text-ink">{T.removeConfirm(row.name)}</span>
                        <div className="flex gap-1.5">
                          <Button size="xs" variant="secondary" onClick={() => setRemoving(null)} disabled={removing.busy}>
                            {T.back}
                          </Button>
                          <Button size="xs" variant="danger" onClick={() => void remove(row)} loading={removing.busy}>
                            {T.yesRemove}
                          </Button>
                        </div>
                        {removing.error ? (
                          <span role="alert" className="text-[12.5px] text-danger-700">
                            {removing.error}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <Button size="xs" variant="secondary" onClick={() => setRemoving({ id: row.id, busy: false, error: null })}>
                        {T.remove}
                      </Button>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={T.blacklistTitle}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {T.close}
          </Button>
          {canManage ? (
            <Button variant="danger" onClick={() => void save()} loading={saving} disabled={alreadyListed}>
              {T.setBlacklist}
            </Button>
          ) : canSet ? (
            <>
              <Button variant="secondary" onClick={askPassword} disabled={alreadyListed || saving}>
                {A.passwordNow}
              </Button>
              <Button variant="danger" onClick={() => void save()} loading={saving} disabled={alreadyListed}>
                {A.sendRequest}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="blacklist-dialog">
        <SearchField label={T.blacklistSearch} placeholder={T.blacklistSearch} value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} />
        {body}
        {rows.status === 'live' && rows.next ? (
          <div>
            <Button size="sm" variant="secondary" onClick={() => void loadMore()} loading={moreBusy}>
              {T.loadMore}
            </Button>
          </div>
        ) : null}
        {canSet ? (
          <section aria-label={T.newBlacklist} className="flex flex-col gap-2 rounded-control border border-line-strong p-3">
            <h3 className="text-[14px] font-bold text-ink">{T.newBlacklist}</h3>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[13px] font-semibold text-ink">{T.customerField}</span>
                <CustomerSearch
                  text={typed}
                  picked={picked}
                  canLookup
                  canAdd={false}
                  autoAdd={false}
                  onType={setTyped}
                  onPick={customer => {
                    setPicked(customer);
                    setSaveError(null);
                  }}
                  onClear={() => {
                    setPicked(null);
                    setTyped('');
                    setSaveError(null);
                  }}
                  onAdd={() => undefined}
                  error={shown && !picked ? T.pickCustomer : alreadyListed ? T.alreadyListed : undefined}
                />
              </div>
              <Input
                label={T.reason}
                value={reason}
                maxLength={210}
                onChange={event => setReason(event.target.value)}
                error={shown ? (reasonProblem ?? undefined) : undefined}
                required
                autoComplete="off"
              />
            </div>
            {saveError ? (
              <p role="alert" className="text-[13px] font-medium text-danger-700">
                {saveError}
              </p>
            ) : null}
            {asked ? (
              <p role="status" className="text-[13px] font-semibold text-warning-700" data-testid="blacklist-asked">
                {asked}
              </p>
            ) : null}
            {!canManage ? <p className="text-[12px] text-ink-secondary">{A.cashierNote}</p> : null}
          </section>
        ) : null}
        <PendingBlock state={pending.state} canDecide={canManage} me={user.display_name} acting={acting} onDecide={(request, decision) => void decide(request, decision)} onWithdraw={request => void withdraw(request)} onRetry={pending.reload} />
        <p className="text-[12px] text-ink-muted">{T.blacklistNote}</p>
      </div>
      {approverOpen && picked ? (
        <ApproverDialog
          title={A.approverTitle}
          note={A.approverNote}
          describe={describeBlacklistApproverError}
          details={
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[14px]" data-testid="approver-summary">
              <dt className="text-ink-secondary">{A.customer}</dt>
              <dd className="font-bold text-ink">
                {picked.name} · <span className="tabular-nums">{picked.phone}</span>
              </dd>
              <dt className="text-ink-secondary">{A.reason}</dt>
              <dd className="text-danger-700">{reason.trim()}</dd>
            </dl>
          }
          onSubmit={saveWithApprover}
          onClose={() => setApproverOpen(false)}
        />
      ) : null}
    </Modal>
  );
}

/**
 * Amendment 1 (13.5): "Manzoori ka intezar" — the PENDING BLACKLIST requests. An approver (`customer.credit.manage`,
 * never on his own request) sees Approve / Reject (Mark stale when the customer changed); the requester "Wapas lein".
 */
function PendingBlock({
  state,
  canDecide,
  me,
  acting,
  onDecide,
  onWithdraw,
  onRetry,
}: {
  state: ReturnType<typeof usePendingBlacklistRequests>['state'];
  canDecide: boolean;
  me: string;
  acting: { id: string; busy: boolean; message: string | null; tone: 'danger' | 'neutral' } | null;
  onDecide: (request: ApprovalRequest, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE') => void;
  onWithdraw: (request: ApprovalRequest) => void;
  onRetry: () => void;
}) {
  if (state.status === 'off' || state.status === 'loading') return null;
  if (state.status === 'error') {
    return (
      <p role="alert" className="text-[12.5px] text-danger-700" data-testid="blacklist-pending-error">
        {A.pendingLoadFailed} {state.message}{' '}
        <button type="button" className="font-semibold underline" onClick={onRetry}>
          {T.tryAgain}
        </button>
      </p>
    );
  }
  if (state.rows.length === 0) return null;
  return (
    <section aria-label={A.pendingTitle} className="flex flex-col gap-2 rounded-control border border-warning-600 bg-warning-50 p-3" data-testid="blacklist-pending">
      <h3 className="text-[14px] font-bold text-warning-700">
        {A.pendingTitle} ({state.rows.length})
      </h3>
      <ul className="flex flex-col divide-y divide-line">
        {state.rows.map(request => {
          const own = request.requested_by_name === me;
          const busy = acting?.id === request.id && acting.busy;
          const stale = request.now?.stale === true;
          return (
            <li key={request.id} className="flex flex-wrap items-center gap-2 py-1.5" data-testid={`blacklist-pending-${request.id}`}>
              <span className="min-w-0 flex-1 text-[13px]">
                <span className="block font-semibold text-ink">
                  #{request.request_number} · {request.customer?.name ?? '—'} · <span className="tabular-nums">{request.customer?.phone ?? ''}</span>
                </span>
                <span className="block text-ink-secondary">
                  <span className="text-danger-700">{request.reason}</span> · {A.askedBy}: {request.requested_by_name} · {formatDate(request.created_at)}
                </span>
                {acting?.id === request.id && acting.message ? (
                  <span role="alert" className={`block text-[12.5px] font-medium ${acting.tone === 'danger' ? 'text-danger-700' : 'text-ink-secondary'}`}>
                    {acting.message}
                  </span>
                ) : null}
              </span>
              {canDecide && !own ? (
                <span className="flex gap-1.5">
                  {stale ? (
                    <Button size="xs" variant="danger" onClick={() => onDecide(request, 'MARK_STALE')} loading={busy}>
                      Mark stale
                    </Button>
                  ) : (
                    <Button size="xs" onClick={() => onDecide(request, 'APPROVE')} loading={busy}>
                      {A.approve}
                    </Button>
                  )}
                  <Button size="xs" variant="secondary" onClick={() => onDecide(request, 'REJECT')} disabled={busy}>
                    {A.reject}
                  </Button>
                </span>
              ) : own ? (
                <Button size="xs" variant="secondary" onClick={() => onWithdraw(request)} loading={busy}>
                  {A.withdraw}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
