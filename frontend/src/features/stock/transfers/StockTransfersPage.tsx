import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  useToast,
  type SummaryTile,
} from '../../../design-system/components';
import {
  ColumnsMenu,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
} from '../../../design-system/data-table';
import { ArrowLeftRightIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { applyLiveRow, isNewer, LiveRowMemo, matchesSearch, useLiveRows } from '../../../lib/live';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { ChangedElsewhereBar } from '../../../lib/changed-elsewhere-bar';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { unlabelledIds, useItemLookup } from '../item-lookup';
import { locationPath } from '../locations-tree';
import { isZeroQuantity } from '../quantity';
import type { StockLocation } from '../types';
import { downloadTransfersCsv, getTransfer, listTransferPage } from './api';
import { listPendingLines } from '../pending/api';
import { ReportActions } from '../reports/shared';
import { TransfersByItem, TransfersByPair } from './TransferViews';
import { transferSummaryOf } from './summary';
import { isIntoKitchen } from '../demands/helpers';
import { CancelTransferDialog } from './CancelTransferDialog';
import { ReceiveTransferDialog } from './ReceiveTransferDialog';
import { SendTransferDialog, type TransferSent } from './SendTransferDialog';
import { TransferDetailDialog } from './TransferDetailDialog';
import { TRANSFER_COLUMNS, TRANSFER_COLUMNS_READ_ONLY, TransferCards, TransfersTable } from './TransfersList';
import {
  TRANSFER_STATUS_LABELS,
  type StockTransfer,
  type StockTransferListQuery,
  type StockTransferStatus,
  type StockTransferStatusCounts,
  type StockTransferSummary,
  type TransferView,
  type TransferViewFilters,
} from './types';
import { karachiDayKey, karachiToday, plural } from '../../../lib/format';

/** ADR-0021 (batch 2): one server page at a time; filters and search run on the server. */
export const TRANSFERS_PAGE_SIZE = 50;
export const TRANSFERS_SEARCH_DEBOUNCE_MS = 250;

type StatusFilter = StockTransferStatus | 'all';

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Sab' },
  { value: 'SENT', label: TRANSFER_STATUS_LABELS.SENT },
  { value: 'RECEIVED', label: TRANSFER_STATUS_LABELS.RECEIVED },
  { value: 'CANCELLED', label: TRANSFER_STATUS_LABELS.CANCELLED },
];

/** ADR-0019 D-03 (design 4): transfers sent from a kitchen demand, or direct ones. */
type DemandFilter = 'all' | 'demand' | 'direct';

const DEMAND_OPTIONS: { value: DemandFilter; label: string }[] = [
  { value: 'all', label: 'Demand or direct' },
  { value: 'demand', label: 'From a demand' },
  { value: 'direct', label: 'Direct transfers' },
];

type DialogState =
  | { kind: 'send' }
  | { kind: 'detail'; summary: StockTransferSummary }
  | { kind: 'receive'; transfer: StockTransfer }
  | { kind: 'cancel'; transfer: StockTransfer };

const PAGE_TITLE = 'Stock Transfers';
const PAGE_DESCRIPTION = 'Store se department aur department se department maal. Bheja hua maal raste mein rehta hai jab tak lene wala receive na kare.';

/** Mahir 4.5 (design Main): the three views, and their word on the switch. */
const VIEWS: { value: TransferView; label: string }[] = [
  { value: 'transfer', label: 'Har transfer' },
  { value: 'item', label: 'Item ke hisab se' },
  { value: 'pair', label: 'Department ka khulasa' },
];

/** Design Main: Pending (demand lines not yet sent; only with requisition.view), Raste mein, Aaj mil gaye. */
function transferTiles(counts: StockTransferStatusCounts | null, pendingLines: number | null | undefined): SummaryTile[] {
  const tiles: SummaryTile[] = [];
  if (pendingLines !== undefined) {
    tiles.push({ id: 'pending', label: 'Pending', value: pendingLines === null ? '—' : plural(pendingLines, 'line', 'lines'), note: 'Department ne maanga, abhi nahi bheja' });
  }
  const count = (value: number | undefined) => (counts && value !== undefined ? plural(value, 'transfer', 'transfers') : '—');
  tiles.push(
    { id: 'transit', label: 'Raste mein', value: count(counts?.SENT), note: 'Bheja, abhi mila nahi', tone: 'info' },
    { id: 'received-today', label: 'Aaj mil gaye', value: count(counts?.received_today), note: 'Department ne receive kiya' },
  );
  return tiles;
}

