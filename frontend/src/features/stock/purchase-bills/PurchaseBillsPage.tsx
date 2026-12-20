import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
  SummaryTiles,
  useToast,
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
import { PackageCheckIcon } from '../../../design-system/icons';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, karachiToday } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { useItemLookup } from '../item-lookup';
import { parseQuantity, toDecimalString } from '../quantity';
import { listSuppliers } from '../receiving/api';
import { formatGrNumber, formatPlainDate, formatRsText } from '../receiving/helpers';
import { usePackLookup } from '../receiving/pack-lookup';
import { PaymentStatusBadge, ReceiptDetailDialog } from '../receiving/ReceiptDetailDialog';
import { ReceiveGoodsDialog, type ReceiptSaved } from '../receiving/ReceiveGoodsDialog';
import { PAYMENT_STATUS_LABELS, type PurchaseBillView, type Supplier } from '../receiving/types';
import { balanceTextOf } from '../purchase-returns/PurchaseReturnDialog';
import type { PurchaseReturnView } from '../purchase-returns/types';
import type { StockLocation } from '../types';
import { listPurchaseBillPage } from './api';
import type { PurchaseBillListQuery, PurchaseBillStatusFilter, PurchaseBillSummary, PurchaseBillTotals } from './types';

export const PURCHASE_BILLS_PAGE_SIZE = 50;
export const PURCHASE_BILLS_SEARCH_DEBOUNCE_MS = 250;

type StatusFilter = 'all' | PurchaseBillStatusFilter;
export type PeriodFilter = 'month' | 'last-month' | 'all';
type PhotoFilter = 'all' | 'yes' | 'no';

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All bills' },
  { value: 'OPEN', label: 'Not paid in full' },
  { value: 'UNPAID', label: PAYMENT_STATUS_LABELS.UNPAID },
  { value: 'PARTLY', label: PAYMENT_STATUS_LABELS.PARTLY },
  { value: 'PAID', label: PAYMENT_STATUS_LABELS.PAID },
];
export const PERIOD_OPTIONS: { value: PeriodFilter; label: string }[] = [
  { value: 'month', label: 'Date: Is mahina' },
  { value: 'last-month', label: 'Date: Pichla mahina' },
  { value: 'all', label: 'Date: All' },
];
const PHOTO_OPTIONS: { value: PhotoFilter; label: string }[] = [
  { value: 'all', label: 'Photo: All' },
  { value: 'yes', label: 'Photo: Hai' },
  { value: 'no', label: 'Photo: Nahi' },
];

/** Columns of the Purchase bills table (screenId `purchase-bills`). GR no + View can never be hidden. */
export const PURCHASE_BILL_COLUMNS: readonly ColumnDef[] = [
  { id: 'gr', label: 'GR no.', required: true, minWidth: 96, defaultWidth: 110 },
  { id: 'date', label: 'Date', minWidth: 96, defaultWidth: 110 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 150 },
  { id: 'bill', label: 'Bill no.', minWidth: 80, defaultWidth: 100 },
  { id: 'items', label: 'Items', minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'discount', label: 'Discount', minWidth: 84, defaultWidth: 96, align: 'right' },
  { id: 'tax', label: 'Tax', minWidth: 72, defaultWidth: 88, align: 'right' },
  { id: 'charges', label: 'Kiraya', minWidth: 72, defaultWidth: 88, align: 'right' },
  { id: 'total', label: 'Total', minWidth: 96, defaultWidth: 112, align: 'right' },
  { id: 'paid', label: 'Diya', minWidth: 90, defaultWidth: 104, align: 'right' },
  { id: 'balance', label: 'Baqaya', minWidth: 90, defaultWidth: 104, align: 'right' },
  // Mahir 4.3 (contract 5.4, D-12): returns of the bill and the balance net of them.
  { id: 'returned', label: 'Returned', minWidth: 84, defaultWidth: 100, align: 'right' },
  { id: 'net', label: 'Net baqaya', minWidth: 110, defaultWidth: 150, align: 'right' },
  { id: 'status', label: 'Status', minWidth: 96, defaultWidth: 110 },
  { id: 'photo', label: 'Photo', minWidth: 64, defaultWidth: 76 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 80, defaultWidth: 88, align: 'right', resizable: false, hideLabel: true },
];

/** date_from / date_to of a period (Asia/Karachi calendar). */
export function periodDates(period: PeriodFilter, today: string): { date_from?: string; date_to?: string } {
  const monthStart = `${today.slice(0, 7)}-01`;
  if (period === 'month') return { date_from: monthStart };
  if (period === 'last-month') {
    const lastDay = addDays(monthStart, -1);
    return { date_from: `${lastDay.slice(0, 7)}-01`, date_to: lastDay };
  }
  return {};
}

