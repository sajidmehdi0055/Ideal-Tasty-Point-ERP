import { useEffect, useState } from 'react';
import { Button, Input, Modal, SearchField, Spinner, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDate } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listCustomers, setCustomerBlacklist } from '../api';
import { CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { CUSTOMER_SEARCH_DELAY_MS } from '../pay/CustomerPicker';
import { reasonError } from '../riders/DeliveryChargeDialog';
import type { CounterCustomer, CustomerRow } from '../types';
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

  async function save() {
    setShown(true);
    if (!picked || reasonProblem || saving || alreadyListed) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await setCustomerBlacklist(picked.id, { blacklisted: true, reason: reason.trim() });
      setRows(current =>
        current.status === 'live'
          ? { ...current, rows: [listRowOf(saved, current.rows.find(row => row.id === saved.id)), ...current.rows.filter(row => row.id !== saved.id)] }
          : current,
      );
      toast.success({ title: T.blacklistSaved, detail: saved.name });
      setPicked(null);
      setTyped('');
      setReason('');
      setShown(false);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_BLACKLISTED') {
        const current = error.details?.customer as CounterCustomer | undefined;
        if (current) setPicked(current);
      }
      setSaveError(describePosError(error));
    } finally {
      setSaving(false);
    }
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
          {canSet ? (
            <Button variant="danger" onClick={() => void save()} loading={saving} disabled={alreadyListed}>
              {T.setBlacklist}
            </Button>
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
          </section>
        ) : null}
        <p className="text-[12px] text-ink-muted">{T.blacklistNote}</p>
      </div>
    </Modal>
  );
}
