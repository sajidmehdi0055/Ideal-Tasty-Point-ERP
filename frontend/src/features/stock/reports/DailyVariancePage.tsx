import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select } from '../../../design-system/components';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import { queryString, useDebouncedValue } from '../../../lib/paging';
import { rsAmount } from '../counts/closing';
import { orderLocationTree } from '../locations-tree';
import { downloadDailyVarianceCsv, getDailyVariance } from './api';
import { useItemCategories, useLocations } from './filter-lists';
import { DAILY_VARIANCE_PATH, ITEM_VARIANCE_PATH } from './paths';
import { PrintTable, REPORT_CELL, REPORT_HEAD, ReportActions, ReportCards, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { DailyVarianceFilters, DailyVarianceReport, VarianceRow, VarianceShow } from './types';
import { useReport } from './use-report';
import { differenceText, isBold, KIND_OPTIONS, kindOf, kindText, longDay, movedText, netText, openingText, percentText, quantityText, reasonText, rsText, SYSTEM_STOCK } from './variance-text';
import { VarianceNotes } from './VarianceNotes';

/**
 * Daily variance `/stock/reports/daily-variance` (Mahir 6.6, docs/engineering/mahir-6.6-daily-variance-contract.md): one day, what should
 * have been there from the last count to this one, what was counted, and the difference in Rs. `count.finalise` and `item.cost.view`,
 * as Din ka hisaab. Every figure comes from the server; read only. No red limit (PKQ-310).
 */
export function DailyVariancePage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(DAILY_VARIANCE_PATH)) {
    return <NoAccessState title="You don't have access to Daily variance" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <DailyVarianceScreen />;
}

const SEARCH_DEBOUNCE_MS = 300;
const SHOWS: { value: VarianceShow | ''; label: string }[] = [
  { value: '', label: 'Sab items' },
  { value: 'DIFFERENCE', label: 'Sirf farq wale' },
  { value: 'SHORT', label: 'Sirf kam nikle' },
  { value: 'OVER', label: 'Sirf zyada nikle' },
  { value: 'NOT_COUNTED', label: 'Jin ki ginti nahi hui' },
];