function addMoney(a: string, b: string, sign: 1n | -1n = 1n): string {
  return toDecimalString((parseQuantity(a) ?? 0n) + sign * (parseQuantity(b) ?? 0n));
}

function billTiles(totals: PurchaseBillTotals | null): SummaryTile[] {
  return [
    { id: 'month', label: 'Is mahine ki khareed', value: totals ? formatRsText(totals.month_total) : '—', note: 'bill totals dated this month' },
    { id: 'balance', label: 'Suppliers ka baqaya', value: totals ? formatRsText(totals.balance_total) : '—', note: 'all dates, these filters', tone: 'neutral' },
    {
      id: 'no-photo',
      label: 'Bina photo ke bills',
      value: totals ? totals.without_files : '—',
      note: 'add a photo from the bill',
      tone: 'info',
    },
  ];
}

/** A list row from a bill saved on this screen (no second read). */
function rowFromSaved({ receipt, supplierName, locationLabel, poNumber }: ReceiptSaved, bill: PurchaseBillView): PurchaseBillSummary {
  return {
    bill_id: bill.id,
    receipt_id: receipt.id,
    gr_number: bill.gr_number,
    receipt_date: receipt.receipt_date,
    supplier_id: receipt.supplier_id,
    supplier_name: receipt.supplier_name ?? supplierName,
    supplier_bill_no: receipt.supplier_bill_no,
    location_name: receipt.location_name ?? locationLabel,
    po_number: receipt.po_number ?? poNumber,
    line_count: receipt.lines.length,
    items_amount: bill.items_amount,
    discount_amount: bill.discount_amount,
    tax_amount: bill.tax_amount,
    other_charges: bill.other_charges,
    bill_total: bill.bill_total,
    amount_paid: bill.amount_paid,
    balance: bill.balance,
    payment_status: bill.payment_status,
    file_count: bill.files.length,
  };
}

/**
 * Mahir 4.2 F-3: Purchase bills (`/stock/purchase-bills`). Needs
 * `receipt.view` + `purchase.view` (contract D-8). A row opens the receipt
 * with its bill; bills are never edited (D-9).
 */
