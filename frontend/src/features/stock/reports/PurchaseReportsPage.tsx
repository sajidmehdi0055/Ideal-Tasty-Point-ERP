import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, formatTime, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useDebouncedValue } from '../../../lib/paging';
import { listItemCategories } from '../../catalog-settings/categories/api';
import { formatMoney, formatRs } from '../../pos/money';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { LocationFilter } from '../ledger/LocationFilter';
import { listSuppliers } from '../receiving/api';
import type { StockLocation } from '../types';
import { downloadPurchaseReportCsv, getPurchaseReport } from './api';
import { usePeriod } from './periods';
import { describeReportError, PeriodFields, PrintTable, PURCHASE_REPORTS_PATH, ReportActions, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { PurchaseDayRow, PurchaseItemRow, PurchaseReport, PurchaseReportFilters, PurchaseReportView, PurchaseSupplierRow, PurchaseTotals } from './types';

/**
 * Purchase reports `/stock/reports/purchases` (Mahir 6.7, docs/engineering/mahir-6.7-purchase-reports-contract.md 3): what was bought and
 * returned in a range of calendar days, Item wise, Supplier wise or Date wise. `receipt.view` and `purchase.view`, as the Purchase bills
 * list. Read only; every figure and total comes from the server.
 */
export function PurchaseReportsPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(PURCHASE_REPORTS_PATH)) {
    return <NoAccessState title="You don't have access to the Purchase reports" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PurchaseReportsScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;

const VIEWS: { value: PurchaseReportView; label: string; about: string }[] = [
  { value: 'ITEM', label: 'Item wise', about: 'Kis item par, kis supplier se, kis din kitna khareeda. Bills Purchase bills page par hain; yahan un ka jor.' },
  { value: 'SUPPLIER', label: 'Supplier wise', about: 'Har supplier se kaunse items kitne khareede.' },
  { value: 'DATE', label: 'Date wise', about: 'Har din kitne bills aur kitni raqam: items, discount, tax, kiraya aur wapsi.' },
];

/** Rs as in the design ("50,460"; a minus keeps its sign); zero as "–" unless asked otherwise. */
const rs = (value: string, zeroAsDash = true): string => {
  if (zeroAsDash && Number(value) === 0) return '–';
  return value.startsWith('-') ? `-${formatMoney(value.slice(1))}` : formatMoney(value);
};
const RATE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A rate per base unit with two decimals ("917.45"); none = "–". */
const rateText = (value: string | null): string => (value === null ? '–' : RATE.format(Number(value)));
const quantityText = (value: string) => (Number(value) === 0 ? '–' : formatQuantity(value).text);
const dayText = (day: string) => formatDate(`${day}T12:00:00+05:00`);

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: PurchaseReport; readAt: string };

