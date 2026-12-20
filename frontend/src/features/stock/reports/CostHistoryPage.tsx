import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { ColumnsMenu, DataCell, DataRow, DataTable, DensityToggle, ResultCount, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatDateTime, formatQuantity, formatSignedQuantity, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { useItemLookup } from '../item-lookup';
import { LocationFilter } from '../ledger/LocationFilter';
import { usePackLookup } from '../receiving/pack-lookup';
import { ReceiptDetailDialog } from '../receiving/ReceiptDetailDialog';
import type { StockLocation } from '../types';
import { downloadCostHistoryCsv, listCostHistory, listCostHistoryUsers } from './api';
import { periodDays, PERIODS, type Period } from './periods';
import { COST_HISTORY_PATH, describeReportError, PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { CostHistoryFilters, CostHistoryRow, CostHistorySource, CostHistoryUser } from './types';

/**
 * Average cost history `/stock/reports/cost-history` (Mahir 6.1, docs/engineering/mahir-6.1-stock-value-contract.md
 * 3.3): every change of an item's average, over all items, newest first. `item.cost.view`; the document opens the
 * receiving with `receipt.view`.
 */
export function CostHistoryPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(COST_HISTORY_PATH)) {
    return <NoAccessState title="You don't have access to Average cost history" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <CostHistoryScreen />;
}

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;

const SOURCE_CHIP: Record<CostHistorySource, { label: string; tone: 'info' | 'warning' | 'neutral' }> = {
  RECEIPT: { label: 'Receiving', tone: 'info' },
  PURCHASE_RETURN: { label: 'Wapsi', tone: 'warning' },
  START: { label: 'Shuru', tone: 'neutral' },
};
const SOURCE_OPTIONS: { value: CostHistorySource | ''; label: string }[] = [
  { value: '', label: 'Qism: Sab' },
  { value: 'RECEIPT', label: 'Receiving' },
  { value: 'PURCHASE_RETURN', label: 'Wapsi' },
  { value: 'START', label: 'Shuru' },
];

const COLUMNS: ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 160 },
  { id: 'source', label: 'Qism', minWidth: 104, defaultWidth: 120 },
  { id: 'document', label: 'Document', minWidth: 120, defaultWidth: 160 },
  { id: 'stock_before', label: 'Pehle stock', minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'avg_before', label: 'Pehle average', minWidth: 90, defaultWidth: 124, align: 'right' },
  { id: 'quantity', label: 'Aaya / gaya', minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'unit_rate', label: 'Is ka rate', minWidth: 84, defaultWidth: 100, align: 'right' },
  { id: 'avg_after', label: 'Naya average', required: true, minWidth: 90, defaultWidth: 122, align: 'right' },
  { id: 'change', label: 'Farq', minWidth: 104, defaultWidth: 120 },
  { id: 'place', label: 'Location, user', minWidth: 110, defaultWidth: 150 },
];

/** The document's number: the return, else the GR number (with `purchase.view`), else the receiving's day. */
function documentOf(row: CostHistoryRow): string {
  if (row.return_number) return row.return_number;
  if (row.gr_number) return row.gr_number;
  if (row.receipt_date) return `Receiving ${formatDate(`${row.receipt_date}T12:00:00+05:00`)}`;
  return 'Aakhri khareed ka rate';
}

/** "▲ 1.7%": the new average against the old one; for display only. */
export function changeOf(row: Pick<CostHistoryRow, 'avg_before' | 'avg_after'>): { text: string; tone: 'danger' | 'success' | 'neutral' } {
  if (row.avg_before === null || Number(row.avg_before) <= 0) return { text: 'Pehla rate', tone: 'neutral' };
  const percent = ((Number(row.avg_after) - Number(row.avg_before)) / Number(row.avg_before)) * 100;
  if (percent === 0) return { text: 'Wohi', tone: 'neutral' };
  const size = Math.abs(percent) < 0.05 ? '<0.1' : Math.abs(percent).toFixed(1);
  return percent > 0 ? { text: `▲ ${size}%`, tone: 'danger' } : { text: `▼ ${size}%`, tone: 'success' };
}

const amount = (value: string | null) => (value === null ? '–' : formatQuantity(value).text);
const withUnit = (value: string | null, row: CostHistoryRow, signed = false) =>
  value === null ? '–' : `${(signed ? formatSignedQuantity(value) : formatQuantity(value)).text} ${unitLabel(row.base_uom)}`;