/** Counts after a save moved one transfer from one status to another (null: a new one); a receive now is today's. */
function moveCount(counts: StockTransferStatusCounts | null, from: StockTransferStatus | null, to: StockTransferStatus) {
  if (!counts) return counts;
  const next = { ...counts, [to]: (counts[to] ?? 0) + 1 };
  if (from) next[from] = Math.max(0, (next[from] ?? 0) - 1);
  if (to === 'RECEIVED' && from !== 'RECEIVED' && counts.received_today !== undefined) next.received_today = counts.received_today + 1;
  return next;
}

/**
 * Stock Transfers screen (S-07, ADR-0011). ADR-0015: needs `transfer.view`;
 * Send / Receive / Cancel need `transfer.send` / `transfer.receive` /
 * `transfer.cancel`. "Available at source" hints use `stock.view` when present.
 */
export function StockTransfersPage() {
  const can = useCan();
  if (!can('transfer.view')) {
    return <NoAccessState title="You don't have access to Stock Transfers" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <StockTransfersContent
      canSend={can('transfer.send')}
      canReceive={can('transfer.receive')}
      canCancel={can('transfer.cancel')}
      canViewStock={can('stock.view')}
      canViewDemands={can('requisition.view')}
    />
  );
}

interface ContentProps {
  canSend: boolean;
  canReceive: boolean;
  canCancel: boolean;
  canViewStock: boolean;
  canViewDemands: boolean;
}

