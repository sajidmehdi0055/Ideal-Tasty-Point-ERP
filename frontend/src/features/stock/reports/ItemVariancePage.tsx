import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select } from '../../../design-system/components';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, isValidCalendarDate, karachiToday, unitLabel } from '../../../lib/format';
import { getItem } from '../../items/api';
import type { Item } from '../../items/types';
import { ItemPicker } from '../ledger/ItemPicker';
import { orderLocationTree } from '../locations-tree';
import { downloadItemVarianceCsv, getItemVariance } from './api';
import { useLocations } from './filter-lists';
import { ITEM_VARIANCE_PATH } from './paths';
import { PrintTable, REPORT_CELL, REPORT_HEAD, ReportActions, ReportCards, ReportTabs, useCanOpenReport, type PrintColumn } from './shared';
import type { ItemVarianceFilters, ItemVarianceReport, VarianceRow } from './types';
import { useReport } from './use-report';
import { coveredDays, differenceText, isBold, KIND_OPTIONS, kindOf, kindText, longRange, movedText, netText, openingText, percentText, quantityText, reasonText, rsText, SYSTEM_STOCK } from './variance-text';
import { VarianceNotes } from './VarianceNotes';

/**
 * One item over several days `/stock/reports/daily-variance/item?item=&place=&from=&to=&kind=` (Mahir 6.6 contract V-11): a row per count,
 * what was really used against the recipe need, with sums; opened from a row of Daily variance. Read only.
 */
export function ItemVariancePage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(ITEM_VARIANCE_PATH)) {
    return <NoAccessState title="You don't have access to Daily variance" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ItemVarianceScreen />;
}

const MAX_DAYS = 31;

function rangeErrorOf(from: string, to: string, today: string): string | undefined {
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) return 'Dono din chunein.';
  if (from > to) return 'Pehla din aakhri din ke baad nahi ho sakta.';
  if (to > today) return 'Aane wala din nahi ho sakta.';
  return addDays(from, MAX_DAYS - 1) < to ? `Zyada se zyada ${MAX_DAYS} din.` : undefined;
}

