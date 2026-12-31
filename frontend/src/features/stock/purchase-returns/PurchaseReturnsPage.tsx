import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadMore,
  LoadingState,
  Modal,
  NoAccessState,
  PageIntro,
  SearchField,
  SummaryTiles,
  useToast,
} from '../../../design-system/components';
import { DataCell, DataRow, DataTable, DataTableToolbar, ResultCount, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan, useCurrentUser } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE, ROLE_LABELS } from '../../../lib/auth-types';
import { formatQuantity, karachiToday } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeStockError } from '../format';
import { PERIOD_OPTIONS, periodDates, type PeriodFilter } from '../purchase-bills/PurchaseBillsPage';
import { listPurchaseBillPage } from '../purchase-bills/api';
import type { PurchaseBillSummary } from '../purchase-bills/types';
import { parseQuantity, toDecimalString } from '../quantity';
import { listSuppliers } from '../receiving/api';
import { formatGrNumber, formatPlainDate, formatRsText } from '../receiving/helpers';
import type { Supplier } from '../receiving/types';
import { listPurchaseReturnPage } from './api';
import { PurchaseReturnDetailDialog } from './PurchaseReturnDetailDialog';
import { PurchaseReturnDialog } from './PurchaseReturnDialog';
import type { PurchaseReturnListQuery, PurchaseReturnSummary, PurchaseReturnTotals, PurchaseReturnView } from './types';

export const PURCHASE_RETURNS_PAGE_SIZE = 50;
export const PURCHASE_RETURNS_SEARCH_DEBOUNCE_MS = 250;

const COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Return no.', required: true, minWidth: 100, defaultWidth: 116 },
  { id: 'date', label: 'Date', minWidth: 90, defaultWidth: 104 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 140, defaultWidth: 170 },
  { id: 'gr', label: 'GR no.', minWidth: 96, defaultWidth: 110 },
  { id: 'items', label: 'Items', minWidth: 160, defaultWidth: 240 },
  { id: 'value', label: 'Value', minWidth: 96, defaultWidth: 110, align: 'right' },
  { id: 'reason', label: 'Reason', minWidth: 140, defaultWidth: 200 },
  { id: 'by', label: 'By', minWidth: 110, defaultWidth: 150 },
];

/** The list row of a return saved on this screen (no second read). */
export function rowFromSavedReturn(saved: PurchaseReturnView, role: PurchaseReturnSummary['created_role']): PurchaseReturnSummary {
  return {
    id: saved.id,
    return_number: saved.return_number,
    return_date: saved.return_date,
    supplier_name: saved.supplier.name,
    gr_number: saved.receipt.gr_number,
    items_text: saved.lines.map(line => `${line.item.item_name} ${formatQuantity(line.pack_quantity).text}${line.pack ? ` ${line.pack.pack_uom_name}` : ''}`).join(', '),
    return_value: saved.return_value,
    reasons_text: [...new Set(saved.lines.map(line => line.reason))].join(' / '),
    created_by_name: saved.created_by_name,
    created_role: role,
  };
}

/**
 * Purchase returns (`/stock/purchase-returns`, Mahir 4.3 F-5). Needs
 * receipt.view + purchase.view; "New return" needs purchase.return (Owner /
 * Manager, PKQ-145). Returns are never edited or deleted.
 */
