import { useEffect, useState, type ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro, SearchField } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, formatTime, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { useKeyedLoad } from '../../../lib/use-keyed-load';
import { listPlaces } from '../../pos/api';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { describeReportError, formatSignedMoney, PrintTable, ReportActions, type PrintColumn } from '../reports/shared';
import type { StockLocation } from '../types';
import { downloadDepartmentStockCsv, getDepartmentStock, type DepartmentStockFilters, type DepartmentStockReport, type DepartmentStockRow } from './api';

export const DEPARTMENT_STOCK_PATH = '/stock/department-stock';

/**
 * "Department ka stock" (Mahir 4.5, issuance contract 2 and 4.3; design Dept): what one location got, used and has
 * left over a range of calendar days. `stock.view`; the Rs columns only when the answer carries them
 * (`item.cost.view`, PKQ-181). Every figure comes from the server.
 */
export function DepartmentStockPage() {
  const can = useCan();
  if (!can('stock.view')) {
    return <NoAccessState title="You don't have access to Department ka stock" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DepartmentStockScreen canListDepartments={can('menu.view') || can('pos.setup')} />;
}

type Figure = 'opening' | 'received' | 'sold' | 'production_used' | 'wastage' | 'sent_on' | 'adjusted' | 'closing';
/** Contract 2: one column per group of ledger movement types; "Durusti" is the DEFAULT column for adjustments. */
const FIGURES: { id: Figure; label: string }[] = [
  { id: 'opening', label: 'Shuru mein' },
  { id: 'received', label: 'Mila' },
  { id: 'sold', label: 'Bika (recipe se)' },
  { id: 'production_used', label: 'Production mein' },
  { id: 'wastage', label: 'Wastage' },
  { id: 'sent_on', label: 'Aage bheja' },
  { id: 'adjusted', label: 'Durusti' },
  { id: 'closing', label: 'Ab bacha' },
];

const figure = (value: string) => formatQuantity(value).text;
/** Rs with the same minus sign as the quantities ("−"). */
const rupees = (value: string) => formatSignedMoney(value).replace(/^-/, '−');
const money = (value: string | null | undefined) => (value === null || value === undefined ? '–' : rupees(value));
/** A rate is read like the other stock reports' rates: "950.000000" → "950". */
const rate = (value: string | null | undefined) => (value === null || value === undefined ? '–' : formatQuantity(value).text);

function DepartmentStockScreen({ canListDepartments }: { canListDepartments: boolean }) {
  const today = karachiToday();
  const [locations, setLocations] = useState<StockLocation[] | null>(null);
  const [departmentOf, setDepartmentOf] = useState<Map<string, string>>(new Map());
  const [locationId, setLocationId] = useState('');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations(rows.filter(row => row.active));
      },
      () => {
        if (!ignore) setLocations([]);
      },
    );
    // The picker says which department a location belongs to (contract 4.3); without the POS list it shows location names.
    if (canListDepartments) {
      listPlaces('departments', { limit: 100 }).then(
        page => {
          if (!ignore) setDepartmentOf(new Map(page.rows.flatMap(row => (row.stock_location_id ? [[row.stock_location_id, row.name] as const] : []))));
        },
        () => undefined,
      );
    }
    return () => {
      ignore = true;
    };
  }, [canListDepartments]);

  const options = (locations ?? [])
    .map(location => ({ value: location.id, label: departmentOf.get(location.id) ?? location.name, department: departmentOf.has(location.id) }))
    // Departments first (the usual question), then the other locations; each by name.
    .sort((a, b) => Number(b.department) - Number(a.department) || a.label.localeCompare(b.label));
  const chosen = locationId || options[0]?.value || '';

  const rangeError = !isValidCalendarDate(from) || !isValidCalendarDate(to)
    ? 'Dono din chunen.'
    : from > to
      ? 'Pehla din aakhri din ke baad nahi ho sakta.'
      : to > today
        ? 'Aane wala din nahi ho sakta.'
        : (Date.parse(to) - Date.parse(from)) / 86_400_000 >= 366
          ? 'Zyada se zyada 366 din.'
          : undefined;
  const filters: DepartmentStockFilters = { location_id: chosen, date_from: from, date_to: to };
  const key = chosen && !rangeError ? JSON.stringify(filters) : null;
  const { load, retry } = useKeyedLoad<DepartmentStockReport>(key, () => getDepartmentStock(filters), describeReportError);

  const live = load.status === 'live' ? load.data : null;
  const withRs = live ? live.rows.some(row => 'unit_cost' in row) || 'closing_value_total' in live : false;
  const term = search.trim().toLowerCase();
  const rows = live ? live.rows.filter(row => !term || row.item_name.toLowerCase().includes(term) || row.item_code.toLowerCase().includes(term)) : [];
  const name = live ? (live.department_name ?? live.location_name) : (options.find(option => option.value === chosen)?.label ?? '');
  const rangeText = `${formatDate(`${from}T12:00:00+05:00`)} – ${formatDate(`${to}T12:00:00+05:00`)}`;

  let body: ReactNode;
  if (locations !== null && options.length === 0) body = <EmptyState title="Koi location nahi" message="Pehle Stock Locations mein department ki location banayen." />;
  else if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Department ka stock load nahi hua" message={load.message} onRetry={retry} />;
  else if (load.data.rows.length === 0) body = <EmptyState title="Is arse mein koi maal nahi aaya na gaya" message="Tareekh ya department badal kar dekhen." />;
  else if (rows.length === 0) body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Is naam ya code ka koi item nahi.</p>;
  else body = <StockTable rows={rows} withRs={withRs} total={live?.closing_value_total} />;

  const printColumns: PrintColumn<DepartmentStockRow>[] = [
    { label: 'Item', text: row => `${row.item_name} (${row.item_code})` },
    { label: 'Unit', text: row => unitLabel(row.base_uom) },
    ...FIGURES.map(column => ({ label: column.label, numeric: true, text: (row: DepartmentStockRow) => figure(row[column.id]) })),
    ...(withRs
      ? [
          { label: 'Rate (Rs)', numeric: true, text: (row: DepartmentStockRow) => rate(row.unit_cost) },
          { label: 'Ab bacha (Rs)', numeric: true, text: (row: DepartmentStockRow) => money(row.closing_value) },
        ]
      : []),
  ];
  const field = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';
  const fieldLabel = 'flex flex-col gap-1 text-[12.5px] font-bold text-ink-secondary';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title={name ? `Department ka stock: ${name}` : 'Department ka stock'}
          description="Department ko kitna maal mila, kitna istemal hua, kitna bacha."
        />
        <ReportActions
          disabled={!live || live.rows.length === 0}
          download={() => downloadDepartmentStockCsv(filters)}
          print={{
            title: `Department ka stock: ${name}`,
            about: rangeText,
            table: live ? (
              <PrintTable label="Department ka stock print" columns={printColumns} rows={rows} total={withRs && live.closing_value_total !== undefined ? ['Kul (Rs)', ...printColumns.slice(1, -1).map(() => ''), rupees(live.closing_value_total)] : undefined} />
            ) : null,
          }}
        />
      </div>
      <form aria-label="Filter" className="flex flex-wrap items-end gap-3" onSubmit={event => event.preventDefault()}>
        <label className={fieldLabel}>
          Department
          <ToolbarSelect label="Department" value={chosen} options={options.map(({ value, label }) => ({ value, label }))} onChange={setLocationId} className="w-[200px]" />
        </label>
        <label className={fieldLabel}>
          Kab se
          <input type="date" aria-label="Kab se" value={from} max={today} onChange={event => setFrom(event.target.value)} className={field} />
        </label>
        <label className={fieldLabel}>
          Kab tak
          <input type="date" aria-label="Kab tak" value={to} max={today} onChange={event => setTo(event.target.value)} className={field} />
        </label>
        <SearchField label="Item" placeholder="Naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[220px] [&_input]:h-9" />
        {load.status === 'live' ? (
          <p className="pb-2 text-[12.5px] text-ink-muted">
            {plural(load.data.rows.length, 'item', 'items')} · {formatTime(load.readAt)} par dekha.{' '}
            <button type="button" className="font-semibold text-info-700 underline-offset-2 hover:underline" onClick={retry}>
              Dobara load
            </button>
          </p>
        ) : null}
      </form>
      {rangeError ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700">
          {rangeError}
        </p>
      ) : null}
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Ab bacha = Shuru mein + Mila − Bika − Production − Wastage − Aage bheja ± Durusti. Department mein bana maal (production) “Mila” mein aata hai;
        haath se kiya adjustment “Durusti” mein. Count ke baad ka farq 4.7 mein aayega.
        {withRs ? ' Rs = Ab bacha × aaj ka average rate.' : ''}
      </p>
    </div>
  );
}