function StockTransfersContent({ canSend, canReceive, canCancel, canViewStock, canViewDemands }: ContentProps) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const settings = useTableSettings('stock-transfers', canReceive || canCancel ? TRANSFER_COLUMNS : TRANSFER_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useItemLookup();
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [counts, setCounts] = useState<StockTransferStatusCounts | null>(null);
  const [linked, setLinked] = useState<StockTransferSummary | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [demandFilter, setDemandFilter] = useState<DemandFilter>('all');
  const [view, setView] = useState<TransferView>('transfer');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  // Empty = every day on "Har transfer"; the two summary views start at today (contract 4.1b / 4.1c).
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [pendingLines, setPendingLines] = useState<number | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [reloadingDialog, setReloadingDialog] = useState(false);
  // Live data (design 7.2): the newest row applied per transfer, from any source.
  const [memo] = useState(() => new LiveRowMemo<StockTransferSummary>());

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  // `?open=<transfer id>` (P1 notifications, design 6.1): a notification link
  // shows that transfer's detail once the list has loaded; closing it (or
  // moving on to Receive / Cancel) drops the parameter.
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  const clearOpen = () => {
    if (openId) {
      setSearchParams(params => {
        params.delete('open');
        return params;
      }, { replace: true });
    }
  };

  // Locations (session master store, ADR-0021 D): full path labels, the Send
  // dialog and the "into a kitchen" check. Names on the rows come with the list.
  useEffect(() => {
    let ignore = false;
    listLocations()
      .then(list => {
        if (!ignore) setLocations(list);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);

  // Design Main "Pending" tile: how many demand lines wait to be sent (the same list as "Abhi bhejna hai").
  useEffect(() => {
    if (!canViewDemands) return undefined;
    let ignore = false;
    listPendingLines().then(
      rows => {
        if (!ignore) setPendingLines(rows.length);
      },
      () => undefined,
    );
    return () => {
      ignore = true;
    };
  }, [canViewDemands]);

  const appliedSearch = useDebouncedValue(search.trim(), TRANSFERS_SEARCH_DEBOUNCE_MS);
  const datesValid = !dateFrom || !dateTo || dateFrom <= dateTo;
  /** Does a row belong on screen with the filters and search shown (the list API's rules)? */
  const fits = (row: StockTransferSummary) =>
    (statusFilter === 'all' || statusFilter === row.status) &&
    (demandFilter === 'all' || (demandFilter === 'demand') === Boolean(row.requisition_number)) &&
    (!fromFilter || row.from_location_id === fromFilter) &&
    (!toFilter || row.to_location_id === toFilter) &&
    (!dateFrom || karachiDayKey(row.created_at) >= dateFrom) &&
    (!dateTo || karachiDayKey(row.created_at) <= dateTo) &&
    matchesSearch(appliedSearch, [row.transfer_number, row.requisition_number, row.from_location_name, row.to_location_name]);
  const listQuery: StockTransferListQuery = {
    ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
    ...(demandFilter !== 'all' ? { origin: demandFilter } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
    ...(fromFilter ? { from_location_id: fromFilter } : {}),
    ...(toFilter ? { to_location_id: toFilter } : {}),
    ...(dateFrom && datesValid ? { date_from: dateFrom } : {}),
    ...(dateTo && datesValid ? { date_to: dateTo } : {}),
  };
  const viewFilters: TransferViewFilters = {
    ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
    ...(fromFilter ? { from_location_id: fromFilter } : {}),
    ...(toFilter ? { to_location_id: toFilter } : {}),
    ...(dateFrom && datesValid ? { date_from: dateFrom } : {}),
    ...(dateTo && datesValid ? { date_to: dateTo } : {}),
    ...(view === 'item' && appliedSearch ? { search: appliedSearch } : {}),
  };

  function chooseView(next: TransferView) {
    // The summary views answer one range of days: an empty range starts at today (as the server's default).
    if (next !== 'transfer') {
      const today = karachiToday();
      if (!dateFrom) setDateFrom(today);
      if (!dateTo) setDateTo(today);
    }
    setView(next);
  }
  const list = usePagedList<StockTransferSummary>(
    JSON.stringify(listQuery),
    async cursor => {
      const page = await listTransferPage(
        cursor ? { ...listQuery, limit: TRANSFERS_PAGE_SIZE, cursor } : { ...listQuery, limit: TRANSFERS_PAGE_SIZE, summary: true },
      );
      if (page.counts) setCounts(page.counts);
      // An event applied while this page was loading is newer than the page's row (design 7.2).
      const rows = page.rows.flatMap(row => {
        const fresher = memo.fresher(row);
        return fresher === row || fits(fresher) ? [fresher] : [];
      });
      return { ...page, rows };
    },
    describeStockError,
  );
  const state = list.state;
  const reload = list.retry;
  const filtered = statusFilter !== 'all' || demandFilter !== 'all' || appliedSearch !== '' || fromFilter !== '' || toFilter !== '' || dateFrom !== '' || dateTo !== '';

  const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const label = (locationId: string, fallback: string) => {
    const location = locationById.get(locationId);
    return location ? locationPath(location, locationById) : fallback;
  };
  const transfers = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);
  const labelsOf = (transfer: StockTransfer | StockTransferSummary) => {
    const summary = transfers.find(entry => entry.id === transfer.id);
    return {
      fromLabel: label(transfer.from_location_id, transfer.from_location_name ?? summary?.from_location_name ?? ''),
      toLabel: label(transfer.to_location_id, transfer.to_location_name ?? summary?.to_location_name ?? ''),
    };
  };
  const rows = transfers;
  const rowsRef = useRef(transfers);
  const linkedRef = useRef(linked);
  const moreRef = useRef(false);
  useLayoutEffect(() => {
    rowsRef.current = transfers;
    linkedRef.current = linked;
    moreRef.current = state.status === 'live' && state.nextCursor !== null;
  });

  // `?open=<id>` for a transfer not on the first page: read it on its own.
  useEffect(() => {
    if (!openId || state.status !== 'live' || transfers.some(transfer => transfer.id === openId)) return;
    if (linked?.id === openId) return;
    let ignore = false;
    getTransfer(openId)
      .then(transfer => {
        if (!ignore) setLinked(transferSummaryOf(transfer, { fromLabel: '', toLabel: '' }));
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [openId, state.status, transfers, linked]);

  /**
   * E (ADR-0021 D-01.1) and live data (design 7.3): a save's answer, a refetch
   * or another person's change (event) updates its own row and the tile counts
   * — the list is not read again. A row that is not newer than the one shown
   * is dropped; a new one is put at its place only when it matches the filters
   * and sorts inside the loaded rows; one that no longer matches leaves.
   */
  function applyRow(row: StockTransferSummary) {
    const shown = rowsRef.current.find(entry => entry.id === row.id) ?? (linkedRef.current?.id === row.id ? linkedRef.current : undefined);
    const accepted = memo.accept(row, shown);
    if (!accepted) return;
    // Transfers are created SENT and only leave SENT: an unseen, already updated one was in transit.
    const before = accepted.before ? accepted.before.status : row.created_at === row.updated_at ? null : 'SENT';
    list.patch(current => applyLiveRow(current, row, { fits, complete: !moreRef.current }));
    setLinked(current => (current?.id === row.id ? row : current));
    if (before !== row.status) setCounts(current => moveCount(current, before, row.status));
  }

  function applySaved(transfer: StockTransfer) {
    applyRow(transferSummaryOf(transfer, labelsOf(transfer)));
  }

  useLiveRows('TRANSFER', {
    onData: event => applyRow(event.fields as unknown as StockTransferSummary),
    // Changes may have been missed: reload the visible page (one request, from the start).
    onReset: reload,
  });

  /** Reads one transfer again and applies it (a 409, or a live change under an open dialog). */
  async function refreshOne(id: string): Promise<StockTransfer | null> {
    try {
      const transfer = await getTransfer(id);
      applySaved(transfer);
      return transfer;
    } catch {
      return null;
    }
  }

  /** "Reload" on an open Receive / Cancel dialog: a final transfer closes it, one still in transit is shown afresh. */
  async function reloadDialog(kind: 'receive' | 'cancel', id: string) {
    setReloadingDialog(true);
    const transfer = await refreshOne(id);
    setReloadingDialog(false);
    if (!transfer) return;
    if (transfer.status !== 'SENT') {
      setDialog(null);
      setActionError(`${transfer.transfer_number} is already ${TRANSFER_STATUS_LABELS[transfer.status].toLowerCase()} — its row has been updated.`);
    } else {
      setDialog({ kind, transfer });
    }
  }

  /** Receive / Cancel from a list row: the dialog needs the lines, so the transfer is read first. */
  async function openAction(summary: StockTransferSummary, kind: 'receive' | 'cancel') {
    setActionError(undefined);
    setBusyId(summary.id);
    try {
      const transfer = await getTransfer(summary.id);
      const intoKitchen = isIntoKitchen(transfer.from_location_id, transfer.to_location_id, locationById);
      // Names come on the lines; items are read only for the kitchen-approval flag (or an older server).
      items.ensure(intoKitchen ? transfer.lines.map(line => line.item_id) : unlabelledIds(transfer.lines));
      if (transfer.status !== 'SENT') {
        setActionError(
          `${transfer.transfer_number} is already ${TRANSFER_STATUS_LABELS[transfer.status].toLowerCase()} — its row has been updated.`,
        );
        applySaved(transfer);
        return;
      }
      setDialog({ kind, transfer });
    } catch (error) {
      setActionError(`Couldn't open ${summary.transfer_number}: ${describeStockError(error)}`);
    } finally {
      setBusyId(undefined);
    }
  }

  function handleSent({ transfer, fromLabel, toLabel }: TransferSent) {
    setDialog(null);
    applySaved(transfer);
    toast.success({
      title: `${transfer.transfer_number} sent`,
      detail: `${fromLabel} → ${toLabel} · ${plural(transfer.lines.length, 'line', 'lines')} · in transit until received`,
    });
  }

  function handleReceived(transfer: StockTransfer) {
    setDialog(null);
    applySaved(transfer);
    const short = transfer.lines.filter(line => line.variance_quantity !== null && !isZeroQuantity(line.variance_quantity)).length;
    const extra = transfer.lines.filter(line => line.excess_quantity != null && !isZeroQuantity(line.excess_quantity)).length;
    const notes = [
      ...(short > 0 ? [`${plural(short, 'line', 'lines')} short`] : []),
      ...(extra > 0 ? [`${plural(extra, 'line', 'lines')} extra`] : []),
    ];
    toast.success({
      title: `${transfer.transfer_number} received`,
      detail: `${labelsOf(transfer).toLabel} · ${plural(transfer.lines.length, 'line', 'lines')} · ${
        notes.length > 0 ? notes.join(' · ') : 'full quantity'
      }`,
    });
  }

  function handleCancelled(transfer: StockTransfer) {
    setDialog(null);
    applySaved(transfer);
    toast.success({
      title: `${transfer.transfer_number} cancelled`,
      detail: `Stock returned to ${labelsOf(transfer).fromLabel}`,
    });
  }

  const openSend = () => {
    setActionError(undefined);
    setDialog({ kind: 'send' });
  };
  const isEmpty = state.status === 'live' && !filtered && transfers.length === 0;
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const openFromLink =
    !dialog && openId ? (transfers.find(transfer => transfer.id === openId) ?? (linked?.id === openId ? linked : undefined)) : undefined;
  // The detail follows its row (patched by events), so it refetches when the row becomes newer.
  const detailShown =
    dialog?.kind === 'detail' ? (memo.latest(dialog.summary.id, transfers.find(entry => entry.id === dialog.summary.id)) ?? dialog.summary) : openFromLink;
  const actionTransfer = dialog?.kind === 'receive' || dialog?.kind === 'cancel' ? dialog.transfer : null;
  const changedElsewhere =
    actionTransfer !== null && isNewer(memo.latest(actionTransfer.id)?.live_version, actionTransfer.live_version ?? null);
  const changedNotice =
    changedElsewhere && actionTransfer && (dialog?.kind === 'receive' || dialog?.kind === 'cancel') ? (
      <ChangedElsewhereBar reloading={reloadingDialog} onReload={() => void reloadDialog(dialog.kind as 'receive' | 'cancel', actionTransfer.id)} />
    ) : undefined;

  const resultCount =
    state.status === 'live' ? `${rows.length}${more ? '+' : ''} ${rows.length === 1 && !more ? 'transfer' : 'transfers'}` : null;

  const searchField = (
    <SearchField
      ref={searchRef}
      label="Search transfers"
      placeholder={isWide ? 'Search transfer no., demand or location' : 'Search transfers'}
      value={search}
      onChange={event => setSearch(event.target.value)}
      onClear={() => setSearch('')}
      {...(isWide ? { shortcutHint: '/' } : {})}
      className={isWide ? 'w-[280px] [&_input]:h-9' : 'min-w-0 flex-1'}
    />
  );
  const demandSelect = !isEmpty ? (
    <ToolbarSelect label="Demand" value={demandFilter} options={DEMAND_OPTIONS} onChange={setDemandFilter} className="w-[170px]" />
  ) : null;

  const toolbar = isWide ? (
    <DataTableToolbar
      start={
        <>
          {searchField}
          {demandSelect}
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
        {demandSelect}
        {resultCount ? (
          <span className="ml-auto">
            <ResultCount>{resultCount}</ResultCount>
          </span>
        ) : null}
      </div>
    </div>
  );

  const rowActions = {
    canReceive,
    canCancel,
    busyId,
    onView: (summary: StockTransferSummary) => {
      setActionError(undefined);
      setDialog({ kind: 'detail', summary });
    },
    onReceive: (summary: StockTransferSummary) => void openAction(summary, 'receive'),
    onCancel: (summary: StockTransferSummary) => void openAction(summary, 'cancel'),
  };

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading transfers…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load stock transfers" message={state.message} onRetry={reload} />;
  else if (isEmpty) {
    body = (
      <EmptyState
        icon={<ArrowLeftRightIcon />}
        title="No transfers yet"
        message="Send stock from one location to another, for example from the Main Store to a kitchen. The receiving side confirms what arrived."
        action={canSend ? <Button onClick={openSend}>Naya transfer</Button> : undefined}
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No transfers match your search or filter.</p>;
  } else {
    body = isWide ? (
      <TransfersTable settings={settings} rows={rows} label={label} {...rowActions} />
    ) : (
      <TransferCards rows={rows} label={label} {...rowActions} />
    );
  }

  const errorBanner = actionError ? (
    <p
      role="alert"
      className={`rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm text-danger-700 ${isWide ? 'mx-4 mb-3' : ''}`}
    >
      {actionError}
    </p>
  ) : null;

  const locationOptions = [
    { value: '', label: 'Sab' },
    ...[...locations].sort((a, b) => label(a.id, a.name).localeCompare(label(b.id, b.name))).map(location => ({ value: location.id, label: label(location.id, location.name) })),
  ];
  const dateField =
    'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
  const fieldLabel = 'flex flex-col gap-1 text-[12.5px] font-bold text-ink-secondary';
  const filterBar = (
    <form aria-label="Filter" className="flex flex-wrap items-end gap-3" onSubmit={event => event.preventDefault()}>
      <label className={fieldLabel}>
        Halat
        <ToolbarSelect label="Halat" value={statusFilter} options={STATUS_OPTIONS} onChange={setStatusFilter} className="w-[150px]" />
      </label>
      <label className={fieldLabel}>
        Kahan se
        <ToolbarSelect label="Kahan se" value={fromFilter} options={locationOptions} onChange={setFromFilter} className="w-[190px]" />
      </label>
      <label className={fieldLabel}>
        Kahan
        <ToolbarSelect label="Kahan" value={toFilter} options={locationOptions} onChange={setToFilter} className="w-[190px]" />
      </label>
      <label className={fieldLabel}>
        Kab se
        <input type="date" aria-label="Kab se" value={dateFrom} max={karachiToday()} onChange={event => setDateFrom(event.target.value)} className={dateField} />
      </label>
      <label className={fieldLabel}>
        Kab tak
        <input type="date" aria-label="Kab tak" value={dateTo} max={karachiToday()} onChange={event => setDateTo(event.target.value)} className={dateField} />
      </label>
      {view === 'item' ? (
        <SearchField
          label="Item"
          placeholder="Item ka naam ya code"
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          className="w-[220px] [&_input]:h-9"
        />
      ) : null}
      {!datesValid ? (
        <p role="alert" className="basis-full text-[13px] font-medium text-danger-700">
          Pehla din aakhri din ke baad nahi ho sakta.
        </p>
      ) : null}
    </form>
  );
  const viewSwitch = (
    <div role="group" aria-label="Dikhayein" className="flex w-fit flex-wrap gap-1 rounded-control border border-line bg-canvas p-1">
      {VIEWS.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={view === option.value}
          onClick={() => chooseView(option.value)}
          className={`rounded-control px-3.5 py-1.5 text-[13.5px] font-bold ${view === option.value ? 'bg-primary-50 text-info-700' : 'text-ink-secondary hover:text-ink'}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          state.status === 'live' ? (
            <div className="flex flex-wrap items-center gap-2">
              <ReportActions
                disabled={!datesValid}
                download={() => downloadTransfersCsv(view, view === 'transfer' ? listQuery : viewFilters)}
              />
              {canSend ? (
                <Button onClick={openSend} className="font-semibold">
                  Naya transfer
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      {state.status === 'live' ? (
        <SummaryTiles tiles={transferTiles(counts, canViewDemands ? pendingLines : undefined)} ariaLabel="Transfers summary" columns={3} />
      ) : null}

      {viewSwitch}
      {filterBar}

      {view === 'item' ? (
        datesValid ? <TransfersByItem filters={viewFilters} /> : null
      ) : view === 'pair' ? (
        datesValid ? <TransfersByPair filters={viewFilters} /> : null
      ) : isWide ? (
        <section aria-label="Stock transfers" className="rounded-card border border-line bg-canvas shadow-card">
          {toolbar}
          {errorBanner}
          {body}
          {more && rows.length > 0 ? <LoadMore noun="transfers" state={more} onLoadMore={list.loadMore} /> : null}
        </section>
      ) : (
        <section aria-label="Stock transfers" className="flex flex-col gap-3">
          {toolbar}
          {errorBanner}
          {state.status === 'error' || isEmpty ? <div className="rounded-card border border-line bg-canvas">{body}</div> : body}
          {more && rows.length > 0 ? <LoadMore noun="transfers" state={more} onLoadMore={list.loadMore} /> : null}
        </section>
      )}

      {dialog?.kind === 'send' ? (
        <SendTransferDialog locations={locations} canViewStock={canViewStock} onSent={handleSent} onClose={() => setDialog(null)} />
      ) : null}
      {detailShown ? (
        <TransferDetailDialog
          summary={detailShown}
          {...labelsOf(detailShown)}
          items={items}
          canReceive={canReceive}
          canCancel={canCancel}
          onReceive={transfer => { clearOpen(); setDialog({ kind: 'receive', transfer }); }}
          onCancel={transfer => { clearOpen(); setDialog({ kind: 'cancel', transfer }); }}
          onClose={() => { clearOpen(); setDialog(null); }}
        />
      ) : null}
      {dialog?.kind === 'receive' ? (
        <ReceiveTransferDialog
          transfer={dialog.transfer}
          {...labelsOf(dialog.transfer)}
          items={items}
          intoKitchen={isIntoKitchen(dialog.transfer.from_location_id, dialog.transfer.to_location_id, locationById)}
          onReceived={handleReceived}
          onStale={() => void refreshOne(dialog.transfer.id)}
          notice={changedNotice}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'cancel' ? (
        <CancelTransferDialog
          transfer={dialog.transfer}
          {...labelsOf(dialog.transfer)}
          onCancelled={handleCancelled}
          onStale={() => void refreshOne(dialog.transfer.id)}
          notice={changedNotice}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