export function PurchaseBillsPage() {
  const can = useCan();
  if (!can('receipt.view') || !can('purchase.view')) {
    return <NoAccessState title="You don't have access to Purchase bills" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseBillsContent canCreate={can('receipt.create')} canViewPurchaseOrders={can('po.view')} canViewPacks={can('pack_variant.view')} />;
}

interface ContentProps {
  canCreate: boolean;
  canViewPurchaseOrders: boolean;
  canViewPacks: boolean;
}

type DialogState = { kind: 'new' } | { kind: 'detail'; row: PurchaseBillSummary };

function PurchaseBillsContent({ canCreate, canViewPurchaseOrders, canViewPacks }: ContentProps) {
  const toast = useToast();
  const settings = useTableSettings('purchase-bills', PURCHASE_BILL_COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useItemLookup();
  const [today] = useState(() => karachiToday());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [supplierId, setSupplierId] = useState('all');
  const [period, setPeriod] = useState<PeriodFilter>('month');
  const [photo, setPhoto] = useState<PhotoFilter>('all');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [totals, setTotals] = useState<PurchaseBillTotals | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [packsWanted, setPacksWanted] = useState(false);
  const packs = usePackLookup(canViewPacks && packsWanted);

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    listSuppliers()
      .then(list => {
        if (!ignore) setSuppliers(list);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);

  // The receive form's locations, read once for a user who can record a bill.
  useEffect(() => {
    if (!canCreate) return;
    let ignore = false;
    listLocations()
      .then(list => {
        if (!ignore) setLocations(list);
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [canCreate]);

  const appliedSearch = useDebouncedValue(search.trim(), PURCHASE_BILLS_SEARCH_DEBOUNCE_MS);
  const query: PurchaseBillListQuery = {
    ...(status !== 'all' ? { status } : {}),
    ...(supplierId !== 'all' ? { supplier_id: supplierId } : {}),
    ...periodDates(period, today),
    ...(appliedSearch ? { search: appliedSearch } : {}),
    ...(photo !== 'all' ? { has_files: photo === 'yes' } : {}),
  };
  const list = usePagedList<PurchaseBillSummary>(
    JSON.stringify(query),
    async cursor => {
      const page = await listPurchaseBillPage(
        cursor ? { ...query, limit: PURCHASE_BILLS_PAGE_SIZE, cursor } : { ...query, limit: PURCHASE_BILLS_PAGE_SIZE, summary: true },
      );
      if (page.totals) setTotals(page.totals);
      return page;
    },
    describeStockError,
  );
  const state = list.state;
  const rows = useMemo(() => (state.status === 'live' ? state.rows : []), [state]);
  const filtered = status !== 'all' || supplierId !== 'all' || period !== 'all' || photo !== 'all' || appliedSearch !== '';
  const more = state.status === 'live' && state.nextCursor ? state.more : null;

  const supplierOptions = useMemo(
    () => [
      { value: 'all', label: 'Supplier: All' },
      ...[...suppliers].sort((a, b) => a.name.localeCompare(b.name)).map(entry => ({ value: entry.id, label: entry.name })),
    ],
    [suppliers],
  );

  function openNew() {
    setPacksWanted(true);
    setDialog({ kind: 'new' });
  }

  /** E (ADR-0021 D-01.1): a saved bill becomes the first row and the tiles count it; nothing is read again. */
  function handleSaved(saved: ReceiptSaved) {
    setDialog(null);
    const bill = saved.receipt.bill;
    toast.success({ title: 'Purchase bill saved', detail: `${saved.supplierName}${bill ? ` · ${formatGrNumber(bill.gr_number)}` : ''}` });
    if (!bill) return;
    const row = rowFromSaved(saved, bill);
    const dates = periodDates(period, today);
    const fits =
      !appliedSearch &&
      (supplierId === 'all' || supplierId === row.supplier_id) &&
      (status === 'all' || status === row.payment_status || (status === 'OPEN' && row.payment_status !== 'PAID')) &&
      (photo === 'all' || (photo === 'yes') === row.file_count > 0) &&
      (!dates.date_from || row.receipt_date >= dates.date_from) &&
      (!dates.date_to || row.receipt_date <= dates.date_to);
    if (fits) list.patch(current => [row, ...current.filter(entry => entry.bill_id !== row.bill_id)]);
    const sameSupplierScope = supplierId === 'all' || supplierId === row.supplier_id;
    setTotals(current =>
      current && sameSupplierScope
        ? {
            month_total: row.receipt_date.slice(0, 7) === today.slice(0, 7) ? addMoney(current.month_total, row.bill_total) : current.month_total,
            balance_total: addMoney(current.balance_total, row.balance),
            without_files: current.without_files + (row.file_count === 0 ? 1 : 0),
          }
        : current,
    );
  }

  /** Mahir 4.3: a return saved from the detail — the row's Returned / Net and the balance tile follow the saved figures. */
  function handleReturned(saved: PurchaseReturnView, billId: string) {
    const before = rows.find(entry => entry.bill_id === billId);
    list.patch(current =>
      current.map(entry =>
        entry.bill_id === billId
          ? { ...entry, returned_value: addMoney(entry.returned_value ?? '0', saved.return_value), net_balance: saved.bill_net_balance_after }
          : entry,
      ),
    );
    if (before) setTotals(current => (current ? { ...current, balance_total: addMoney(current.balance_total, saved.return_value, -1n) } : current));
  }

  /** A file was added in the detail: the row's photo count and the "without photo" tile follow. */
  function handleBillChanged(bill: PurchaseBillView) {
    const before = rows.find(entry => entry.bill_id === bill.id);
    list.patch(current => current.map(entry => (entry.bill_id === bill.id ? { ...entry, file_count: bill.files.length } : entry)));
    if (before && before.file_count === 0 && bill.files.length > 0) {
      setTotals(current => (current ? { ...current, without_files: Math.max(0, current.without_files - 1) } : current));
    }
  }

  const resultCount = state.status === 'live' ? `${rows.length}${more ? '+' : ''} ${rows.length === 1 && !more ? 'bill' : 'bills'}` : null;

  const toolbar = (
    <DataTableToolbar
      start={
        <>
          <SearchField
            ref={searchRef}
            label="Search purchase bills"
            placeholder="Search supplier, bill no. or GR no."
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            shortcutHint="/"
            className="w-[260px] [&_input]:h-9"
          />
          <ToolbarSelect label="Payment status" value={status} options={STATUS_OPTIONS} onChange={setStatus} className="w-[150px]" />
          <ToolbarSelect label="Supplier" value={supplierId} options={supplierOptions} onChange={setSupplierId} className="w-[180px]" />
          <ToolbarSelect label="Date" value={period} options={PERIOD_OPTIONS} onChange={setPeriod} className="w-[170px]" />
          <ToolbarSelect label="Photo" value={photo} options={PHOTO_OPTIONS} onChange={setPhoto} className="w-[130px]" />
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
  );

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading purchase bills…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load purchase bills" message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && !filtered) {
    body = (
      <EmptyState
        icon={<PackageCheckIcon />}
        title="No purchase bills yet"
        message="Each goods receipt saved from now on carries its supplier bill: discount, tax, charges and what was paid."
        action={canCreate ? <Button onClick={openNew}>New purchase bill</Button> : undefined}
      />
    );
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No bills match your search or filters.</p>;
  } else {
    body = <PurchaseBillsTable settings={settings} rows={rows} onView={row => setDialog({ kind: 'detail', row })} />;
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Purchase bills"
        description="Supplier bills recorded with goods receiving: items, discount, tax, charges, what was paid and the balance. A saved bill is final."
        actions={
          canCreate && state.status === 'live' ? (
            <Button onClick={openNew} className="font-semibold">
              New purchase bill
            </Button>
          ) : undefined
        }
      />

      {state.status === 'live' ? <SummaryTiles tiles={billTiles(totals)} ariaLabel="Purchase bills summary" columns={3} /> : null}

      <section aria-label="Purchase bills" className="rounded-card border border-line bg-canvas shadow-card">
        {toolbar}
        {body}
        {more && rows.length > 0 ? <LoadMore noun="bills" state={more} onLoadMore={list.loadMore} /> : null}
      </section>

      {dialog?.kind === 'new' ? (
        <ReceiveGoodsDialog
          locations={locations}
          packs={packs}
          items={items}
          canViewPurchaseOrders={canViewPurchaseOrders}
          onSaved={handleSaved}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'detail' ? (
        <ReceiptDetailDialog
          summary={{
            id: dialog.row.receipt_id,
            receipt_date: dialog.row.receipt_date,
            supplier_name: dialog.row.supplier_name,
            po_number: dialog.row.po_number,
          }}
          locationLabel={dialog.row.location_name}
          items={items}
          packs={packs}
          onUnlabelled={() => setPacksWanted(true)}
          onBillChanged={handleBillChanged}
          onReturned={handleReturned}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}

function PurchaseBillsTable({
  settings,
  rows,
  onView,
}: {
  settings: ReturnType<typeof useTableSettings>;
  rows: PurchaseBillSummary[];
  onView: (row: PurchaseBillSummary) => void;
}) {
  return (
    <DataTable settings={settings} ariaLabel="Purchase bills" maxHeight="max(320px, calc(100dvh - 400px))">
      {rows.map(row => {
        const gr = formatGrNumber(row.gr_number);
        const money = (id: string, value: string, className = 'text-ink-secondary') => (
          <DataCell key={id} numeric className={className}>
            {formatRsText(value).slice(3)}
          </DataCell>
        );
        const cells: Record<string, ReactNode> = {
          gr: (
            <DataCell key="gr" className="font-semibold">
              {gr}
            </DataCell>
          ),
          date: <DataCell key="date">{formatPlainDate(row.receipt_date)}</DataCell>,
          supplier: (
            <DataCell key="supplier" title={row.supplier_name}>
              <span className="text-sm font-semibold text-ink">{row.supplier_name}</span>
            </DataCell>
          ),
          bill: (
            <DataCell key="bill" className="text-ink-secondary">
              {row.supplier_bill_no ?? '—'}
            </DataCell>
          ),
          items: money('items', row.items_amount),
          discount: money('discount', row.discount_amount),
          tax: money('tax', row.tax_amount),
          charges: money('charges', row.other_charges),
          total: money('total', row.bill_total, 'font-semibold text-ink'),
          paid: money('paid', row.amount_paid),
          balance: money('balance', row.balance, parseQuantity(row.balance) ? 'font-semibold text-warning-700' : 'text-ink-secondary'),
          returned: (
            <DataCell key="returned" numeric className="text-ink-secondary">
              {row.returned_value && parseQuantity(row.returned_value) ? formatRsText(row.returned_value).slice(3) : '—'}
            </DataCell>
          ),
          net: (
            <DataCell
              key="net"
              numeric
              className={(parseQuantity(row.net_balance ?? row.balance) ?? 0n) < 0n ? 'font-semibold text-success-700' : 'text-ink-secondary'}
            >
              {balanceTextOf(row.net_balance ?? row.balance)}
            </DataCell>
          ),
          status: (
            <DataCell key="status">
              <PaymentStatusBadge status={row.payment_status} />
            </DataCell>
          ),
          photo: (
            <DataCell key="photo">
              {row.file_count > 0 ? <Badge tone="success">Hai</Badge> : <Badge>Nahi</Badge>}
            </DataCell>
          ),
          actions: (
            <DataCell key="actions" align="right">
              <Button variant="secondary" size="xs" onClick={() => onView(row)} aria-label={`View ${gr} from ${row.supplier_name}`}>
                View
              </Button>
            </DataCell>
          ),
        };
        return (
          <DataRow key={row.bill_id} data-testid={`bill-row-${row.bill_id}`}>
            {settings.visibleColumns.map(column => cells[column.id])}
          </DataRow>
        );
      })}
    </DataTable>
  );
}

