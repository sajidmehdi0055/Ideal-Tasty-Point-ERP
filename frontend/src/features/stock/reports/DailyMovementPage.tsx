import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, NavLink, useSearchParams } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, formatTime, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import type { Item } from '../../items/types';
import { formatMoney } from '../../pos/money';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { ItemPicker } from '../ledger/ItemPicker';
import { LocationFilter } from '../ledger/LocationFilter';
import type { StockLocation } from '../types';
import { downloadDailyMovementCsv, downloadDayMovementCsv, getDailyMovement, getDayMovement } from './api';
import { periodDays, PERIODS, type Period } from './periods';
import { DAILY_MOVEMENT_PATH, DAY_MOVEMENT_PATH, describeReportError, PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type {
  DailyMovementFilters, DailyMovementGroup, DailyMovementReport, DailyMovementRow, DayMovementFilters, DayMovementReport, DayMovementRow, DayState,
  StockReportColumn,
} from './types';

/**
 * Daily movement (Mahir 6.3, docs/engineering/mahir-6.3-daily-movement-contract.md): "Ek item, har din"
 * `/stock/reports/daily-movement` and "Ek din, sab items" `/stock/reports/day-movement`. `stock.view` and `item.cost.view`
 * (the server checks the same). Every figure and the Rs total come from the server; this screen only hides a column that
 * is zero in every row and shows Ginti / adjust as one signed column (Q-A, PKQ-177). The CSV keeps every column.
 */
export function DailyMovementPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(DAILY_MOVEMENT_PATH)) return <NoAccess />;
  return <ItemDaysScreen />;
}

export function DayMovementPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(DAY_MOVEMENT_PATH)) return <NoAccess />;
  return <DayItemsScreen />;
}

function NoAccess() {
  return <NoAccessState title="You don't have access to Daily movement" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
}

const SEARCH_DEBOUNCE_MS = 300;

/** A shown column: one ledger column, or Ginti / adjust = adjust in − adjust out (signed). */
interface Column {
  id: string;
  label: string;
  value: (quantity: Record<StockReportColumn, string>) => number;
}
const plain = (id: StockReportColumn, label: string, sign = 1): Column => ({ id, label, value: q => sign * Number(q[id]) });
/** Design order: came in, then went out, then the counts; the zero-in-every-row ones are hidden. */
const MOVE_COLUMNS: Column[] = [
  plain('purchase', 'Khareed'),
  plain('production', 'Production'),
  plain('transfer_in', 'Aaya (transfer)'),
  plain('purchase_return', 'Wapsi'),
  plain('transfer_out', 'Gaya (transfer)'),
  plain('production_used', 'Production mein'),
  plain('sold', 'Bika'),
  plain('wasted', 'Zaya'),
  { id: 'adjust', label: 'Ginti / adjust', value: q => Math.round((Number(q.adjust_in) - Number(q.adjust_out)) * 1e6) / 1e6 },
];
const shownColumns = (rows: { quantity: Record<StockReportColumn, string> }[]) =>
  MOVE_COLUMNS.filter(column => rows.some(row => column.value(row.quantity) !== 0));

const quantityText = (value: number | string, zeroAsDash = true) => (zeroAsDash && Number(value) === 0 ? '–' : formatQuantity(value).text);
const moneyText = (value: string | null) => (value === null ? 'Rate nahi' : formatMoney(value));
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "14 Dec Sun" (a calendar day, Karachi). */
function dayLabel(day: string): { date: string; weekday: string } {
  const full = formatDate(`${day}T12:00:00+05:00`);
  return { date: full.split(' ').slice(0, 2).join(' '), weekday: WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]! };
}
const periodText = (row: DailyMovementRow) =>
  row.period_start === row.period_end ? `${dayLabel(row.period_start).date} ${dayLabel(row.period_start).weekday}` : `${dayLabel(row.period_start).date} – ${dayLabel(row.period_end).date}`;

function StateBadge({ state }: { state: DayState }) {
  return <Badge tone={state === 'TODAY' ? 'warning' : 'info'}>{state === 'TODAY' ? 'Aaj (khula)' : 'Band'}</Badge>;
}

