import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadMore,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
  SummaryTiles,
  type SummaryTile,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { applyLiveRow, LiveRowMemo, matchesSearch, useLiveRows } from '../../../lib/live';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { formatDateTime } from '../../../lib/format';
import { describeStockError } from '../format';
import { listDemandPage } from './api';
import { DemandStatusBadge } from './badges';
import { NewDemandDialog } from './NewDemandDialog';
import { isOpenStatus, type RequisitionCounts, type RequisitionListQuery, type RequisitionSummary } from './types';

export type DemandTab = 'waiting' | 'ready' | 'open' | 'all';

const TAB_LABELS: Record<DemandTab, string> = {
  waiting: 'Waiting approval',
  ready: 'Ready to send',
  open: 'Open',
  all: 'All',
};

/** The rows of a tab, from the one list the server returns (each figure is derived there). */
export function rowsForTab(rows: RequisitionSummary[], tab: DemandTab): RequisitionSummary[] {
  if (tab === 'waiting') return rows.filter(row => isOpenStatus(row.status) && row.lines_waiting > 0);
  if (tab === 'ready') return rows.filter(row => isOpenStatus(row.status) && row.lines_ready > 0);
  if (tab === 'open') return rows.filter(row => isOpenStatus(row.status));
  return rows;
}

/** ADR-0021 (batch 2): each tab is a server filter, one page at a time. */
export const DEMANDS_PAGE_SIZE = 50;
export const DEMANDS_SEARCH_DEBOUNCE_MS = 250;
const OPEN_STATUSES = 'OPEN,PARTLY_SENT';

export function queryForTab(tab: DemandTab): RequisitionListQuery {
  if (tab === 'waiting') return { status: OPEN_STATUSES, waiting_approval: true };
  if (tab === 'ready') return { status: OPEN_STATUSES, can_send: true };
  if (tab === 'open') return { status: OPEN_STATUSES };
  return {};
}

/** Which tab counts a demand row is part of (the server's counts, ADR-0021 batch 2). */
export function countsOf(row: RequisitionSummary): RequisitionCounts {
  const open = isOpenStatus(row.status);
  return { open: open ? 1 : 0, waiting_approval: open && row.lines_waiting > 0 ? 1 : 0, can_send: open && row.lines_ready > 0 ? 1 : 0, total: 1 };
}

/**
 * Tab counts after a demand changed (live data, design 7.3): `before` is the
 * row the screen knew, null for a new demand. A change of a demand the screen
 * never saw cannot be counted exactly and leaves the counts as they are; the
 * next page load brings the server's counts.
 */
export function moveDemandCounts(counts: RequisitionCounts | null, before: RequisitionSummary | null, after: RequisitionSummary): RequisitionCounts | null {
  if (!counts) return counts;
  const was = before ? countsOf(before) : { open: 0, waiting_approval: 0, can_send: 0, total: 0 };
  const now = countsOf(after);
  return {
    open: Math.max(0, counts.open + now.open - was.open),
    waiting_approval: Math.max(0, counts.waiting_approval + now.waiting_approval - was.waiting_approval),
    can_send: Math.max(0, counts.can_send + now.can_send - was.can_send),
    total: Math.max(0, counts.total + now.total - was.total),
  };
}

const COUNT_OF: Record<DemandTab, keyof RequisitionCounts> = { waiting: 'waiting_approval', ready: 'can_send', open: 'open', all: 'total' };

const COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Demand', required: true, minWidth: 120, defaultWidth: 130 },
  { id: 'kitchen', label: 'Kitchen', minWidth: 120, defaultWidth: 170 },
  { id: 'needed', label: 'Needed by', minWidth: 120, defaultWidth: 160 },
  { id: 'status', label: 'Status', minWidth: 120, defaultWidth: 130 },
  { id: 'lines', label: 'Lines', minWidth: 64, defaultWidth: 72, align: 'right' },
  { id: 'waiting', label: 'Waiting', minWidth: 80, defaultWidth: 90, align: 'right' },
  { id: 'ready', label: 'Ready', minWidth: 72, defaultWidth: 84, align: 'right' },
  { id: 'created_by', label: 'Created by', minWidth: 110, defaultWidth: 160 },
  { id: 'created', label: 'Created', minWidth: 120, defaultWidth: 160 },
];
/** A Kitchen user sees only their own kitchen, so no Kitchen column (design section 4). */
const COLUMNS_KITCHEN = COLUMNS.filter(column => column.id !== 'kitchen');

/**
 * Kitchen demands (`/stock/demands`, ADR-0019 D-03). Needs requisition.view.
 * Tabs by role: "Waiting approval" for approvers (requisition.approve),
 * "Ready to send" for senders (requisition.fulfil), then Open and All.
 * "New demand" needs requisition.create.
 */
