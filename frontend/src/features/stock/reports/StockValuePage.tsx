import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Checkbox, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { ColumnsMenu, DataCell, DataRow, DataTable, DensityToggle, ResultCount, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { useCan } from '../../../lib/auth';
import { addDays, formatDate, formatQuantity, formatTime, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { listUoms } from '../../catalog-settings/uom/api';
import { formatMoney, formatRs } from '../../pos/money';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { LocationFilter } from '../ledger/LocationFilter';
import type { StockLocation } from '../types';
import { downloadStockValueCsv, getStockValue } from './api';
import { describeReportError, PrintTable, ReportActions, ReportTabs, STOCK_VALUE_PATH, useCanOpenReport, type PrintColumn } from './shared';
import type { StockValueFilters, StockValueLine, StockValueReport, StockValueStatus, StockValueSummary } from './types';

/**
 * Stock value `/stock/reports/value` (Mahir 6.1, docs/engineering/mahir-6.1-stock-value-contract.md 3.2): per item and
 * location the stock, the rate and the value, now or at the end of a calendar day. `stock.view` and `item.cost.view`.
 * All figures and totals come from the server; the page adds nothing up.
 */
export function StockValuePage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(STOCK_VALUE_PATH)) {
    return <NoAccessState title="You don't have access to Stock value" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <StockValueScreen />;
}

/** Rows drawn at once; "Aur dikhao" adds as many again (print and CSV always hold every line). */
export const ROWS_STEP = 200;
const SEARCH_DEBOUNCE_MS = 300;

const STATUS_CHIP: Record<StockValueStatus, { label: string; tone: 'success' | 'warning' | 'danger' | 'info' }> = {
  IN_STOCK: { label: 'Maujood', tone: 'success' },
  OUT: { label: 'Khatam', tone: 'warning' },
  MINUS: { label: 'Minus', tone: 'danger' },
  IN_TRANSIT: { label: 'Raaste mein', tone: 'info' },
};
type StatusFilter = NonNullable<StockValueFilters['status']> | '';
const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: '', label: 'Status: Sab' },
  { value: 'IN_STOCK', label: 'Maujood' },
  { value: 'OUT', label: 'Khatam' },
  { value: 'MINUS', label: 'Minus' },
  { value: 'IN_TRANSIT', label: 'Raaste mein' },
  { value: 'NO_RATE', label: 'Rate nahi' },
];

const BASE_COLUMNS: ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 170 },
  { id: 'location', label: 'Location', required: true, minWidth: 110, defaultWidth: 150 },
  { id: 'status', label: 'Status', minWidth: 112, defaultWidth: 132 },
  { id: 'quantity', label: 'Stock', required: true, minWidth: 90, defaultWidth: 110, align: 'right' },
  { id: 'rate', label: 'Rate (Rs)', minWidth: 96, defaultWidth: 112, align: 'right' },
  { id: 'value', label: 'Value (Rs)', required: true, minWidth: 100, defaultWidth: 120, align: 'right' },
];
const ALL_TIME_COLUMNS: ColumnDef[] = [
  { id: 'sold', label: 'Bika', minWidth: 72, defaultWidth: 88, align: 'right' },
  { id: 'transferred', label: 'Transfer gaya', minWidth: 80, defaultWidth: 124, align: 'right' },
  { id: 'adjusted', label: 'Adjust', minWidth: 72, defaultWidth: 88, align: 'right' },
  { id: 'wasted', label: 'Zaya', minWidth: 72, defaultWidth: 84, align: 'right' },
];
const WITH_ALL_TIME = [...BASE_COLUMNS, ...ALL_TIME_COLUMNS];

const placeOf = (line: StockValueLine) => (line.status === 'IN_TRANSIT' ? `${line.from_location_name} → ${line.to_location_name}` : (line.location_name ?? ''));
const quantityOf = (value: string | null) => (value === null ? '–' : formatQuantity(value).text);
const stockOf = (line: StockValueLine) => `${quantityOf(line.quantity)} ${unitLabel(line.base_uom)}`;
const rateOf = (line: StockValueLine) => (line.unit_cost === null ? 'Rate nahi' : formatQuantity(line.unit_cost).text);
const valueOf = (line: StockValueLine) => (line.value === null ? '–' : formatMoney(line.value));
const lineKey = (line: StockValueLine) => `${line.item_id}:${line.location_id ?? placeOf(line)}`;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: StockValueReport; readAt: string };