function DailyVarianceScreen() {
  const today = karachiToday();
  // In the address, so the way back from one item keeps them.
  const [params, setParams] = useSearchParams();
  const day = params.get('day') ?? today;
  const placeId = params.get('place') ?? '';
  const kind = kindOf(params.get('kind'));
  const [show, setShow] = useState<VarianceShow | ''>('');
  const [categoryId, setCategoryId] = useState('');
  const [search, setSearch] = useState('');
  const typed = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const locations = useLocations();
  const categories = useItemCategories();
  const change = (name: string, value: string) =>
    setParams(current => {
      const next = new URLSearchParams(current);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });

  const dayError = !isValidCalendarDate(day) ? 'Din chunein.' : day > today ? 'Aane wala din nahi ho sakta.' : undefined;
  const filters: DailyVarianceFilters | null = dayError
    ? null
    : {
        day, location_id: placeId || undefined, count_type: kind === 'ALL' ? undefined : kind, category_id: categoryId || undefined,
        search: typed || undefined, show: show || undefined,
      };
  const { load, reload } = useReport(filters, getDailyVariance);
  const report = load.status === 'live' && filters ? load.report : null;
  const placeName = placeId ? (locations.find(location => location.id === placeId)?.name ?? report?.rows[0]?.place.name ?? 'Chuni hui jagah') : 'Sab jagah';
  const showPlace = placeId === '';
  const showKind = kind === 'ALL';

  let body: ReactNode;
  if (dayError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Daily variance dekhi ja rahi hai…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Daily variance nahi khul saki" message={load.message} onRetry={reload} />;
  else if (load.report.rows.length === 0) body = <EmptyState title="Is din ki koi ginti nahi mili" message="Din, jagah ya filter badal kar dekhen." />;
  else body = <VarianceTable report={load.report} showPlace={showPlace} showKind={showKind} />;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title="Daily variance"
          description={`${placeName}${dayError ? '' : `, ${longDay(day)}`}: hisaab se kitna saamaan hona chahiye tha, ginti mein kitna nikla, aur farq kitne Rs ka hai.`}
        />
        <ReportActions
          disabled={!report || report.rows.length === 0}
          download={() => downloadDailyVarianceCsv(filters!)}
          print={{
            title: `Daily variance: ${dayError ? '' : longDay(day)}`,
            about: [
              placeName, KIND_OPTIONS.find(option => option.value === kind)!.label, SHOWS.find(option => option.value === show)!.label,
              ...(categoryId ? [categories.find(category => category.id === categoryId)?.name ?? ''] : []), ...(typed ? [`“${typed}”`] : []),
            ].join(' · '),
            table: report ? <VariancePrint report={report} showPlace={showPlace} showKind={showKind} /> : null,
          }}
        />
      </div>
      <section aria-label="Filter" className="grid items-start gap-3.5 rounded-card border border-line bg-canvas px-4 py-4 shadow-card sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Input label="Tareekh" type="date" value={day} max={today} error={dayError} onChange={event => change('day', event.target.value || 'x')} />
        <Select
          label="Jagah"
          value={placeId}
          options={[
            { value: '', label: 'Sab' },
            ...orderLocationTree(locations).map(({ location }) => ({ value: location.id, label: `${location.name}${location.active ? '' : ' (band)'}` })),
            ...(placeId && !locations.some(location => location.id === placeId) ? [{ value: placeId, label: placeName }] : []),
          ]}
          onChange={event => change('place', event.target.value)}
        />
        <Select label="Ginti" value={kind} options={KIND_OPTIONS} onChange={event => change('kind', event.target.value === 'DAILY' ? '' : event.target.value)} />
        <Select
          label="Category"
          value={categoryId}
          options={[{ value: '', label: 'Sab' }, ...categories.map(category => ({ value: category.id, label: category.name }))]}
          onChange={event => setCategoryId(event.target.value)}
        />
        <Select label="Dikhao" value={show} options={SHOWS} onChange={event => setShow(event.target.value as VarianceShow | '')} />
        <Input label="Item" placeholder="Naam ya code" value={search} maxLength={100} onChange={event => setSearch(event.target.value)} />
      </section>
      {report ? <Cards report={report} /> : null}
      {body}
      <div className="flex max-w-[105ch] flex-col gap-3 text-[12.5px] leading-5 text-ink-secondary">
        {report ? <VarianceNotes report={report} /> : null}
        <p>
          Hona chahiye tha = pichli ginti + aaya − bahar gaya − zaya − recipe se laga. Farq = gina gaya − hona chahiye tha. Farq % = recipe se lage hue saamaan ke
          muqable mein. Sab se bara nuqsan (Rs) upar.
        </p>
        <p>
          Hisaab pichli ginti se is ginti tak chalta hai, raat 12 se 12 tak nahi. Aaya = transfer, receiving aur batch jo yahan bana. Bahar gaya = wapsi, doosri
          jagah bheja, ya batch mein laga. Haath se kiya adjustment bhi inhi do khanon mein hai. Rs = ginti post hone ke waqt ka average rate.
        </p>
      </div>
    </div>
  );
}

function Cards({ report: { totals, rows, not_counted: notCounted } }: { report: DailyVarianceReport }) {
  const estimated = totals.estimated_included;
  // Items, not lines: one item may be counted twice in a day, or at several places.
  const items = (sign: number) => plural(new Set(rows.filter(row => Math.sign(Number(row.difference ?? 0)) === sign).map(row => row.item.id)).size, 'item', 'items');
  return (
    <ReportCards
      testid="variance-card"
      cards={[
        { title: 'Kam nikla', value: rsAmount(totals.short_value, estimated), note: items(-1) },
        { title: 'Zyada nikla', value: rsAmount(totals.over_value, estimated), note: items(1) },
        { title: 'Kul farq', value: netText(totals.net_value, estimated), note: 'zyada − kam' },
        { title: 'Ginti nahi hui', value: notCounted, note: `${notCounted === 1 ? 'item' : 'items'}, ${notCounted === 1 ? 'is' : 'in'} ka farq maloom nahi` },
      ]}
    />
  );
}

const counted = (row: VarianceRow) => row.status === 'COUNTED';
interface Figure { label: string; text: (row: VarianceRow) => string; strong?: (row: VarianceRow) => boolean }
const BEFORE: Figure[] = [
  { label: 'Pichli ginti', text: row => quantityText(row.opening) },
  { label: 'Aaya', text: row => movedText(row.came_in) },
  { label: 'Bahar gaya', text: row => movedText(row.went_out) },
  { label: 'Zaya', text: row => movedText(row.wasted) },
  { label: 'Recipe se laga', text: row => movedText(row.recipe) },
  { label: 'Hona chahiye tha', text: row => quantityText(row.book) },
];
const AFTER: Figure[] = [
  { label: 'Farq', text: row => differenceText(row.difference), strong: row => isBold(row.difference) },
  { label: 'Farq %', text: row => percentText(row.difference_pct) },
  { label: 'Farq (Rs)', text: row => rsText(row.difference_value, row.estimated), strong: row => isBold(row.difference_value) },
];
const COUNTED_LABEL = 'Gina gaya';
const NOT_COUNTED_LABEL = 'Nahi gina';
const TOTAL_LABEL = 'Kul (Rs)';

