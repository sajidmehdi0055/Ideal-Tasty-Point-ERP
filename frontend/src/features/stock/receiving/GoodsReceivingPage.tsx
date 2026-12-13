import { useEffect, useMemo, useRef, useState } from 'react';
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
import { PackageCheckIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { upsertRow, useDebouncedValue, usePagedList } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { useItemLookup } from '../item-lookup';
import { locationPath } from '../locations-tree';
import type { StockLocation } from '../types';
import { listReceiptPage } from './api';
import { formatPlainDate, todayKarachi } from './helpers';
import { usePackLookup } from './pack-lookup';
import { ReceiptDetailDialog } from './ReceiptDetailDialog';
import { RECEIPT_COLUMNS, ReceiptCards, ReceiptsTable } from './ReceiptsList';
import { ReceiveGoodsDialog, type ReceiptSaved } from './ReceiveGoodsDialog';
import type { GoodsReceipt, GoodsReceiptCounts, GoodsReceiptListQuery, GoodsReceiptSummary } from './types';

/** ADR-0021 (batch 2): one server page at a time; the type filter and the search run on the server. */
export const RECEIPTS_PAGE_SIZE = 50;
export const RECEIPTS_SEARCH_DEBOUNCE_MS = 250;

type SourceFilter = 'all' | 'po' | 'direct';

const SOURCE_OPTIONS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All receipts' },
  { value: 'po', label: 'Against a purchase order' },
  { value: 'direct', label: 'Direct receipts' },
];

const PAGE_TITLE = 'Goods receiving';
const PAGE_DESCRIPTION =
  'Every supplier delivery received into a store, kitchen or freezer — direct or against a purchase order. Receipts are final; corrections are stock adjustments.';

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Tiles from `X-Receipt-Summary` (the whole branch, whatever the filters); "—" until it arrives. */
function receiptTiles(counts: GoodsReceiptCounts | null): SummaryTile[] {
  if (!counts) {
    return [
      { id: 'receipts', label: 'Receipts', value: '—', note: 'dated this month' },
      { id: 'po', label: 'Against a purchase order', value: '—', note: 'direct receipts' },
      { id: 'suppliers', label: 'Suppliers', value: '—', note: 'delivered in these receipts', tone: 'neutral' },
      { id: 'latest', label: 'Latest receipt', value: '—', note: 'none yet', tone: 'info' },
    ];
  }
  return [
    { id: 'receipts', label: 'Receipts', value: counts.total, note: `${counts.this_month} dated this month` },
    {
      id: 'po',
      label: 'Against a purchase order',
      value: counts.against_po,
      note: `${plural(counts.total - counts.against_po, 'direct receipt', 'direct receipts')}`,
    },
    { id: 'suppliers', label: 'Suppliers', value: counts.suppliers, note: 'delivered in these receipts', tone: 'neutral' },
    {
      id: 'latest',
      label: 'Latest receipt',
      value: counts.latest ? formatPlainDate(counts.latest.receipt_date) : '—',
      note: counts.latest ? counts.latest.supplier_name : 'none yet',
      tone: 'info',
    },
  ];
}

/** Counts after a receipt was saved on this screen (no second read of the tiles). */
function countSaved(counts: GoodsReceiptCounts | null, receipt: GoodsReceipt, supplierName: string, today: string, newSupplier: boolean) {
  if (!counts) return counts;
  const newer = !counts.latest || receipt.receipt_date >= counts.latest.receipt_date;
  return {
    total: counts.total + 1,
    this_month: counts.this_month + (receipt.receipt_date.slice(0, 7) === today.slice(0, 7) ? 1 : 0),
    against_po: counts.against_po + (receipt.purchase_order_id ? 1 : 0),
    suppliers: counts.suppliers + (newSupplier ? 1 : 0),
    latest: newer ? { receipt_date: receipt.receipt_date, supplier_name: supplierName } : counts.latest,
  };
}

/**
 * Goods Receiving screen (S-05 / S-06, ADR-0009 and ADR-0010). ADR-0015: needs
 * `receipt.view`; "Receive goods" needs `receipt.create`; receiving against a
 * purchase order lists orders with `po.view`. `/receiving?po=<id>` opens the
 * form on that order (linked from the Purchase Order screen).
 */