/** The two views of Daily movement. */
function ViewSwitch() {
  const link = ({ isActive }: { isActive: boolean }) =>
    `rounded-control px-3 py-1.5 text-[13px] font-bold ${isActive ? 'bg-info-50 text-info-700' : 'text-ink-secondary hover:bg-canvas-hover'}`;
  return (
    <nav aria-label="Daily movement view" className="flex gap-1">
      <NavLink to={DAILY_MOVEMENT_PATH} end className={link}>
        Ek item, har din
      </NavLink>
      <NavLink to={DAY_MOVEMENT_PATH} end className={link}>
        Ek din, sab items
      </NavLink>
    </nav>
  );
}

const field = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
const head = 'border-b border-line bg-canvas-sunken px-3 py-2 text-right align-bottom text-[12px] font-bold text-ink-muted';
const headLeft = head.replace('text-right', 'text-left');
const cell = 'border-b border-line px-3 py-2.5 text-right';

/** A filter with its visible label, as in the design (the control keeps its own accessible name). */
function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span aria-hidden="true" className="text-xs font-semibold text-ink">
        {label}
      </span>
      {children}
    </div>
  );
}

function useLocations(): StockLocation[] {
  const [locations, setLocations] = useState<StockLocation[]>([]);
  useEffect(() => {
    let ignore = false;
    // A filter list that cannot be read stays at "all"; the report shows its own errors.
    listLocations().then(rows => { if (!ignore) setLocations(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);
  return locations;
}

type Load<Report> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: Report; readAt: string };

/** Asks the server again whenever the filters (the key) change; a late answer for older filters is dropped. */
function useReport<Filters, Report>(filters: Filters | null, read: (filters: Filters) => Promise<Report>): { load: Load<Report>; retry: () => void } {
  const key = filters === null ? null : JSON.stringify(filters);
  const [answer, setAnswer] = useState<{ key: string; load: Load<Report> } | null>(null);
  const [token, setToken] = useState(0);
  useEffect(() => {
    if (key === null) return undefined;
    let ignore = false;
    read(JSON.parse(key) as Filters).then(
      report => { if (!ignore) setAnswer({ key, load: { status: 'live', report, readAt: new Date().toISOString() } }); },
      (error: unknown) => { if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } }); },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, read]);
  return {
    load: answer && answer.key === key ? answer.load : { status: 'loading' },
    retry: () => {
      setAnswer(null);
      setToken(value => value + 1);
    },
  };
}

const GROUP_OPTIONS: { value: DailyMovementGroup; label: string }[] = [
  { value: 'DAY', label: 'Har din' },
  { value: 'WEEK', label: 'Har hafta' },
  { value: 'MONTH', label: 'Har mahina' },
];

function ItemDaysScreen() {
  const today = karachiToday();
  const [period, setPeriod] = useState<Period>('LAST_7');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [locationId, setLocationId] = useState('');
  const [item, setItem] = useState<Item | null>(null);
  const [group, setGroup] = useState<DailyMovementGroup>('DAY');
  const locations = useLocations();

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
  const filters = useMemo<DailyMovementFilters | null>(
    () =>
      item && !rangeError
        ? { item_id: item.id, location_id: locationId || undefined, date_from: days.from, date_to: days.to, group: group === 'DAY' ? undefined : group }
        : null,
    [item, rangeError, locationId, days.from, days.to, group],
  );
  const { load, retry } = useReport(filters, getDailyMovement);
  const live = load.status === 'live' && filters ? load : null;

  function choosePeriod(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      setFrom(days.from);
      setTo(days.to);
    }
    setPeriod(next);
  }

  const placeName = locations.find(location => location.id === locationId)?.name ?? 'Sab locations';
  const rangeText = rangeError ? '' : `${formatDate(`${days.from}T12:00:00+05:00`)} – ${formatDate(`${days.to}T12:00:00+05:00`)}`;
  const columns = live ? shownColumns(live.report.rows) : [];

  let body: ReactNode;
  if (!item) body = <EmptyState title="Item chunen" message="Ek item chunen: us ka har din ka opening, aamad, kharch aur closing nazar aayega." />;
  else if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading the daily movement…" rows={7} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load the daily movement" message={load.message} onRetry={retry} />;
  else body = <ItemDaysTable report={load.report} columns={columns} locationId={locationId} />;

  const printColumns: PrintColumn<DailyMovementRow>[] = [
    { label: 'Din', text: periodText },
    { label: 'Opening', numeric: true, text: row => quantityText(row.quantity.opening, false) },
    ...columns.map(column => ({ label: column.label, numeric: true, text: (row: DailyMovementRow) => quantityText(column.value(row.quantity)) })),
    { label: 'Closing', numeric: true, text: row => quantityText(row.quantity.closing, false) },
    { label: 'Closing Rs', numeric: true, text: row => moneyText(row.closing_value) },
    { label: 'Din', text: row => (row.state === 'TODAY' ? 'Aaj (khula)' : 'Band') },
  ];

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title="Daily movement"
          description="Ek item, ek jagah: har din ka opening, aamad, kharch aur closing. Pichle band din ka closing mehfooz rehta hai, is liye saal bhar ki report bhi jaldi khulti hai."
        />
        <ReportActions
          disabled={!live || !filters}
          download={() => downloadDailyMovementCsv(filters!)}
          print={{
            title: `Daily movement: ${live?.report.item.item_name ?? ''}`,
            about: [rangeText, placeName, GROUP_OPTIONS.find(option => option.value === group)!.label].join(' · '),
            table: live ? <PrintTable label="Daily movement print" columns={printColumns} rows={live.report.rows} /> : null,
          }}
        />
      </div>
      <ViewSwitch />
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-end gap-3">
          <Labeled label="Tareekh">
            <ToolbarSelect label="Tareekh" value={period} options={PERIODS.map(entry => ({ ...entry }))} onChange={choosePeriod} className="w-[160px]" />
          </Labeled>
          {period === 'CUSTOM' ? (
            <>
              <input type="date" aria-label="From day" value={from} max={today} onChange={event => setFrom(event.target.value)} className={field} />
              <input type="date" aria-label="To day" value={to} max={today} onChange={event => setTo(event.target.value)} className={field} />
            </>
          ) : null}
          <Labeled label="Location">
            <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
          </Labeled>
          {/* One line with the other filters (design): the picker's hint stays for screen readers only, the box is 36 px high like them. */}
          <div className="w-[300px] [&>div>p]:sr-only [&_input]:h-9 [&_input+svg]:top-2.5">
            <ItemPicker value={item} onChange={setItem} includeInactive />
          </div>
          <Labeled label="Dikhao">
            <ToolbarSelect label="Dikhao" value={group} options={GROUP_OPTIONS} onChange={setGroup} className="w-[150px]" />
          </Labeled>
        </div>
        {rangeError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {rangeError}
          </p>
        ) : null}
        {live ? (
          <p className="text-[12.5px] text-ink-muted">
            {live.report.item.item_name} ({live.report.item.item_code}) · {unitLabel(live.report.item.base_uom)} · {rangeText}, {formatTime(live.readAt)} par dekha.{' '}
            <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={retry}>
              Dobara load
            </button>
          </p>
        ) : null}
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Opening = pichle din ka closing. Closing Rs = us din (hafta / mahina: us ke aakhri din) ke akhir ka average rate, warna default price. “Band” din ka
        closing raat 12 baje ke baad mehfooz ho jata hai (din = calendar ka din); purane din mein koi entry baad mein darj ho to woh din dobara ginta hai. Sab
        locations ke jor mein andar ke transfer ek doosre ko kaat dete hain. Jo khana har din khali ho woh nahi dikhaya jata; CSV mein sab khane hain. Is report
        se koi stock nahi badalta.
      </p>
    </div>
  );
}