export function PurchaseReturnsPage() {
  const can = useCan();
  if (!can('receipt.view') || !can('purchase.view')) {
    return <NoAccessState title="You don't have access to Purchase returns" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseReturnsContent canReturn={can('purchase.return')} />;
}

type DialogState = { kind: 'pick' } | { kind: 'return'; receiptId: string };

function PurchaseReturnsContent({ canReturn }: { canReturn: boolean }) {
  const toast = useToast();
  const { role } = useCurrentUser();
  const settings = useTableSettings('purchase-returns', COLUMNS);
  const searchRef = useRef<HTMLInputElement>(null);
  const [today] = useState(() => karachiToday());
  const [search, setSearch] = useState('');
  const [supplierId, setSupplierId] = useState('all');
  const [period, setPeriod] = useState<PeriodFilter>('month');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [totals, setTotals] = useState<PurchaseReturnTotals | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  // `?open=<return id>`: the link of an automatic accounting entry (Mahir 10.4b).
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const appliedSearch = useDebouncedValue(search.trim(), PURCHASE_RETURNS_SEARCH_DEBOUNCE_MS);

  useEffect(() => {
    let ignore = false;
    listSuppliers()
      .then(list => {
        if (!ignore) setSuppliers(list);
      })
      // Without the list the supplier filter offers only "All".
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, []);

  const query: PurchaseReturnListQuery = {
    ...(supplierId !== 'all' ? { supplier_id: supplierId } : {}),
    ...periodDates(period, today),
    ...(appliedSearch ? { search: appliedSearch } : {}),
  };
  const list = usePagedList<PurchaseReturnSummary>(
    JSON.stringify(query),
    async cursor => {
      const page = await listPurchaseReturnPage(
        cursor ? { ...query, limit: PURCHASE_RETURNS_PAGE_SIZE, cursor } : { ...query, limit: PURCHASE_RETURNS_PAGE_SIZE, summary: true },
      );
      if (page.totals) setTotals(page.totals);
      return page;
    },
    describeStockError,
  );
  const state = list.state;
  const rows = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const filtered = supplierId !== 'all' || period !== 'all' || appliedSearch !== '';

  const supplierOptions = useMemo(
    () => [{ value: 'all', label: 'Supplier: All' }, ...[...suppliers].sort((a, b) => a.name.localeCompare(b.name)).map(entry => ({ value: entry.id, label: entry.name }))],
    [suppliers],
  );

  /** A saved return becomes the first row when it fits the filters; the month tile counts it. */
  function handleSaved(saved: PurchaseReturnView) {
    toast.success({ title: `Return ${saved.return_number} saved`, detail: `${saved.supplier.name} · ${formatRsText(saved.return_value)}` });
    const row = rowFromSavedReturn(saved, role);
    const dates = periodDates(period, today);
    const supplierMatches = supplierId === 'all' || supplierId === saved.supplier.id;
    const fits = !appliedSearch && supplierMatches && (!dates.date_from || row.return_date >= dates.date_from) && (!dates.date_to || row.return_date <= dates.date_to);
    if (fits) list.patch(current => [row, ...current.filter(entry => entry.id !== row.id)]);
    if (supplierMatches && row.return_date.slice(0, 7) === today.slice(0, 7)) {
      setTotals(current =>
        current ? { month_total: toDecimalString((parseQuantity(current.month_total) ?? 0n) + (parseQuantity(saved.return_value) ?? 0n)) } : current,
      );
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading purchase returns…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load purchase returns" message={state.message} onRetry={list.retry} />;
  else if (rows.length === 0 && filtered) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">No returns match your search or filters.</p>;
  else if (rows.length === 0) {
    body = (
      <EmptyState
        title="No purchase returns yet"
        message="Goods sent back to a supplier against a saved receipt and its bill show up here."
        action={canReturn ? <Button onClick={() => setDialog({ kind: 'pick' })}>New return</Button> : undefined}
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Purchase returns" maxHeight="max(320px, calc(100dvh - 400px))">
        {rows.map(row => {
          const cells: Record<string, ReactNode> = {
            number: (
              <DataCell key="number" className="font-semibold">
                {row.return_number}
              </DataCell>
            ),
            date: <DataCell key="date">{formatPlainDate(row.return_date)}</DataCell>,
            supplier: (
              <DataCell key="supplier" title={row.supplier_name}>
                <span className="text-sm font-semibold text-ink">{row.supplier_name}</span>
              </DataCell>
            ),
            gr: (
              <DataCell key="gr" className="text-ink-secondary">
                {formatGrNumber(row.gr_number)}
              </DataCell>
            ),
            items: (
              <DataCell key="items" title={row.items_text}>
                {row.items_text}
              </DataCell>
            ),
            value: (
              <DataCell key="value" numeric className="font-semibold text-ink">
                {formatRsText(row.return_value).slice(3)}
              </DataCell>
            ),
            reason: (
              <DataCell key="reason" title={row.reasons_text} className="text-ink-secondary">
                {row.reasons_text}
              </DataCell>
            ),
            by: (
              <DataCell key="by" title={row.created_by_name}>
                {row.created_by_name}
                {row.created_role ? <span className="ml-1 text-ink-muted">({ROLE_LABELS[row.created_role] ?? row.created_role})</span> : null}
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
        title="Purchase returns"
        description="Goods sent back to suppliers. A return lowers the supplier's balance; money handed back is written in Supplier payments. A saved return is final."
        actions={
          canReturn ? (
            <Button onClick={() => setDialog({ kind: 'pick' })} className="font-semibold">
              New return
            </Button>
          ) : undefined
        }
      />
      {state.status === 'live' ? (
        <SummaryTiles
          ariaLabel="Purchase returns summary"
          columns={3}
          tiles={[{ id: 'month', label: 'Is mahine ki wapsi', value: totals ? formatRsText(totals.month_total) : '—', note: 'return values dated this month' }]}
        />
      ) : null}
      <section aria-label="Purchase returns" className="rounded-card border border-line bg-canvas shadow-card">
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                label="Search purchase returns"
                placeholder="Search RT no., GR no. or item"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                shortcutHint="/"
                maxLength={100}
                className="w-[260px] [&_input]:h-9"
              />
              <ToolbarSelect label="Supplier" value={supplierId} options={supplierOptions} onChange={setSupplierId} className="w-[180px]" />
              <ToolbarSelect label="Date" value={period} options={PERIOD_OPTIONS} onChange={setPeriod} className="w-[170px]" />
            </>
          }
          end={state.status === 'live' ? <ResultCount>{`${rows.length}${more ? '+' : ''} ${rows.length === 1 && !more ? 'return' : 'returns'}`}</ResultCount> : null}
        />
        {body}
        {more && rows.length > 0 ? <LoadMore noun="returns" state={more} onLoadMore={list.loadMore} /> : null}
      </section>

      {openId && !dialog ? (
        <PurchaseReturnDetailDialog
          key={openId}
          id={openId}
          onClose={() => {
            const next = new URLSearchParams(params);
            next.delete('open');
            setParams(next, { replace: true });
          }}
        />
      ) : null}
      {dialog?.kind === 'pick' ? (
        <PickReceiptDialog onPick={receiptId => setDialog({ kind: 'return', receiptId })} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'return' ? <PurchaseReturnDialog receiptId={dialog.receiptId} onSaved={handleSaved} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

/** Choose the receipt (GR) to return from: purchase bills, searched on the server (PKQ-141: returns only from a saved receipt with a bill). */
function PickReceiptDialog({ onPick, onClose }: { onPick: (receiptId: string) => void; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const applied = useDebouncedValue(search.trim(), PURCHASE_RETURNS_SEARCH_DEBOUNCE_MS);
  const list = usePagedList<PurchaseBillSummary>(
    applied,
    async cursor => listPurchaseBillPage({ ...(applied ? { search: applied } : {}), limit: 20, ...(cursor ? { cursor } : {}) }),
    describeStockError,
  );
  const state = list.state;
  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Loading bills…" rows={3} />;
  else if (state.status === 'error') body = <ErrorState message={state.message} onRetry={list.retry} />;
  else if (state.rows.length === 0) body = <p className="py-6 text-center text-[13px] text-ink-muted">No bills match.</p>;
  else {
    body = (
      <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Receipts with a bill">
        {state.rows.map(row => (
          <li key={row.bill_id}>
            <button
              type="button"
              onClick={() => onPick(row.receipt_id)}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span>
                <span className="font-semibold text-ink">{formatGrNumber(row.gr_number)}</span>
                <span className="ml-2 text-ink-secondary">
                  {formatPlainDate(row.receipt_date)} · {row.supplier_name}
                </span>
              </span>
              <span className="tabular-nums text-ink-secondary">{formatRsText(row.bill_total)}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Modal open size="medium" title="Return goods from which receipt?" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <SearchField
          label="Search bills"
          placeholder="Search supplier, bill no. or GR no."
          value={search}
          onChange={event => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          maxLength={100}
          className="w-full [&_input]:h-9"
        />
        {body}
      </div>
    </Modal>
  );
}
