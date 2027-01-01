import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadMore,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE, ROLE_LABELS } from '../../../lib/auth-types';
import { formatDate } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { describeStockError } from '../format';
import { listPurchaseDemandPage } from './api';
import { NewPurchaseDemandDialog } from './NewPurchaseDemandDialog';
import {
  PURCHASE_DEMAND_STATUS_LABELS,
  PURCHASE_DEMAND_STATUS_TONES,
  type PurchaseDemandCounts,
  type PurchaseDemandStatus,
  type PurchaseDemandSummary,
} from './types';

export const PURCHASE_DEMANDS_PAGE_SIZE = 50;
export const PURCHASE_DEMANDS_SEARCH_DEBOUNCE_MS = 250;

export type PurchaseDemandTab = 'all' | 'open' | 'partly' | 'ordered' | 'done';
const TABS: PurchaseDemandTab[] = ['all', 'open', 'partly', 'ordered', 'done'];
const TAB_LABELS: Record<PurchaseDemandTab, string> = {
  all: 'All',
  open: 'Open',
  partly: 'Partly ordered',
  ordered: 'Ordered',
  done: 'Rejected / Closed',
};
/** The server filter of each tab (`status`, one or several joined by commas). */
export const TAB_STATUS: Record<PurchaseDemandTab, string | undefined> = {
  all: undefined,
  open: 'OPEN',
  partly: 'PARTLY_ORDERED',
  ordered: 'ORDERED',
  done: 'REJECTED,CLOSED',
};

export function PurchaseDemandStatusBadge({ status }: { status: PurchaseDemandStatus }) {
  return (
    <Badge tone={PURCHASE_DEMAND_STATUS_TONES[status]} dot>
      {PURCHASE_DEMAND_STATUS_LABELS[status]}
    </Badge>
  );
}

/** "3 in PO · 1 rejected · 1 open" — the server's line counts. */
export function progressText(row: Pick<PurchaseDemandSummary, 'ordered_lines' | 'rejected_lines' | 'open_lines'>): string {
  const parts = [
    row.ordered_lines > 0 ? `${row.ordered_lines} in PO` : null,
    row.rejected_lines > 0 ? `${row.rejected_lines} rejected` : null,
    row.open_lines > 0 ? `${row.open_lines} open` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

const COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'No.', required: true, minWidth: 110, defaultWidth: 120 },
  { id: 'by', label: 'Written by', minWidth: 120, defaultWidth: 170 },
  { id: 'date', label: 'Date', minWidth: 96, defaultWidth: 110 },
  { id: 'store', label: 'Store', minWidth: 110, defaultWidth: 140 },
  { id: 'lines', label: 'Lines', minWidth: 60, defaultWidth: 70, align: 'right' },
  { id: 'status', label: 'Status', minWidth: 120, defaultWidth: 140 },
  { id: 'progress', label: 'Progress', minWidth: 140, defaultWidth: 200 },
  { id: 'pos', label: 'Purchase orders', minWidth: 120, defaultWidth: 200 },
];

/**
 * Purchase demands (`/stock/purchase-demands`, Mahir 4.3 F-1). Needs
 * purchase.demand.view; "New demand" needs purchase.demand.create. A row
 * opens the demand, where an Owner / Manager (po.manage) makes POs or
 * rejects lines (PKQ-140).
 */
