import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select, type BadgeTone } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { StockStatusBadge } from '../../items/components/PricesLevelsTab';
import { downloadLowStockCsv, getLowStock } from './api';
import { LOW_STOCK_PATH } from './paths';
import { PrintTable, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { LowStockFilters, LowStockReport, LowStockRow, LowStockShow, LowStockStatus } from './types';
import { useReport } from './use-report';

/**
 * Low stock `/stock/reports/low-stock` (Mahir 6.9, docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 6): items that are
 * out, low or due for an order, in the stores and in each kitchen. `stock.view`; "Order mein" only with `po.view`. The kitchen
 * notification opens it with `?place=<kitchen>`. Read only.
 */
export function LowStockPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(LOW_STOCK_PATH)) {
    return <NoAccessState title="You don't have access to Low stock" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <LowStockScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;
const SHOWS: { value: LowStockShow; label: string }[] = [
  { value: 'NEEDED', label: 'Khatam, kam aur order wale' },
  { value: 'OUT', label: 'Sirf khatam' },
  { value: 'LOW', label: 'Sirf kam' },
  { value: 'NO_LEVELS', label: 'Jin ke level nahi lage' },
];
const HAAL: Record<LowStockStatus, { label: string; tone: BadgeTone }> = {
  OUT: { label: 'Khatam', tone: 'danger' },
  LOW: { label: 'Kam', tone: 'warning' },
  REORDER: { label: 'Order karein', tone: 'info' },
  OK: { label: 'Theek', tone: 'success' },
  NO_LEVELS: { label: 'Level nahi laga', tone: 'neutral' },
};
const STORES = 'STORES';

const quantity = (value: string | null | undefined) => (value === null || value === undefined ? '–' : formatQuantity(value).text);
/** Nothing on order is a dash, as for a kitchen (D-5). */
const onOrder = (row: LowStockRow) => (Number(row.on_order ?? 0) === 0 ? '–' : quantity(row.on_order));

function LowStockScreen() {
  const canOrders = useCan()('po.view');
  const [params, setParams] = useSearchParams();
  const place = params.get('place') ?? '';
  const [show, setShow] = useState<LowStockShow>('NEEDED');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [places, setPlaces] = useState<LowStockReport['places']>([{ id: STORES, name: 'Stores' }]);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const filters: LowStockFilters = {
    place: place || undefined, show: show === 'NEEDED' ? undefined : show, category_id: categoryId || undefined, search: typed || undefined,
  };
  const { load, reload } = useReport(filters, getLowStock);
  const report = load.status === 'live' ? load.report : null;
  // The places the caller may see come with every answer; the last ones stay while a new answer is on its way.
  if (report && report.places !== places) setPlaces(report.places);

  useEffect(() => {
    let ignore = false;
    // A category list that cannot be read stays at "Sab"; the report shows its own errors.
    listItemCategories().then(rows => { if (!ignore) setCategories(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  const placeName = places.find(entry => entry.id === place)?.name;
  const about = [
    place ? (placeName ?? 'Chuni hui jagah') : 'Sab jagah',
    SHOWS.find(entry => entry.value === show)!.label,
    ...(categoryId ? [categories.find(category => category.id === categoryId)?.name ?? ''] : []),
    ...(typed ? [`“${typed}”`] : []),
  ].join(' · ');

  let body: ReactNode;
  if (load.status === 'loading') body = <LoadingState label="Low stock dekha ja raha hai…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Low stock nahi khul saki" message={load.message} onRetry={reload} />;
  else if (load.report.rows.length === 0) {
    body = show === 'NO_LEVELS'
      ? <EmptyState title="Har item ka level laga hua hai" message="Jagah ya filter badal kar dekhen." />
      : <EmptyState title="Yahan kuch kam nahi" message="Sirf un items ki khabar aati hai jin ke level lage hain: item ka tab “Qeemat aur levels”." />;
  } else body = <LowStockTable rows={load.report.rows} canOrders={canOrders} />;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Low stock" description="Jo items khatam, kam ya order karne ki had par hain, stores mein bhi aur har kitchen mein bhi." />
        <ReportActions
          disabled={!report || report.rows.length === 0}
          download={() => downloadLowStockCsv(filters)}
          print={{ title: 'Low stock', about, table: report ? <PrintTable label="Low stock print" columns={printColumns(canOrders)} rows={report.rows} /> : null }}
        />
      </div>
      <section aria-label="Filter" className="grid gap-3.5 rounded-card border border-line bg-canvas px-4 py-4 shadow-card sm:grid-cols-2 xl:grid-cols-4">
        <Select
          label="Jagah"
          value={place}
          options={[
            { value: '', label: 'Sab' },
            ...places.map(entry => ({ value: entry.id, label: entry.name })),
            ...(place && !placeName ? [{ value: place, label: 'Chuni hui jagah' }] : []),
          ]}
          onChange={event => setParams(event.target.value ? { place: event.target.value } : {}, { replace: true })}
        />
        <Select label="Dikhao" value={show} options={SHOWS} onChange={event => setShow(event.target.value as LowStockShow)} />
        <Select
          label="Category"
          value={categoryId}
          options={[{ value: '', label: 'Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
          onChange={event => setCategoryId(event.target.value)}
        />
        <Input label="Item" placeholder="Naam ya code" value={search} maxLength={100} onChange={event => setSearch(event.target.value)} />
      </section>
      {report ? <Cards counts={report.counts} /> : null}
      {body}
      {report ? (
        <p className="text-[12.5px] text-ink-muted">
          {formatDateTime(report.as_at)} ka stock.{' '}
          <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={reload}>
            Dobara load
          </button>
        </p>
      ) : null}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Stores = sab stores ka kul stock. Kitchen = us kitchen ka apna stock (us ke freezer samet) aur apna level.
        {canOrders ? ' Order mein = jo PO bhej diya magar maal abhi nahi aaya; yeh sirf dikhaya hai, ghataya nahi.' : ''} Aur chahiye = max (max na ho to reorder) − stock.
      </p>
    </div>
  );
}

function Cards({ counts }: { counts: LowStockReport['counts'] }) {
  const cards = [
    { title: 'Khatam', value: counts.out, note: 'item, har jagah alag gina' },
    { title: 'Kam', value: counts.low, note: 'alert level se neeche' },
    { title: 'Order karein', value: counts.reorder, note: 'reorder level par' },
    { title: 'Level nahi lage', value: counts.no_levels, note: 'items: in ki khabar system nahi de sakta' },
  ];
  return (
    <section aria-label="Khulasa" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(card => (
        <div key={card.title} className="flex flex-col gap-1 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
          <h2 className="text-[13px] font-bold text-ink-secondary">{card.title}</h2>
          <p className="text-[26px] leading-tight font-extrabold tabular-nums text-ink" data-testid={`low-card-${card.title}`}>
            {card.value}
          </p>
          <p className="text-[12.5px] text-ink-muted">{card.note}</p>
        </div>
      ))}
    </section>
  );
}

const HEAD = 'border-b border-line-strong bg-canvas-sunken px-3 py-2 align-bottom text-[12px] font-bold text-ink-muted';
const CELL = 'border-b border-line px-3 py-2.5';

function LowStockTable({ rows, canOrders }: { rows: LowStockRow[]; canOrders: boolean }) {
  const numbers: { label: string; text: (row: LowStockRow) => string; strong?: boolean }[] = [
    { label: 'Stock', text: row => quantity(row.stock), strong: true },
    { label: 'Alert', text: row => quantity(row.alert_qty) },
    { label: 'Reorder', text: row => quantity(row.reorder_qty) },
    { label: 'Max', text: row => quantity(row.max_qty) },
    ...(canOrders ? [{ label: 'Order mein', text: onOrder }] : []),
    { label: 'Aur chahiye', text: row => quantity(row.suggested_qty), strong: true },
  ];
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
      <table aria-label="Low stock" className="w-full min-w-[980px] border-separate border-spacing-0 text-left text-[13px] tabular-nums">
        <thead>
          <tr>
            {['Item', 'Jagah', 'Category'].map(label => <th key={label} scope="col" className={HEAD}>{label}</th>)}
            {numbers.map(column => <th key={column.label} scope="col" className={`${HEAD} text-right`}>{column.label}</th>)}
            <th scope="col" className={HEAD}>Haal</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={`${row.item_id}:${row.place.id}`} data-testid={`low-${row.item_code}-${row.place.id}`}>
              <th scope="row" className={`${CELL} font-bold text-ink`}>
                {row.item_name}
                <span className="block text-[12px] font-medium text-ink-muted">
                  {unitLabel(row.base_uom)} · {row.item_code}
                </span>
              </th>
              <td className={`${CELL} font-bold`}>{row.place.name}</td>
              <td className={CELL}>{row.category_name ?? '–'}</td>
              {numbers.map(column => (
                <td key={column.label} className={`${CELL} whitespace-nowrap text-right ${column.strong ? 'font-extrabold' : ''}`}>{column.text(row)}</td>
              ))}
              <td className={CELL}><StockStatusBadge status={row.status} shown={HAAL[row.status]} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const printColumns = (canOrders: boolean): PrintColumn<LowStockRow>[] => [
  { label: 'Item', text: row => `${row.item_name} (${unitLabel(row.base_uom)})` },
  { label: 'Jagah', text: row => row.place.name },
  { label: 'Category', text: row => row.category_name ?? '–' },
  { label: 'Stock', numeric: true, text: row => quantity(row.stock) },
  { label: 'Alert', numeric: true, text: row => quantity(row.alert_qty) },
  { label: 'Reorder', numeric: true, text: row => quantity(row.reorder_qty) },
  { label: 'Max', numeric: true, text: row => quantity(row.max_qty) },
  ...(canOrders ? [{ label: 'Order mein', numeric: true, text: onOrder }] : []),
  { label: 'Aur chahiye', numeric: true, text: row => quantity(row.suggested_qty) },
  { label: 'Haal', text: row => HAAL[row.status].label },
];
