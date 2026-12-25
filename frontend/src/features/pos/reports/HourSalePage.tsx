import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { isValidCalendarDate } from '../../../lib/format';
import { queryString } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import type { Money } from '../types';
import { depthClass, highestOf, HourChart, HourNote, hourShort, hoursText, hourText, Swatch } from './hour-parts';
import type { Compared, HourItemRow, HourItems, HourRow, HourSale, HoursFilters, HoursReport, HourUsual, HourView, Measure, UsualRow } from './hour-sales-types';
import { AddonNote, averageText, CategoryNote, columnBlocks, departmentNames, FilterChoice, labelOf, percent, splitColumns, UnpaidNote, useOptions, wholePercent } from './item-sales-parts';
import { downloadHoursCsv, getHours } from './sales-api';
import { amount, changeText, count, dayShort, isNegative, oneDecimal, spanText, weekdayName } from './sales-format';
import {
  Card, Choice, Field, FIELD, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Ghante ke hisaab se `/pos/reports/hours` (Mahir 8.4, docs/engineering/mahir-8.4-hourly-sale-contract.md; design
 * docs/design/mahir-8.4): the sale by the hour the orders were written in, by order type, against a usual day, by
 * category, by item and day by day. A category opens its items. `pos.report.view`.
 */
export function HourSalePage() {
  // A category's link leads to this same page: every navigation starts it afresh from its address.
  const { key, search } = useLocation();
  return (
    <ReportGate title="Ghante ke hisaab se">
      <HourSaleScreen key={key} search={search} />
    </ReportGate>
  );
}

const TITLE = 'Ghante ke hisaab se sale';
const VIEWS: { value: HourView; label: string }[] = [
  { value: 'order_type', label: 'Order type' },
  { value: 'usual', label: 'Aam din se muqabla' },
  { value: 'category', label: 'Category' },
  { value: 'item', label: 'Item' },
  { value: 'day', label: 'Har din alag' },
];
const MEASURES = [
  { value: 'amount', label: 'Rs' },
  { value: 'quantity', label: 'Tadaad' },
];

function HourSaleScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<HourView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'order_type');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'YESTERDAY');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [department, setDepartment] = useState(asked.get('department_id') ?? '');
  const [category, setCategory] = useState(asked.get('category_id') ?? '');
  const [measure, setMeasure] = useState<Measure>(asked.get('measure') === 'quantity' ? 'quantity' : 'amount');
  const isPhone = useMediaQuery('(max-width: 639px)');

  // The usual day compares one day: the last of the range.
  const oneDay = view === 'usual';
  const { day } = range;
  const dayError = day !== null && !isValidCalendarDate(day) ? 'Din chunein.' : undefined;
  const error = oneDay ? dayError : range.error;
  const period = !oneDay ? range.days : day !== null && !dayError ? { from: day, to: day } : null;
  const ofItems = view === 'category' || view === 'item';
  const filters: HoursFilters | null = period && {
    view, ...period, order_type: orderType || undefined, department_id: (ofItems && department) || undefined,
    category_id: (view === 'item' && category) || undefined, measure: ofItems && measure === 'quantity' ? measure : undefined,
  };
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const { options, keep } = useOptions();
  const { load, retry } = useReport<HoursReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getHours(filters!);
    if ('hours' in report) keep(report);
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const empty = report !== null && (report.days === 0 || report.rows.length === 0);
  const about = report ? aboutText(report) : '';
  const chosen = [
    orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, ofItems && department && `Department: ${labelOf(options.departments, department) ?? 'maloom nahi'}`,
    view === 'item' && category && `Category: ${labelOf(options.categories, category) ?? 'maloom nahi'}`,
  ].filter(Boolean);
  const pathOf = (row: HourItemRow) => `/pos/reports/hours${queryString({ ...filters, view: 'item', category_id: row.category_id })}`;
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="hour-sale">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadHoursCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <HourSaleBody report={report} layout="paper" pathOf={null} /> : null }}
      />
      <ViewFilters label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={error}>
        {oneDay ? (
          <Field label="Kaunsa din">
            <input type="date" className={FIELD} value={day ?? ''} onChange={event => range.pickDay(event.target.value)} />
          </Field>
        ) : (
          range.fields
        )}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        {ofItems ? (
          <>
            <FilterChoice label="Department" value={department} options={options.departments} onChange={setDepartment} />
            {view === 'item' ? <FilterChoice label="Category" value={category} options={options.categories} onChange={setCategory} /> : null}
            <Choice label="Dikhana kya hai" value={measure} options={MEASURES} onChange={value => setMeasure(value as Measure)} />
          </>
        ) : null}
      </ViewFilters>
      {error ? null : load.status === 'loading' ? (
        <LoadingState label="Ghanton ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Ghanton ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title={oneDay ? 'Is din koi business day nahi' : 'In dinon mein koi business day nahi'} message={oneDay ? 'Koi aur din chunein.' : 'Koi aur muddat chunein.'} />
      ) : empty ? (
        <EmptyState title={ofItems ? 'Kuch nahi bika' : 'Koi order nahi'} message={chosen.length > 0 ? 'Filter badal kar dekhein.' : 'Is muddat mein koi sale nahi hui.'} />
      ) : (
        <HourSaleBody report={load.report} layout={isPhone ? 'phone' : 'desktop'} pathOf={pathOf} />
      )}
    </div>
  );
}