function StockValueScreen() {
  const can = useCan();
  const canUnits = can('uom.view');
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [locationId, setLocationId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [unit, setUnit] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const [when, setWhen] = useState<'NOW' | 'DAY'>('NOW');
  const [day, setDay] = useState(() => addDays(karachiToday(), -1));
  const [allTime, setAllTime] = useState(false);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [units, setUnits] = useState<string[]>([]);
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const [limit, setLimit] = useState(ROWS_STEP);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const dayError = when === 'DAY' && !isValidCalendarDate(day) ? 'Din chunen.' : when === 'DAY' && day > karachiToday() ? 'Aane wala din nahi ho sakta.' : undefined;
  const filters = useMemo<StockValueFilters>(
    () => ({
      search: typed || undefined,
      location_id: locationId || undefined,
      category_id: categoryId || undefined,
      unit: unit || undefined,
      status: status || undefined,
      as_of: when === 'DAY' ? day : undefined,
    }),
    [typed, locationId, categoryId, unit, status, when, day],
  );
  const key = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    const read = <T,>(request: Promise<T>, use: (value: T) => void) => {
      // A filter list that cannot be read stays at "all"; the report itself shows its own errors.
      request.then(value => { if (!ignore) use(value); }, () => {});
    };
    read(listLocations(), setLocations);
    read(listItemCategories(), setCategories);
    if (canUnits) read(listUoms(), rows => setUnits(rows.map(row => row.name)));
    return () => {
      ignore = true;
    };
  }, [canUnits]);

  useEffect(() => {
    if (dayError) return undefined;
    let ignore = false;
    getStockValue(JSON.parse(key) as StockValueFilters).then(
      report => {
        if (ignore) return;
        setLimit(ROWS_STEP);
        setAnswer({ key, load: { status: 'live', report, readAt: new Date().toISOString() } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, dayError]);

  // Rows of other filters are never shown under the new ones.
  const load: Load = answer && answer.key === key && !dayError ? answer.load : { status: 'loading' };
  const settings = useTableSettings(allTime ? 'stock-value-all-time' : 'stock-value', allTime ? WITH_ALL_TIME : BASE_COLUMNS);
  const live = load.status === 'live' ? load : null;
  const moment = when === 'DAY' ? `${formatDate(`${day}T12:00:00+05:00`)} ke aakhir ka stock` : 'Abhi ka stock';

  let body: ReactNode;
  if (dayError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading stock value…" rows={6} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load stock value"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else if (load.report.lines.length === 0) {
    body = <EmptyState title="Koi stock line nahi mili" message="Filter badal kar dekhen. Jis item ka stock kabhi darj nahi hua, woh yahan nahi aata." />;
  } else {
    const { lines, summary } = load.report;
    body = (
      <>
        <SummaryCards summary={summary} />
        <section aria-label="Stock value list" className="rounded-card border border-line bg-canvas shadow-card">
          <div className="flex flex-wrap items-center justify-end gap-3 px-4 py-3">
            <ResultCount>{plural(summary.lines, 'line', 'lines')}</ResultCount>
            <ColumnsMenu settings={settings} />
            <DensityToggle settings={settings} />
          </div>
          <DataTable settings={settings} ariaLabel="Stock value" maxHeight="max(360px, calc(100dvh - 260px))">
            {lines.slice(0, limit).map(line => (
              <DataRow key={lineKey(line)} data-testid={`value-${lineKey(line)}`}>
                {settings.visibleColumns.map(column => (
                  <LineCell key={column.id} column={column.id} line={line} />
                ))}
              </DataRow>
            ))}
            <DataRow className="bg-canvas-sunken" data-testid="value-total">
              {settings.visibleColumns.map(column => (
                <DataCell key={column.id} numeric={column.align === 'right'} className="font-extrabold">
                  {column.id === 'item' ? 'Kul' : column.id === 'value' ? formatMoney(summary.total_value) : ''}
                </DataCell>
              ))}
            </DataRow>
          </DataTable>
          {lines.length > limit ? (
            <div className="flex flex-wrap items-center justify-center gap-3 border-t border-line px-4 py-3 text-[13px] text-ink-secondary">
              <span>
                {limit} of {lines.length} lines. Kul mein sab shamil hain.
              </span>
              <Button variant="secondary" size="sm" onClick={() => setLimit(value => value + ROWS_STEP)}>
                Aur dikhao
              </Button>
            </div>
          ) : null}
        </section>
      </>
    );
  }

  const printColumns: PrintColumn<StockValueLine>[] = [
    { label: 'Item', text: line => `${line.item_name} (${line.item_code})` },
    { label: 'Category', text: line => line.category_name ?? '' },
    { label: 'Location', text: placeOf },
    { label: 'Status', text: line => STATUS_CHIP[line.status].label },
    { label: 'Stock', numeric: true, text: stockOf },
    { label: 'Rate (Rs)', numeric: true, text: rateOf },
    { label: 'Value (Rs)', numeric: true, text: valueOf },
    ...(allTime
      ? ([
          { label: 'Bika', numeric: true, text: line => quantityOf(line.sold) },
          { label: 'Transfer gaya', numeric: true, text: line => quantityOf(line.transferred) },
          { label: 'Adjust', numeric: true, text: line => quantityOf(line.adjusted) },
          { label: 'Zaya', numeric: true, text: line => quantityOf(line.wasted) },
        ] satisfies PrintColumn<StockValueLine>[])
      : []),
  ];
  const about = [
    moment,
    locations.find(location => location.id === locationId)?.name,
    categories.find(category => category.id === categoryId)?.name,
    unit && unitLabel(unit),
    status && STATUS_OPTIONS.find(option => option.value === status)?.label,
    typed && `"${typed}"`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Stock value" description="Har item, har location: kitna stock hai, kis rate par, aur kitne Rs ka." />
        <ReportActions
          disabled={!live || live.report.lines.length === 0}
          download={() => downloadStockValueCsv(filters)}
          print={{
            title: 'Stock value',
            about,
            table: live ? (
              <PrintTable
                label="Stock value print"
                columns={printColumns}
                rows={live.report.lines}
                total={printColumns.map(column => (column.label === 'Item' ? 'Kul' : column.label === 'Value (Rs)' ? formatMoney(live.report.summary.total_value) : ''))}
              />
            ) : null,
          }}
        />
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-center gap-3">
          <SearchField ref={searchRef} shortcutHint="/" label="Search item" placeholder="Item ka naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[220px]" />
          <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
          <ToolbarSelect label="Category" value={categoryId} options={[{ value: '', label: 'Category: Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]} onChange={setCategoryId} className="w-[160px]" />
          {canUnits ? (
            <ToolbarSelect label="Unit" value={unit} options={[{ value: '', label: 'Unit: Sab' }, ...units.map(name => ({ value: name, label: unitLabel(name) }))]} onChange={setUnit} className="w-[120px]" />
          ) : null}
          <ToolbarSelect label="Stock status" value={status} options={STATUS_OPTIONS} onChange={setStatus} className="w-[150px]" />
          <ToolbarSelect
            label="Kis waqt ka stock"
            value={when}
            options={[
              { value: 'NOW', label: 'Abhi ka stock' },
              { value: 'DAY', label: 'Kisi din ke aakhir ka' },
            ]}
            onChange={setWhen}
            className="w-[200px]"
          />
          {when === 'DAY' ? (
            <input
              type="date"
              aria-label="Din"
              aria-invalid={dayError ? true : undefined}
              value={day}
              max={karachiToday()}
              onChange={event => setDay(event.target.value)}
              className="h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
            />
          ) : null}
        </div>
        {dayError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {dayError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox label="Ab tak ka bika, transfer, adjust, zaya" checked={allTime} onChange={setAllTime} />
          {live ? (
            <p className="text-[12.5px] text-ink-muted">
              {moment}, {formatTime(live.readAt)} par dekha.{' '}
              <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={() => setToken(value => value + 1)}>
                Dobara load
              </button>
            </p>
          ) : null}
        </div>
      </section>
      {body}
      <p className="max-w-[95ch] text-[12.5px] leading-5 text-ink-secondary">
        Rate = item ka average cost. Average na ho to default price, aur woh bhi na ho to “Rate nahi”. Minus stock ki value nahi lagti, is liye jab koi item
        kisi jagah minus ho to yahan ka kul aur Item Master ki value alag ho sakti hai.
        {when === 'DAY' ? ' Purane din ka average us din ka hai; default price aaj ki hai. Har entry us din ginti hai jis din darj hui.' : ''}
      </p>
    </div>
  );
}

function SummaryCards({ summary }: { summary: StockValueSummary }) {
  const total = Number(summary.total_value);
  const left = [
    summary.out_lines > 0 ? `${summary.out_lines} khatam` : null,
    summary.minus_lines > 0 ? `${summary.minus_lines} minus (${formatRs(summary.minus_value)})` : null,
    summary.no_rate_lines > 0 ? `${summary.no_rate_lines} bina rate` : null,
  ].filter(Boolean);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(260px,1fr)_2fr]">
      <section aria-label="Kul value" className="flex flex-col gap-1.5 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
        <h2 className="text-[12.5px] font-semibold text-ink-muted">Kul stock ki value</h2>
        <p className="text-[30px] leading-tight font-extrabold tabular-nums text-ink" data-testid="value-total-card">
          {formatRs(summary.total_value)}
        </p>
        <p className="text-[12.5px] text-ink-muted">
          {plural(summary.valued_lines, 'line', 'lines')} ka jor.{left.length > 0 ? ` Is mein shamil nahi: ${left.join(', ')}.` : ''}
        </p>
      </section>
      <section aria-label="Value kahan pari hai" className="flex flex-col gap-2.5 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
        <h2 className="text-[12.5px] font-semibold text-ink-muted">Value kahan pari hai</h2>
        {summary.by_location.length === 0 ? <p className="text-[13px] text-ink-secondary">Kisi line ki value nahi.</p> : null}
        <ul className="flex flex-col gap-2.5">
          {summary.by_location.map(place => {
            const share = total > 0 ? (Number(place.value) / total) * 100 : 0;
            return (
              <li key={place.location_id ?? 'transit'} className="flex items-center gap-3 text-[13px]">
                <span className="w-[120px] shrink-0 truncate font-semibold text-ink" title={place.location_name ?? 'Raaste mein'}>
                  {place.location_name ?? 'Raaste mein'}
                </span>
                <span aria-hidden="true" className="h-2.5 min-w-0 flex-1 rounded-full bg-canvas-hover">
                  <span className="block h-full rounded-full bg-action" style={{ width: `${share}%` }} />
                </span>
                <span className="w-[150px] shrink-0 text-right font-bold tabular-nums text-ink">
                  {formatRs(place.value)} <span className="font-medium text-ink-muted">({share > 0 && share < 1 ? '<1' : Math.round(share)}%)</span>
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function LineCell({ column, line }: { column: string; line: StockValueLine }) {
  switch (column) {
    case 'item':
      return (
        <DataCell title={line.item_name}>
          <span className="block truncate font-semibold text-ink">{line.item_name}</span>
          <span className="block truncate text-xs text-ink-muted">
            {line.item_code}
            {line.category_name ? ` · ${line.category_name}` : ''}
          </span>
        </DataCell>
      );
    case 'location':
      return <DataCell title={placeOf(line)}>{placeOf(line)}</DataCell>;
    case 'status':
      return (
        <DataCell>
          <Badge tone={STATUS_CHIP[line.status].tone}>{STATUS_CHIP[line.status].label}</Badge>
        </DataCell>
      );
    case 'quantity':
      return <DataCell numeric>{stockOf(line)}</DataCell>;
    case 'rate':
      return (
        <DataCell numeric>
          {line.unit_cost === null ? (
            <Badge tone="warning">Rate nahi</Badge>
          ) : (
            <>
              <span className="block">{rateOf(line)}</span>
              <span className="block text-xs text-ink-muted">{line.cost_source === 'AVERAGE' ? 'Average' : 'Default price'}</span>
            </>
          )}
        </DataCell>
      );
    case 'value':
      return (
        <DataCell numeric className="font-bold">
          {valueOf(line)}
        </DataCell>
      );
    default:
      return <DataCell numeric>{quantityOf(line[column as 'sold' | 'transferred' | 'adjusted' | 'wasted'])}</DataCell>;
  }
}
