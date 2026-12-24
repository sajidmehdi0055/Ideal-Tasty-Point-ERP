import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Badge, EmptyState, ErrorState, LoadingState, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDate, formatQuantity, isValidCalendarDate, karachiToday, plural, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { listPlaces } from '../../pos/api';
import type { OrderType } from '../../pos/order-types';
import { orderTypesText } from '../../recipes/line-order-types';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { ItemPicker } from '../ledger/ItemPicker';
import { downloadWhereUsedCsv, getWhereUsed } from './api';
import { periodDays, PERIODS, type Period } from './periods';
import { describeReportError, PrintTable, ReportActions, ReportTabs, useCanOpenReport, WHERE_USED_PATH, type PrintColumn } from './shared';
import type { WhereUsedFilters, WhereUsedReport, WhereUsedRow } from './types';

/**
 * Recipe mein kahan `/stock/reports/where-used` (Mahir 6.4, docs/engineering/mahir-6.4-ingredient-usage-contract.md U-8, U-9): one
 * ingredient, every recipe in force with it (sizes, add-ons, batch recipes), how much one takes, the line's order types, and how
 * many were sold in the range. `recipe.view` (as the Recipe screens).
 */
export function WhereUsedPage() {
  const canOpen = useCanOpenReport();
  if (!canOpen(WHERE_USED_PATH)) {
    return <NoAccessState title="You don't have access to Recipe mein kahan" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <WhereUsedScreen />;
}

const KIND: Record<WhereUsedRow['kind'], { label: string; tone: 'info' | 'neutral' }> = {
  SIZE: { label: 'Food item', tone: 'info' },
  ADDON: { label: 'Add-on', tone: 'info' },
  BATCH: { label: 'Batch recipe', tone: 'neutral' },
};

/** "Pizza · Medium"; a batch "Cheese sauce (batch, 2 kg)". */
export function whereName(row: WhereUsedRow): string {
  if (row.kind === 'BATCH') return `${row.item_name} (batch, ${formatQuantity(row.output_quantity ?? '0').text} ${unitLabel(row.output_uom ?? '')})`;
  return [row.item_name, row.size_name].filter(Boolean).join(' · ');
}
const typesText = (row: WhereUsedRow) => (row.kind === 'BATCH' ? '–' : row.order_types ? orderTypesText(row.order_types as OrderType[]) : 'Sab');

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: WhereUsedReport };