function CostHistoryScreen() {
  const can = useCan();
  const canReceipt = can('receipt.view');
  const canPacks = can('pack_variant.view');
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState<Period>('LAST_7');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [locationId, setLocationId] = useState('');
  const [source, setSource] = useState<CostHistorySource | ''>('');
  const [userId, setUserId] = useState('');
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [users, setUsers] = useState<CostHistoryUser[]>([]);
  const [opened, setOpened] = useState<CostHistoryRow | null>(null);
  const [packsWanted, setPacksWanted] = useState(false);
  /** Counts the returns saved from the opened receiving: each one changes the history, so the list is read again. */
  const [returns, setReturns] = useState(0);
  const items = useItemLookup();
  const packs = usePackLookup(canPacks && packsWanted);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const today = karachiToday();
  const days = period === 'CUSTOM' ? { from, to } : periodDays(period, today);
  const rangeError =
    period !== 'CUSTOM' ? undefined : !isValidCalendarDate(from) || !isValidCalendarDate(to) ? 'Dono din chunen.' : from > to ? 'Pehla din aakhri din ke baad nahi ho sakta.' : undefined;
  const filters = useMemo<CostHistoryFilters>(
    () => ({
      search: typed || undefined,
      location_id: locationId || undefined,
      source: source || undefined,
      user_id: userId || undefined,
      date_from: days.from,
      date_to: days.to,
    }),
    [typed, locationId, source, userId, days.from, days.to],
  );

  useEffect(() => {
    let ignore = false;
    listLocations().then(rows => { if (!ignore) setLocations(rows); }, () => {});
    listCostHistoryUsers().then(rows => { if (!ignore) setUsers(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  function choosePeriod(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      const shown = periodDays(period, today);
      setFrom(shown.from);
      setTo(shown.to);
    }
    setPeriod(next);
  }

  const field = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <HistoryBody
        key={returns}
        filters={filters}
        blocked={rangeError !== undefined}
        about={[
          rangeError ? '' : `${formatDate(`${days.from}T12:00:00+05:00`)} – ${formatDate(`${days.to}T12:00:00+05:00`)}`,
          locations.find(location => location.id === locationId)?.name,
          source && SOURCE_CHIP[source].label,
          users.find(user => user.id === userId)?.name,
          typed && `"${typed}"`,
        ]
          .filter(Boolean)
          .join(' · ')}
        onOpen={canReceipt ? setOpened : undefined}
      >
        <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
          <div className="flex flex-wrap items-center gap-3">
            <SearchField ref={searchRef} shortcutHint="/" label="Search item" placeholder="Item ka naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[220px]" />
            <ToolbarSelect label="Period" value={period} options={PERIODS.map(entry => ({ ...entry }))} onChange={choosePeriod} className="w-[160px]" />
            {period === 'CUSTOM' ? (
              <>
                <input type="date" aria-label="From day" value={from} onChange={event => setFrom(event.target.value)} className={field} />
                <input type="date" aria-label="To day" value={to} onChange={event => setTo(event.target.value)} className={field} />
              </>
            ) : null}
            <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
            <ToolbarSelect label="Qism" value={source} options={SOURCE_OPTIONS} onChange={setSource} className="w-[140px]" />
            <ToolbarSelect label="User" value={userId} options={[{ value: '', label: 'User: Sab' }, ...users.map(user => ({ value: user.id, label: user.name }))]} onChange={setUserId} className="w-[160px]" />
          </div>
          {rangeError ? (
            <p role="alert" className="text-[13px] font-medium text-danger-700">
              {rangeError}
            </p>
          ) : null}
        </section>
      </HistoryBody>
      <p className="max-w-[95ch] text-[12.5px] leading-5 text-ink-secondary">
        Average sirf maal receive karne aur supplier ko wapas karne par badalta hai: (pehle stock × pehla average + naya maal × is ka rate) ÷ kul miqdar. Pehle
        stock zero ya minus ho to naya rate hi average ban jata hai.
      </p>
      {opened?.receipt_id && opened.receipt_date ? (
        <ReceiptDetailDialog
          summary={{ id: opened.receipt_id, receipt_date: opened.receipt_date, supplier_name: opened.supplier_name ?? '', po_number: null }}
          locationLabel={opened.location_name ?? ''}
          items={items}
          packs={packs}
          onUnlabelled={() => setPacksWanted(true)}
          onReturned={() => setReturns(count => count + 1)}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}

interface HistoryBodyProps {
  filters: CostHistoryFilters;
  /** The chosen days are not valid: nothing is asked or shown. */
  blocked: boolean;
  about: string;
  onOpen?: ((row: CostHistoryRow) => void) | undefined;
  children: ReactNode;
}

function HistoryBody({ filters, blocked, about, onOpen, children }: HistoryBodyProps) {
  const settings = useTableSettings('average-cost-history', COLUMNS);
  // While the days are not valid the last valid question stays: no request with half a range.
  const [asked, setAsked] = useState(filters);
  if (!blocked && asked !== filters) setAsked(filters);
  const key = JSON.stringify(asked);
  const load = useCallback((cursor: string | null) => listCostHistory(asked, { limit: PAGE_SIZE, cursor }), [asked]);
  const { state, loadMore, retry } = usePagedList<CostHistoryRow>(key, load, describeReportError);
  const rows = !blocked && state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor !== null;

  let body: ReactNode;
  if (blocked) body = null;
  else if (state.status === 'loading') body = <LoadingState label="Loading cost history…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the cost history" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) body = <EmptyState title="Is arse mein average nahi badla" message="Period ya filter badal kar dekhen." />;
  else {
    body = (
      <section aria-label="Average cost history list" className="rounded-card border border-line bg-canvas shadow-card">
        <div className="flex flex-wrap items-center justify-end gap-3 px-4 py-3">
          <ResultCount>
            {plural(rows.length, 'change', 'changes')}
            {more ? ' (aur bhi hain)' : ''}
          </ResultCount>
          <ColumnsMenu settings={settings} />
          <DensityToggle settings={settings} />
        </div>
        <DataTable settings={settings} ariaLabel="Average cost history" maxHeight="max(360px, calc(100dvh - 260px))">
          {rows.map(row => (
            <DataRow key={row.id} data-testid={`cost-${row.id}`}>
              {settings.visibleColumns.map(column => (
                <HistoryCell key={column.id} column={column.id} row={row} onOpen={onOpen} />
              ))}
            </DataRow>
          ))}
        </DataTable>
        {more ? (
          <div className="border-t border-line px-4">
            <LoadMore noun="changes" state={state.more} onLoadMore={loadMore} />
          </div>
        ) : null}
      </section>
    );
  }

  const printColumns: PrintColumn<CostHistoryRow>[] = [
    { label: 'Waqt', text: row => formatDateTime(row.created_at) },
    { label: 'Item', text: row => `${row.item_name} (${row.item_code})` },
    { label: 'Qism', text: row => SOURCE_CHIP[row.source].label },
    { label: 'Document', text: row => [documentOf(row), row.supplier_name].filter(Boolean).join(' · ') },
    { label: 'Pehle stock', numeric: true, text: row => withUnit(row.stock_before, row) },
    { label: 'Pehle average', numeric: true, text: row => amount(row.avg_before) },
    { label: 'Aaya / gaya', numeric: true, text: row => withUnit(row.quantity, row, true) },
    { label: 'Is ka rate', numeric: true, text: row => amount(row.unit_rate) },
    { label: 'Naya average', numeric: true, text: row => amount(row.avg_after) },
    { label: 'Location', text: row => row.location_name ?? '' },
    { label: 'User', text: row => row.actor_name ?? '' },
  ];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Average cost history" description="Har item ka average rate kab, kis receiving se aur kitna badla." />
        <ReportActions
          disabled={rows.length === 0}
          download={() => downloadCostHistoryCsv(asked)}
          print={{
            title: 'Average cost history',
            about: more ? `${about} · pehli ${rows.length} (aur bhi hain)` : about,
            table: <PrintTable label="Average cost history print" columns={printColumns} rows={rows} />,
          }}
        />
      </div>
      {children}
      {body}
    </>
  );
}

function HistoryCell({ column, row, onOpen }: { column: string; row: CostHistoryRow; onOpen?: ((row: CostHistoryRow) => void) | undefined }) {
  switch (column) {
    case 'item':
      return (
        <DataCell title={`${row.item_name} (${row.item_code})`}>
          <span className="block truncate font-semibold text-ink">{row.item_name}</span>
          <span className="block truncate text-xs text-ink-muted">{formatDateTime(row.created_at)}</span>
        </DataCell>
      );
    case 'source':
      return (
        <DataCell>
          <Badge tone={SOURCE_CHIP[row.source].tone}>{SOURCE_CHIP[row.source].label}</Badge>
        </DataCell>
      );
    case 'document':
      return (
        <DataCell title={row.supplier_name ?? undefined}>
          {onOpen && row.receipt_id ? (
            <button type="button" onClick={() => onOpen(row)} className="block max-w-full truncate text-left font-bold text-info-700 underline-offset-2 hover:underline">
              {documentOf(row)}
            </button>
          ) : (
            <span className="block truncate font-semibold">{documentOf(row)}</span>
          )}
          {row.supplier_name ? <span className="block truncate text-xs text-ink-muted">{row.supplier_name}</span> : null}
        </DataCell>
      );
    case 'stock_before':
      return <DataCell numeric>{withUnit(row.stock_before, row)}</DataCell>;
    case 'quantity':
      return <DataCell numeric>{withUnit(row.quantity, row, true)}</DataCell>;
    case 'avg_before':
    case 'unit_rate':
      return <DataCell numeric>{amount(row[column])}</DataCell>;
    case 'avg_after':
      return (
        <DataCell numeric className="font-extrabold">
          {amount(row.avg_after)}
        </DataCell>
      );
    case 'change': {
      const change = changeOf(row);
      return (
        <DataCell>
          <Badge tone={change.tone}>{change.text}</Badge>
        </DataCell>
      );
    }
    default:
      return (
        <DataCell title={[row.location_name, row.actor_name].filter(Boolean).join(', ') || undefined}>
          <span className="block truncate">{row.location_name ?? '–'}</span>
          <span className="block truncate text-xs text-ink-muted">{row.actor_name ?? ''}</span>
        </DataCell>
      );
  }
}
