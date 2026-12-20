import { useEffect, useState } from 'react';
import { ErrorState, LoadMore, LoadingState } from '../../../design-system/components';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { describeMasterError } from '../../catalog-settings/shared';
import { formatBusinessDate } from '../../purchasing/format';
import { getItemCostHistory } from '../api';
import type { ItemCostHistoryEntry } from '../types';

type HistoryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; rows: ItemCostHistoryEntry[]; nextCursor: string | null; more: 'idle' | 'loading' | 'error' };

export const COST_HISTORY_PAGE_SIZE = 20;

function amount(value: string | null) {
  if (value === null) return <span className="text-ink-muted">—</span>;
  const formatted = formatQuantity(value);
  return <span title={formatted.full}>{formatted.text}</span>;
}

/**
 * Average-cost history of one item (Mahir 4.1 F-2, contract 5.3; item.cost.view):
 * every receipt line and purchase return that changed the average, and the start row, newest first.
 */
export function CostHistoryTable({ itemId, unit }: { itemId: string; unit: string }) {
  const [state, setState] = useState<HistoryState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let ignore = false;
    getItemCostHistory(itemId, null, COST_HISTORY_PAGE_SIZE)
      .then(page => {
        if (!ignore) setState({ status: 'live', rows: page.rows, nextCursor: page.nextCursor, more: 'idle' });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeMasterError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [itemId, retry]);

  async function loadMore() {
    if (state.status !== 'live' || !state.nextCursor) return;
    const current = state;
    setState({ ...current, more: 'loading' });
    try {
      const page = await getItemCostHistory(itemId, current.nextCursor, COST_HISTORY_PAGE_SIZE);
      setState({ status: 'live', rows: [...current.rows, ...page.rows], nextCursor: page.nextCursor, more: 'idle' });
    } catch {
      setState({ ...current, more: 'error' });
    }
  }

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading cost history…" rows={3} />;
  else if (state.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load the cost history"
        message={state.message}
        onRetry={() => {
          setState({ status: 'loading' });
          setRetry(token => token + 1);
        }}
      />
    );
  } else if (state.rows.length === 0) {
    body = (
      <p className="rounded-control bg-canvas-sunken px-3 py-3 text-xs text-ink-muted">
        No average cost yet — the first goods receipt of this item sets it.
      </p>
    );
  } else {
    body = (
      <>
        <div className="overflow-x-auto rounded-control border border-line">
          <table className="w-full min-w-[620px] text-left text-xs">
            <caption className="sr-only">Average cost history</caption>
            <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2">Date</th>
                <th scope="col" className="px-3 py-2">From</th>
                <th scope="col" className="px-3 py-2 text-right">Stock before</th>
                <th scope="col" className="px-3 py-2 text-right">Received</th>
                <th scope="col" className="px-3 py-2 text-right">Line value</th>
                <th scope="col" className="px-3 py-2 text-right">Avg before → after</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {state.rows.map(row => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap px-3 py-2 text-ink-secondary">
                    {row.receipt_date ? formatBusinessDate(row.receipt_date) : formatDateTime(row.created_at)}
                  </td>
                  <td className="max-w-0 px-3 py-2">
                    <span className="block truncate font-medium text-ink">
                      {row.source === 'START'
                        ? 'Start (last purchase price)'
                        : `${row.source === 'PURCHASE_RETURN' ? `Return${row.return_number ? ` ${row.return_number}` : ''}` : 'Receipt'}${row.supplier_name ? ` · ${row.supplier_name}` : ''}`}
                    </span>
                    {row.actor_name ? <span className="block truncate text-ink-muted">{row.actor_name}</span> : null}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{amount(row.stock_before)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{amount(row.quantity)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{amount(row.line_value)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {row.avg_before !== null ? <>{amount(row.avg_before)} → </> : null}
                    <span className="font-semibold text-ink">{amount(row.avg_after)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {state.nextCursor ? <LoadMore noun="history rows" state={state.more} onLoadMore={() => void loadMore()} /> : null}
      </>
    );
  }

  return (
    <section aria-label="Average cost history" className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold text-ink">
        Average cost history <span className="font-normal text-ink-muted">(Rs per {unit})</span>
      </h3>
      {body}
    </section>
  );
}
