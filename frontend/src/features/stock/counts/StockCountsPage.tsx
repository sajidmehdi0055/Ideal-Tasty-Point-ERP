import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
  SummaryTiles,
  type SummaryTile,
} from '../../../design-system/components';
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
import { ClipboardListIcon } from '../../../design-system/icons';
import { useAuth, useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import { applyLiveRow, LiveRowMemo, useLiveRows } from '../../../lib/live';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { locationPath } from '../locations-tree';
import type { StockLocation } from '../types';
import { listCounts } from './api';
import { CountStatusBadge } from './CountStatusBadge';
import { StartCountDialog } from './StartCountDialog';
import { COUNT_STATUS_LABELS, type StockCount, type StockCountStatus, type StockCountSummary } from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; counts: StockCountSummary[]; locations: StockLocation[] };

type StatusFilter = StockCountStatus | 'all';
const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  ...(['COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED'] as const).map(value => ({ value, label: COUNT_STATUS_LABELS[value] })),
];

export const COUNT_COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Count', required: true, minWidth: 120, defaultWidth: 128 },
  { id: 'location', label: 'Location', minWidth: 120 },
  { id: 'scope', label: 'Items', minWidth: 100, defaultWidth: 130 },
  { id: 'status', label: 'Status', required: true, minWidth: 150, defaultWidth: 170 },
  { id: 'round', label: 'Round', minWidth: 64, defaultWidth: 76, align: 'right' },
  { id: 'counted', label: 'Counted', minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'started_by', label: 'Started by', minWidth: 110, defaultWidth: 150 },
  { id: 'started', label: 'Started', minWidth: 108, defaultWidth: 160 },
];

const PAGE_TITLE = 'Stock counts';
const PAGE_DESCRIPTION =
  'Count what is physically on the shelf. The Store Keeper counts and submits; a Manager or Owner reviews the differences and finalises. Stock changes only on finalise.';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function countTiles(counts: StockCountSummary[]): SummaryTile[] {
  const of = (status: StockCountStatus) => counts.filter(count => count.status === status).length;
  return [
    { id: 'counting', label: 'Counting', value: of('COUNTING'), note: 'quantities being entered', tone: 'info' },
    { id: 'review', label: 'Waiting for review', value: of('SUBMITTED'), note: 'submitted, not finalised', tone: 'default' },
    { id: 'finalised', label: 'Finalised', value: of('FINALISED'), note: 'differences adjusted' },
    { id: 'total', label: 'Counts', value: counts.length, note: 'all statuses', tone: 'neutral' },
  ];
}

/**
 * Stock counts list (ADR-0019 D-04, design section 4). Needs `count.view`;
 * "Start count" needs `count.enter`. The list never shows a difference figure
 * (blind count, design 5.6): only lines counted / total.
 */
