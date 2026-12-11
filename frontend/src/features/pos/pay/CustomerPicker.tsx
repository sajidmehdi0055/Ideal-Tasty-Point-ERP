import { useEffect, useState } from 'react';
import { Spinner } from '../../../design-system/components';
import { listCustomers } from '../api';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import type { CustomerRow } from '../types';

/**
 * The credit customer picker of the pay dialog (pos-3-contract 9.1, 13.4):
 * search by phone or name; only active, credit-allowed customers are offered;
 * each row shows "Ali Traders · 0300-1234567 · Available Rs 400".
 */
export const CUSTOMER_SEARCH_DELAY_MS = 250;

export function customerLine(customer: CustomerRow): string {
  return `${customer.name} · ${customer.phone} · Available ${formatRs(customer.available_credit)}`;
}

/** "Outstanding Rs 600" or "Outstanding 0 · Advance Rs 300" (PKQ-38). */
export function balanceText(customer: Pick<CustomerRow, 'outstanding' | 'advance'>): string {
  return paisaOf(customer.advance) > 0n ? `Outstanding 0 · Advance ${formatRs(customer.advance)}` : `Outstanding ${formatRs(customer.outstanding)}`;
}

export function CustomerPicker({ onPick, autoFocus = false }: { onPick: (customer: CustomerRow) => void; autoFocus?: boolean }) {
  const [search, setSearch] = useState('');
  const [answer, setAnswer] = useState<{ query: string } & ({ status: 'error'; message: string } | { status: 'live'; rows: CustomerRow[] })>({
    query: '',
    status: 'live',
    rows: [],
  });
  const query = search.trim();

  useEffect(() => {
    if (query.length < 2) return undefined;
    let ignore = false;
    const timer = setTimeout(() => {
      listCustomers({ search: query, credit_allowed: true, active: true, limit: 8 }).then(
        page => {
          if (!ignore) setAnswer({ query, status: 'live', rows: page.rows });
        },
        (error: unknown) => {
          if (!ignore) setAnswer({ query, status: 'error', message: describePosError(error) });
        },
      );
    }, CUSTOMER_SEARCH_DELAY_MS);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [query]);

  type View = { status: 'idle' | 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: CustomerRow[] };
  const state: View = query.length < 2 ? { status: 'idle' } : answer.query !== query ? { status: 'loading' } : answer;

  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink">
        Credit customer (phone or name)
        <input
          value={search}
          onChange={event => setSearch(event.target.value)}
          autoFocus={autoFocus}
          data-enter="pick"
          onKeyDown={event => {
            if (event.key === 'Enter' && state.status === 'live' && state.rows[0]) {
              event.preventDefault();
              onPick(state.rows[0]);
            }
          }}
          placeholder="0300… or name"
          className="h-11 rounded-control border border-line-strong px-3 text-[14px] font-normal text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
        />
      </label>
      {state.status === 'loading' ? (
        <span className="flex items-center gap-2 text-[12.5px] text-ink-muted">
          <Spinner size="sm" /> Searching…
        </span>
      ) : null}
      {state.status === 'error' ? (
        <p role="alert" className="text-[12.5px] text-danger-700">
          {state.message}
        </p>
      ) : null}
      {state.status === 'live' && state.rows.length === 0 ? (
        <p className="text-[12.5px] text-ink-muted">No credit customer found. Only customers marked "credit allowed" are offered.</p>
      ) : null}
      {state.status === 'live' && state.rows.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label="Credit customers">
          {state.rows.map(customer => (
            <li key={customer.id}>
              <button
                type="button"
                onClick={() => onPick(customer)}
                className="min-h-11 w-full rounded-control border border-line-strong px-3 py-2 text-left text-[13.5px] text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="font-semibold">{customer.name}</span> · {customer.phone} ·{' '}
                <span className="font-semibold">Available {formatRs(customer.available_credit)}</span>
                <span className="block text-[12px] text-ink-secondary">{balanceText(customer)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
