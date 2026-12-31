import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
  type ColumnDef,
} from '../../../design-system/data-table';
import { CircleCheckIcon, InfoIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { isNewer, useLiveRows, VersionMemo } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listNegativeBalances } from '../api';
import { isBelowZero, pairKey, positionOf } from '../live-positions';
import { MovementTypeTag } from '../components/Tags';
import { formatDateTime } from '../../../lib/format';
import { describeStockError } from '../format';
import { ItemNameCode, QuantityText, SignedQuantity } from '../ledger/cells';
import type { NegativeStockBalance } from '../types';

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: NegativeStockBalance[] };

/** Columns of the Minus stock table (screenId `stock-negative`). Item and Balance can never be hidden. */
export const MINUS_STOCK_COLUMNS: readonly ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 200 },
  { id: 'location', label: 'Location', minWidth: 120, defaultWidth: 200 },
  { id: 'balance', label: 'Balance', required: true, minWidth: 112, defaultWidth: 150, align: 'right' },
  { id: 'since', label: 'Below zero since', minWidth: 132, defaultWidth: 170 },
  { id: 'last', label: 'Last movement', minWidth: 220, defaultWidth: 320 },
];

const PAGE_TITLE = 'Minus stock';
const PAGE_DESCRIPTION =
  'Items whose balance went below zero through a transfer, a production or a sale by recipe. A balance comes back up by itself when the missing stock is entered, for example with a goods receipt.';

/**
 * Minus stock (ADR-0018 D-03): every item + location of the branch below
 * zero, with when it went below zero and its last movement. Needs
 * `stock.negative.view` (Owner and Manager by default).
 */