export function DemandsPage() {
  const can = useCan();
  if (!can('requisition.view')) {
    return <NoAccessState title="You don't have access to Kitchen demands" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DemandsContent canApprove={can('requisition.approve')} canFulfil={can('requisition.fulfil')} canCreate={can('requisition.create')} />;
}

function DemandsContent({ canApprove, canFulfil, canCreate }: { canApprove: boolean; canFulfil: boolean; canCreate: boolean }) {
  const user = useCurrentUser();
  const isKitchen = user.role === 'KITCHEN';
  const navigate = useNavigate();
  const isWide = useMediaQuery('(min-width: 768px)');
  const tabsId = useId();
  const tabs = useMemo<DemandTab[]>(
    () => [...(canApprove ? (['waiting'] as const) : []), ...(canFulfil ? (['ready'] as const) : []), 'open', 'all'],
    [canApprove, canFulfil],
  );
  const [tab, setTab] = useState<DemandTab>(tabs[0]!);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');
  const [tabCounts, setTabCounts] = useState<RequisitionCounts | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const settings = useTableSettings(isKitchen ? 'stock-demands-kitchen' : 'stock-demands', isKitchen ? COLUMNS_KITCHEN : COLUMNS);

  const appliedSearch = useDebouncedValue(search.trim(), DEMANDS_SEARCH_DEBOUNCE_MS);
  // Live data (design 7.2): the newest row applied per demand.
  const [memo] = useState(() => new LiveRowMemo<RequisitionSummary>());
  const fits = (row: RequisitionSummary) =>
    rowsForTab([row], tab).length === 1 && matchesSearch(appliedSearch, [row.requisition_number, row.kitchen_location_name]);
  const listQuery: RequisitionListQuery = { ...queryForTab(tab), ...(appliedSearch ? { search: appliedSearch } : {}) };
  const list = usePagedList<RequisitionSummary>(
    JSON.stringify(listQuery),
    async cursor => {
      const page = await listDemandPage(
        cursor ? { ...listQuery, limit: DEMANDS_PAGE_SIZE, cursor } : { ...listQuery, limit: DEMANDS_PAGE_SIZE, summary: true },
      );
      if (page.counts) setTabCounts(page.counts);
      // An event applied while this page was loading is newer than the page's row.
      const rows = page.rows.flatMap(row => {
        const fresher = memo.fresher(row);
        return fresher === row || fits(fresher) ? [fresher] : [];
      });
      return { ...page, rows };
    },
    describeStockError,
  );
  const state = list.state;
  const visible = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const rowsRef = useRef(visible);
  const moreRef = useRef(false);
  useLayoutEffect(() => {
    rowsRef.current = visible;
    moreRef.current = state.status === 'live' && state.nextCursor !== null;
  });

  /** Another person's change (design 7.3): patch, insert at its place, or leave the tab; the counts follow. */
  function applyRow(row: RequisitionSummary) {
    const accepted = memo.accept(row, rowsRef.current.find(entry => entry.id === row.id));
    if (!accepted) return;
    list.patch(current => applyLiveRow(current, row, { fits, complete: !moreRef.current }));
    const before = accepted.before ?? (row.created_at === row.updated_at ? null : undefined);
    if (before !== undefined) setTabCounts(current => moveDemandCounts(current, before, row));
  }

  useLiveRows('REQUISITION', {
    onData: event => applyRow(event.fields as unknown as RequisitionSummary),
    onReset: list.retry,
  });

  const countOf = (entry: DemandTab): number | '—' => (tabCounts ? tabCounts[COUNT_OF[entry]] : '—');

  const tiles: SummaryTile[] = [
    { id: 'waiting', label: 'Waiting approval', value: countOf('waiting'), note: 'demands with lines to decide', tone: 'info' },
    { id: 'ready', label: 'Ready to send', value: countOf('ready'), note: 'demands with lines to send', tone: 'info' },
    { id: 'open', label: 'Open', value: countOf('open'), note: 'open or partly sent' },
    { id: 'all', label: 'Demands', value: countOf('all'), note: isKitchen ? `for ${user.kitchen_location?.name ?? 'your kitchen'}` : 'all kitchens' },
  ];

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.indexOf(tab);
    let next: DemandTab | undefined;
    if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    else if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById(`${tabsId}-${next}-tab`)?.focus();
  }

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading demands…" />;
  else if (state.status === 'error') body = <ErrorState message={state.message} onRetry={list.retry} />;
  else if (visible.length === 0 && appliedSearch) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No demands match your search.</p>;
  } else if (visible.length === 0) {
    body = (
      <EmptyState
        title={tab === 'all' ? 'No demands yet' : `Nothing in “${TAB_LABELS[tab]}”`}
        message={canCreate ? 'A kitchen asks the store for stock with a demand.' : 'Demands made by the kitchens show up here.'}
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Kitchen demands" maxHeight="max(320px, calc(100dvh - 420px))">
        {visible.map(row => (
          <DataRow key={row.id}>
            {settings.isVisible('number') ? (
              <DataCell>
                <Link
                  to={`/stock/demands/${row.id}`}
                  className="rounded-control text-sm font-semibold text-ink underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {row.requisition_number}
                </Link>
              </DataCell>
            ) : null}
            {!isKitchen && settings.isVisible('kitchen') ? (
              <DataCell title={row.kitchen_location_name} className="font-medium">
                {row.kitchen_location_name}
              </DataCell>
            ) : null}
            {settings.isVisible('needed') ? (
              <DataCell className="text-ink-secondary">{row.needed_by ? formatDateTime(row.needed_by) : '—'}</DataCell>
            ) : null}
            {settings.isVisible('status') ? (
              <DataCell>
                <DemandStatusBadge status={row.status} />
              </DataCell>
            ) : null}
            {settings.isVisible('lines') ? <DataCell numeric>{row.line_count}</DataCell> : null}
            {settings.isVisible('waiting') ? (
              <DataCell numeric className={row.lines_waiting > 0 ? 'font-semibold text-warning-700' : 'text-ink-muted'}>
                {row.lines_waiting > 0 ? row.lines_waiting : '—'}
              </DataCell>
            ) : null}
            {settings.isVisible('ready') ? (
              <DataCell numeric className={row.lines_ready > 0 ? 'font-semibold text-info-700' : 'text-ink-muted'}>
                {row.lines_ready > 0 ? row.lines_ready : '—'}
              </DataCell>
            ) : null}
            {settings.isVisible('created_by') ? (
              <DataCell title={row.created_by_name ?? row.created_by}>{row.created_by_name ?? row.created_by}</DataCell>
            ) : null}
            {settings.isVisible('created') ? <DataCell className="text-ink-secondary">{formatDateTime(row.created_at)}</DataCell> : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Kitchen demands"
        description={
          isKitchen
            ? `What ${user.kitchen_location?.name ?? 'your kitchen'} asked the store for. Items that need approval wait for a Manager first.`
            : 'What the kitchens ask the store for. Items that need approval wait for a Manager or Owner; the rest can be sent at once.'
        }
        actions={
          canCreate ? (
            <Button onClick={() => setCreating(true)} className="font-semibold">
              New demand
            </Button>
          ) : null
        }
      />
      <SummaryTiles ariaLabel="Demands summary" tiles={isKitchen ? tiles.filter(tile => tile.id !== 'ready') : tiles} />
      <section aria-label="Demands" className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        <div
          role="tablist"
          aria-label="Demand lists"
          onKeyDown={handleTabKeyDown}
          className={isWide ? 'flex gap-6 border-b border-line px-4' : 'flex gap-1 overflow-x-auto rounded-card border border-line bg-canvas-sunken p-1'}
        >
          {tabs.map(entry => {
            const selected = tab === entry;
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
                className={
                  isWide
                    ? `-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 pt-3 text-[13px] leading-[normal] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                        selected ? 'border-action font-semibold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
                      }`
                    : `flex h-9 flex-1 shrink-0 items-center justify-center gap-1.5 rounded-control text-[13px] whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                        selected ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-secondary'
                      }`
                }
              >
                {TAB_LABELS[entry]}
                {tabCounts && entry !== 'all' ? (
                  <span
                    aria-label={`${countOf(entry)} demands`}
                    className={`rounded-full px-1.5 text-[11px] font-semibold ${
                      entry === 'waiting' && tabCounts.waiting_approval > 0 ? 'bg-warning-50 text-warning-700' : 'bg-canvas-sunken text-ink-muted'
                    }`}
                  >
                    {countOf(entry)}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className={isWide ? 'border-b border-line px-4 py-3' : ''}>
          <SearchField
            ref={searchRef}
            label="Search demands"
            placeholder={isWide ? 'Search demand no. or kitchen' : 'Search demands'}
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            {...(isWide ? { shortcutHint: '/' } : {})}
            className={isWide ? 'w-[280px] [&_input]:h-9' : 'w-full'}
          />
        </div>
        <div id={`${tabsId}-${tab}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}-tab`}>
          {body}
          {more && visible.length > 0 ? <LoadMore noun="demands" state={more} onLoadMore={list.loadMore} /> : null}
        </div>
      </section>
      {creating ? (
        <NewDemandDialog
          onCreated={demand => {
            setCreating(false);
            navigate(`/stock/demands/${demand.id}`, { state: { created: demand.requisition_number } });
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </div>
  );
}
