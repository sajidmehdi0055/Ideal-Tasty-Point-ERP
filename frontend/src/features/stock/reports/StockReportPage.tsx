import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Checkbox, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, formatTime, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { formatMoney } from '../../pos/money';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { LocationFilter } from '../ledger/LocationFilter';
import type { StockLocation } from '../types';
import { downloadStockReportCsv, getStockReport } from './api';
import { periodDays, PERIODS, type Period } from './periods';
import { describeReportError, PrintTable, ReportActions, ReportTabs, STOCK_REPORT_PATH, useCanOpenReport, type PrintColumn } from './shared';
import { STOCK_REPORT_COLUMNS, type ItemType, type StockReport, type StockReportColumn, type StockReportFilters, type StockReportRow } from './types';

/**
 * Stock report `/stock/reports/stock-report` (Mahir 6.2, docs/engineering/mahir-6.2-stock-report-contract.md 3): per item (or item and
 * location) the opening, what came in, what went out and the closing of a range of calendar days, in quantity or in Rs at the rate of
 * the range's end. `stock.view` and `item.cost.view`. All figures and totals come from the server.
 */
export function StockReportPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(STOCK_REPORT_PATH)) {
    return <NoAccessState title="You don't have access to the Stock report" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <StockReportScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;

/** The column groups of the design: opening, came in (+), went out (−), closing. */
const GROUPS: { label: string; tone: string; columns: { id: StockReportColumn; label: string }[] }[] = [
  { label: '', tone: 'bg-canvas-sunken', columns: [{ id: 'opening', label: 'Opening' }] },
  {
    label: 'Aaya (+)',
    tone: 'bg-success-50',
    columns: [
      { id: 'purchase', label: 'Khareed' },
      { id: 'production', label: 'Production' },
      { id: 'transfer_in', label: 'Transfer' },
      { id: 'adjust_in', label: 'Adjust / ginti' },
    ],
  },
  {
    label: 'Gaya (−)',
    tone: 'bg-danger-50',
    columns: [
      { id: 'purchase_return', label: 'Wapsi' },
      { id: 'transfer_out', label: 'Transfer' },
      { id: 'production_used', label: 'Production mein' },
      { id: 'sold', label: 'Bika' },
      { id: 'wasted', label: 'Zaya' },
      { id: 'adjust_out', label: 'Adjust / ginti' },
    ],
  },
  { label: '', tone: 'bg-info-50', columns: [{ id: 'closing', label: 'Closing' }] },
];
const LABEL: Record<StockReportColumn, string> = Object.fromEntries(
  GROUPS.flatMap(group => group.columns.map(column => [column.id, group.label ? `${group.label.split(' ')[0]}: ${column.label}` : column.label])),
) as Record<StockReportColumn, string>;
const TONE: Record<StockReportColumn, string> = Object.fromEntries(GROUPS.flatMap(group => group.columns.map(column => [column.id, group.tone]))) as Record<
  StockReportColumn,
  string
>;

type Report = 'ITEM' | 'LOCATION' | 'CLOSING';
const REPORT_OPTIONS: { value: Report; label: string }[] = [
  { value: 'ITEM', label: 'Report: Item wise' },
  { value: 'LOCATION', label: 'Report: Location wise' },
  { value: 'CLOSING', label: 'Report: Sirf closing' },
];
const TYPE_OPTIONS: { value: ItemType | ''; label: string }[] = [
  { value: '', label: 'Item ki qism: Sab' },
  { value: 'RAW_MATERIAL', label: 'Kacha maal' },
  { value: 'WIP_SEMI_FINISHED', label: 'Tayyar cheez (batch)' },
  { value: 'FINISHED_SELLING_PRODUCT', label: 'Tayyar bikne wali' },
  { value: 'DIRECT_PURCHASE_SALE', label: 'Khareed kar bechne wali' },
];

const quantityText = (value: string, zeroAsDash = true) => (zeroAsDash && Number(value) === 0 ? '–' : formatQuantity(value).text);
const moneyText = (value: string | undefined, zeroAsDash = true) => (value === undefined ? '–' : zeroAsDash && Number(value) === 0 ? '–' : formatMoney(value));
const rowKey = (row: StockReportRow) => `${row.item_id}:${row.location_id ?? 'all'}`;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: StockReport; readAt: string };

