import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, ErrorState, LoadingState, NoAccessState, PageIntro, useToast } from '../../../design-system/components';
import { DownloadIcon, PrinterIcon } from '../../../design-system/icons';
import { ApiError, saveDownload } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { downloadDayCsv, getBillSettings, getDayReport, listDays } from '../api';
import { STAGE_TEXT } from '../approvals/parts';
import { APPROVER_TEXT, BANK_TEXT, describePosError, TOP_BAR_TEXT, unpaidPrintText } from '../messages';
import { bankRowsOf, billNumberText, formatMoney, paisaOf, sumMoney } from '../money';
import { ORDER_TYPE_LABELS } from '../order/shared';
import { PrintPortal, usePrintOnce } from '../pay/receipt/print';
import { cashOutSplit } from '../pay/receipt/Receipts';
import type { BillSettings, BusinessDay, DayReport, DayReportSection, DayReportStockLinks, Money, SalesRow } from '../types';
import { DaySummary80, longDate, taxRateName } from './DaySummary80';
import { orderAndToken } from './sales-format';

/**
 * The day-close report (`/pos/reports/day`, docs/engineering/pos-5-contract.md 9, 14.1; PKQ-11):
 * `pos.report.view`. A day picker (newest first; the OPEN day "so far"), four section cards — Sales by POS,
 * cashier and order type; Payment methods and cash with every shift; Discounts, cancellations, delivery-charge
 * changes, refunds, spares, write-offs and approvals (who, when, why); Item sales and outstanding — each table
 * sortable, "as at" the close (or now). "Print summary (80 mm)", "Print (A4)", "Download CSV" per section.
 * Customer names and per-customer rows only with `customer.view` (MINOR-6).
 * POS-6 (pos-6-contract 7.4, 11): a fifth card "Department links and moves" when the day linked a department
 * to a stock location, changed a link or moved a menu item to another department (screen and A4 only).
 */
export function DayReportPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.report.view')) {
    return <NoAccessState title="You don't have access to the day report" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DayReportScreen />;
}

type Load = { status: 'loading' } | { status: 'error'; message: string; forbidden: boolean } | { status: 'live'; report: DayReport };

const CSV_SECTIONS: { id: DayReportSection; label: string }[] = [
  { id: 'sales', label: 'Sales' },
  { id: 'payments', label: 'Payments' },
  { id: 'shifts', label: 'Shifts' },
  { id: 'actions', label: 'Discounts, cancels, refunds' },
  { id: 'items', label: 'Items' },
  { id: 'outstanding', label: 'Outstanding' },
];

