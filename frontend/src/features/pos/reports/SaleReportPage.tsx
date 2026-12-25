import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { addDays } from '../../../lib/format';
import { queryString } from '../../../lib/paging';
import { sumMoney } from '../money';
import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../order-types';
import type { Money } from '../types';
import { downloadSaleCsv, getSaleReport } from './sales-api';
import { amount, count, dayShort, isZero, monthText, spanText, wholeRupees } from './sales-format';
import type { SaleAmount, SaleBy, SaleFilters, SaleLine, SaleReport } from './sales-list-types';
import {
  CARD, Card, Choice, Field, FIELD, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useBusinessToday, useDayRange, useReport, type SheetColumn,
} from './sales-parts';
import { KIND_NAMES, taxInside } from './z-lines';

/**
 * Sale report `/pos/reports/sales` (Mahir 8.2, docs/engineering/mahir-8.2-sale-report-contract.md; design
 * docs/design/mahir-8.2/Main, Month and Cashier): the sale by day, month, order type, shift or cashier, and the same
 * lines by order type. A day opens its bills, a month its days (`?by=day&from=&to=`). `pos.report.view`.
 */
export function SaleReportPage() {
  // A month's link leads to this same page: every navigation starts it afresh from its address.
  const { key, search } = useLocation();
  return (
    <ReportGate title="Sale report">
      <SaleReportScreen key={key} search={search} />
    </ReportGate>
  );
}

const BY_OPTIONS: { value: SaleBy; label: string; title: string; each: string }[] = [
  { value: 'day', label: 'Din', title: 'Din ke hisaab se sale', each: 'Har din' },
  { value: 'month', label: 'Mahina', title: 'Mahine ke hisaab se sale', each: 'Har mahina' },
  { value: 'order_type', label: 'Order type', title: 'Order type ke hisaab se sale', each: '' },
  { value: 'shift', label: 'Shift', title: 'Shift ke hisaab se sale', each: 'Har shift' },
  { value: 'cashier', label: 'Cashier', title: 'Cashier ke hisaab se sale', each: 'Har cashier' },
];

function SaleReportScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [by, setBy] = useState<SaleBy>(BY_OPTIONS.find(option => option.value === asked.get('by'))?.value ?? 'day');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'THIS_WEEK');
  const months = useMonthRange();
  const { days: period, error, fields } = by === 'month' ? months : range;
  const filters: SaleFilters | null = period ? { by, ...period, order_type: orderType || undefined } : null;
  const { load, retry } = useReport<SaleReport>(filters ? JSON.stringify(filters) : null, () => getSaleReport(filters!));
  const report = load.status === 'live' ? load.report : null;
  const empty = report !== null && report.total.days === 0;
  const about = report ? aboutText(report) : '';
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="sale-report">
      <ReportHeader
        title="Sale report"
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadSaleCsv(filters!)}
        print={{ about: `${about}${report?.order_type ? ` · Order type: ${ORDER_TYPE_LABELS[report.order_type]}` : ''}`, body: report ? <SaleBody report={report} link={false} /> : null }}
      />
      <section aria-label="Filters" className={`${CARD} flex flex-col gap-3.5`}>
        <div role="group" aria-label="Hisaab kis se" className="flex flex-wrap items-center gap-1.5">
          <span className="pr-2 font-bold">Hisaab kis se:</span>
          {BY_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              aria-pressed={by === option.value}
              onClick={() => {
                setBy(option.value);
                // The choice is kept in the address, so that Back from a month's days returns to "Mahina".
                const address = new URLSearchParams(window.location.search);
                address.set('by', option.value);
                window.history.replaceState(window.history.state, '', `${window.location.pathname}?${address.toString()}`);
              }}
              className={`h-11 rounded-control px-[18px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${by === option.value ? 'bg-primary-600 text-white' : 'border border-line bg-canvas-muted text-ink-secondary hover:bg-canvas-hover'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {fields}
          <OrderTypeChoice value={orderType} onChange={setOrderType} />
        </div>
        {error ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {error}
          </p>
        ) : null}
      </section>
      {error ? null : load.status === 'loading' ? (
        <LoadingState label="Sale ka hisaab ban raha hai…" rows={7} />
      ) : load.status === 'error' ? (
        <ErrorState title="Sale report nahi ban saki" message={load.message} onRetry={retry} />
      ) : empty ? (
        <EmptyState title={by === 'month' ? 'In mahinon mein koi business day nahi' : 'In dinon mein koi business day nahi'} message="Koi aur muddat chunein." />
      ) : (
        <SaleBody report={load.report} link />
      )}
    </div>
  );
}

// --- The range of months (S-4) -------------------------------------------------------------------------------

const MAX_MONTHS = 12;
const MONTH_PERIODS = [
  { value: 'LAST_6', label: 'Pichle 6 mahine' },
  { value: 'THIS_YEAR', label: 'Is saal' },
  { value: 'LAST_12', label: 'Pichle 12 mahine' },
  { value: 'CUSTOM', label: 'Khud chunein' },
];
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthBack = (month: string, back: number) => {
  const number = monthNumber(month) - back;
  return `${Math.floor(number / 12)}-${String((number % 12) + 1).padStart(2, '0')}`;
};
/** The last day of a month. */
const lastDay = (month: string) => addDays(`${monthBack(month, -1)}-01`, -1);

function useMonthRange() {
  const current = useBusinessToday()?.slice(0, 7) ?? null;
  const [period, setPeriod] = useState('LAST_6');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const chosen =
    period === 'CUSTOM' ? custom : current === null ? null : { from: period === 'THIS_YEAR' ? `${current.slice(0, 4)}-01` : monthBack(current, period === 'LAST_6' ? 5 : 11), to: current };
  const { from = '', to = '' } = chosen ?? {};
  let error: string | undefined;
  if (chosen && period === 'CUSTOM') {
    if (![from, to].every(month => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) error = 'Dono mahine chunein.';
    else if (from > to) error = 'Pehla mahina aakhri mahine ke baad nahi ho sakta.';
    else if (monthNumber(to) - monthNumber(from) >= MAX_MONTHS) error = `Zyada se zyada ${MAX_MONTHS} mahine.`;
  }
  const input = (label: string, part: 'from' | 'to', value: string) => (
    <Field label={label}>
      <input
        type="month"
        className={FIELD}
        value={value}
        onChange={event => {
          setCustom({ from, to, [part]: event.target.value });
          setPeriod('CUSTOM');
        }}
      />
    </Field>
  );
  return {
    days: chosen !== null && error === undefined ? { from, to } : null,
    error,
    fields: (
      <>
        <Choice
          label="Muddat"
          value={period}
          options={MONTH_PERIODS}
          onChange={value => {
            if (value === 'CUSTOM') setCustom({ from, to });
            setPeriod(value);
          }}
        />
        {input('Mahina se', 'from', from)}
        {input('Mahina tak', 'to', to)}
      </>
    ),
  };
}

// --- The two tables ------------------------------------------------------------------------------------------

function aboutText({ by, from, to, total, lines }: SaleReport): string {
  if (by === 'month') return `${from === to ? monthText(from) : `${monthText(from)} se ${monthText(to)}`} · ${lines.length} ${lines.length === 1 ? 'mahina' : 'mahine'}`;
  return `${spanText(from, to)}${total.open ? ' (ab tak)' : ''} · ${count(total.days ?? 0)} din`;
}

const EXTRA: { key: SaleAmount; label: string; kind: keyof typeof KIND_NAMES }[] = [
  { key: 'written_off', label: 'Write-off', kind: 'WRITTEN_OFF' },
  { key: 'cancelled_later', label: 'Baad mein cancel', kind: 'CANCELLED_LATER' },
  { key: 'earlier_orders', label: 'Pehle ke din', kind: 'EARLIER_ORDERS' },
];

/** The figures of a line, in the order of the design. The one place for this table's columns. */
function saleColumns({ by, lines, total }: SaleReport): { label: string; value: (line: SaleLine) => string; strong?: boolean }[] {
  const money = (label: string, key: SaleAmount, strong = false) => ({ label, value: (line: SaleLine) => amount(line[key]), strong });
  const present = (key: SaleAmount) => [...lines, total].some(line => !isZero(line[key]));
  const byMonth = by === 'month';
  return [
    ...(byMonth ? [{ label: 'Din', value: (line: SaleLine) => count(line.days ?? 0) }] : []),
    ...(by === 'cashier' ? [{ label: 'Shifts', value: (line: SaleLine) => (line.shifts === null ? '' : count(line.shifts)) }] : []),
    { label: 'Orders', value: line => count(line.orders).replace('-', '−') },
    money('Items', 'items'),
    money('Discount', 'discounts'),
    money('Delivery', 'delivery_charges'),
    money('Tax', 'tax'),
    money('Sale', 'sale', true),
    ...(byMonth ? [{ label: 'Rozana ausat', value: (line: SaleLine) => wholeRupees(line.sale_per_day) }] : []),
    { label: byMonth ? 'Ausat bill' : 'Ausat', value: line => wholeRupees(line.average) },
    money('Cash', 'cash'),
    money('Card / Jazz', 'card'),
    money('Udhaar', 'credit'),
    // The design's month table has no "Baqi"; it is there when there is something in it, so that the line adds up (S-2).
    ...(!byMonth || present('with_rider') ? [money('Baqi', 'with_rider')] : []),
    ...EXTRA.filter(extra => present(extra.key)).map(extra => money(extra.label, extra.key)),
  ];
}

function lineName(by: SaleBy, line: SaleLine): string {
  if (line.key === 'NO_SHIFT') return EXTRA.some(extra => !isZero(line[extra.key])) || isZero(line.with_rider) ? 'Kisi shift mein nahi' : KIND_NAMES.WITH_RIDER;
  if (line.shift) return `${dayShort(line.shift.business_date)} · ${line.shift.counter_name} · ${line.shift.cashier_name}`;
  if (by === 'order_type') return ORDER_TYPE_LABELS[line.key as OrderType];
  if (by === 'cashier') return line.name ?? '';
  return `${by === 'month' ? monthText(line.key) : dayShort(line.key)}${line.open ? ' (ab tak)' : ''}`;
}
/** Where a day or a month leads; null for the other lines. */
function linePath({ by, order_type }: SaleReport, line: SaleLine): string | null {
  const filter = { order_type };
  if (by === 'day') return `/pos/reports/bills${queryString({ from: line.key, to: line.key, ...filter })}`;
  if (by === 'month' && line.days !== 0) return `/pos/reports/sales${queryString({ by: 'day', from: `${line.key}-01`, to: lastDay(line.key), ...filter })}`;
  return null;
}

function SaleBody({ report, link }: { report: SaleReport; link: boolean }) {
  const { by, lines, total } = report;
  const option = BY_OPTIONS.find(entry => entry.value === by)!;
  const columns = saleColumns(report);
  const byDays = by === 'day' || by === 'month';
  /** A month without a business day has no figures, not zeros. */
  const cell = (line: SaleLine, text: string) => (line.days === 0 ? '—' : text);
  const name = (linked: boolean): SheetColumn<SaleLine> => ({
    label: option.label,
    render: line => {
      const path = linked && link ? linePath(report, line) : null;
      const text = <span className={byDays ? 'whitespace-nowrap' : undefined}>{lineName(by, line)}</span>;
      return path ? (
        <Link to={path} className="font-bold text-info-700 hover:underline print:no-underline">
          {text}
        </Link>
      ) : (
        text
      );
    },
  });
  return (
    <>
      <Card title={option.title}>
        <Sheet<SaleLine>
          label={option.title}
          minWidth="min-w-[1060px]"
          printClass={columns.length > 12 ? 'print:text-[7.5px] print:[&_td]:px-0.5 print:[&_th]:px-0.5 print:[&_thead_th]:text-[7.5px]' : ''}
          rows={lines}
          rowKey={line => line.key}
          columns={[
            name(true),
            ...columns.map(column => ({
              label: column.label,
              numeric: true,
              render: (line: SaleLine): ReactNode => (column.strong ? <strong className="font-extrabold">{cell(line, column.value(line))}</strong> : cell(line, column.value(line))),
            })),
          ]}
          total={['Total', ...columns.map(column => column.value(total))]}
        />
        <SaleNotes report={report} />
      </Card>
      {by === 'order_type' ? null : (
        <Card title={`${option.each}, order type ke hisaab se (Rs)`}>
          <Sheet<SaleLine>
            label={`${option.each}, order type ke hisaab se`}
            minWidth="min-w-[760px]"
            rows={lines}
            rowKey={line => line.key}
            columns={[
              name(false),
              ...ORDER_TYPES.map(type => ({ label: ORDER_TYPE_LABELS[type], numeric: true, render: (line: SaleLine) => cell(line, amount(line.by_type[type])) })),
              { label: 'Sale', numeric: true, render: line => cell(line, amount(line.sale)) },
            ]}
            total={['Total', ...ORDER_TYPES.map(type => amount(total.by_type[type])), amount(total.sale)]}
          />
        </Card>
      )}
    </>
  );
}

const MAIN_NOTE: Record<SaleBy, string> = {
  day: 'Din dabayein to us din ke bills khulte hain. Baqi = rider ke paas, abhi nahi mila.',
  month: 'Mahina dabayein to us mahine ke din khulte hain. Rozana ausat = sale ÷ jitne din restaurant khula. Zyada se zyada 12 mahine.',
  order_type: 'Baqi = rider ke paas, abhi nahi mila.',
  shift: 'Shift = jis shift mein bill paid hua. Jo paisa abhi rider ke paas hai woh kisi shift ka nahi, is liye alag line hai.',
  cashier:
    'Cashier = jis ki shift mein bill paid hua. Jo paisa abhi rider ke paas hai woh kisi cashier ka nahi, is liye alag line hai. "Shift" chunein to har shift ki ek line aati hai.',
};

/** What the figures are, and why a column may not add up downwards: only the lines that apply. */
function SaleNotes({ report: { by, lines, total } }: { report: SaleReport }) {
  const extras = EXTRA.filter(extra => [...lines, total].some(line => !isZero(line[extra.key])));
  const differs = (key: SaleAmount) => sumMoney(lines.map(line => line[key])) !== total[key];
  const inside: Money = taxInside({
    total: { orders: total.orders, items_sent: total.items, cancelled: '0.00', items: total.items, discounts: total.discounts, delivery_charges: total.delivery_charges, tax: total.tax, sale: total.sale, share: null, average: null },
    not_paid: { orders: 0, amount: total.not_paid },
  });
  return (
    <>
      <Note>{MAIN_NOTE[by]}</Note>
      {(['with_rider', ...EXTRA.map(extra => extra.key)] as SaleAmount[]).some(differs) ? (
        <Note testId="own-range-note">
          Har line ka Baqi us {by === 'month' ? 'mahine' : 'din'} ke aakhir ka hai. Rider ne baad mein paisa diya ho to woh Total ke Baqi mein nahi.
        </Note>
      ) : null}
      {extras.length > 0 ? <Note testId="extra-note">{extras.map(extra => `${extra.label} = ${KIND_NAMES[extra.kind]}`).join('. ')}.</Note> : null}
      {!isZero(total.not_paid) ? <Note testId="not-paid-note">Khule din ke orders jo abhi paid nahi: Rs {amount(total.not_paid)}. Yeh Items mein hain, Sale mein nahi.</Note> : null}
      {!isZero(inside) ? <Note testId="tax-note">Tax Rs {amount(inside)} prices ke andar hai, sale mein dobara nahi jurta.</Note> : null}
    </>
  );
}