export function MinusStockPage() {
  const can = useCan();
  if (!can('stock.negative.view')) {
    return <NoAccessState title="You don't have access to Minus stock" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <MinusStockContent />;
}

/** The list's order (server): below zero since, then location, then item. */
function byMinusOrder(a: NegativeStockBalance, b: NegativeStockBalance) {
  return a.negative_since.localeCompare(b.negative_since) || a.location_name.localeCompare(b.location_name) || a.item_name.localeCompare(b.item_name);
}

/**
 * Live data (design 9, L2 acceptance 3): a newer STOCK_POSITION of a pair at
 * or above zero removes its row; one below zero reads that one pair's row
 * again (its names, "below zero since" and last movement come with it) and
 * puts it at its place. Not newer than what is shown: dropped.
 */
export function applyMinusRow(rows: NegativeStockBalance[], itemId: string, locationId: string, next: NegativeStockBalance | null) {
  const index = rows.findIndex(row => row.item_id === itemId && row.location_id === locationId);
  if (index >= 0 && next && !isNewer(next.live_version, rows[index]!.live_version)) return rows;
  const rest = index >= 0 ? rows.filter((_, i) => i !== index) : rows;
  return next ? [...rest, next].sort(byMinusOrder) : rest;
}

function MinusStockContent() {
  const isWide = useMediaQuery('(min-width: 768px)');
  const settings = useTableSettings('stock-negative', MINUS_STOCK_COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    listNegativeBalances()
      .then(rows => {
        if (!ignore) setState({ status: 'live', rows });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => {
    setState({ status: 'loading' });
    setReloadToken(token => token + 1);
  };

  const [memo] = useState(() => new VersionMemo());
  const rowsRef = useRef<NegativeStockBalance[]>([]);
  useLayoutEffect(() => {
    rowsRef.current = state.status === 'live' ? state.rows : [];
  });
  useLiveRows('STOCK_POSITION', {
    onData: event => {
      const position = positionOf(event);
      if (!position) return;
      const key = pairKey(position.item_id, position.location_id);
      const shown = rowsRef.current.find(row => row.item_id === position.item_id && row.location_id === position.location_id);
      if (!memo.accept(key, position.live_version, shown?.live_version)) return;
      if (!isBelowZero(position.quantity)) {
        if (shown) setState(current => (current.status === 'live' ? { ...current, rows: applyMinusRow(current.rows, position.item_id, position.location_id, null) } : current));
        return;
      }
      // Below zero: read this one pair's row (never the whole list).
      listNegativeBalances({ item_id: position.item_id, location_id: position.location_id })
        .then(found => {
          const next = found[0] ?? null;
          // An answer older than a change applied meanwhile is dropped.
          if (next && memo.latest(key) !== undefined && isNewer(memo.latest(key), next.live_version)) return;
          setState(current => (current.status === 'live' ? { ...current, rows: applyMinusRow(current.rows, position.item_id, position.location_id, next) } : current));
        })
        .catch(() => undefined);
    },
    // Changes may have been missed: read the list again, keeping the rows on screen meanwhile.
    onReset: () => setReloadToken(token => token + 1),
  });

  const all = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return all;
    return all.filter(row =>
      [row.item_name, row.item_code, row.location_name].some(text => text.toLowerCase().includes(query)),
    );
  }, [all, search]);

  const isEmpty = state.status === 'live' && all.length === 0;
  const count = `${rows.length === all.length ? '' : `${rows.length} of `}${all.length} ${all.length === 1 ? 'balance' : 'balances'} below zero`;

  const searchField = !isEmpty ? (
    <SearchField
      ref={searchRef}
      label="Search item or location"
      placeholder="Search item or location"
      value={search}
      onChange={event => setSearch(event.target.value)}
      onClear={() => setSearch('')}
      {...(isWide ? { shortcutHint: '/' } : {})}
      className={isWide ? 'w-[280px] [&_input]:h-9' : 'min-w-0 flex-1'}
    />
  ) : null;

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading minus stock…" rows={4} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load minus stock" message={state.message} onRetry={reload} />;
  else if (isEmpty) {
    body = (
      <EmptyState
        icon={<CircleCheckIcon />}
        title="No item is below zero"
        message="Every stock balance in this branch is zero or more."
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No items match your search.</p>;
  } else if (isWide) {
    body = (
      <DataTable settings={settings} ariaLabel="Minus stock" maxHeight="max(320px, calc(100dvh - 330px))">
        {rows.map(row => {
          const cells: Record<string, ReactNode> = {
            item: (
              <DataCell key="item">
                <ItemNameCode name={row.item_name} code={row.item_code} density={settings.density} />
              </DataCell>
            ),
            location: (
              <DataCell key="location" title={row.location_name} className="text-ink-secondary">
                {row.location_name}
              </DataCell>
            ),
            balance: (
              <DataCell key="balance" numeric>
                <QuantityText value={row.quantity} unit={row.base_uom} />
              </DataCell>
            ),
            since: (
              <DataCell key="since" className="text-ink-secondary">
                {formatDateTime(row.negative_since)}
              </DataCell>
            ),
            last: (
              <DataCell key="last" wrap>
                <LastMovement row={row} />
              </DataCell>
            ),
          };
          return (
            <DataRow key={`${row.location_id}:${row.item_id}`} data-testid={`minus-row-${row.item_id}-${row.location_id}`}>
              {MINUS_STOCK_COLUMNS.filter(column => settings.isVisible(column.id)).map(column => cells[column.id])}
            </DataRow>
          );
        })}
      </DataTable>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2" aria-label="Minus stock">
        {rows.map(row => (
          <li
            key={`${row.location_id}:${row.item_id}`}
            className="flex flex-col gap-1.5 rounded-card border border-line bg-canvas px-4 py-3 shadow-card"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-[15px] font-semibold text-ink">{row.item_name}</span>
                <span className="text-xs text-ink-muted">
                  {row.item_code} · {row.location_name}
                </span>
              </div>
              <QuantityText value={row.quantity} unit={row.base_uom} large />
            </div>
            <span className="text-xs text-ink-secondary">Below zero since {formatDateTime(row.negative_since)}</span>
            <LastMovement row={row} />
          </li>
        ))}
      </ul>
    );
  }

  const footer =
    state.status === 'live' && !isEmpty ? (
      <p className={`flex gap-1.5 text-xs text-ink-muted ${isWide ? 'border-t border-line px-4 py-3' : 'px-1'}`}>
        <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
        <span>
          A balance can go below zero through a transfer (sending more than the store shows, or receiving more than
          was sent), a production that uses more of an ingredient than the location shows, or a sale made by recipe.
          Quantities in each item’s base unit.
        </span>
      </p>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
      {isWide ? (
        <section aria-label="Minus stock list" className="rounded-card border border-line bg-canvas shadow-card">
          <DataTableToolbar
            start={searchField}
            end={
              <>
                {state.status === 'live' && !isEmpty ? <ResultCount>{count}</ResultCount> : null}
                <ColumnsMenu settings={settings} />
                <DensityToggle settings={settings} />
              </>
            }
          />
          {body}
          {footer}
        </section>
      ) : (
        <section aria-label="Minus stock list" className="flex flex-col gap-3">
          {searchField ? <div className="flex items-center gap-2">{searchField}</div> : null}
          {state.status === 'live' && !isEmpty ? <ResultCount>{count}</ResultCount> : null}
          {state.status === 'error' || isEmpty ? <div className="rounded-card border border-line bg-canvas">{body}</div> : body}
          {footer}
        </section>
      )}
    </div>
  );
}

function LastMovement({ row }: { row: NegativeStockBalance }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <MovementTypeTag type={row.last_movement.movement_type} />
      <SignedQuantity value={row.last_movement.quantity_delta} unit={row.base_uom} />
      <span className="text-xs text-ink-muted">{formatDateTime(row.last_movement.created_at)}</span>
    </span>
  );
}