export function PurchaseDemandsPage() {
  const can = useCan();
  if (!can('purchase.demand.view')) {
    return <NoAccessState title="You don't have access to Purchase demands" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseDemandsContent canCreate={can('purchase.demand.create')} />;
}

function PurchaseDemandsContent({ canCreate }: { canCreate: boolean }) {
  const navigate = useNavigate();
  const tabsId = useId();
  const settings = useTableSettings('purchase-demands', COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<PurchaseDemandTab>('all');
  const [search, setSearch] = useState('');
  const [counts, setCounts] = useState<PurchaseDemandCounts | null>(null);
  const [creating, setCreating] = useState(false);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const appliedSearch = useDebouncedValue(search.trim(), PURCHASE_DEMANDS_SEARCH_DEBOUNCE_MS);

  const status = TAB_STATUS[tab];
  const query = { ...(status ? { status } : {}), ...(appliedSearch ? { search: appliedSearch } : {}) };
  const list = usePagedList<PurchaseDemandSummary>(
    JSON.stringify(query),
    async cursor => {
      const page = await listPurchaseDemandPage({ ...query, limit: PURCHASE_DEMANDS_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
      if (page.counts) setCounts(page.counts);
      return page;
    },
    describeStockError,
  );
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.indexOf(tab);
    let next: PurchaseDemandTab | undefined;
    if (event.key === 'ArrowRight') next = TABS[(index + 1) % TABS.length];
    else if (event.key === 'ArrowLeft') next = TABS[(index - 1 + TABS.length) % TABS.length];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  }

  const countOf = (entry: PurchaseDemandTab): number | null =>
    !counts ? null : entry === 'open' ? counts.open : entry === 'partly' ? counts.partly_ordered : null;

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading purchase demands…" />;
  else if (state.status === 'error') body = <ErrorState message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && appliedSearch) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No demands match your search.</p>;
  else if (rows.length === 0) {
    body = (
      <EmptyState
        title={tab === 'all' ? 'No purchase demands yet' : `Nothing in “${TAB_LABELS[tab]}”`}
        message="The store writes what it needs bought; an Owner or Manager turns it into purchase orders."
        action={canCreate && tab === 'all' ? <Button onClick={() => setCreating(true)}>New demand</Button> : undefined}
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Purchase demands" maxHeight="max(320px, calc(100dvh - 360px))">
        {rows.map(row => {
          const cells: Record<string, ReactNode> = {
            number: (
              <DataCell key="number">
                <Link
                  to={`/stock/purchase-demands/${row.id}`}
                  className="rounded-control text-sm font-semibold text-ink underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {row.demand_number}
                </Link>
              </DataCell>
            ),
            by: (
              <DataCell key="by" title={row.created_by_name}>
                {row.created_by_name}
                {row.created_role && row.created_role !== 'STORE_KEEPER' ? (
                  <span className="ml-1 text-ink-muted">({ROLE_LABELS[row.created_role] ?? row.created_role})</span>
                ) : null}
              </DataCell>
            ),
            date: (
              <DataCell key="date" className="text-ink-secondary">
                {formatDate(row.created_at)}
              </DataCell>
            ),
            store: (
              <DataCell key="store" title={row.location_name}>
                {row.location_name}
              </DataCell>
            ),
            lines: (
              <DataCell key="lines" numeric>
                {row.line_count}
              </DataCell>
            ),
            status: (
              <DataCell key="status">
                <PurchaseDemandStatusBadge status={row.status} />
              </DataCell>
            ),
            progress: (
              <DataCell key="progress" className="text-ink-secondary">
                {progressText(row)}
              </DataCell>
            ),
            pos: (
              <DataCell key="pos" title={row.po_numbers.join(', ')} className="text-ink-secondary">
                {row.po_numbers.length > 0 ? row.po_numbers.join(', ') : '—'}
              </DataCell>
            ),
          };
          return <DataRow key={row.id}>{settings.visibleColumns.map(column => cells[column.id])}</DataRow>;
        })}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Purchase demands"
        description="What the store needs bought. An Owner or Manager turns open lines into purchase orders, or rejects them with a reason."
        actions={
          canCreate ? (
            <Button onClick={() => setCreating(true)} className="font-semibold">
              New demand
            </Button>
          ) : undefined
        }
      />
      <section aria-label="Demands" className="rounded-card border border-line bg-canvas shadow-card">
        <div role="tablist" aria-label="Demand lists" onKeyDown={handleTabKeyDown} className="flex gap-x-6 overflow-x-auto border-b border-line px-4">
          {TABS.map(entry => {
            const selected = entry === tab;
            const count = countOf(entry);
            return (
              <button
                key={entry}
                id={`${tabsId}-${entry}-tab`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={selected ? `${tabsId}-${entry}-panel` : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => setTab(entry)}
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 pb-2.5 pt-3 text-[13px] whitespace-nowrap leading-[normal] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  selected ? 'border-action font-semibold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
                }`}
              >
                {TAB_LABELS[entry]}
                {count !== null ? (
                  <span aria-label={`${count} demands`} className="rounded-full bg-canvas-sunken px-1.5 text-[11px] font-semibold text-ink-muted">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="border-b border-line px-4 py-3">
          <SearchField
            ref={searchRef}
            label="Search purchase demands"
            placeholder="Search DM no. or item"
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            shortcutHint="/"
            maxLength={100}
            className="w-full max-w-[280px] [&_input]:h-9"
          />
        </div>
        <div id={`${tabsId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}-tab`}>
          {body}
          {more && rows.length > 0 ? <LoadMore noun="demands" state={more} onLoadMore={list.loadMore} /> : null}
        </div>
      </section>
      {creating ? (
        <NewPurchaseDemandDialog
          onCreated={demand => {
            setCreating(false);
            navigate(`/stock/purchase-demands/${demand.id}`, { state: { created: demand.demand_number } });
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </div>
  );
}