function aboutText(report: HoursReport): string {
  const days = `${spanText(report.from, report.to)}${report.open ? ' (ab tak)' : ''}`;
  if (report.view === 'usual') {
    const held = report.usual_dates.length;
    return `${days} · muqabla: ${held === 0 ? 'aam din ka hisaab nahi' : `pichle ${held} ${weekdayName(report.from)} ka ausat`}`;
  }
  return `${days} · ${count(report.days)} din · ${ordersText(report.total.orders)}`;
}
const ordersText = (orders: number) => `${count(orders)} ${orders === 1 ? 'order' : 'orders'}`;

/** On a phone the main figure stands right after the hour, so that it needs no sideways scrolling; on paper there are no charts and no links. */
type Layout = 'desktop' | 'phone' | 'paper';
type PathOf = ((row: HourItemRow) => string) | null;

function HourSaleBody({ report, layout, pathOf }: { report: HoursReport; layout: Layout; pathOf: PathOf }) {
  if (report.view === 'usual') return <UsualView report={report} layout={layout} />;
  if (report.view === 'category' || report.view === 'item') return <ItemsView report={report as HourItems} layout={layout} pathOf={pathOf} />;
  return report.view === 'day' ? <DaysView report={report as HourSale} layout={layout} /> : <OrderTypeView report={report as HourSale} layout={layout} />;
}
const Under = ({ children }: { children: ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;
const Strong = ({ children }: { children: ReactNode }) => <strong className="font-extrabold">{children}</strong>;
const HourName = ({ hour }: { hour: number }) => <span className="whitespace-nowrap">{hourText(hour)}</span>;
/** The sale leaves out what the Sale report leaves out (S-1). */
const SaleNote = ({ open }: { open: boolean }) => (
  <Note>
    Sale discount ke baad aur delivery ke sath hai, is liye total Sale report ke barabar hai. Cancel orders shamil nahi.{open ? ' Khule din ke jo orders abhi paid nahi, woh bhi shamil nahi.' : ''}
  </Note>
);

// --- By order type --------------------------------------------------------------------------------------------

function OrderTypeView({ report: { columns, rows, total, busiest, quietest, rush, open }, layout }: { report: HourSale; layout: Layout }) {
  const title = 'Har ghanta, order type ke hisaab se (Rs)';
  const sale: SheetColumn<HourRow> = { label: 'Sale', numeric: true, render: row => <Strong>{amount(row.sale)}</Strong> };
  const phone = layout === 'phone';
  return (
    <>
      <KpiGrid>
        <Kpi label="Sale" value={`Rs ${amount(total.sale)}`}>
          <Under>
            {ordersText(total.orders)} · ausat {averageText(total.average)}
          </Under>
        </Kpi>
        <HourKpi label="Sab se masroof ghanta" row={busiest} />
        <Kpi label="Rush ke 4 ghante" value={rush ? hoursText(rush.first, rush.last) : '—'}>
          <Under>{rush ? `Rs ${amount(rush.sale)} · ${percent(rush.share)}% sale` : ' '}</Under>
        </Kpi>
        <HourKpi label="Sab se halka ghanta" row={quietest} />
      </KpiGrid>
      {layout === 'paper' ? null : (
        <Card title="Har ghante ki sale (Rs)">
          <HourChart
            label={`Har ghante ki sale${busiest ? `; sab se zyada ${hourText(busiest.hour)}, Rs ${amount(busiest.sale)}` : ''}`}
            hours={rows.map(row => ({ hour: row.hour, sale: row.sale, tip: `${hourText(row.hour)}: Rs ${amount(row.sale)} · ${ordersText(row.orders)}` }))}
          />
        </Card>
      )}
      <Card title={title}>
        <Sheet<HourRow>
          label={title}
          minWidth="min-w-[900px]"
          rows={rows}
          rowKey={row => String(row.hour)}
          columns={[
            { label: 'Waqt', render: row => <HourName hour={row.hour} /> },
            ...(phone ? [sale] : []),
            ...columns.map((column, index): SheetColumn<HourRow> => ({ label: ORDER_TYPE_LABELS[column.key as OrderType], numeric: true, render: row => amount(row.amounts[index]) })),
            ...(phone ? [] : [sale]),
            { label: '% sale', numeric: true, render: row => percent(row.share) },
            { label: 'Orders', numeric: true, render: row => count(row.orders) },
            { label: 'Ausat', numeric: true, render: row => averageText(row.average) },
          ]}
          total={[
            'Total', ...(phone ? [amount(total.sale)] : []), ...total.amounts.map(value => amount(value)), ...(phone ? [] : [amount(total.sale)]), wholePercent(total.share), count(total.orders),
            averageText(total.average),
          ]}
        />
        <SaleNote open={open} />
        <HourNote />
      </Card>
    </>
  );
}
const HourKpi = ({ label, row }: { label: string; row: HourRow | null }) => (
  <Kpi label={label} value={row ? hourText(row.hour) : '—'}>
    <Under>{row ? `Rs ${amount(row.sale)} · ${ordersText(row.orders)}` : ' '}</Under>
  </Kpi>
);

// --- Every day its own column ----------------------------------------------------------------------------------

function DaysView({ report: { columns, rows, total, busiest, best_day: bestDay, days, open }, layout }: { report: HourSale; layout: Layout }) {
  const title = 'Har din ka har ghanta (Rs)';
  const highest = highestOf(rows.map(row => row.amounts));
  const totalColumn: SheetColumn<HourRow> = { label: 'Total', numeric: true, render: row => <Strong>{amount(row.sale)}</Strong> };
  const phone = layout === 'phone';
  return (
    <>
      <KpiGrid>
        <Kpi label="Sale" value={`Rs ${amount(total.sale)}`}>
          <Under>
            {count(days)} din · rozana {averageText(total.per_day)}
          </Under>
        </Kpi>
        <Kpi label="Sab se masroof ghanta" value={busiest ? hourText(busiest.hour) : '—'}>
          <Under>{busiest ? `rozana ausat Rs ${averageText(busiest.per_day)}` : ' '}</Under>
        </Kpi>
        <Kpi label="Sab se bari sale" value={bestDay ? dayShort(bestDay.date) : '—'}>
          <Under>{bestDay ? `Rs ${amount(bestDay.sale)}` : ' '}</Under>
        </Kpi>
      </KpiGrid>
      {columnBlocks(columns, layout === 'paper').map(block => (
        <Card key={block.title} title={title + block.title}>
          <Sheet<HourRow>
            label={title + block.title}
            minWidth={columns.length > 3 ? 'min-w-[860px]' : ''}
            printClass={block.columns.length > 7 ? WIDE_PRINT : ''}
            rows={rows}
            rowKey={row => String(row.hour)}
            columns={[
              { label: 'Waqt', render: row => <HourName hour={row.hour} /> },
              ...(phone ? [totalColumn] : []),
              ...block.columns.map(({ label, index }): SheetColumn<HourRow> => ({
                label, numeric: true, cellClass: row => depthClass(Number(row.amounts[index]), highest), render: row => amount(row.amounts[index]),
              })),
              ...(block.last ? [...(phone ? [] : [totalColumn]), { label: 'Rozana ausat', numeric: true, render: (row: HourRow) => averageText(row.per_day) }] : []),
            ]}
            total={[
              'Total', ...(phone ? [amount(total.sale)] : []), ...block.columns.map(({ index }) => amount(total.amounts[index])),
              ...(block.last ? [...(phone ? [] : [amount(total.sale)]), averageText(total.per_day)] : []),
            ]}
          />
          {block.last ? (
            <>
              <Note>
                {layout === 'paper' ? '' : 'Gehra rang = zyada sale. '}Har din ka total us din ki Sale report ke barabar hai. Zyada se zyada 31 din{layout === 'paper' ? '' : '; din zyada hon to table side par khisakta hai'}.
              </Note>
              <SaleNote open={open} />
              <HourNote />
            </>
          ) : null}
        </Card>
      ))}
    </>
  );
}
const WIDE_PRINT = 'print:text-[8px] print:[&_td]:px-0.5 print:[&_th]:px-0.5 print:[&_thead_th]:text-[8px]';

// --- Category and item -----------------------------------------------------------------------------------------

const KIND_LABELS = { CATEGORY: null, ITEM: null, DEAL: 'Deal', ADDON: 'Add-on' } as const;
const DENSE = 'min-w-[1080px] not-print:[&_tbody_td]:px-1.5 not-print:[&_tbody_td]:text-[12.5px] not-print:[&_tfoot_td]:px-1.5 not-print:[&_tfoot_td]:text-[12.5px] [&_thead_th]:whitespace-nowrap';

function ItemsView({ report, layout, pathOf }: { report: HourItems; layout: Layout; pathOf: PathOf }) {
  const { view, measure, hours, rows, total, top, busiest } = report;
  const byQuantity = measure === 'quantity';
  const first = view === 'category' ? 'Category' : 'Item';
  const title = `${view === 'category' ? 'Kaunsi category' : 'Kaunsa item'} kis ghante bik${view === 'category' ? 'ti' : 'ta'} hai (${byQuantity ? 'tadaad' : 'Rs'})`;
  /** The figure of an hour, and of the whole row, by the measure. */
  const cell = (row: Pick<HourItemRow, 'amounts' | 'quantities'>, index: number) => (byQuantity ? count(row.quantities[index] ?? 0) : amount(row.amounts[index]));
  const sum = (row: { quantity: number; amount: Money }) => (byQuantity ? count(row.quantity) : amount(row.amount));
  const value = (row: { quantity: number; amount: Money }) => (byQuantity ? `${count(row.quantity)} bika` : `Rs ${amount(row.amount)}`);
  const valuesOf = (row: HourItemRow) => (byQuantity ? row.quantities : row.amounts);
  const highest = highestOf(rows.map(valuesOf));
  const totalColumn: SheetColumn<HourItemRow> = { label: 'Total', numeric: true, render: row => <Strong>{sum(row)}</Strong> };
  const phone = layout === 'phone';
  const blocks = splitColumns(hours.map(hourShort), layout === 'paper', (from, to) => hoursText(hours[from]!, hours[to]!));
  return (
    <>
      <KpiGrid>
        <Kpi label={byQuantity ? 'Kitna bika' : 'Items ki sale'} value={byQuantity ? count(total.quantity) : `Rs ${amount(total.amount)}`}>
          <Under>{byQuantity ? (total.addon_quantity > 0 ? `add-on alag: ${count(total.addon_quantity)}` : ' ') : 'discount aur delivery se pehle'}</Under>
        </Kpi>
        <Kpi label={view === 'category' ? 'Sab se bari category' : 'Sab se bara item'} value={top?.name ?? '—'}>
          <Under>{top ? `${value(top)} · sab se zyada ${hourText(top.hour)}` : ' '}</Under>
        </Kpi>
        <Kpi label="Sab se masroof ghanta" value={busiest ? hourText(busiest.hour) : '—'}>
          <Under>{busiest ? value(busiest) : ' '}</Under>
        </Kpi>
      </KpiGrid>
      {blocks.map(block => (
        <Card key={block.title} long title={title + block.title}>
          <Sheet<HourItemRow>
            label={title + block.title}
            minWidth={DENSE}
            printClass={WIDE_PRINT}
            rows={rows}
            rowKey={row => `${row.category_id}:${row.kind}:${row.key}`}
            columns={[
              {
                label: first,
                render: row => (
                  <span className="inline-block min-w-[110px] print:min-w-0">
                    {pathOf && view === 'category' ? (
                      <Link to={pathOf(row)} className="font-bold text-info-700 hover:underline">
                        {row.name}
                      </Link>
                    ) : (
                      row.name
                    )}
                    <span className="block text-[12px] text-ink-secondary print:text-[7.5px]">
                      {view === 'category' ? departmentNames(row.departments) : [row.category_name, KIND_LABELS[row.kind]].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                ),
              },
              ...(phone ? [totalColumn] : []),
              ...block.columns.map(({ label, index }): SheetColumn<HourItemRow> => ({
                label, numeric: true, cellClass: row => depthClass(Number(valuesOf(row)[index]), highest), render: row => cell(row, index),
              })),
              ...(block.last && !phone ? [totalColumn] : []),
            ]}
            total={['Total', ...(phone ? [sum(total)] : []), ...block.columns.map(({ index }) => cell(total, index)), ...(block.last && !phone ? [sum(total)] : [])]}
          />
          {block.last ? (
            <>
              <Note>
                {layout === 'paper' ? '' : `Gehra rang = zyada ${byQuantity ? 'bika' : 'sale'}. `}Upar likha waqt ghante ka shuru hai (8 PM = 8 se 9 PM). Total Item sale ke barabar hai, discount aur delivery se pehle.
                {pathOf && view === 'category' ? ` ${first} dabayein to us ke items isi tarah khulte hain.` : ''}
              </Note>
              <CategoryNote />
              <AddonNote />
              <UnpaidNote />
              <HourNote />
            </>
          ) : null}
        </Card>
      ))}
    </>
  );
}

// --- Against a usual day (H-5) ---------------------------------------------------------------------------------

/** Green above and red below the usual. */
const tone = (value: string | null) => (value === null || Number(value) === 0 ? '' : value.startsWith('-') ? 'font-bold text-danger-700' : 'font-bold text-success-700');
/** A difference in whole rupees with its sign ("+3,400", "−1,300"); "—" for none. */
function signedRupees(value: Money | null): string {
  if (value === null) return '—';
  const text = averageText(value.replace('-', ''));
  return text === '0' ? text : `${isNegative(value) ? '−' : '+'}${text}`;
}
const Difference = ({ value }: { value: Money | null }) => <span className={tone(value)}>{signedRupees(value)}</span>;
const Change = ({ value }: { value: string | null }) => <span className={tone(value)}>{changeText(value)}</span>;

function UsualView({ report, layout }: { report: HourUsual; layout: Layout }) {
  const { rows, total, so_far: soFar, usual_dates: dates, current_hour: currentHour, best, worst, open, from } = report;
  const weekday = weekdayName(from);
  const usual = `Aam ${weekday}`;
  const title = `Har ghanta, aam ${weekday} ke muqable mein`;
  // The running hour counts whole on the usual side (H-5), so the words name its end, not "now".
  const until = !open ? 'aam din' : currentHour === null ? 'is waqt tak aam din' : `aam din ${hourShort((currentHour + 1) % 24)} tak`;
  const against = (usualText: string, change: string | null) => (dates.length === 0 ? 'aam din ka hisaab nahi' : `${until} ${usualText} · ${changeText(change)}`);
  const column = (label: string, render: (row: UsualRow) => ReactNode): SheetColumn<UsualRow> => ({ label, numeric: true, render });
  const orders = (value: Compared) => (value.orders === null ? '—' : count(value.orders));
  // Column and total together: on a phone the sale and its difference come first.
  const cells: { column: SheetColumn<UsualRow>; total: ReactNode; first?: number }[] = [
    { column: column('Orders', orders), total: orders(total) },
    { column: column('Aam orders', row => oneDecimal(row.usual_orders)), total: oneDecimal(total.usual_orders) },
    { column: column('Sale Rs', row => <Strong>{amount(row.sale)}</Strong>), total: amount(total.sale), first: 1 },
    { column: column('Aam sale', row => averageText(row.usual_sale)), total: averageText(total.usual_sale), first: 2 },
    { column: column('Farq Rs', row => <Difference value={row.difference} />), total: signedRupees(total.difference) },
    { column: column('Farq %', row => <Change value={row.change} />), total: changeText(total.change), first: 3 },
    { column: column('Ab tak Rs', row => amount(row.so_far)), total: '' },
    { column: column('Aam ab tak', row => averageText(row.usual_so_far)), total: '' },
    { column: column('Ab tak farq', row => <Change value={row.so_far_change} />), total: '' },
  ];
  const ordered = layout === 'phone' ? [...cells].sort((a, b) => (a.first ?? 9) - (b.first ?? 9)) : cells;
  const card = (label: string, row: UsualRow | null) => (
    <Kpi label={label} value={row ? hourText(row.hour) : '—'}>
      <Under>{row ? `Rs ${amount(row.sale)} · ${signedRupees(row.difference)}` : ' '}</Under>
    </Kpi>
  );
  return (
    <>
      <KpiGrid>
        <Kpi label="Sale" value={`Rs ${amount(soFar.sale)}`}>
          <Under>{against(averageText(soFar.usual_sale), soFar.change)}</Under>
        </Kpi>
        <Kpi label="Orders" value={orders(soFar)}>
          <Under>{against(oneDecimal(soFar.usual_orders), soFar.orders_change)}</Under>
        </Kpi>
        {card('Aam din se sab se behtar', best)}
        {card('Aam din se sab se kam', worst)}
      </KpiGrid>
      {layout === 'paper' ? null : (
        <Card title={`Is din ki sale, aam ${weekday} ke muqable mein (Rs)`}>
          <div className="flex flex-wrap gap-4 text-[13px] font-semibold text-ink-secondary">
            <Swatch tone="usual">{usual}</Swatch>
            <Swatch tone="sale">{dayShort(from)}</Swatch>
          </div>
          <HourChart
            compared
            label={`Har ghante ki sale aur aam ${weekday} ki sale`}
            hours={rows.map(row => ({
              hour: row.hour, sale: row.sale, usual: row.usual_sale, tip: `${hourText(row.hour)}: is din ${row.sale === null ? '—' : `Rs ${amount(row.sale)}`}, aam din ${row.usual_sale === null ? '—' : `Rs ${averageText(row.usual_sale)}`}`,
            }))}
          />
        </Card>
      )}
      <Card title={title}>
        <Sheet<UsualRow>
          label={title}
          minWidth="min-w-[900px]"
          rows={rows}
          rowKey={row => String(row.hour)}
          columns={[
            {
              label: 'Waqt',
              render: row => (
                <>
                  <HourName hour={row.hour} />
                  {row.hour === currentHour ? <span className="text-ink-secondary"> (abhi)</span> : null}
                </>
              ),
            },
            ...ordered.map(entry => entry.column),
          ]}
          total={['Total', ...ordered.map(entry => entry.total)]}
        />
        <Note testId="usual-note">{usualText(weekday, dates)}</Note>
        <Note>
          "Ab tak" = pehle ghante se us ghante tak ka jor.
          {open ? ' Yeh din abhi chal raha hai: "Ab tak farq" dekhein, poore din ka total nahi. Jo ghanta abhi chal raha hai woh aam din mein poora gina gaya hai, is liye ghanta khatam hone tak din asal se halka nazar aa sakta hai. Aage ke ghanton mein sirf aam din ki sale hai.' : ''}
        </Note>
        <SaleNote open={open} />
        <HourNote />
      </Card>
    </>
  );
}

/** Which days the usual day is the average of. */
function usualText(weekday: string, dates: readonly string[]): string {
  if (dates.length === 0) return `Pichle 4 hafton mein koi ${weekday} khula nahi tha, is liye aam din ka hisaab nahi.`;
  const plain = dates.map(date => dayShort(date).replace(/^\w+ /, '')).join(', ');
  const which = dates.length === 4 ? `pichle 4 ${weekday} ka ausat` : `pichle 4 hafton mein sirf ${dates.length} ${weekday} khula tha, ${dates.length === 1 ? 'us ki sale' : 'un ka ausat'}`;
  return `Aam ${weekday} = ${which} (${plain} ${dates.at(-1)!.slice(0, 4)}).`;
}