function DayReportScreen() {
  const user = useCurrentUser();
  const toast = useToast();
  const seesCustomers = can(user, 'customer.view');
  const [params, setParams] = useSearchParams();
  const dayId = params.get('day');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [days, setDays] = useState<BusinessDay[]>([]);
  const [settings, setSettings] = useState<BillSettings | null>(null);
  const [printJob, setPrintJob] = useState<{ id: number; kind: 'SUMMARY' | 'A4'; at: string } | null>(null);
  const [downloading, setDownloading] = useState<DayReportSection | null>(null);

  useEffect(() => {
    let ignore = false;
    getDayReport(dayId).then(
      report => {
        if (!ignore) setLoad({ status: 'live', report });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePosError(error), forbidden: error instanceof ApiError && error.status === 403 });
      },
    );
    return () => {
      ignore = true;
    };
  }, [dayId, token]);

  useEffect(() => {
    let ignore = false;
    void Promise.allSettled([listDays({ limit: 30 }), getBillSettings()]).then(([page, bill]) => {
      if (ignore) return;
      if (page.status === 'fulfilled') setDays(page.value.rows);
      if (bill.status === 'fulfilled') setSettings(bill.value);
    });
    return () => {
      ignore = true;
    };
  }, []);

  const donePrinting = useCallback(() => setPrintJob(null), []);

  async function download(section: DayReportSection) {
    if (load.status !== 'live') return;
    setDownloading(section);
    try {
      saveDownload(await downloadDayCsv(load.report.day.id, section));
    } catch (error) {
      toast.error({ title: "Couldn't download the CSV", detail: describePosError(error) });
    } finally {
      setDownloading(null);
    }
  }

  if (load.status === 'error' && load.forbidden) return <NoAccessState title="You don't have access to the day report" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;

  const report = load.status === 'live' ? load.report : null;
  const open = report?.day.status === 'OPEN';
  return (
    <div className="flex flex-col gap-5" data-testid="day-report">
      <PageIntro
        title={report ? `Day report · ${longDate(report.day.business_date)}` : 'Day report'}
        description={
          report
            ? open
              ? `So far — as at ${formatTime(report.day.as_at)}. The day is still open; the figures change until it closes.`
              : `As at the close ${formatTime(report.day.as_at)} — a closed day's report never changes.`
            : 'Sales, payments and cash, discounts / cancellations / refunds, items and what is outstanding.'
        }
        actions={
          report ? (
            <div className="flex flex-wrap gap-2 print:hidden">
              <Button variant="secondary" onClick={() => setPrintJob(job => ({ id: (job?.id ?? 0) + 1, kind: 'SUMMARY', at: new Date().toISOString() }))}>
                <PrinterIcon className="h-4 w-4" /> Print summary (80 mm)
              </Button>
              <Button variant="secondary" onClick={() => setPrintJob(job => ({ id: (job?.id ?? 0) + 1, kind: 'A4', at: new Date().toISOString() }))}>
                <PrinterIcon className="h-4 w-4" /> Print (A4)
              </Button>
            </div>
          ) : null
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-ink-secondary">
          Business day
          <select
            className="h-10 min-w-56 rounded-control border border-line-strong bg-canvas px-3 text-[14px] text-ink"
            value={dayId ?? report?.day.id ?? ''}
            onChange={event => setParams(event.target.value ? { day: event.target.value } : {})}
            aria-label="Business day"
          >
            {report && !days.some(day => day.id === report.day.id) ? <option value={report.day.id}>{longDate(report.day.business_date)}</option> : null}
            {days.map(day => (
              <option key={day.id} value={day.id}>
                {longDate(day.business_date)}
                {day.status === 'OPEN' ? ' (so far)' : ''}
              </option>
            ))}
          </select>
        </label>
        {report ? (
          <span className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary">
            <Badge tone={open ? 'warning' : 'success'} dot>
              {open ? 'Open — so far' : 'Closed'}
            </Badge>
            Opened {formatTime(report.day.opened_at)} by {report.day.opened_by_name}
            {report.day.closed_at ? ` · closed ${formatTime(report.day.closed_at)} by ${report.day.closed_by_name ?? ''}` : ''}
          </span>
        ) : null}
      </div>
      {load.status === 'loading' ? <LoadingState label="Making the report…" rows={6} /> : null}
      {load.status === 'error' ? <ErrorState title="Couldn't make the report" message={load.message} onRetry={() => setToken(value => value + 1)} /> : null}
      {report ? (
        <>
          <ReportBody report={report} seesCustomers={seesCustomers} />
          <section aria-label="Download CSV" className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-canvas px-4 py-3 print:hidden">
            <span className="text-[13px] font-semibold text-ink">Download CSV:</span>
            {CSV_SECTIONS.map(section => (
              <Button key={section.id} size="sm" variant="ghost" onClick={() => void download(section.id)} loading={downloading === section.id} aria-label={`Download CSV: ${section.label}`}>
                <DownloadIcon className="h-4 w-4" /> {section.label}
              </Button>
            ))}
          </section>
        </>
      ) : null}
      {report && printJob?.kind === 'SUMMARY' ? (
        <PrintPortal key={printJob.id} onDone={donePrinting}>
          <DaySummary80 report={report} printedBy={user.display_name} printedAt={printJob.at} header={settings?.receipt_header ?? null} footer={settings?.receipt_footer ?? null} />
        </PrintPortal>
      ) : null}
      {report && printJob?.kind === 'A4' ? (
        <A4Print key={printJob.id} onDone={donePrinting}>
          <h1 style={{ fontSize: '18px', fontWeight: 800 }}>Day report · {longDate(report.day.business_date)}</h1>
          <p style={{ fontSize: '11px' }}>{open ? `So far — as at ${formatTime(report.day.as_at)}` : `As at the close ${formatTime(report.day.as_at)}`}</p>
          <ReportBody report={report} seesCustomers={seesCustomers} />
        </A4Print>
      ) : null}
    </div>
  );
}

export const A4_PRINT_ROOT_ID = 'pos-a4-print';

/** The A4 detail print (9.4: `@page { size: A4 }`), through a portal outside the app, like the 80 mm receipts. */
export function A4Print({ children, onDone }: { children: ReactNode; onDone: () => void }) {
  usePrintOnce(onDone);
  return createPortal(
    <div id={A4_PRINT_ROOT_ID} data-testid="a4-print-root">
      <style>{`
@media screen { #${A4_PRINT_ROOT_ID} { display: none; } }
@media print {
  @page { size: A4; margin: 12mm; }
  body > *:not(#${A4_PRINT_ROOT_ID}) { display: none !important; }
  #${A4_PRINT_ROOT_ID} { display: block; color: #000; background: #fff; font-size: 10.5px; }
  #${A4_PRINT_ROOT_ID} * { color: #000 !important; background: transparent !important; box-shadow: none !important; }
  #${A4_PRINT_ROOT_ID} section { break-inside: avoid-page; }
}`}</style>
      {children}
    </div>,
    document.body,
  );
}

// --- Sections (9.2) ----------------------------------------------------------------------------------------

/** "1,234.50", a negative "-50" (a shift short), "—" for none. */
export const money = (value: Money | null | undefined) =>
  value === null || value === undefined ? '—' : value.startsWith('-') ? `-${formatMoney(value.slice(1))}` : formatMoney(value);