function ItemVarianceScreen() {
  const today = karachiToday();
  const [params, setParams] = useSearchParams();
  const itemId = params.get('item') ?? '';
  const placeId = params.get('place') ?? '';
  const to = params.get('to') ?? today;
  const from = params.get('from') ?? (isValidCalendarDate(to) ? addDays(to, -6) : '');
  const kind = kindOf(params.get('kind'));
  const locations = useLocations();
  const [item, setItem] = useState<Item | null>(null);
  // While another item is looked for, the report stays on the last one.
  const [searching, setSearching] = useState(false);
  const change = (name: string, value: string) =>
    setParams(current => {
      const next = new URLSearchParams(current);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });

  // The item of the address, for the picker; the report itself brings the name of its item.
  useEffect(() => {
    if (!itemId || item?.id === itemId) return undefined;
    let ignore = false;
    getItem(itemId).then(answer => { if (!ignore) setItem(answer); }, () => {});
    return () => {
      ignore = true;
    };
  }, [itemId, item]);

  const rangeError = rangeErrorOf(from, to, today);
  const filters: ItemVarianceFilters | null = rangeError || !itemId || !placeId
    ? null
    : { item_id: itemId, location_id: placeId, date_from: from, date_to: to, count_type: kind === 'ALL' ? undefined : kind };
  const { load, reload } = useReport(filters, getItemVariance);
  const report = load.status === 'live' && filters ? load.report : null;
  const rangeText = rangeError ? '' : longRange(from, to);
  const placeName = report?.place.name ?? locations.find(location => location.id === placeId)?.name ?? '';
  const itemName = report?.item.item_name ?? (item?.id === itemId ? item.item_name : 'Ek item');
  const figures = figuresOf(report?.rows ?? []);
  const showOut = figures.some(figure => figure.label === 'Bahar gaya');

  let body: ReactNode;
  if (rangeError) body = null;
  else if (!filters) body = <EmptyState title="Item aur jagah chunein" message="Ek item aur ek jagah: us ki har ginti ka farq nazar aayega." />;
  else if (load.status === 'loading') body = <LoadingState label="Item ka farq dekha ja raha hai…" rows={6} />;
  else if (load.status === 'error') body = <ErrorState title="Item ka farq nahi khul saka" message={load.message} onRetry={reload} />;
  else if (load.report.rows.length === 0) body = <EmptyState title="In dinon mein is item ki ginti nahi hui" message="Din, jagah ya ginti ki qism badal kar dekhen." />;
  else body = <ItemVarianceTable report={load.report} figures={figures} showKind={kind === 'ALL'} />;

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro
          title={[itemName, rangeText].filter(Boolean).join(': ')}
          description={`${placeName ? `${placeName}. ` : ''}Ek item ka farq har ginti par, taake pata chale nuqsan roz ho raha hai ya ek din hua.`}
        />
        <ReportActions
          disabled={!report || report.rows.length === 0}
          download={() => downloadItemVarianceCsv(filters!)}
          print={{
            title: `Daily variance: ${itemName}${report ? ` (${unitLabel(report.item.base_uom)})` : ''}`,
            about: [rangeText, placeName, KIND_OPTIONS.find(option => option.value === kind)!.label].join(' · '),
            table: report ? <ItemVariancePrint report={report} figures={figures} showKind={kind === 'ALL'} /> : null,
          }}
        />
      </div>
      <section aria-label="Filter" className="grid items-start gap-3.5 rounded-card border border-line bg-canvas px-4 py-4 shadow-card sm:grid-cols-2 xl:grid-cols-5">
        <Input label="Kab se" type="date" value={from} max={today} error={rangeError} onChange={event => change('from', event.target.value || 'x')} />
        <Input label="Kab tak" type="date" value={to} max={today} onChange={event => change('to', event.target.value || 'x')} />
        <Select
          label="Jagah"
          value={placeId}
          options={[
            ...(placeId ? [] : [{ value: '', label: 'Chunein' }]),
            ...orderLocationTree(locations).map(({ location }) => ({ value: location.id, label: `${location.name}${location.active ? '' : ' (band)'}` })),
            ...(placeId && !locations.some(location => location.id === placeId) ? [{ value: placeId, label: placeName || 'Chuni hui jagah' }] : []),
          ]}
          onChange={event => change('place', event.target.value)}
        />
        <Select label="Ginti" value={kind} options={KIND_OPTIONS} onChange={event => change('kind', event.target.value === 'DAILY' ? '' : event.target.value)} />
        <ItemPicker
          key={item?.id === itemId ? itemId : ''}
          value={!searching && item?.id === itemId ? item : null}
          placeholder="Naam ya code"
          includeInactive
          onChange={chosen => {
            setSearching(chosen === null);
            if (chosen === null) return;
            setItem(chosen);
            change('item', chosen.id);
          }}
        />
      </section>
      {report && report.rows.length > 0 ? <Cards report={report} days={(Date.parse(to) - Date.parse(from)) / 86_400_000 + 1} /> : null}
      {body}
      <div className="flex max-w-[105ch] flex-col gap-3 text-[12.5px] leading-5 text-ink-secondary">
        {report && report.left_out > 0 ? (
          <p>
            {report.left_out} doosri qism ki ginti yahan nahi dikhayi gayi. Hisaab har ginti par naya shuru hota hai, is liye kisi line ki pichli ginti woh bhi ho
            sakti hai; poora silsila “Dono” mein hai.
          </p>
        ) : null}
        {report ? <VarianceNotes report={report} /> : null}
        <p>
          Jis din ginti nahi hui, us din ka hisaab agli ginti mein aata hai. Asal mein laga = pichli ginti + aaya{showOut ? ' − bahar gaya' : ''} − zaya − gina gaya.
          Zyada se zyada {MAX_DAYS} din ek sath.
        </p>
      </div>
    </div>
  );
}

function Cards({ report: { item, totals }, days }: { report: ItemVarianceReport; days: number }) {
  const unit = unitLabel(item.base_uom);
  return (
    <ReportCards
      testid="item-variance-card"
      cards={[
        { title: 'Recipe se laga', value: `${quantityText(totals.recipe)} ${unit}`, note: 'itna lagna chahiye tha' },
        { title: 'Asal mein laga', value: `${quantityText(totals.used)} ${unit}`, note: 'ginti ke hisaab se' },
        { title: 'Farq', value: `${differenceText(totals.difference)} ${unit}`, note: totals.difference_pct === null ? 'recipe se kuch nahi laga' : `${percentText(totals.difference_pct)} recipe ke muqable mein` },
        { title: 'Farq (Rs)', value: netText(totals.net_value, totals.estimated_included), note: `${days} din mein` },
      ]}
    />
  );
}