export function StockCountsPage() {
  const can = useCan();
  if (!can('count.view')) {
    return <NoAccessState title="You don't have access to Stock counts" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <StockCountsContent canEnter={can('count.enter')} />;
}

function StockCountsContent({ canEnter }: { canEnter: boolean }) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const navigate = useNavigate();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const settings = useTableSettings('stock-counts', COUNT_COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  // A ledger link "Stock count CNT-000123" opens this list filtered to that count.
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [starting, setStarting] = useState(false);

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  /**
   * Live data (design 9, L2): another person's change of a count patches its
   * row (status, round, lines counted: never a quantity); a new count comes in
   * at its place. The whole list is on screen and filtered here, so every row
   * is kept. Not newer than what is shown: dropped.
   */
  const [memo] = useState(() => new LiveRowMemo<StockCountSummary>());
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  useLiveRows('COUNT', {
    onData: event => {
      const row = event.fields as unknown as StockCountSummary;
      const shown = stateRef.current.status === 'live' ? stateRef.current.counts.find(count => count.id === row.id) : undefined;
      if (!memo.accept(row, shown)) return;
      setState(current => (current.status === 'live'
        ? { ...current, counts: applyLiveRow(current.counts, row, { fits: () => true, complete: true }) }
        : current));
    },
    onReset: () => setReloadToken(token => token + 1),
  });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const [counts, locations] = await Promise.all([listCounts(), listLocations()]);
        // An event applied while the list was loading is newer than the list's row (live data design 7.2).
        if (!ignore) setState({ status: 'live', counts: counts.map(count => memo.fresher(count)), locations });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken, memo]);

  const locations = useMemo(() => (state.status === 'live' ? state.locations : []), [state]);
  const byId = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const label = (count: StockCountSummary) => {
    const location = byId.get(count.location_id);
    return location ? locationPath(location, byId) : count.location_name;
  };
  const counts = useMemo(() => (state.status === 'live' ? state.counts : []), [state]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return counts.filter(count => {
      if (statusFilter !== 'all' && count.status !== statusFilter) return false;
      if (!query) return true;
      return [count.count_number, count.location_name, count.started_by_name ?? ''].some(text => text.toLowerCase().includes(query));
    });
  }, [counts, search, statusFilter]);

  // Kitchen users (if given count codes) only reach their kitchen and its freezers (ADR-0019 D-02).
  const kitchenSet = useMemo(() => {
    if (user?.role !== 'KITCHEN') return null;
    const kitchenId = user.kitchen_location?.id;
    if (!kitchenId) return new Set<string>();
    return new Set(locations.filter(location => location.id === kitchenId || location.parent_id === kitchenId).map(location => location.id));
  }, [user, locations]);

  const isEmpty = state.status === 'live' && counts.length === 0;
  const resultCount =
    state.status === 'live'
      ? rows.length === counts.length
        ? plural(counts.length, 'count', 'counts')
        : `${rows.length} of ${plural(counts.length, 'count', 'counts')}`
      : null;

  const startButton =
    canEnter && state.status === 'live' ? (
      <Button onClick={() => setStarting(true)} className="font-semibold">
        Start count
      </Button>
    ) : null;

  const searchField = (
    <SearchField
      ref={searchRef}
      label="Search counts"
      placeholder={isWide ? 'Search count no., location or person' : 'Search counts'}
      value={search}
      onChange={event => setSearch(event.target.value)}
      onClear={() => setSearch('')}
      {...(isWide ? { shortcutHint: '/' } : {})}
      className={isWide ? 'w-[300px] [&_input]:h-9' : 'min-w-0 flex-1'}
    />
  );
  const statusSelect = !isEmpty ? (
    <ToolbarSelect label="Status" value={statusFilter} options={STATUS_OPTIONS} onChange={setStatusFilter} className="w-[180px]" />
  ) : null;

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading counts…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load stock counts" message={state.message} onRetry={() => setReloadToken(t => t + 1)} />;
  else if (isEmpty) {
    body = (
      <EmptyState
        icon={<ClipboardListIcon />}
        title="No stock counts yet"
        message="Start a count for one location: the whole location, or only the items you choose."
        action={startButton ?? undefined}
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No counts match your search or filter.</p>;
  } else if (isWide) {
    body = (
      <DataTable settings={settings} ariaLabel="Stock counts" maxHeight="max(320px, calc(100dvh - 400px))">
        {rows.map(count => {
          const cells: Record<string, ReactNode> = {
            number: (
              <DataCell key="number">
                <Link
                  to={`/stock/counts/${encodeURIComponent(count.id)}`}
                  className="rounded-control text-sm font-semibold text-ink underline-offset-2 hover:underline"
                >
                  {count.count_number}
                </Link>
              </DataCell>
            ),
            location: (
              <DataCell key="location" title={label(count)} className="font-medium">
                {label(count)}
              </DataCell>
            ),
            scope: (
              <DataCell key="scope" className="text-ink-secondary">
                {count.scope === 'ALL' ? 'Whole location' : 'Chosen items'}
              </DataCell>
            ),
            status: (
              <DataCell key="status">
                <CountStatusBadge status={count.status} />
              </DataCell>
            ),
            round: (
              <DataCell key="round" numeric className="text-ink-secondary">
                {count.round}
              </DataCell>
            ),
            counted: (
              <DataCell key="counted" numeric className="font-semibold">
                {count.counted_line_count} / {count.line_count}
              </DataCell>
            ),
            started_by: (
              <DataCell key="started_by" className="text-ink-secondary">
                {count.started_by_name ?? '—'}
              </DataCell>
            ),
            started: (
              <DataCell key="started" wrap className="py-1.5 leading-tight text-ink-secondary">
                {formatDateTime(count.created_at)}
              </DataCell>
            ),
          };
          return (
            <DataRow key={count.id} data-testid={`count-row-${count.id}`}>
              {settings.visibleColumns.map(column => cells[column.id])}
            </DataRow>
          );
        })}
      </DataTable>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2.5">
        {rows.map(count => (
          <li key={count.id} className="rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <Link to={`/stock/counts/${encodeURIComponent(count.id)}`} className="flex flex-col gap-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-ink">{count.count_number}</span>
                <CountStatusBadge status={count.status} />
              </span>
              <span className="text-[13px] text-ink-secondary">{label(count)}</span>
              <span className="text-xs text-ink-muted">
                {count.counted_line_count} / {count.line_count} counted · started {formatDateTime(count.created_at)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={PAGE_TITLE} description={PAGE_DESCRIPTION} actions={startButton} />
      {state.status === 'live' ? <SummaryTiles tiles={countTiles(counts)} ariaLabel="Counts summary" /> : null}
      <section
        aria-label="Stock counts"
        className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}
      >
        {isWide ? (
          <DataTableToolbar
            start={
              <>
                {searchField}
                {statusSelect}
              </>
            }
            end={
              <>
                {resultCount ? <ResultCount>{resultCount}</ResultCount> : null}
                <ColumnsMenu settings={settings} />
                <DensityToggle settings={settings} />
              </>
            }
          />
        ) : (
          <div className="flex flex-col gap-2">
            {searchField}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
              {statusSelect}
              {resultCount ? <span className="ml-auto"><ResultCount>{resultCount}</ResultCount></span> : null}
            </div>
          </div>
        )}
        {body}
      </section>
      {starting ? (
        <StartCountDialog
          locations={locations}
          kitchenSet={kitchenSet}
          onStarted={(count: StockCount) => {
            setStarting(false);
            navigate(`/stock/counts/${encodeURIComponent(count.id)}`);
          }}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </div>
  );
}
