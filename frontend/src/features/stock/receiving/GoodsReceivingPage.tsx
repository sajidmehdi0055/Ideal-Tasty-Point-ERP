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
import { PackageCheckIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useMediaQuery } from '../../../lib/use-media-query';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { useItemLookup } from '../item-lookup';
import { locationPath } from '../locations-tree';
import type { StockLocation } from '../types';
import { listReceipts } from './api';
import { formatPlainDate, todayKarachi } from './helpers';
import { usePackLookup } from './pack-lookup';
import { ReceiptDetailDialog } from './ReceiptDetailDialog';
import { RECEIPT_COLUMNS, ReceiptCards, ReceiptsTable } from './ReceiptsList';
import { ReceiveGoodsDialog, type ReceiptSaved } from './ReceiveGoodsDialog';
import type { GoodsReceiptSummary } from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; receipts: GoodsReceiptSummary[]; locations: StockLocation[] };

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

/** Tiles from the loaded receipt list only (no other numbers exist for receipts). */
function receiptTiles(receipts: GoodsReceiptSummary[], today: string): SummaryTile[] {
  const month = today.slice(0, 7);
  const thisMonth = receipts.filter(receipt => receipt.receipt_date.startsWith(month)).length;
  const againstPo = receipts.filter(receipt => receipt.purchase_order_id !== null).length;
  const suppliers = new Set(receipts.map(receipt => receipt.supplier_id)).size;
  const latest = receipts.reduce<GoodsReceiptSummary | null>(
    (best, receipt) =>
      !best ||
      receipt.receipt_date > best.receipt_date ||
      (receipt.receipt_date === best.receipt_date && receipt.created_at > best.created_at)
        ? receipt
        : best,
    null,
  );
  return [
    { id: 'receipts', label: 'Receipts', value: receipts.length, note: `${thisMonth} dated this month` },
    {
      id: 'po',
      label: 'Against a purchase order',
      value: againstPo,
      note: `${plural(receipts.length - againstPo, 'direct receipt', 'direct receipts')}`,
    },
    { id: 'suppliers', label: 'Suppliers', value: suppliers, note: 'delivered in these receipts', tone: 'neutral' },
    {
      id: 'latest',
      label: 'Latest receipt',
      value: latest ? formatPlainDate(latest.receipt_date) : '—',
      note: latest ? latest.supplier_name : 'none yet',
      tone: 'info',
    },
  ];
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
  const packs = usePackLookup(canViewPacks);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<SourceFilter>('all');
  const [today] = useState(() => todayKarachi());
  const poParam = searchParams.get('po');
  // `/receiving?po=<id>` opens the form on that order; the dialog state is derived from the URL so a link always works.
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const activeDialog: DialogState | null = poParam && canCreate ? { kind: 'receive', poId: poParam } : dialog;

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setState(current => (current.status === 'live' ? current : { status: 'loading' }));
      try {
        const [receipts, locations] = await Promise.all([listReceipts(), listLocations()]);
        if (!ignore) setState({ status: 'live', receipts, locations });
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
  const locationLabel = (receipt: GoodsReceiptSummary) => {
    const location = locationById.get(receipt.location_id);
    return location ? locationPath(location, locationById) : receipt.location_name;
  };

  const receipts = useMemo(() => (state.status === 'live' ? state.receipts : []), [state]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return receipts.filter(receipt => {
      if (source === 'po' && receipt.purchase_order_id === null) return false;
      if (source === 'direct' && receipt.purchase_order_id !== null) return false;
      if (!query) return true;
      return [receipt.supplier_name, receipt.location_name, receipt.supplier_bill_no ?? '', receipt.po_number ?? '']
        .some(text => text.toLowerCase().includes(query));
    });
  }, [receipts, search, source]);

  function closeDialog() {
    setDialog(null);
    if (poParam !== null) {
      const next = new URLSearchParams(searchParams);
      next.delete('po');
      setSearchParams(next, { replace: true });
    }
  }

  function handleSaved({ receipt, supplierName, locationLabel: where, poNumber }: ReceiptSaved) {
    closeDialog();
    reload();
    toast.success({
      title: 'Goods received',
      detail: `${supplierName} · ${plural(receipt.lines.length, 'line', 'lines')} · ${where}${poNumber ? ` · ${poNumber}` : ''}`,
    });
  }

  const openReceive = () => setDialog({ kind: 'receive' });
  const isEmpty = state.status === 'live' && receipts.length === 0;

  const resultCount =
    state.status === 'live'
      ? rows.length === receipts.length
        ? plural(receipts.length, 'receipt', 'receipts')
        : `${rows.length} of ${plural(receipts.length, 'receipt', 'receipts')}`
      : null;

  const searchField = (
    <SearchField
      ref={searchRef}
      label="Search receipts"
      placeholder={isWide ? 'Search supplier, bill no., order or location' : 'Search receipts'}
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

      {state.status === 'live' ? <SummaryTiles tiles={receiptTiles(receipts, today)} ariaLabel="Receiving summary" /> : null}

      {isWide ? (
        <section aria-label="Goods receipts" className="rounded-card border border-line bg-canvas shadow-card">
          {toolbar}
          {body}
        </section>
      ) : (
        <section aria-label="Goods receipts" className="flex flex-col gap-3">
          {toolbar}
          {state.status === 'error' || isEmpty ? <div className="rounded-card border border-line bg-canvas">{body}</div> : body}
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
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}