interface Figure {
  label: string;
  text: (row: VarianceRow) => string;
  total: (totals: ItemVarianceReport['totals']) => string;
  /** Bold cells. */
  strong?: (row: VarianceRow) => boolean;
}
/** The columns; "Bahar gaya" only when something went out (the CSV always has it). */
function figuresOf(rows: VarianceRow[]): Figure[] {
  return [
    { label: 'Pichli ginti', text: row => quantityText(row.opening), total: totals => (totals.opening === null ? '' : quantityText(totals.opening)) },
    { label: 'Aaya', text: row => movedText(row.came_in), total: totals => movedText(totals.came_in) },
    ...(rows.some(row => Number(row.went_out) !== 0)
      ? [{ label: 'Bahar gaya', text: (row: VarianceRow) => movedText(row.went_out), total: (totals: ItemVarianceReport['totals']) => movedText(totals.went_out) }]
      : []),
    { label: 'Zaya', text: row => movedText(row.wasted), total: totals => movedText(totals.wasted) },
    { label: 'Recipe se laga', text: row => movedText(row.recipe), total: totals => movedText(totals.recipe) },
    { label: 'Asal mein laga', text: row => quantityText(row.used), total: totals => quantityText(totals.used), strong: () => true },
    { label: 'Hona chahiye tha', text: row => quantityText(row.book), total: () => '' },
    { label: 'Gina gaya', text: row => quantityText(row.counted), total: totals => (totals.counted === null ? '' : quantityText(totals.counted)) },
    { label: 'Farq', text: row => differenceText(row.difference), total: totals => differenceText(totals.difference), strong: row => isBold(row.difference) },
    { label: 'Farq (Rs)', text: row => rsText(row.difference_value, row.estimated), total: totals => rsText(totals.net_value, totals.estimated_included), strong: row => isBold(row.difference_value) },
  ];
}
const dayLabel = (row: VarianceRow, showKind: boolean) => `${coveredDays(row)}${showKind ? ` · ${kindText(row)}` : ''}`;

function ItemVarianceTable({ report, figures, showKind }: { report: ItemVarianceReport; figures: Figure[]; showKind: boolean }) {
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-canvas shadow-card">
      <table aria-label="Item ka farq" className="w-full min-w-[980px] border-separate border-spacing-0 text-left text-[13px] tabular-nums">
        <thead>
          <tr>
            <th scope="col" className={REPORT_HEAD}>Ginti ka din</th>
            {figures.map(figure => <th key={figure.label} scope="col" className={`${REPORT_HEAD} text-right`}>{figure.label}</th>)}
            <th scope="col" className={REPORT_HEAD}>Wajah</th>
          </tr>
        </thead>
        <tbody>
          {report.rows.map(row => (
            <tr key={row.count!.id} data-testid={`item-variance-${row.count!.number}`}>
              <th scope="row" className={`${REPORT_CELL} whitespace-nowrap font-bold text-ink`}>{dayLabel(row, showKind)}</th>
              {figures.map(figure => (
                <td key={figure.label} className={`${REPORT_CELL} whitespace-nowrap text-right ${figure.strong?.(row) ? 'font-extrabold' : ''}`}>
                  {figure.text(row)}
                  {figure.label === 'Pichli ginti' && row.first_count ? <span className="block text-[11.5px] font-medium text-ink-muted">{SYSTEM_STOCK}</span> : null}
                </td>
              ))}
              <td className={REPORT_CELL}>{reasonText(row)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-canvas-sunken font-extrabold" data-testid="item-variance-total">
            <th scope="row" className="px-3 py-2.5">Kul</th>
            {figures.map(figure => <td key={figure.label} className="whitespace-nowrap px-3 py-2.5 text-right">{figure.total(report.totals)}</td>)}
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function ItemVariancePrint({ report, figures, showKind }: { report: ItemVarianceReport; figures: Figure[]; showKind: boolean }) {
  const columns: PrintColumn<VarianceRow>[] = [
    { label: 'Ginti ka din', text: row => dayLabel(row, showKind) },
    ...figures.map(({ label, text }) => ({ label, text: label === 'Pichli ginti' ? openingText : text, numeric: true })),
    { label: 'Wajah', text: reasonText },
  ];
  return (
    <>
      <PrintTable label="Item variance print" columns={columns} rows={report.rows} total={['Kul', ...figures.map(figure => figure.total(report.totals)), '']} totalOnce />
      <VarianceNotes report={report} />
    </>
  );
}