function Card({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-4 shadow-card" data-testid={testId}>
      <h2 className="text-[16px] font-extrabold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <h3 className="text-[12.5px] font-bold uppercase tracking-wide text-ink-secondary">{children}</h3>;
}

export interface Column<T> {
  key: string;
  label: string;
  /** The sort value (numbers sort as numbers; money is sorted by its paisa). */
  sort?: (row: T) => number | string;
  render: (row: T) => ReactNode;
  numeric?: boolean;
}

/**
 * On a phone a cell is as wide as its text, up to 240 px, and the table scrolls sideways; before, eight columns shared
 * 330 px and one line broke into seven. Only on the screen: A4 paper is narrow too, and there nothing can scroll.
 */
const PHONE_CELL = '[@media_screen_and_(max-width:767px)]:w-max [@media_screen_and_(max-width:767px)]:max-w-60 [@media_screen_and_(max-width:767px)]:wrap-anywhere';
function CellText({ numeric, children }: { numeric: boolean | undefined; children: ReactNode }) {
  return <div className={`${PHONE_CELL} ${numeric ? 'ml-auto' : ''}`}>{children}</div>;
}

/** A report table, sortable on screen by any column header (9.4). */
export function ReportTable<T>({ label, columns, rows, rowKey, totals }: { label: string; columns: Column<T>[]; rows: readonly T[]; rowKey: (row: T, index: number) => string; totals?: ReactNode[] }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find(entry => entry.key === sort.key);
    if (!column?.sort) return rows;
    const by = column.sort;
    return [...rows].sort((a, b) => {
      const x = by(a);
      const y = by(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [rows, columns, sort]);
  if (rows.length === 0) return <p className="text-[13px] text-ink-muted">None.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px]" aria-label={label}>
        <thead>
          <tr className="border-b border-line-strong text-left text-[11.5px] uppercase tracking-wide text-ink-secondary">
            {columns.map(column => (
              <th key={column.key} scope="col" className={`px-2 py-1.5 font-bold [@media_screen_and_(max-width:767px)]:whitespace-nowrap ${column.numeric ? 'text-right' : ''}`} aria-sort={sort?.key === column.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                {column.sort ? (
                  <button type="button" className="font-bold uppercase hover:underline" onClick={() => setSort(current => (current?.key === column.key ? { key: column.key, dir: current.dir === 1 ? -1 : 1 } : { key: column.key, dir: column.numeric ? -1 : 1 }))}>
                    {column.label}
                    {sort?.key === column.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                ) : (
                  column.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, index) => (
            <tr key={rowKey(row, index)} className="border-b border-line align-top">
              {columns.map(column => (
                <td key={column.key} className={`px-2 py-1.5 ${column.numeric ? 'text-right tabular-nums' : ''}`}>
                  <CellText numeric={column.numeric}>{column.render(row)}</CellText>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {totals ? (
          <tfoot>
            <tr className="border-t-2 border-line-strong font-bold">
              {totals.map((cell, index) => (
                <td key={index} className={`px-2 py-1.5 ${columns[index]?.numeric ? 'text-right tabular-nums' : ''}`}>
                  <CellText numeric={columns[index]?.numeric}>{cell}</CellText>
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

const num = (value: Money) => Number(paisaOf(value));

/** Mahir 1.9 (F-9): the "Bank (total)" row under the per-bank lines (undefined without a bank). */
function bankTotalCells(rows: DayReport['money']['by_method']): ReactNode[] | undefined {
  const banks = bankRowsOf(rows);
  if (banks.length === 0) return undefined;
  return [
    <span key="label" data-testid="bank-total">{BANK_TEXT.bankTotal}</span>,
    money(sumMoney(banks.map(row => row.received))),
    money(sumMoney(banks.map(row => row.refunded))),
    money(sumMoney(banks.map(row => row.net))),
    banks.reduce((sum, row) => sum + row.parts, 0),
    money(sumMoney(banks.map(row => row.from_riders))),
  ];
}

function salesColumns<T extends SalesRow>(first: Column<T>): Column<T>[] {
  return [
    first,
    { key: 'orders', label: 'Orders', numeric: true, sort: row => row.orders, render: row => row.orders },
    { key: 'orders_cancelled', label: 'Cancelled orders', numeric: true, sort: row => row.orders_cancelled, render: row => row.orders_cancelled },
    { key: 'gross', label: 'Gross items', numeric: true, sort: row => num(row.gross_items), render: row => money(row.gross_items) },
    { key: 'cancelled', label: 'Cancelled', numeric: true, sort: row => num(row.cancelled), render: row => money(row.cancelled) },
    { key: 'discounts', label: 'Discounts', numeric: true, sort: row => num(row.discounts), render: row => money(row.discounts) },
    { key: 'delivery', label: 'Delivery', numeric: true, sort: row => num(row.delivery_charges), render: row => money(row.delivery_charges) },
    { key: 'tax', label: 'Tax', numeric: true, sort: row => num(row.tax), render: row => money(row.tax) },
    { key: 'sales', label: 'Sales', numeric: true, sort: row => num(row.sales_total), render: row => <strong>{money(row.sales_total)}</strong> },
  ];
}

function salesTotals(total: SalesRow): ReactNode[] {
  return ['Total', total.orders, total.orders_cancelled, money(total.gross_items), money(total.cancelled), money(total.discounts), money(total.delivery_charges), money(total.tax), money(total.sales_total)];
}

const printedFlag = (print: { printed_at: string; total: Money } | null) =>
  print ? <Badge tone="warning">after {unpaidPrintText(print)?.replace(/^Unpaid/, 'unpaid')}</Badge> : null;

function ReportBody({ report, seesCustomers }: { report: DayReport; seesCustomers: boolean }) {
  const { sales, money: cash, actions, items, outstanding } = report;
  const open = report.day.status === 'OPEN';
  const bankTotals = bankTotalCells(cash.by_method);
  const taxes = cash.tax_by_rate ?? [];
  return (
    <div className="flex flex-col gap-5">
      <Card title="1 · Sales — by POS, cashier and order type" testId="report-sales">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label="Sales" value={money(sales.total.sales_total)} strong />
          <Tile label="Orders" value={String(sales.total.orders)} />
          <Tile label="With rider, unpaid" value={money(sales.total.with_rider_unpaid)} />
          <Tile label="In Due orders, unpaid" value={money(sales.total.due_unpaid ?? '0.00')} />
          <Tile label="Written off (in sales)" value={money(sales.total.written_off)} />
          {open ? <Tile label="Orders not yet paid" value={String(sales.total.orders_open)} /> : null}
        </dl>
        <Sub>By POS</Sub>
        <ReportTable label="Sales by POS" rows={sales.by_counter} rowKey={row => row.counter_id} columns={salesColumns<DayReport['sales']['by_counter'][number]>({ key: 'name', label: 'POS', sort: row => row.counter_name, render: row => row.counter_name })} totals={salesTotals(sales.total)} />
        <Sub>By cashier (who took the order)</Sub>
        <ReportTable label="Sales by cashier" rows={sales.by_cashier} rowKey={row => row.user_id} columns={salesColumns<DayReport['sales']['by_cashier'][number]>({ key: 'name', label: 'Cashier', sort: row => row.name, render: row => row.name })} />
        <Sub>By order type</Sub>
        <ReportTable
          label="Sales by order type"
          rows={sales.by_order_type}
          rowKey={row => row.order_type}
          columns={salesColumns<DayReport['sales']['by_order_type'][number]>({ key: 'name', label: 'Order type', sort: row => row.order_type, render: row => ORDER_TYPE_LABELS[row.order_type] })}
        />
        <p className="text-[13.5px] text-ink" data-testid="sales-less-refunds">
          Refunds made today (of bills up to 7 days old): <strong>−{money(sales.refunds_today)}</strong> · Sales less refunds made today: <strong>{money(sales.sales_less_refunds)}</strong>
        </p>
      </Card>

      <Card title="2 · Payment methods and cash" testId="report-money">
        <ReportTable
          label="Payment methods"
          rows={cash.by_method}
          rowKey={row => row.method_id}
          columns={[
            { key: 'method', label: 'Method', sort: row => row.method_name, render: row => row.method_name },
            { key: 'received', label: 'Received', numeric: true, sort: row => num(row.received), render: row => money(row.received) },
            { key: 'refunded', label: 'Refunded', numeric: true, sort: row => num(row.refunded), render: row => money(row.refunded) },
            { key: 'net', label: 'Net', numeric: true, sort: row => num(row.net), render: row => <strong>{money(row.net)}</strong> },
            { key: 'parts', label: 'Payments', numeric: true, sort: row => row.parts, render: row => row.parts },
            { key: 'riders', label: 'From riders', numeric: true, sort: row => num(row.from_riders), render: row => money(row.from_riders) },
          ]}
          {...(bankTotals ? { totals: bankTotals } : {})}
        />
        {cash.refunded_as_cash.length > 0 ? (
          <div data-testid="refunded-as-cash">
            <Sub>Card/JazzCash refunded as cash</Sub>
            <ul className="text-[13px] text-ink">
              {cash.refunded_as_cash.map(entry => (
                <li key={entry.method_name}>
                  {entry.method_name} refunded as cash: {money(entry.amount)} ({entry.count}) — this cash left the drawer
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <Sub>Credit collections</Sub>
            <ul className="text-[13px] text-ink">
              {cash.collections.length === 0 ? <li className="text-ink-muted">None.</li> : null}
              {cash.collections.map(entry => (
                <li key={entry.method_name}>
                  {entry.method_name} {money(entry.amount)} ({entry.count})
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Sub>Riders' debt paid</Sub>
            <ul className="text-[13px] text-ink">
              {cash.rider_debt_received.length === 0 ? <li className="text-ink-muted">None.</li> : null}
              {cash.rider_debt_received.map(entry => (
                <li key={entry.rider_id}>
                  {entry.name} {money(entry.amount)} ({entry.count})
                </li>
              ))}
            </ul>
          </div>
          <div>
            <Sub>Tax collected</Sub>
            <p className="text-[14px] font-bold text-ink">{money(cash.tax_collected)}</p>
          </div>
        </div>
        {taxes.length > 0 ? (
          <div data-testid="report-tax">
            <Sub>Tax</Sub>
            <table className="w-full max-w-[640px] text-[13.5px] tabular-nums text-ink" aria-label="Tax">
              <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
                <tr>
                  <th scope="col" className="px-3 py-2">Rate</th>
                  <th scope="col" className="px-3 py-2 text-right">Tax se pehle ki sale</th>
                  <th scope="col" className="px-3 py-2 text-right">Tax</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {taxes.map(row => (
                  <tr key={`${row.tax_group}:${row.rate}`}>
                    <th scope="row" className="px-3 py-2 text-left font-semibold">{taxRateName(row)}</th>
                    <td className="px-3 py-2 text-right">{money(row.sale_before_tax)}</td>
                    <td className="px-3 py-2 text-right">{money(row.tax)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line-strong font-extrabold">
                <tr>
                  <th scope="row" className="px-3 py-2 text-left">Kul</th>
                  <td className="px-3 py-2 text-right">{money(sumMoney(taxes.map(row => row.sale_before_tax)))}</td>
                  <td className="px-3 py-2 text-right">{money(sumMoney(taxes.map(row => row.tax)))}</td>
                </tr>
              </tfoot>
            </table>
            <p className="mt-1.5 text-[12.5px] text-ink-secondary">Wapsi (refund) ka tax isi rate se kam hota hai jis par liya tha.</p>
          </div>
        ) : null}
        <Sub>Shifts</Sub>
        <ReportTable
          label="Shifts"
          rows={cash.shifts}
          rowKey={row => row.shift_id}
          columns={[
            { key: 'who', label: 'POS · cashier', sort: row => `${row.counter_name} ${row.cashier_name}`, render: row => `${row.counter_name} · ${row.cashier_name}${row.status === 'OPEN' ? ' (open)' : ''}` },
            { key: 'float', label: 'Float', numeric: true, render: row => money(row.opening_float) },
            { key: 'sales', label: 'Cash sales', numeric: true, sort: row => num(row.cash_sales), render: row => money(row.cash_sales) },
            { key: 'coll', label: 'Collections', numeric: true, render: row => money(row.cash_collections) },
            // Mahir 1.10 (F-8, section 8): "In / out" split into Cash in, Expense, Handover, Other out (their sum = cash out).
            { key: 'in', label: 'Cash in', numeric: true, render: row => money(row.cash_in) },
            {
              key: 'expense',
              label: TOP_BAR_TEXT.expenseLine,
              numeric: true,
              render: row => {
                const split = cashOutSplit(row);
                return (
                  <span>
                    {money(split.expense)}
                    {paisaOf(split.corrections) > 0n ? <span className="block text-[11.5px] text-ink-secondary">{TOP_BAR_TEXT.correctedSuffix(money(split.corrections))}</span> : null}
                  </span>
                );
              },
            },
            { key: 'handover', label: 'Handover', numeric: true, render: row => money(cashOutSplit(row).handover) },
            { key: 'other', label: 'Other out', numeric: true, render: row => money(cashOutSplit(row).other) },
            { key: 'rider', label: 'Rider change out / back', numeric: true, render: row => `${money(row.rider_change_out)} / ${money(row.rider_change_back)}` },
            { key: 'debt', label: 'Rider debt', numeric: true, render: row => money(row.rider_debt_received) },
            { key: 'refunds', label: 'Cash refunds', numeric: true, render: row => money(row.cash_refunds) },
            { key: 'expected', label: 'Expected', numeric: true, sort: row => num(row.expected_cash), render: row => money(row.expected_cash) },
            { key: 'counted', label: 'Counted', numeric: true, render: row => money(row.counted_cash) },
            {
              key: 'diff',
              label: 'Difference',
              numeric: true,
              sort: row => (row.difference === null ? 0 : Number(paisaOf(row.difference))),
              render: row => (
                <span className={row.difference !== null && paisaOf(row.difference) !== 0n ? 'font-extrabold text-danger-700' : ''}>
                  {money(row.difference)}
                  {row.close_note ? <span className="block text-[11.5px] font-normal text-ink-secondary">“{row.close_note}”</span> : null}
                </span>
              ),
            },
            {
              key: 'review',
              label: 'Closed / reviewed by',
              render: row => (
                <span className="text-[12px]">
                  {row.closed_by_name ?? '—'} / {row.reviewed_by_name ? `${row.reviewed_by_name}${row.reviewed_at ? ` ${formatTime(row.reviewed_at)}` : ''}` : 'not reviewed'}
                  {row.review_note ? <span className="block text-ink-secondary">“{row.review_note}”</span> : null}
                </span>
              ),
            },
          ]}
        />
        {/* Mahir 1.10 (F-8, D-12): expenses per head (net of corrections) and cash handed over per receiver. */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div data-testid="expenses-by-head">
            <Sub>{TOP_BAR_TEXT.expensesByHead}</Sub>
            <ul className="text-[13px] text-ink">
              {(cash.expenses_by_head ?? []).length === 0 ? <li className="text-ink-muted">None.</li> : null}
              {(cash.expenses_by_head ?? []).map(entry => (
                <li key={entry.head_id}>
                  {entry.head_name} {money(entry.net)} ({entry.count})
                </li>
              ))}
            </ul>
          </div>
          <div data-testid="handovers-by-receiver">
            <Sub>{TOP_BAR_TEXT.handedOver}</Sub>
            <ul className="text-[13px] text-ink">
              {(cash.handovers_by_receiver ?? []).length === 0 ? <li className="text-ink-muted">None.</li> : null}
              {(cash.handovers_by_receiver ?? []).map(entry => (
                <li key={entry.user_id}>
                  {entry.name} {money(entry.amount)} ({entry.count})
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="text-[13.5px] text-ink" data-testid="cash-total">
          All drawers: expected <strong>{money(cash.cash_total.expected)}</strong> · counted <strong>{money(cash.cash_total.counted)}</strong> · difference{' '}
          <strong className={cash.cash_total.difference !== null && paisaOf(cash.cash_total.difference) !== 0n ? 'text-danger-700' : ''}>{money(cash.cash_total.difference)}</strong>
        </p>
      </Card>

      <Card title="3 · Discounts, cancellations, refunds and changes — who, when, why" testId="report-actions">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="actions-totals">
          <Tile label={`Discounts${actions.totals.discounts_after_unpaid_print ? ` (${actions.totals.discounts_after_unpaid_print} after unpaid bill)` : ''}`} value={money(actions.totals.discounts)} />
          <Tile label={`Cancelled before payment${actions.totals.cancellations_after_unpaid_print ? ` (${actions.totals.cancellations_after_unpaid_print} after unpaid bill)` : ''}`} value={money(actions.totals.cancelled_before_payment)} />
          <Tile label="Unused spares (counted as wastage)" value={money(actions.totals.unused_spares)} />
          <Tile label={`Refunds (as cash ${money(actions.totals.refunded_as_cash)})`} value={money(actions.totals.refunds)} />
          <Tile label={`Charge reductions${actions.totals.charge_reductions_after_unpaid_print ? ` (${actions.totals.charge_reductions_after_unpaid_print} after unpaid bill)` : ''}`} value={money(actions.totals.charge_reductions)} />
          <Tile label="Written off" value={money(actions.totals.written_off)} />
        </dl>
        <Sub>Discounts</Sub>
        <ReportTable
          label="Discounts"
          rows={actions.discounts}
          rowKey={row => row.id}
          columns={[
            { key: 'order', label: 'Order', sort: row => row.order_number, render: orderAndToken },
            { key: 'target', label: 'On', render: row => row.line_label ?? 'Whole order' },
            { key: 'value', label: 'Kind', render: row => (row.kind === 'PERCENT' ? `${formatMoney(row.value)} %` : `Rs ${formatMoney(row.value)}`) },
            { key: 'amount', label: 'Amount / counted', numeric: true, sort: row => num(row.counted_amount), render: row => `${money(row.amount)} / ${money(row.counted_amount)}` },
            { key: 'why', label: 'Reason', render: row => row.reason },
            {
              key: 'who',
              label: 'Asked / approved',
              render: row => (
                <span>
                  {row.requested_by_name} / {row.approved_by_name ? `${row.approved_by_name} (${row.approval_request_number === null ? APPROVER_TEXT.counterLabel : `AR-${row.approval_request_number}`})` : 'direct'}
                  {row.status === 'REMOVED' ? <span className="block text-[12px] text-ink-secondary">removed by {row.removed_by_name}: {row.remove_reason}</span> : null}
                </span>
              ),
            },
            { key: 'flag', label: '', render: row => printedFlag(row.unpaid_bill_printed) },
          ]}
        />
        <Sub>Cancellations</Sub>
        <ReportTable
          label="Cancellations"
          rows={actions.cancellations}
          rowKey={row => row.id}
          columns={[
            { key: 'order', label: 'Order', sort: row => row.order_number, render: orderAndToken },
            {
              key: 'lines',
              label: 'What',
              render: row => (
                <span>
                  {row.scope === 'ORDER' ? 'Whole order: ' : ''}
                  {row.lines.map(line => `${line.label} (${STAGE_TEXT[line.stage]}${line.seen_by_name ? `, seen by ${line.seen_by_name}` : ''})`).join(', ')}
                  {row.with_rider ? <span className="block text-[12px] text-ink-secondary">cancelled while out with {row.with_rider.rider_name}, slip Rs {formatMoney(row.with_rider.amount_due)}</span> : null}
                </span>
              ),
            },
            { key: 'amount', label: 'Value', numeric: true, sort: row => num(row.amount), render: row => money(row.amount) },
            { key: 'spare', label: 'Kept as spare', numeric: true, render: row => row.kept_as_spare },
            { key: 'why', label: 'Reason', render: row => row.reason },
            { key: 'who', label: 'Asked / approved', render: row => `${row.requested_by_name} / ${row.approved_by_name ?? 'direct'}${row.refund_number !== null ? ` · refund ${row.refund_number}` : ''}` },
            { key: 'flag', label: '', render: row => printedFlag(row.unpaid_bill_printed) },
          ]}
        />
        <Sub>Delivery charge changes</Sub>
        <ReportTable
          label="Delivery charge changes"
          rows={actions.delivery_charge_changes}
          rowKey={(row, index) => `${row.order_number}-${index}`}
          columns={[
            { key: 'order', label: 'Order', sort: row => row.order_number, render: row => `#${row.order_number} · ${row.area_name}` },
            { key: 'change', label: 'Old → new', numeric: true, render: row => `${money(row.old_charge)} → ${money(row.new_charge)}` },
            { key: 'why', label: 'Reason', render: row => row.reason },
            { key: 'who', label: 'By, when', render: row => `${row.changed_by_name} · ${formatTime(row.changed_at)}` },
            { key: 'flag', label: '', render: row => printedFlag(row.unpaid_bill_printed) },
          ]}
        />
        <Sub>Refunds</Sub>
        <ReportTable
          label="Refunds"
          rows={actions.refunds}
          rowKey={row => row.id}
          columns={[
            { key: 'no', label: 'Refund', sort: row => row.refund_number, render: row => `REFUND ${row.refund_number} · Bill ${billNumberText(row)} (${row.business_date === report.day.business_date ? 'today' : longDate(row.business_date)})` },
            {
              key: 'parts',
              label: 'Parts',
              render: row =>
                row.parts
                  .map(part => `${part.method_name} ${formatMoney(part.amount)}${part.method_kind !== 'CASH' && part.payout_kind === 'CASH' ? ' → paid in cash' : ''}${seesCustomers && part.customer ? ` (${part.customer.name})` : ''}`)
                  .join(', '),
            },
            { key: 'amount', label: 'Amount', numeric: true, sort: row => num(row.amount), render: row => money(row.amount) },
            { key: 'why', label: 'Reason', render: row => row.reason },
            { key: 'who', label: 'By / approved', render: row => `${row.refunded_by_name} / ${row.approved_by_name ?? 'direct'}` },
          ]}
        />
        <Sub>Spares (kept, used, wasted)</Sub>
        <ReportTable
          label="Spares"
          rows={actions.spares}
          rowKey={row => row.id}
          columns={[
            { key: 'item', label: 'Spare', render: row => `${row.quantity} × ${row.item_name}${row.size_name !== 'Regular' ? ` ${row.size_name}` : ''} (cancelled #${row.order_number})` },
            {
              key: 'status',
              label: 'Status',
              sort: row => row.status,
              render: row =>
                row.status === 'WASTED' ? (
                  <span className="font-semibold text-danger-700">Unused spare (counted as wastage)</span>
                ) : row.status === 'USED' ? (
                  'Used'
                ) : (
                  `Open (${row.used} used)`
                ),
            },
            { key: 'who', label: 'By, why', render: row => (row.closed_by_name ? `${row.closed_by_name}${row.close_reason ? ` · ${row.close_reason}` : ''}` : '—') },
          ]}
        />
        <Sub>Rider write-offs</Sub>
        <ReportTable
          label="Rider write-offs"
          rows={actions.rider_writeoffs}
          rowKey={row => row.id}
          columns={[
            { key: 'no', label: 'Write-off', render: row => `W-${row.writeoff_number} · ${row.rider.name}${row.before_due_confirmed ? ' · before due time' : ''}` },
            { key: 'what', label: 'Orders / change', numeric: true, render: row => `${money(row.orders_total)} / ${money(row.change_total)}` },
            { key: 'total', label: 'Total', numeric: true, sort: row => num(row.total), render: row => <strong>{money(row.total)}</strong> },
            { key: 'why', label: 'Reason', render: row => row.reason },
            { key: 'who', label: 'By', render: row => `${row.written_by_name} · ${formatTime(row.created_at)}` },
          ]}
        />
        <Sub>Approval requests</Sub>
        <ReportTable
          label="Approval requests"
          rows={actions.approvals}
          rowKey={row => String(row.request_number)}
          columns={[
            { key: 'no', label: 'Request', sort: row => row.request_number, render: row => `AR-${row.request_number} · ${row.kind.toLowerCase()}${row.order_number !== null ? ` · #${row.order_number}` : ''}` },
            { key: 'amount', label: 'Amount', numeric: true, sort: row => num(row.amount), render: row => money(row.amount) },
            { key: 'why', label: 'Reason', render: row => row.reason },
            { key: 'status', label: 'Outcome', sort: row => row.status, render: row => `${row.status.toLowerCase()}${row.decided_by_name ? ` by ${row.decided_by_name}` : ''}${row.decision_note ? `: ${row.decision_note}` : ''}` },
            { key: 'who', label: 'Asked by', render: row => `${row.requested_by_name} · ${formatTime(row.created_at)}` },
          ]}
        />
      </Card>

      <Card title="4 · Item sales and outstanding" testId="report-items">
        <ReportTable
          label="Item sales"
          rows={items.lines}
          rowKey={row => `${row.menu_item_size_id}-${row.kind}`}
          columns={[
            { key: 'item', label: 'Item', sort: row => row.item_name, render: row => `${row.item_name}${row.size_name !== 'Regular' ? ` · ${row.size_name}` : ''}${row.kind === 'DEAL_PART' ? ' (in deals)' : ''}` },
            { key: 'sold', label: 'Sold', numeric: true, sort: row => row.sold, render: row => row.sold },
            { key: 'cancelled', label: 'Cancelled', numeric: true, sort: row => row.cancelled, render: row => row.cancelled },
            { key: 'net', label: 'Net', numeric: true, sort: row => row.net_quantity, render: row => row.net_quantity },
            { key: 'value', label: 'Net value', numeric: true, sort: row => num(row.net_value), render: row => (row.kind === 'DEAL_PART' ? '—' : money(row.net_value)) },
          ]}
        />
        <Sub>Riders (as at {formatTime(report.day.as_at)})</Sub>
        <ReportTable
          label="Riders outstanding"
          rows={outstanding.riders}
          rowKey={row => row.rider_id}
          columns={[
            { key: 'name', label: 'Rider', sort: row => row.name, render: row => row.name },
            { key: 'orders', label: 'Orders out', numeric: true, render: row => `${row.orders_out} · ${money(row.orders_due)}` },
            { key: 'change', label: 'Change out', numeric: true, render: row => money(row.change_out) },
            { key: 'total', label: 'Total', numeric: true, sort: row => num(row.total), render: row => <strong>{money(row.total)}</strong> },
            { key: 'debt', label: 'Debt from write-offs', numeric: true, sort: row => num(row.debt), render: row => money(row.debt) },
          ]}
        />
        <p className="text-[13.5px] text-ink">Riders total {money(outstanding.riders_total)}</p>
        <Sub>Credit (udhaar)</Sub>
        <p className="text-[13.5px] text-ink" data-testid="credit-totals">
          {outstanding.credit.customers_owing} customers owe <strong>{money(outstanding.credit.outstanding)}</strong> · {outstanding.credit.customers_advance} with an advance{' '}
          <strong>{money(outstanding.credit.advance)}</strong>
        </p>
        {seesCustomers ? (
          <ReportTable
            label="Credit today by customer"
            rows={outstanding.credit.today}
            rowKey={row => row.customer_id}
            columns={[
              { key: 'name', label: 'Customer', sort: row => row.name, render: row => row.name },
              { key: 'charged', label: 'Charged', numeric: true, sort: row => num(row.charged), render: row => money(row.charged) },
              { key: 'collected', label: 'Collected', numeric: true, render: row => money(row.collected) },
              { key: 'reversed', label: 'Refunded', numeric: true, render: row => money(row.reversed) },
            ]}
          />
        ) : (
          <p className="text-[12.5px] text-ink-muted">Customer names need “See customers” (customer.view): totals only.</p>
        )}
      </Card>

      {hasStockLinks(report.stock_links) ? <StockLinksCard links={report.stock_links} /> : null}
    </div>
  );
}

/** POS-6 7.4: shown only when any list has a row (an answer from before POS-6 has no section). */
export function hasStockLinks(links: DayReportStockLinks | undefined): links is DayReportStockLinks {
  return !!links && links.first_links.length + links.link_changes.length + links.item_moves.length > 0;
}

const whoWhen = (row: { by_name: string; at: string }) => `${row.by_name} · ${formatTime(row.at)}`;

function StockLinksCard({ links }: { links: DayReportStockLinks }) {
  return (
    <Card title="5 · Department links and moves" testId="report-stock-links">
      {links.first_links.length > 0 ? (
        <>
          <Sub>Departments linked to a stock location</Sub>
          <ReportTable
            label="Department links"
            rows={links.first_links}
            rowKey={(row, index) => `${row.department_id}-${index}`}
            columns={[
              { key: 'department', label: 'Department', sort: row => row.department_name, render: row => row.department_name },
              { key: 'location', label: 'Stock location', sort: row => row.location_name, render: row => row.location_name },
              { key: 'who', label: 'By', sort: row => row.at, render: whoWhen },
            ]}
          />
        </>
      ) : null}
      {links.link_changes.length > 0 ? (
        <>
          <Sub>Link changes</Sub>
          <ReportTable
            label="Link changes"
            rows={links.link_changes}
            rowKey={(row, index) => `${row.department_id}-${index}`}
            columns={[
              { key: 'department', label: 'Department', sort: row => row.department_name, render: row => row.department_name },
              { key: 'from', label: 'From', render: row => row.from_location_name ?? 'Not linked' },
              { key: 'to', label: 'To', render: row => row.to_location_name ?? 'Not linked' },
              { key: 'who', label: 'By', sort: row => row.at, render: whoWhen },
            ]}
          />
        </>
      ) : null}
      {links.item_moves.length > 0 ? (
        <>
          <Sub>Menu items moved to another department</Sub>
          <ReportTable
            label="Item moves"
            rows={links.item_moves}
            rowKey={(row, index) => `${row.menu_item_id}-${index}`}
            columns={[
              { key: 'item', label: 'Item', sort: row => row.item_name, render: row => row.item_name },
              { key: 'from', label: 'From', render: row => row.from_department_name },
              { key: 'to', label: 'To', render: row => row.to_department_name },
              { key: 'who', label: 'By', sort: row => row.at, render: whoWhen },
            ]}
          />
        </>
      ) : null}
    </Card>
  );
}

function Tile({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-col rounded-control border border-line bg-canvas-muted px-3 py-2">
      <dt className="text-[11.5px] font-semibold text-ink-muted">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'text-[20px] font-extrabold' : 'text-[15px] font-bold'} text-ink`}>{value}</dd>
    </div>
  );
}