export function GoodsReceivingPage() {
  const can = useCan();
  if (!can('receipt.view')) {
    return <NoAccessState title="You don't have access to Goods Receiving" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return (
    <GoodsReceivingContent
      canCreate={can('receipt.create')}
      canViewPurchaseOrders={can('po.view')}
      canViewPacks={can('pack_variant.view')}
    />
  );
}

interface ContentProps {
  canCreate: boolean;
  canViewPurchaseOrders: boolean;
  canViewPacks: boolean;
}

type DialogState = { kind: 'receive'; poId?: string | undefined } | { kind: 'detail'; receipt: GoodsReceiptSummary };

function GoodsReceivingContent({ canCreate, canViewPurchaseOrders, canViewPacks }: ContentProps) {
  const isWide = useMediaQuery('(min-width: 768px)');
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const settings = useTableSettings('goods-receipts', RECEIPT_COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useItemLookup();
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [counts, setCounts] = useState<GoodsReceiptCounts | null>(null);
  // Pack variants, brands and units are read when the receive form first opens (not for the list).
  const [packsWanted, setPacksWanted] = useState(false);
  const packs = usePackLookup(canViewPacks && packsWanted);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<SourceFilter>('all');
  const [today] = useState(() => todayKarachi());
  // PUR-1 (pur-1-contract 11, 13.7): `?purchase_order_id=` (the "Purchase to receive" notification link) works like `?po=`.
  const poParamName = searchParams.get('po') !== null ? 'po' : searchParams.get('purchase_order_id') !== null ? 'purchase_order_id' : null;
  const poParam = poParamName ? searchParams.get(poParamName) : null;
  // `/receiving?po=<id>` opens the form on that order; the dialog state is derived from the URL so a link always works.
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const activeDialog: DialogState | null = poParam && canCreate ? { kind: 'receive', poId: poParam } : dialog;
  if (activeDialog?.kind === 'receive' && !packsWanted) setPacksWanted(true);

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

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

  const appliedSearch = useDebouncedValue(search.trim(), RECEIPTS_SEARCH_DEBOUNCE_MS);
  const listQuery: GoodsReceiptListQuery = {
    ...(source !== 'all' ? { origin: source } : {}),
    ...(appliedSearch ? { search: appliedSearch } : {}),
  };
  const list = usePagedList<GoodsReceiptSummary>(
    JSON.stringify(listQuery),
    async cursor => {
      const page = await listReceiptPage(
        cursor ? { ...listQuery, limit: RECEIPTS_PAGE_SIZE, cursor } : { ...listQuery, limit: RECEIPTS_PAGE_SIZE, summary: true },
      );
      if (page.counts) setCounts(page.counts);
      return page;
    },
    describeStockError,
  );
  const state = list.state;
  const reload = list.retry;
  const filtered = source !== 'all' || appliedSearch !== '';

  const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const locationLabel = (receipt: GoodsReceiptSummary) => {
    const location = locationById.get(receipt.location_id);
    return location ? locationPath(location, locationById) : receipt.location_name;
  };

  const receipts = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);
  const rows = receipts;

  function closeDialog() {
    setDialog(null);
    if (poParam !== null) {
      const next = new URLSearchParams(searchParams);
      next.delete('po');
      next.delete('purchase_order_id');
      setSearchParams(next, { replace: true });
    }
  }

  function handleSaved({ receipt, supplierName, locationLabel: where, poNumber }: ReceiptSaved) {
    closeDialog();
    // E (ADR-0021 D-01.1): the saved receipt becomes the first row and the tiles count it; nothing is read again.
    const row: GoodsReceiptSummary = {
      id: receipt.id,
      supplier_id: receipt.supplier_id,
      supplier_name: receipt.supplier_name ?? supplierName,
      location_id: receipt.location_id,
      location_name: receipt.location_name ?? where,
      receipt_date: receipt.receipt_date,
      supplier_bill_no: receipt.supplier_bill_no,
      purchase_order_id: receipt.purchase_order_id,
      po_number: receipt.po_number ?? poNumber,
      line_count: receipt.lines.length,
      created_at: receipt.created_at,
    };
    const fits = !appliedSearch && (source === 'all' || (source === 'po') === (receipt.purchase_order_id !== null));
    const newSupplier = !receipts.some(entry => entry.supplier_id === receipt.supplier_id);
    if (fits) list.patch(current => upsertRow(current, row));
    // A new supplier is counted only when no shown receipt has it; with more pages the server's count is kept.
    setCounts(current => countSaved(current, receipt, row.supplier_name, today, newSupplier && !(state.status === 'live' && state.nextCursor)));
    toast.success({
      title: 'Goods received',
      detail: `${supplierName} · ${plural(receipt.lines.length, 'line', 'lines')} · ${where}${poNumber ? ` · ${poNumber}` : ''}`,
    });
  }

  const openReceive = () => setDialog({ kind: 'receive' });
  const isEmpty = state.status === 'live' && !filtered && receipts.length === 0;
  const more = state.status === 'live' && state.nextCursor ? state.more : null;

  const resultCount =
    state.status === 'live' ? `${rows.length}${more ? '+' : ''} ${rows.length === 1 && !more ? 'receipt' : 'receipts'}` : null;

  const searchField = (
    <SearchField
      ref={searchRef}
      label="Search receipts"
      placeholder={isWide ? 'Search supplier, bill no. or order' : 'Search receipts'}
      value={search}
      onChange={event => setSearch(event.target.value)}
      onClear={() => setSearch('')}
      {...(isWide ? { shortcutHint: '/' } : {})}
      className={isWide ? 'w-[300px] [&_input]:h-9' : 'min-w-0 flex-1'}
    />
  );
  const sourceFilter = !isEmpty ? (
    <ToolbarSelect label="Receipt type" value={source} options={SOURCE_OPTIONS} onChange={setSource} className="w-[200px]" />
  ) : null;

  const toolbar = isWide ? (
    <DataTableToolbar
      start={
        <>
          {searchField}
          {sourceFilter}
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
        {sourceFilter}
        {resultCount ? (
          <span className="ml-auto">
            <ResultCount>{resultCount}</ResultCount>
          </span>
        ) : null}
      </div>
    </div>
  );

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading receipts…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load goods receipts" message={state.message} onRetry={reload} />;
  else if (isEmpty) {
    body = (
      <EmptyState
        icon={<PackageCheckIcon />}
        title="No goods received yet"
        message="Record each supplier delivery here. It adds the stock to the receiving location and keeps the purchase rate."
        action={canCreate ? <Button onClick={openReceive}>Receive goods</Button> : undefined}
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No receipts match your search or filter.</p>;
  } else {
    const listProps = { rows, locationLabel, onView: (receipt: GoodsReceiptSummary) => setDialog({ kind: 'detail', receipt }) };
    body = isWide ? <ReceiptsTable settings={settings} {...listProps} /> : <ReceiptCards {...listProps} />;
  }

  const noCreateNote =
    poParam && !canCreate ? (
      <p role="alert" className="rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-sm text-warning-700">
        {NO_PERMISSION_MESSAGE} (Receiving goods needs the “Receive goods” permission.)
      </p>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          canCreate && state.status === 'live' ? (
            <Button onClick={openReceive} className="font-semibold">
              Receive goods
            </Button>
          ) : undefined
        }
      />
      {noCreateNote}

      {state.status === 'live' ? <SummaryTiles tiles={receiptTiles(counts)} ariaLabel="Receiving summary" /> : null}

      {isWide ? (
        <section aria-label="Goods receipts" className="rounded-card border border-line bg-canvas shadow-card">
          {toolbar}
          {body}
          {more && rows.length > 0 ? <LoadMore noun="receipts" state={more} onLoadMore={list.loadMore} /> : null}
        </section>
      ) : (
        <section aria-label="Goods receipts" className="flex flex-col gap-3">
          {toolbar}
          {state.status === 'error' || isEmpty ? <div className="rounded-card border border-line bg-canvas">{body}</div> : body}
          {more && rows.length > 0 ? <LoadMore noun="receipts" state={more} onLoadMore={list.loadMore} /> : null}
        </section>
      )}

      {activeDialog?.kind === 'receive' && state.status === 'live' ? (
        <ReceiveGoodsDialog
          key={activeDialog.poId ?? 'direct'}
          locations={locations}
          packs={packs}
          items={items}
          canViewPurchaseOrders={canViewPurchaseOrders}
          initialPoId={activeDialog.poId}
          showPurchaserEntries={canCreate}
          onSaved={handleSaved}
          onClose={closeDialog}
        />
      ) : null}
      {activeDialog?.kind === 'detail' ? (
        <ReceiptDetailDialog
          summary={activeDialog.receipt}
          locationLabel={locationLabel(activeDialog.receipt)}
          items={items}
          packs={packs}
          onUnlabelled={() => setPacksWanted(true)}
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}