function PurchaseReportsScreen() {
  const period = usePeriod(karachiToday());
  const { days, rangeError } = period;
  const [view, setView] = useState<PurchaseReportView>('ITEM');
  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);

  const filters = useMemo<PurchaseReportFilters>(
    () => ({
      date_from: days.from,
      date_to: days.to,
      view: view === 'ITEM' ? undefined : view,
      supplier_id: supplierId || undefined,
      location_id: locationId || undefined,
      category_id: categoryId || undefined,
      search: typed || undefined,
    }),
    [days.from, days.to, view, supplierId, locationId, categoryId, typed],
  );
  const key = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    // A filter list that cannot be read stays at "all"; the report shows its own errors.
    listSuppliers().then(rows => { if (!ignore) setSuppliers(rows); }, () => {});
    listLocations().then(rows => { if (!ignore) setLocations(rows); }, () => {});
    listItemCategories().then(rows => { if (!ignore) setCategories(rows); }, () => {});
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (rangeError) return undefined;
    let ignore = false;
    getPurchaseReport(JSON.parse(key) as PurchaseReportFilters).then(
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

  const load: Load = answer && answer.key === key && !rangeError ? answer.load : { status: 'loading' };
  const live = load.status === 'live' ? load : null;
  const rangeText = rangeError ? '' : `${dayText(days.from)} – ${dayText(days.to)}`;
  const chosen = VIEWS.find(entry => entry.value === view)!;
  const about = [
    rangeText,
    suppliers.find(supplier => supplier.id === supplierId)?.name ?? 'Sab suppliers',
    locations.find(location => location.id === locationId)?.name ?? 'Sab locations',
    chosen.label,
  ].join(' · ');

  let body: ReactNode;
  if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading the purchase report…" rows={6} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load the purchase report"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else if (load.report.rows.length === 0) {
    body = <EmptyState title="Is arse mein koi khareed ya wapsi nahi" message="Tareekh ya filter badlen." />;
  } else {
    const report = load.report;
    body =
      report.view === 'ITEM' ? (
        <>
          <Cards totals={report.totals} />
          <ItemTable rows={report.rows} totals={report.totals} />
        </>
      ) : report.view === 'SUPPLIER' ? (
        <SupplierTable rows={report.rows} totals={report.totals} />
      ) : (
        <DayTable rows={report.rows} totals={report.totals} />
      );
  }

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Purchase reports" description={chosen.about} />
        <ReportActions
          disabled={!live || live.report.rows.length === 0}
          download={() => downloadPurchaseReportCsv(filters)}
          print={{ title: `Purchase reports: ${chosen.label}`, about, table: live ? <PrintReport report={live.report} /> : null }}
        />
      </div>
      <div role="group" aria-label="Report" className="flex flex-wrap gap-2">
        {VIEWS.map(entry => (
          <button
            key={entry.value}
            type="button"
            aria-pressed={view === entry.value}
            onClick={() => setView(entry.value)}
            className={`min-h-9 rounded-full border px-4 text-[13.5px] font-bold ${
              view === entry.value ? 'border-action bg-action text-white' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-center gap-3">
          <PeriodFields state={period} />
          <ToolbarSelect
            label="Supplier"
            value={supplierId}
            options={[{ value: '', label: 'Sab suppliers' }, ...suppliers.map(supplier => ({ value: supplier.id, label: supplier.name }))]}
            onChange={setSupplierId}
            className="w-[190px]"
          />
          <LocationFilter locations={locations} value={locationId} onChange={setLocationId} className="h-9 w-[200px]" />
          <ToolbarSelect
            label="Category"
            value={categoryId}
            options={[{ value: '', label: 'Category: Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
            onChange={setCategoryId}
            className="w-[160px]"
          />
          <SearchField label="Item" placeholder="Naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[200px]" />
        </div>
        {rangeError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {rangeError}
          </p>
        ) : null}
        {live ? (
          <p className="text-[12.5px] text-ink-muted">
            {rangeText}, {formatTime(live.readAt)} par dekha.{' '}
            <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={() => setToken(value => value + 1)}>
              Dobara load
            </button>
          </p>
        ) : null}
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        {view === 'DATE'
          ? 'Bill total = items − discount + tax + kiraya. Wapsi us din ginti hai jis din darj hui (wapsi ki raqam discount aur tax ke baad). Category ya item chunne par bill ka discount, tax aur kiraya sirf un items ka hissa hai. Kitna ada hua aur kitna baqi hai, yeh Supplier ledger (4.4) dikhata hai.'
          : 'Rs = bill ki line ki raqam (rate × packs); discount, tax aur kiraya bill par hote hain, is liye woh Date wise mein nazar aate hain. Ausat rate = Rs khareed ÷ khareeda (base unit). Din = calendar ka din. Wapsi us din ginti hai jis din darj hui. Har raqam poori jor kar aakhir mein round hoti hai, is liye jor mein kuch paise ka farq ho sakta hai.'}
      </p>
    </div>
  );
}

function Cards({ totals }: { totals: PurchaseTotals }) {
  const cards = [
    { title: 'Kul khareed', value: formatRs(totals.bought_value), note: `${plural(totals.receipts, 'bill', 'bills')}, ${plural(totals.suppliers, 'supplier', 'suppliers')}` },
    { title: 'Wapsi', value: formatRs(totals.returned_value), note: plural(totals.returns, 'return', 'returns') },
    { title: 'Bills', value: String(totals.receipts), note: 'Har goods receipt ek bill' },
    { title: 'Net khareed − wapsi', value: formatRs(totals.net_value), note: 'Supplier ka baqaya: Supplier ledger (4.4)' },
  ];
  return (
    <section aria-label="Khulasa" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(card => (
        <div key={card.title} className="flex flex-col gap-1 rounded-card border border-line bg-canvas px-5 py-4 shadow-card">
          <h2 className="text-[12.5px] font-semibold text-ink-muted">{card.title}</h2>
          <p className="text-[26px] leading-tight font-extrabold tabular-nums text-ink" data-testid={`purchase-card-${card.title}`}>
            {card.value}
          </p>
          <p className="text-[12.5px] text-ink-muted">{card.note}</p>
        </div>
      ))}
    </section>
  );
}

const HEAD = 'border-b border-line bg-canvas-sunken px-3 py-2 text-right align-bottom text-[12px] font-bold text-ink-muted';
const HEAD_LEFT = HEAD.replace('text-right', 'text-left');
const CELL = 'border-b border-line px-3 py-2 text-right';
const FOOT = 'bg-canvas-sunken px-3 py-2 text-right font-extrabold';

function TableBox({ label, count, children }: { label: string; count: string; children: ReactNode }) {
  return (
    <section aria-label={`${label} list`} className="rounded-card border border-line bg-canvas shadow-card">
      <div className="px-4 py-3 text-[12.5px] text-ink-muted">{count}</div>
      <div className="max-h-[max(360px,calc(100dvh-260px))] overflow-auto">
        <table className="w-full min-w-[1000px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label={label}>
          {children}
        </table>
      </div>
    </section>
  );
}

function ItemName({ name, code, unit }: { name: string; code: string; unit: string }) {
  return (
    <>
      <span className="block max-w-[220px] truncate">{name}</span>
      <span className="block text-xs font-medium text-ink-muted">
        {code} · {unitLabel(unit)}
      </span>
    </>
  );
}

function ItemTable({ rows, totals }: { rows: PurchaseItemRow[]; totals: PurchaseTotals }) {
  return (
    <TableBox label="Item wise purchases" count={plural(rows.length, 'item', 'items')}>
      <thead className="sticky top-0 z-10">
        <tr>
          <th scope="col" className={HEAD_LEFT}>Item</th>
          {['Khareeda', 'Wapas kiya', 'Rs khareed', 'Rs wapsi', 'Net Rs', 'Ausat rate', 'Kam – zyada rate', 'Bills', 'Suppliers'].map(label => (
            <th key={label} scope="col" className={HEAD}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.item_id} data-testid={`purchase-item-${row.item_id}`} className="hover:bg-canvas-hover">
            <th scope="row" className="border-b border-line px-3 py-2 text-left font-semibold text-ink">
              <ItemName name={row.item_name} code={row.item_code} unit={row.base_uom} />
            </th>
            <td className={CELL}>{quantityText(row.bought_quantity)}</td>
            <td className={CELL}>{quantityText(row.returned_quantity)}</td>
            <td className={CELL}>{rs(row.bought_value)}</td>
            <td className={CELL}>{rs(row.returned_value)}</td>
            <td className={`${CELL} font-extrabold`}>{rs(row.net_value)}</td>
            <td className={CELL}>{rateText(row.average_rate)}</td>
            <td className={CELL}>{row.lowest_rate === null ? '–' : `${rateText(row.lowest_rate)} – ${rateText(row.highest_rate)}`}</td>
            <td className={CELL}>{row.receipts}</td>
            <td className={CELL}>{row.suppliers}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr data-testid="purchase-total">
          <th scope="row" className={`${FOOT} text-left`}>
            Kul
          </th>
          <td className={FOOT} />
          <td className={FOOT} />
          <td className={FOOT}>{rs(totals.bought_value, false)}</td>
          <td className={FOOT}>{rs(totals.returned_value, false)}</td>
          <td className={FOOT}>{rs(totals.net_value, false)}</td>
          <td className={FOOT} />
          <td className={FOOT} />
          <td className={FOOT}>{totals.receipts}</td>
          <td className={FOOT} />
        </tr>
      </tfoot>
    </TableBox>
  );
}

function SupplierTable({ rows, totals }: { rows: PurchaseSupplierRow[]; totals: PurchaseTotals }) {
  return (
    <TableBox label="Supplier wise purchases" count={plural(rows.length, 'supplier', 'suppliers')}>
      <thead className="sticky top-0 z-10">
        <tr>
          <th scope="col" className={HEAD_LEFT}>Supplier / item</th>
          <th scope="col" className={HEAD_LEFT}>Unit</th>
          {['Khareeda', 'Ausat rate', 'Rs khareed', 'Rs wapsi', 'Net Rs'].map(label => (
            <th key={label} scope="col" className={HEAD}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(supplier => (
          <Fragment key={supplier.supplier_id}>
            <tr data-testid={`purchase-supplier-${supplier.supplier_id}`} className="bg-canvas-sunken/60">
              <th scope="row" colSpan={4} className="border-b border-line px-3 py-2 text-left font-extrabold text-ink">
                {supplier.supplier_name}
              </th>
              <td className={`${CELL} font-bold`}>{rs(supplier.bought_value)}</td>
              <td className={`${CELL} font-bold`}>{rs(supplier.returned_value)}</td>
              <td className={`${CELL} font-extrabold`}>{rs(supplier.net_value)}</td>
            </tr>
            {supplier.items.map(item => (
              <tr key={item.item_id} data-testid={`purchase-supplier-${supplier.supplier_id}-${item.item_id}`} className="hover:bg-canvas-hover">
                <th scope="row" className="border-b border-line py-2 pr-3 pl-7 text-left font-medium text-ink">
                  {item.item_name} <span className="text-xs text-ink-muted">{item.item_code}</span>
                </th>
                <td className="border-b border-line px-3 py-2 text-ink-secondary">{unitLabel(item.base_uom)}</td>
                <td className={CELL}>{quantityText(item.bought_quantity)}</td>
                <td className={CELL}>{rateText(item.average_rate)}</td>
                <td className={CELL}>{rs(item.bought_value)}</td>
                <td className={CELL}>{rs(item.returned_value)}</td>
                <td className={CELL} />
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
      <tfoot>
        <tr data-testid="purchase-total">
          <th scope="row" colSpan={4} className={`${FOOT} text-left`}>
            Kul
          </th>
          <td className={FOOT}>{rs(totals.bought_value, false)}</td>
          <td className={FOOT}>{rs(totals.returned_value, false)}</td>
          <td className={FOOT}>{rs(totals.net_value, false)}</td>
        </tr>
      </tfoot>
    </TableBox>
  );
}

const DAY_COLUMNS: { label: string; text: (row: Omit<PurchaseDayRow, 'day'>, zero: boolean) => string }[] = [
  { label: 'Bills', text: row => String(row.receipts) },
  { label: 'Items Rs', text: (row, zero) => rs(row.items_value, zero) },
  { label: 'Discount', text: (row, zero) => rs(row.discount, zero) },
  { label: 'Tax', text: (row, zero) => rs(row.tax, zero) },
  { label: 'Kiraya', text: (row, zero) => rs(row.charges, zero) },
  { label: 'Bill total', text: (row, zero) => rs(row.bill_total, zero) },
  { label: 'Wapsi Rs', text: (row, zero) => rs(row.returned_value, zero) },
  { label: 'Net Rs', text: (row, zero) => rs(row.net_value, zero) },
];

function DayTable({ rows, totals }: { rows: PurchaseDayRow[]; totals: Omit<PurchaseDayRow, 'day'> }) {
  return (
    <TableBox
      label="Date wise purchases"
      count={`${plural(rows.length, 'din', 'din')}${
        totals.unbilled_receipts > 0
          ? ` · ${plural(totals.unbilled_receipts, 'receipt', 'receipts')} bina bill (slice 4.2 se pehle ki): items Rs mein shamil, bill ke khanon mein nahi.`
          : ''
      }`}
    >
      <thead className="sticky top-0 z-10">
        <tr>
          <th scope="col" className={HEAD_LEFT}>Din</th>
          {DAY_COLUMNS.map(column => (
            <th key={column.label} scope="col" className={HEAD}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.day} data-testid={`purchase-day-${row.day}`} className="hover:bg-canvas-hover">
            <th scope="row" className="border-b border-line px-3 py-2 text-left font-semibold text-ink">
              {dayText(row.day)}
            </th>
            {DAY_COLUMNS.map(column => (
              <td key={column.label} className={`${CELL} ${column.label === 'Net Rs' ? 'font-extrabold' : ''}`}>
                {column.text(row, true)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr data-testid="purchase-total">
          <th scope="row" className={`${FOOT} text-left`}>
            Kul
          </th>
          {DAY_COLUMNS.map(column => (
            <td key={column.label} className={FOOT}>
              {column.text(totals, false)}
            </td>
          ))}
        </tr>
      </tfoot>
    </TableBox>
  );
}

/** The printed table of the chosen view, with its Kul row. */
function PrintReport({ report }: { report: PurchaseReport }) {
  if (report.view === 'ITEM') {
    const columns: PrintColumn<PurchaseItemRow>[] = [
      { label: 'Item', text: row => `${row.item_name} (${row.item_code}) ${unitLabel(row.base_uom)}` },
      { label: 'Khareeda', numeric: true, text: row => quantityText(row.bought_quantity) },
      { label: 'Wapas kiya', numeric: true, text: row => quantityText(row.returned_quantity) },
      { label: 'Rs khareed', numeric: true, text: row => rs(row.bought_value) },
      { label: 'Rs wapsi', numeric: true, text: row => rs(row.returned_value) },
      { label: 'Net Rs', numeric: true, text: row => rs(row.net_value) },
      { label: 'Ausat rate', numeric: true, text: row => rateText(row.average_rate) },
      { label: 'Kam – zyada rate', numeric: true, text: row => (row.lowest_rate === null ? '–' : `${rateText(row.lowest_rate)} – ${rateText(row.highest_rate)}`) },
      { label: 'Bills', numeric: true, text: row => String(row.receipts) },
      { label: 'Suppliers', numeric: true, text: row => String(row.suppliers) },
    ];
    const t = report.totals;
    return (
      <PrintTable label="Purchase report print" columns={columns} rows={report.rows}
        total={['Kul', '', '', rs(t.bought_value, false), rs(t.returned_value, false), rs(t.net_value, false), '', '', String(t.receipts), '']} />
    );
  }
  if (report.view === 'SUPPLIER') {
    type Line = { name: string; unit: string; bought: string; rate: string; value: string; back: string; net: string };
    const lines: Line[] = report.rows.flatMap(supplier => [
      { name: supplier.supplier_name, unit: '', bought: '', rate: '', value: rs(supplier.bought_value), back: rs(supplier.returned_value), net: rs(supplier.net_value) },
      ...supplier.items.map(item => ({
        name: `   ${item.item_name} (${item.item_code})`, unit: unitLabel(item.base_uom), bought: quantityText(item.bought_quantity),
        rate: rateText(item.average_rate), value: rs(item.bought_value), back: rs(item.returned_value), net: '',
      })),
    ]);
    const columns: PrintColumn<Line>[] = [
      { label: 'Supplier / item', text: line => line.name },
      { label: 'Unit', text: line => line.unit },
      { label: 'Khareeda', numeric: true, text: line => line.bought },
      { label: 'Ausat rate', numeric: true, text: line => line.rate },
      { label: 'Rs khareed', numeric: true, text: line => line.value },
      { label: 'Rs wapsi', numeric: true, text: line => line.back },
      { label: 'Net Rs', numeric: true, text: line => line.net },
    ];
    const t = report.totals;
    return (
      <PrintTable label="Purchase report print" columns={columns} rows={lines}
        total={['Kul', '', '', '', rs(t.bought_value, false), rs(t.returned_value, false), rs(t.net_value, false)]} />
    );
  }
  const columns: PrintColumn<PurchaseDayRow>[] = [
    { label: 'Din', text: row => dayText(row.day) },
    ...DAY_COLUMNS.map(column => ({ label: column.label, numeric: true, text: (row: PurchaseDayRow) => column.text(row, true) })),
  ];
  return (
    <PrintTable label="Purchase report print" columns={columns} rows={report.rows}
      total={['Kul', ...DAY_COLUMNS.map(column => column.text(report.totals, false))]} />
  );
}