function ItemDaysTable({ report, columns, locationId }: { report: DailyMovementReport; columns: Column[]; locationId: string }) {
  return (
    <section aria-label="Daily movement list" className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
      <table className="w-full min-w-[960px] border-separate border-spacing-0 text-[13.5px] tabular-nums" aria-label="Daily stock movement">
        <thead>
          <tr>
            <th scope="col" className={headLeft}>Din</th>
            <th scope="col" className={head}>Opening</th>
            {columns.map(column => (
              <th key={column.id} scope="col" className={head}>
                {column.label}
              </th>
            ))}
            <th scope="col" className={head}>Closing</th>
            <th scope="col" className={head}>Closing Rs</th>
            <th scope="col" className={headLeft}>Din</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map(row => {
            const label = dayLabel(row.period_start);
            return (
              <tr key={row.period_start} data-testid={`day-${row.period_start}`} className="hover:bg-canvas-hover">
                <th scope="row" className="border-b border-line px-3 py-2.5 text-left font-bold text-ink">
                  {row.period_start === row.period_end ? (
                    <Link
                      to={`${DAY_MOVEMENT_PATH}?day=${row.period_start}${locationId ? `&location_id=${locationId}` : ''}`}
                      className="hover:text-info-700 hover:underline"
                      title="Is din ke sab items"
                    >
                      {label.date} <span className="font-medium text-ink-muted">{label.weekday}</span>
                    </Link>
                  ) : (
                    periodText(row)
                  )}
                </th>
                <td className={cell}>{quantityText(row.quantity.opening, false)}</td>
                {columns.map(column => (
                  <td key={column.id} className={cell}>
                    {quantityText(column.value(row.quantity))}
                  </td>
                ))}
                <td className={`${cell} font-extrabold`}>{quantityText(row.quantity.closing, false)}</td>
                <td className={`${cell} ${row.closing_value === null ? 'text-ink-muted' : ''}`}>{moneyText(row.closing_value)}</td>
                <td className="border-b border-line px-3 py-2.5 text-left">
                  <StateBadge state={row.state} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function DayItemsScreen() {
  const today = karachiToday();
  const [params] = useSearchParams();
  const asked = params.get('day') ?? '';
  const [day, setDay] = useState(isValidCalendarDate(asked) && asked <= today ? asked : today);
  const [locationId, setLocationId] = useState(params.get('location_id') ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const locations = useLocations();

  useEffect(() => {
    let ignore = false;
    listItemCategories().then(rows => { if (!ignore) setCategories(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  const dayError = !isValidCalendarDate(day) ? 'Din chunen.' : day > today ? 'Aane wala din nahi ho sakta.' : undefined;
  const filters = useMemo<DayMovementFilters | null>(
    () => (dayError ? null : { day, location_id: locationId || undefined, category_id: categoryId || undefined, search: typed || undefined }),
    [dayError, day, locationId, categoryId, typed],
  );
  const { load, retry } = useReport(filters, getDayMovement);
  const live = load.status === 'live' && filters ? load : null;
  const columns = live ? shownColumns(live.report.rows) : [];
  const placeName = locations.find(location => location.id === locationId)?.name ?? 'Sab locations';
  const dayText = dayError ? '' : formatDate(`${day}T12:00:00+05:00`);

  let body: ReactNode;
  if (dayError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading the day…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load the day" message={load.message} onRetry={retry} />;
  else if (load.report.rows.length === 0) body = <EmptyState title="Is din koi stock ya aamad-o-raft nahi" message="Din, location ya filter badlen." />;
  else body = <DayItemsTable report={load.report} columns={columns} />;

  const printColumns: PrintColumn<DayMovementRow>[] = [
    { label: 'Item', text: row => `${row.item_name} (${row.item_code})` },
    { label: 'Unit', text: row => unitLabel(row.base_uom) },
    { label: 'Opening', numeric: true, text: row => quantityText(row.quantity.opening, false) },
    ...columns.map(column => ({ label: column.label, numeric: true, text: (row: DayMovementRow) => quantityText(column.value(row.quantity)) })),
    { label: 'Closing', numeric: true, text: row => quantityText(row.quantity.closing, false) },
    { label: 'Closing Rs', numeric: true, text: row => moneyText(row.closing_value) },
  ];

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Daily movement" description="Ek din aur ek jagah ke sab items ka opening se closing tak." />
        <ReportActions
          disabled={!live || live.report.rows.length === 0 || !filters}
          download={() => downloadDayMovementCsv(filters!)}
          print={{
            title: 'Daily movement: ek din',
            about: [dayText, placeName, live?.report.state === 'TODAY' ? 'Aaj (khula)' : 'Band'].join(' · '),
            table: live ? (
              <PrintTable
                label="Day movement print"
                columns={printColumns}
                rows={live.report.rows}
                total={['Kul Rs', ...printColumns.slice(1, -1).map(() => ''), formatMoney(live.report.totals.closing_value)]}
              />
            ) : null,
          }}
        />
      </div>
      <ViewSwitch />
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-end gap-3">
          <Labeled label="Din">
            <input type="date" aria-label="Din" value={day} max={today} onChange={event => setDay(event.target.value)} className={field} />
          </Labeled>
          <Labeled label="Location">
            <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
          </Labeled>
          <Labeled label="Category">
            <ToolbarSelect
              label="Category"
              value={categoryId}
              options={[{ value: '', label: 'Category: Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
              onChange={setCategoryId}
              className="w-[160px]"
            />
          </Labeled>
          <Labeled label="Item">
            <SearchField label="Search item" placeholder="Naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[200px] [&_input]:h-9" />
          </Labeled>
          {live ? (
            <span className="pb-2">
              <StateBadge state={live.report.state} />
            </span>
          ) : null}
        </div>
        {dayError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {dayError}
          </p>
        ) : null}
        {live ? (
          <p className="text-[12.5px] text-ink-muted">
            {dayText} · {placeName}, {formatTime(live.readAt)} par dekha.{' '}
            <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={retry}>
              Dobara load
            </button>
          </p>
        ) : null}
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Woh items jin ki us din koi entry hai, ya jin ka opening ya closing sifar nahi. Closing Rs = us din ke akhir ka average rate, warna default price; Kul Rs
        mein sirf rate wale items. Sab locations ke jor mein andar ke transfer ek doosre ko kaat dete hain. Is report se koi stock nahi badalta.
      </p>
    </div>
  );
}

function DayItemsTable({ report, columns }: { report: DayMovementReport; columns: Column[] }) {
  return (
    <section aria-label="Day movement list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12.5px] text-ink-muted">
        <span>{plural(report.rows.length, 'item', 'items')}</span>
        {report.totals.no_rate_rows > 0 ? <span>{plural(report.totals.no_rate_rows, 'item', 'items')} bina rate: Kul Rs mein shamil nahi.</span> : null}
      </div>
      <div className="max-h-[max(360px,calc(100dvh-260px))] overflow-auto">
        <table className="w-full min-w-[900px] border-separate border-spacing-0 text-[13.5px] tabular-nums" aria-label="One day all items">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className={headLeft}>Item</th>
              <th scope="col" className={head}>Opening</th>
              {columns.map(column => (
                <th key={column.id} scope="col" className={head}>
                  {column.label}
                </th>
              ))}
              <th scope="col" className={head}>Closing</th>
              <th scope="col" className={head}>Closing Rs</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => (
              <tr key={row.item_id} data-testid={`item-${row.item_id}`} className="hover:bg-canvas-hover">
                <th scope="row" className="border-b border-line px-3 py-2.5 text-left font-bold text-ink">
                  <span className="block max-w-[240px] truncate">{row.item_name}</span>
                  <span className="block text-xs font-medium text-ink-muted">
                    {row.item_code} · {unitLabel(row.base_uom)}
                  </span>
                </th>
                <td className={cell}>{quantityText(row.quantity.opening, false)}</td>
                {columns.map(column => (
                  <td key={column.id} className={cell}>
                    {quantityText(column.value(row.quantity))}
                  </td>
                ))}
                <td className={`${cell} font-extrabold`}>{quantityText(row.quantity.closing, false)}</td>
                <td className={`${cell} ${row.closing_value === null ? 'text-ink-muted' : ''}`}>{moneyText(row.closing_value)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="day-total" className="bg-canvas-sunken font-extrabold">
              <th scope="row" className="px-3 py-2.5 text-left">
                Kul Rs
              </th>
              <td colSpan={columns.length + 2} />
              <td className="px-3 py-2.5 text-right">{formatMoney(report.totals.closing_value)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
