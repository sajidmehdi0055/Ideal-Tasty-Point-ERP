import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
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
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { useItemLookup } from '../item-lookup';
import { locationPath } from '../locations-tree';
import { isZeroQuantity } from '../quantity';
import type { StockLocation } from '../types';
import { getTransfer, listTransfers } from './api';
import { isIntoKitchen } from '../demands/helpers';
import { CancelTransferDialog } from './CancelTransferDialog';
import { ReceiveTransferDialog } from './ReceiveTransferDialog';
import { SendTransferDialog, type TransferSent } from './SendTransferDialog';
import { TransferDetailDialog } from './TransferDetailDialog';
import { TRANSFER_COLUMNS, TRANSFER_COLUMNS_READ_ONLY, TransferCards, TransfersTable } from './TransfersList';
import { TRANSFER_STATUS_LABELS, type StockTransfer, type StockTransferStatus, type StockTransferSummary } from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; transfers: StockTransferSummary[]; locations: StockLocation[] };

type StatusFilter = StockTransferStatus | 'all';

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All statuses' },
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

const PAGE_TITLE = 'Stock transfers';
const PAGE_DESCRIPTION =
  'Stock moved between stores, kitchens and freezers. Sent stock is in transit until the receiving side confirms what arrived.';

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function transferTiles(transfers: StockTransferSummary[]): SummaryTile[] {
  const count = (status: StockTransferStatus) => transfers.filter(transfer => transfer.status === status).length;
  return [
    { id: 'transit', label: 'In transit', value: count('SENT'), note: 'sent, waiting to be received', tone: 'info' },
    { id: 'received', label: 'Received', value: count('RECEIVED'), note: 'final' },
    { id: 'cancelled', label: 'Cancelled', value: count('CANCELLED'), note: 'stock went back to the source', tone: 'neutral' },
    { id: 'total', label: 'Transfers', value: transfers.length, note: 'all statuses' },
  ];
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
    />
  );
}

interface ContentProps {
  canSend: boolean;
  canReceive: boolean;
  canCancel: boolean;
  canViewStock: boolean;
}

function StockTransfersContent({ canSend, canReceive, canCancel, canViewStock }: ContentProps) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const settings = useTableSettings('stock-transfers', canReceive || canCancel ? TRANSFER_COLUMNS : TRANSFER_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useItemLookup();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [demandFilter, setDemandFilter] = useState<DemandFilter>('all');
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [actionError, setActionError] = useState<string>();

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

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const [transfers, locations] = await Promise.all([listTransfers(), listLocations()]);
        if (!ignore) setState({ status: 'live', transfers, locations });
      } catch (error) {
        if (!ignore) setState({ status: 'error', message: describeStockError(error) });
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  const locations = useMemo(() => (state.status === 'live' ? state.locations : []), [state]);
  const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const label = (locationId: string, fallback: string) => {
    const location = locationById.get(locationId);
    return location ? locationPath(location, locationById) : fallback;
  };
  const labelsOf = (transfer: StockTransfer | StockTransferSummary) => {
    const summary = state.status === 'live' ? state.transfers.find(entry => entry.id === transfer.id) : undefined;
    return {
      fromLabel: label(transfer.from_location_id, summary?.from_location_name ?? ''),
      toLabel: label(transfer.to_location_id, summary?.to_location_name ?? ''),
    };
  };

  const transfers = useMemo(() => (state.status === 'live' ? state.transfers : []), [state]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return transfers.filter(transfer => {
      if (statusFilter !== 'all' && transfer.status !== statusFilter) return false;
      if (demandFilter === 'demand' && !transfer.requisition_number) return false;
      if (demandFilter === 'direct' && transfer.requisition_number) return false;
      if (!query) return true;
      return [transfer.transfer_number, transfer.from_location_name, transfer.to_location_name, transfer.requisition_number ?? ''].some(text =>
        text.toLowerCase().includes(query),
      );
    });
  }, [transfers, search, statusFilter, demandFilter]);

  /** Receive / Cancel from a list row: the dialog needs the lines, so the transfer is read first. */
  async function openAction(summary: StockTransferSummary, kind: 'receive' | 'cancel') {
    setActionError(undefined);
    setBusyId(summary.id);
    try {
      const transfer = await getTransfer(summary.id);
      items.ensure(transfer.lines.map(line => line.item_id));
      if (transfer.status !== 'SENT') {
        setActionError(
          `${transfer.transfer_number} is already ${TRANSFER_STATUS_LABELS[transfer.status].toLowerCase()} — the list has been refreshed.`,
        );
        reload();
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
    reload();
    toast.success({
      title: `${transfer.transfer_number} sent`,
      detail: `${fromLabel} → ${toLabel} · ${plural(transfer.lines.length, 'line', 'lines')} · in transit until received`,
    });
  }

  function handleReceived(transfer: StockTransfer) {
    setDialog(null);
    reload();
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
    reload();
    toast.success({
      title: `${transfer.transfer_number} cancelled`,
      detail: `Stock returned to ${labelsOf(transfer).fromLabel}`,
    });
  }

  const openSend = () => {
    setActionError(undefined);
    setDialog({ kind: 'send' });
  };
  const isEmpty = state.status === 'live' && transfers.length === 0;
  const openFromLink = !dialog && openId ? transfers.find(transfer => transfer.id === openId) : undefined;
  const detailShown = dialog?.kind === 'detail' ? dialog.summary : openFromLink;

  const resultCount =
    state.status === 'live'
      ? rows.length === transfers.length
        ? plural(transfers.length, 'transfer', 'transfers')
        : `${rows.length} of ${plural(transfers.length, 'transfer', 'transfers')}`
      : null;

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
  const statusSelect = !isEmpty ? (
    <ToolbarSelect label="Status" value={statusFilter} options={STATUS_OPTIONS} onChange={setStatusFilter} className="w-[160px]" />
  ) : null;
  const demandSelect = !isEmpty ? (
    <ToolbarSelect label="Demand" value={demandFilter} options={DEMAND_OPTIONS} onChange={setDemandFilter} className="w-[170px]" />
  ) : null;

  const toolbar = isWide ? (
    <DataTableToolbar
      start={
        <>
          {searchField}
          {statusSelect}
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
        {statusSelect}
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
        action={canSend ? <Button onClick={openSend}>Send transfer</Button> : undefined}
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

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          canSend && state.status === 'live' ? (
            <Button onClick={openSend} className="font-semibold">
              Send transfer
            </Button>
          ) : undefined
        }
      />

      {state.status === 'live' ? <SummaryTiles tiles={transferTiles(transfers)} ariaLabel="Transfers summary" /> : null}

      {isWide ? (
        <section aria-label="Stock transfers" className="rounded-card border border-line bg-canvas shadow-card">
          {toolbar}
          {errorBanner}
          {body}
        </section>
      ) : (
        <section aria-label="Stock transfers" className="flex flex-col gap-3">
          {toolbar}
          {errorBanner}
          {state.status === 'error' || isEmpty ? <div className="rounded-card border border-line bg-canvas">{body}</div> : body}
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
          onStale={reload}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'cancel' ? (
        <CancelTransferDialog
          transfer={dialog.transfer}
          {...labelsOf(dialog.transfer)}
          onCancelled={handleCancelled}
          onStale={reload}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