function WhereUsedScreen() {
  const can = useCan();
  const today = karachiToday();
  const [item, setItem] = useState<Item | null>(null);
  const [period, setPeriod] = useState<Period>('THIS_MONTH');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [departments, setDepartments] = useState<{ value: string; label: string }[]>([]);
  const [answer, setAnswer] = useState<{ key: string; load: Load } | null>(null);
  const [token, setToken] = useState(0);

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
  const filters = useMemo<WhereUsedFilters | null>(
    () => (item ? { item_id: item.id, date_from: days.from, date_to: days.to, department_id: departmentId || undefined } : null),
    [item, days.from, days.to, departmentId],
  );
  const key = JSON.stringify(filters);

  // The department filter uses the POS department list (menu.view / pos.setup), as the Recipe list; without it the select is hidden.
  const mayListDepartments = can('menu.view') || can('pos.setup');
  useEffect(() => {
    if (!mayListDepartments) return undefined;
    let ignore = false;
    listPlaces('departments', { limit: 100 }).then(
      page => {
        if (!ignore) setDepartments(page.rows.map(row => ({ value: row.id, label: row.name })));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [mayListDepartments]);

  useEffect(() => {
    if (rangeError || key === 'null') return undefined;
    let ignore = false;
    getWhereUsed(JSON.parse(key) as WhereUsedFilters).then(
      value => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report: value } });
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
  const rangeText = rangeError ? '' : `${formatDate(`${days.from}T12:00:00+05:00`)} – ${formatDate(`${days.to}T12:00:00+05:00`)}`;

  let body: ReactNode;
  if (!filters) body = <EmptyState title="Ek ingredient chunen" message="Upar se ingredient chunen: woh kin recipes mein lagta hai, yahan nazar aayega." />;
  else if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading recipes…" rows={4} />;
  else if (load.status === 'error') {
    body = (
      <ErrorState
        title="Couldn't load the recipes"
        message={load.message}
        onRetry={() => {
          setAnswer(null);
          setToken(value => value + 1);
        }}
      />
    );
  } else if (load.report.rows.length === 0) {
    body = <EmptyState title="Yeh ingredient kisi lagu recipe mein nahi" message="Department badlen ya doosra ingredient chunen." />;
  } else {
    body = <WhereTable report={load.report} />;
  }

  const unit = live ? unitLabel(live.report.item.base_uom) : '';
  const printColumns: PrintColumn<WhereUsedRow>[] = [
    { label: 'Kahan istemal hota hai', text: whereName },
    { label: 'Qism', text: row => KIND[row.kind].label },
    { label: 'Ek par miqdar', numeric: true, text: row => `${formatQuantity(row.per_unit).text} ${unit}` },
    { label: 'Order type', text: typesText },
    { label: 'Is arse mein bike', numeric: true, text: row => (row.sold === null ? '–' : String(row.sold)) },
  ];

  return (
    <div className="flex flex-col gap-5">
      <ReportTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Recipe mein kahan" description="Ek ingredient chunen: woh kin dishes, add-ons aur batch recipes mein kitna lagta hai (abhi lagu recipe)." />
        <ReportActions
          disabled={!live || live.report.rows.length === 0 || !filters}
          download={() => downloadWhereUsedCsv(filters!)}
          print={{
            title: `Recipe mein kahan: ${live ? `${live.report.item.name} (${live.report.item.code})` : ''}`,
            about: [rangeText, departments.find(entry => entry.value === departmentId)?.label ?? 'Sab departments'].join(' · '),
            table: live ? <PrintTable label="Recipe mein kahan print" columns={printColumns} rows={live.report.rows} /> : null,
          }}
        />
      </div>
      <section aria-label="Filters" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3.5 shadow-card">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-[300px]">
            <ItemPicker label="Ingredient" value={item} onChange={setItem} includeInactive />
          </div>
          <ToolbarSelect label="Period" value={period} options={PERIODS.map(entry => ({ ...entry }))} onChange={choosePeriod} className="w-[160px]" />
          {period === 'CUSTOM' ? (
            <>
              <input type="date" aria-label="From day" value={from} max={today} onChange={event => setFrom(event.target.value)} className={FIELD} />
              <input type="date" aria-label="To day" value={to} max={today} onChange={event => setTo(event.target.value)} className={FIELD} />
            </>
          ) : null}
          {departments.length > 0 ? (
            <ToolbarSelect label="Department" value={departmentId} options={[{ value: '', label: 'Department: Sab' }, ...departments]} onChange={setDepartmentId} className="w-[180px]" />
          ) : null}
        </div>
        {rangeError ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {rangeError}
          </p>
        ) : null}
      </section>
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        Sirf abhi lagu (manzoor shuda) recipe ka version. “Is arse mein bike” = is arse mein Ready hui (aur wapas na li gayi) dishes jin ki recipe mein yeh
        ingredient tha, aap ki locations par; order type wali line mein woh dishes bhi gini jati hain jin ke order type par yeh line nahi lagi. Batch recipe
        mein miqdar zaya % ke saath hai. Department chunne par batch recipes nazar nahi aatin. Din = calendar ka din.
      </p>
    </div>
  );
}

const FIELD = 'h-9 rounded-control border border-line-strong bg-canvas px-3 text-[13px] font-medium text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100';

function WhereTable({ report }: { report: WhereUsedReport }) {
  const head = 'border-b border-line bg-canvas-sunken px-3 py-2 text-left align-bottom text-[11.5px] font-semibold text-ink-muted';
  const cell = 'border-b border-line px-3 py-2';
  const unit = unitLabel(report.item.base_uom);
  return (
    <section aria-label="Recipe mein kahan list" className="rounded-card border border-line bg-canvas shadow-card">
      <div className="px-4 py-3 text-[12.5px] text-ink-muted">
        {report.item.name} · {report.item.code} — {plural(report.rows.length, 'recipe', 'recipes')}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-separate border-spacing-0 text-[13px] tabular-nums" aria-label="Recipe mein kahan">
          <thead>
            <tr>
              <th scope="col" className={head}>Kahan istemal hota hai</th>
              <th scope="col" className={head}>Qism</th>
              <th scope="col" className={`${head} text-right`}>Ek par miqdar</th>
              <th scope="col" className={head}>Order type</th>
              <th scope="col" className={`${head} text-right`}>Is arse mein bike</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map(row => (
              <tr key={`${row.kind}:${row.target_id}`} data-testid={`where-${row.target_id}`} className="hover:bg-canvas-hover">
                <th scope="row" className={`${cell} text-left font-semibold text-ink`}>
                  <span className="block">{whereName(row)}</span>
                  <span className="block text-xs font-medium text-ink-muted">
                    Version {row.version_no}
                    {row.active ? '' : ' · menu par band'}
                  </span>
                </th>
                <td className={cell}>
                  <Badge tone={KIND[row.kind].tone}>{KIND[row.kind].label}</Badge>
                </td>
                <td className={`${cell} text-right`}>
                  {formatQuantity(row.per_unit).text} {unit}
                </td>
                <td className={cell}>{typesText(row)}</td>
                <td className={`${cell} text-right`}>{row.sold === null ? '–' : row.sold.toLocaleString('en-US')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