function StockTable({ rows, withRs, total }: { rows: DepartmentStockRow[]; withRs: boolean; total: string | undefined }) {
  const base = 'border-b border-line bg-canvas-sunken px-3 py-2 align-bottom text-[12px] font-bold text-ink-muted';
  const head = `${base} text-right`;
  const cell = 'border-b border-line px-3 py-2 text-right';
  return (
    <section aria-label="Department ka stock list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="max-h-[max(360px,calc(100dvh-300px))] overflow-auto">
        <table className="w-full min-w-[960px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label="Department ka stock">
          <thead className="sticky top-0 z-10">
            <tr>
              <th scope="col" className={`${base} sticky left-0 z-20 text-left`}>
                Item
              </th>
              <th scope="col" className={`${base} text-left`}>
                Unit
              </th>
              {FIGURES.map(column => (
                <th key={column.id} scope="col" className={head}>
                  {column.label}
                </th>
              ))}
              {withRs ? (
                <>
                  <th scope="col" className={head}>
                    Rate (Rs)
                  </th>
                  <th scope="col" className={head}>
                    Ab bacha (Rs)
                  </th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.item_id} data-testid={`dept-${row.item_id}`} className="hover:bg-canvas-hover">
                <th scope="row" className="sticky left-0 border-b border-line bg-canvas px-3 py-2 text-left font-semibold text-ink">
                  <span className="block max-w-[220px] truncate">{row.item_name}</span>
                  <span className="block text-xs font-medium text-ink-muted">{row.item_code}{row.category_name ? ` · ${row.category_name}` : ''}</span>
                </th>
                <td className="border-b border-line px-3 py-2 text-ink-secondary">{unitLabel(row.base_uom)}</td>
                {FIGURES.map(column => (
                  <td key={column.id} className={`${cell} ${column.id === 'closing' ? 'bg-info-50 font-extrabold' : ''}`}>
                    {figure(row[column.id])}
                  </td>
                ))}
                {withRs ? (
                  <>
                    <td className={`${cell} text-ink-secondary`}>{rate(row.unit_cost)}</td>
                    <td className={`${cell} font-bold`}>{money(row.closing_value)}</td>
                  </>
                ) : null}
              </tr>
            ))}
          </tbody>
          {withRs && total !== undefined ? (
            <tfoot>
              <tr data-testid="dept-total" className="bg-canvas-sunken font-extrabold">
                <th scope="row" className="sticky left-0 bg-canvas-sunken px-3 py-2 text-left">
                  Kul (Rs)
                </th>
                <td colSpan={FIGURES.length + 2} />
                <td className="px-3 py-2 text-right">{rupees(total)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}