function StockReportScreen() {
  const today = karachiToday();
  const [period, setPeriod] = useState<Period>('THIS_MONTH');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState<Report>('ITEM');
  const [locationId, setLocationId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [itemType, setItemType] = useState<ItemType | ''>('');
  const [search, setSearch] = useState('');
  const [idle, setIdle] = useState(false);
  const [inRs, setInRs] = useState(false);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const days = period === 'CUSTOM' ? { from, to } : periodDays(period, today);
  const rangeError =
    period !== 'CUSTOM'
      ? undefined
      : !isValidCalendarDate(from) || !isValidCalendarDate(to)
        ? 'Dono din chunen.'
        : from > to
          ? 'Pehla din aakhri din ke baad nahi ho sakta.'
          : to > today
            ? 'Aane wala din nahi ho sakta.'
            : (Date.parse(to) - Date.parse(from)) / 86_400_000 >= 366
              ? 'Zyada se zyada 366 din.'
              : undefined;
  const filters = useMemo<StockReportFilters>(
    () => ({
      date_from: days.from,
      date_to: days.to,
      view: report === 'LOCATION' ? 'LOCATION' : undefined,
      location_id: locationId || undefined,
      category_id: categoryId || undefined,
      item_type: itemType || undefined,
      search: typed || undefined,
      include_idle: idle ? 'true' : undefined,
    }),
    [days.from, days.to, report, locationId, categoryId, itemType, typed, idle],
  );
  const key = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    // A filter list that cannot be read stays at "all"; the report shows its own errors.
    listLocations().then(rows => { if (!ignore) setLocations(rows); }, () => {});
    listItemCategories().then(rows => { if (!ignore) setCategories(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (rangeError) return undefined;
    let ignore = false;
    getStockReport(JSON.parse(key) as StockReportFilters).then(
      value => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report: value, readAt: new Date().toISOString() } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, rangeError]);

  function choosePeriod(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      setFrom(days.from);
      setTo(days.to);
    }
    setPeriod(next);
  }

  const load: Load = answer && answer.key === key && !rangeError ? answer.load : { status: 'loading' };
  const live = load.status === 'live' ? load : null;
  const columns: StockReportColumn[] = report === 'CLOSING' ? ['opening', 'closing'] : [...STOCK_REPORT_COLUMNS];
  const placeName = locations.find(location => location.id === locationId)?.name ?? 'Sab locations';
  const rangeText = rangeError ? '' : `${formatDate(`${days.from}T12:00:00+05:00`)} – ${formatDate(`${days.to}T12:00:00+05:00`)}`;

  let body: ReactNode;
  if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading the stock report…" rows={6} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load the stock report"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else if (load.report.rows.length === 0) {
    body = <EmptyState title="Is arse mein koi aamad-o-raft nahi" message="Tareekh ya filter badlen, ya “Bina aamad-o-raft wale items bhi” chunen." />;
  } else {
    body = <ReportTable report={load.report} columns={columns} inRs={inRs} byLocation={report === 'LOCATION'} />;
  }

  const printColumns: PrintColumn<StockReportRow>[] = [
    { label: 'Item', text: row => `${row.item_name} (${row.item_code})` },
    ...(report === 'LOCATION' ? [{ label: 'Location', text: (row: StockReportRow) => row.location_name ?? '' }] : []),
    { label: 'Unit', text: row => unitLabel(row.base_uom) },
    ...columns.map(column => ({
      label: LABEL[column],
      numeric: true,
      text: (row: StockReportRow) => (inRs ? moneyText(row.value?.[column]) : quantityText(row.quantity[column])),
    })),
    inRs
      ? { label: 'Rate (Rs)', numeric: true, text: (row: StockReportRow) => (row.unit_cost ? formatQuantity(row.unit_cost).text : 'Rate nahi') }
      : { label: 'Raaste mein', numeric: true, text: (row: StockReportRow) => quantityText(row.in_transit) },
  ];
  const printTotal =
    inRs && live?.report.totals
      ? ['Kul (Rs)', ...(report === 'LOCATION' ? [''] : []), '', ...columns.map(column => formatMoney(live.report.totals!.value[column])), '']
      : undefined;

  const field = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Stock report" description="Har item ka opening, kya aaya, kya gaya, aur closing. Opening + aaya − gaya = closing." />
        <ReportActions
          disabled={!live || live.report.rows.length === 0}
          download={() => downloadStockReportCsv(filters)}
          print={{
            title: 'Stock report',
            about: [rangeText, placeName, inRs ? 'Rs mein' : 'Miqdar mein', REPORT_OPTIONS.find(option => option.value === report)!.label.replace('Report: ', '')].join(' · '),
            table: live ? <PrintTable label="Stock report print" columns={printColumns} rows={live.report.rows} total={printTotal} /> : null,
          }}
        />
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-center gap-3">
          <ToolbarSelect label="Period" value={period} options={PERIODS.map(entry => ({ ...entry }))} onChange={choosePeriod} className="w-[160px]" />
          {period === 'CUSTOM' ? (
            <>
              <input type="date" aria-label="From day" value={from} max={today} onChange={event => setFrom(event.target.value)} className={field} />
              <input type="date" aria-label="To day" value={to} max={today} onChange={event => setTo(event.target.value)} className={field} />
            </>
          ) : null}
          <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
          <ToolbarSelect label="Report" value={report} options={REPORT_OPTIONS} onChange={setReport} className="w-[190px]" />
          <ToolbarSelect label="Category" value={categoryId} options={[{ value: '', label: 'Category: Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]} onChange={setCategoryId} className="w-[160px]" />
          <ToolbarSelect label="Item ki qism" value={itemType} options={TYPE_OPTIONS} onChange={setItemType} className="w-[190px]" />
          <SearchField label="Search item" placeholder="Item ka naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[200px]" />
          <ToolbarSelect
            label="Dikhao"
            value={inRs ? 'RS' : 'QTY'}
            options={[
              { value: 'QTY', label: 'Dikhao: Miqdar' },
              { value: 'RS', label: 'Dikhao: Rs' },
            ]}
            onChange={value => setInRs(value === 'RS')}
            className="w-[150px]"
          />
        </div>
        {rangeError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {rangeError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox label="Bina aamad-o-raft wale items bhi dikhao" checked={idle} onChange={setIdle} />
          {live ? (
            <p className="text-[12.5px] text-ink-muted">
              {rangeText}, {formatTime(live.readAt)} par dekha.{' '}
              <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={() => setToken(value => value + 1)}>
                Dobara load
              </button>
            </p>
          ) : null}
        </div>
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Din = calendar ka din, raat 12 se 12. Rs = miqdar × aakhri din ke aakhir ka rate (average, warna default price); har khana alag round hota hai, is liye
        Rs ke jor mein kuch paise ka farq ho sakta hai. “Adjust / ginti” mein haath se kiya adjustment, opening entry aur roz ki ginti ka farq aate hain. Sab
        locations ke jor mein andar ke transfer ek doosre ko kaat dete hain; sirf raaste mein pare maal ka farq transfer mein nazar aata hai. Location wise ya
        ek location chunne par har transfer nazar aata hai. Physical closing aur variance Daily variance (6.6) ke saath aayenge.
      </p>
    </div>
  );
}

function ReportTable({ report, columns, inRs, byLocation }: { report: StockReport; columns: StockReportColumn[]; inRs: boolean; byLocation: boolean }) {
  const groups = GROUPS.map(group => ({ ...group, columns: group.columns.filter(column => columns.includes(column.id)) })).filter(group => group.columns.length > 0);
  const head = 'border-b border-line px-3 py-2 text-right align-bottom text-[11.5px] font-semibold text-ink-muted';
  const totals = report.totals;
  return (
    <section aria-label="Stock report list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12.5px] text-ink-muted">
        <span>{plural(report.rows.length, 'row', 'rows')}</span>
        {inRs && totals && totals.no_rate_rows > 0 ? <span>{plural(totals.no_rate_rows, 'item', 'items')} bina rate: Rs mein “–”, kul mein shamil nahi.</span> : null}
      </div>
      <div className="max-h-[max(360px,calc(100dvh-260px))] overflow-auto">
        <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label="Stock report">
          <thead className="sticky top-0 z-10 bg-canvas">
            <tr>
              <th scope="col" className={`${head.replace('text-right', 'text-left')} sticky left-0 z-20 bg-canvas`}>
                Item
              </th>
              {byLocation ? (
                <th scope="col" className={head.replace('text-right', 'text-left')}>
                  Location
                </th>
              ) : null}
              {groups.flatMap(group =>
                group.columns.map(column => (
                  <th key={column.id} scope="col" className={`${head} ${group.tone}`}>
                    {group.label ? <span className="block text-[10.5px] font-medium">{group.label}</span> : null}
                    <span className="font-bold text-ink-secondary">{column.label}</span>
                  </th>
                )),
              )}
              <th scope="col" className={head}>
                {inRs ? 'Rate (Rs)' : 'Raaste mein'}
              </th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => (
              <tr key={rowKey(row)} data-testid={`stock-${rowKey(row)}`} className="hover:bg-canvas-hover">
                <th scope="row" className="sticky left-0 border-b border-line bg-canvas px-3 py-2 text-left font-semibold text-ink">
                  <span className="block max-w-[200px] truncate">{row.item_name}</span>
                  <span className="block text-xs font-medium text-ink-muted">
                    {row.item_code} · {unitLabel(row.base_uom)}
                  </span>
                </th>
                {byLocation ? <td className="border-b border-line px-3 py-2 text-ink">{row.location_name}</td> : null}
                {columns.map(column => (
                  <td key={column} className={`border-b border-line px-3 py-2 text-right ${column === 'closing' ? `${TONE.closing} font-extrabold` : ''}`}>
                    {inRs ? moneyText(row.value?.[column], column !== 'closing') : quantityText(row.quantity[column], column !== 'closing')}
                  </td>
                ))}
                <td className="border-b border-line px-3 py-2 text-right text-ink-secondary">
                  {inRs ? (row.unit_cost ? formatQuantity(row.unit_cost).text : 'Rate nahi') : quantityText(row.in_transit)}
                </td>
              </tr>
            ))}
          </tbody>
          {inRs && totals ? (
            <tfoot>
              <tr data-testid="stock-total" className="bg-canvas-sunken font-extrabold">
                <th scope="row" className="sticky left-0 bg-canvas-sunken px-3 py-2 text-left">
                  Kul (Rs)
                </th>
                {byLocation ? <td /> : null}
                {columns.map(column => (
                  <td key={column} className="px-3 py-2 text-right">
                    {formatMoney(totals.value[column])}
                  </td>
                ))}
                <td />
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}