/** One item over the week that ends on the report's day. */
const itemLink = (row: VarianceRow, kind: string) =>
  `${ITEM_VARIANCE_PATH}${queryString({ item: row.item.id, place: row.place.id, from: addDays(row.day, -6), to: row.day, kind })}`;

function VarianceTable({ report, showPlace, showKind }: { report: DailyVarianceReport; showPlace: boolean; showKind: boolean }) {
  const kind = useSearchParams()[0].get('kind') ?? '';
  const number = `${REPORT_CELL} whitespace-nowrap text-right`;
  const figure = (row: VarianceRow, column: Figure) => (
    <td key={column.label} className={`${number} ${column.strong?.(row) ? 'font-extrabold' : ''}`}>
      {column.text(row)}
      {column.label === 'Pichli ginti' && row.first_count ? <span className="block text-[11.5px] font-medium text-ink-muted">{SYSTEM_STOCK}</span> : null}
    </td>
  );
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
      <table aria-label="Daily variance" className="w-full min-w-[1080px] border-separate border-spacing-0 text-left text-[13px] tabular-nums">
        <thead>
          <tr>
            <th scope="col" className={REPORT_HEAD}>Item</th>
            {showPlace ? <th scope="col" className={REPORT_HEAD}>Jagah</th> : null}
            {[...BEFORE.map(column => column.label), COUNTED_LABEL, ...AFTER.map(column => column.label)].map(label => (
              <th key={label} scope="col" className={`${REPORT_HEAD} text-right`}>{label}</th>
            ))}
            <th scope="col" className={REPORT_HEAD}>Wajah</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map(row => (
            <tr key={`${row.item.id}:${row.place.id}:${row.count?.id ?? ''}`} data-testid={`variance-${row.item.item_code}`}>
              <th scope="row" className={`${REPORT_CELL} font-bold text-ink`}>
                <Link to={itemLink(row, kind)} className="underline-offset-2 hover:underline">
                  {row.item.item_name}
                </Link>
                <span className="block text-[12px] font-medium text-ink-muted">{[unitLabel(row.item.base_uom), ...(showKind ? [kindText(row)] : [])].join(' · ')}</span>
              </th>
              {showPlace ? <td className={REPORT_CELL}>{row.place.name}</td> : null}
              {BEFORE.map(column => figure(row, column))}
              <td className={`${number} font-extrabold`}>{counted(row) ? quantityText(row.counted) : <Badge tone="neutral">{NOT_COUNTED_LABEL}</Badge>}</td>
              {AFTER.map(column => figure(row, column))}
              <td className={REPORT_CELL}>{reasonText(row)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-canvas-sunken font-extrabold">
            <th scope="row" colSpan={BEFORE.length + AFTER.length + (showPlace ? 2 : 1)} className="px-3 py-2.5">
              {TOTAL_LABEL}
            </th>
            <td className="whitespace-nowrap px-3 py-2.5 text-right" data-testid="variance-total">
              {rsText(report.totals.net_value, report.totals.estimated_included)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function VariancePrint({ report, showPlace, showKind }: { report: DailyVarianceReport; showPlace: boolean; showKind: boolean }) {
  const columns: PrintColumn<VarianceRow>[] = [
    { label: 'Item', text: row => `${row.item.item_name} (${unitLabel(row.item.base_uom)})${showKind ? ` · ${kindText(row)}` : ''}` },
    ...(showPlace ? [{ label: 'Jagah', text: (row: VarianceRow) => row.place.name }] : []),
    ...BEFORE.map(({ label, text }) => ({ label, text: label === 'Pichli ginti' ? openingText : text, numeric: true })),
    { label: COUNTED_LABEL, numeric: true, text: row => (counted(row) ? quantityText(row.counted) : NOT_COUNTED_LABEL) },
    ...AFTER.map(({ label, text }) => ({ label, text, numeric: true })),
    { label: 'Wajah', text: reasonText },
  ];
  const total = columns.map((column, index) => (index === 0 ? TOTAL_LABEL : column.label === 'Farq (Rs)' ? rsText(report.totals.net_value, report.totals.estimated_included) : ''));
  return (
    <>
      <PrintTable label="Daily variance print" columns={columns} rows={report.rows} total={total} totalOnce />
      <VarianceNotes report={report} />
    </>
  );
}
