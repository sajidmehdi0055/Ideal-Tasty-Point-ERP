import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, isValidCalendarDate, karachiToday } from '../../../lib/format';
import { useCsvDownload } from '../../../lib/use-csv-download';
import { useMediaQuery } from '../../../lib/use-media-query';
import { downloadCrmReport, getCrmCalls, getCrmFeedback, getCrmLists, getCrmReturning, getCrmTop, type CrmReportCode } from '../api';
import { describePosError } from '../messages';
import { ORDER_TYPE_LABELS } from '../order/shared';
import { CompactChoice, FIELD, useReport } from '../reports/sales-parts';
import type { FollowUpKind, OrderType } from '../types';
import type { CrmMonthCustomer, CrmRange, MonthGroup } from './crm-report-types';
import { CallsBody, FeedbackBody, LIST_PARTS, ListsBody, Loaded, MonthCustomers, ReturningBody, TopBody, type ListPart, type MonthChoice } from './crm-report-parts';
import { KIND_OPTIONS } from './follow-up-labels';
import { MakeCallsDialog } from './FollowUpDialogs';

/**
 * CRM reports `/pos/crm-reports` (CRM-5, docs/engineering/crm-5-reports-contract.md; designs docs/design/crm/Crm5*.dc.html;
 * `crm.followup.manage`): five reports over a range of days. The address holds what is chosen, so "back" shows it again.
 */
export function CrmReportsPage() {
  if (!can(useCurrentUser(), 'crm.followup.manage')) {
    return <NoAccessState title="You don't have access to CRM reports" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ReportsScreen />;
}

const REPORTS: readonly { value: CrmReportCode; label: string }[] = [
  { value: 'returning', label: 'Naye aur wapas' },
  { value: 'top', label: 'Zyada khareedne wale' },
  { value: 'calls', label: 'Follow-up calls' },
  { value: 'feedback', label: 'Shikayat aur reviews' },
  { value: 'lists', label: 'Lists waqt ke saath' },
];
/** Every order type but dine-in, whose orders carry no customer yet (CRM-6). */
const ORDER_TYPES = (Object.keys(ORDER_TYPE_LABELS) as OrderType[]).filter(type => type !== 'DINE_IN');
const MAX_DAYS = 366;
const GROUPS: readonly MonthGroup[] = ['NEW', 'RETURNED', 'LOST'];
const oneOf = <T extends string>(list: readonly T[], value: string | null): T | undefined => list.find(entry => entry === value);

/** R-2: from the 1st of the month five months ago. */
export function startOf(today: string): string {
  const months = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - 5;
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}-01`;
}
export function rangeError({ from, to }: CrmRange): string | null {
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) return 'Dono tareekhein chunein.';
  if (from > to) return '"Se" wali tareekh "Tak" se pehle honi chahiye.';
  return addDays(from, MAX_DAYS) <= to ? `Zyada se zyada ${MAX_DAYS} din chunein.` : null;
}

function ReportsScreen() {
  const seesSpend = can(useCurrentUser(), 'customer.credit.manage');
  const takesFile = can(useCurrentUser(), 'customer.export');
  const phone = !useMediaQuery('(min-width: 768px)');
  const [params, setParams] = useSearchParams();
  const set = (change: Record<string, string | null>) => setParams(current => {
    const next = new URLSearchParams(current);
    for (const [name, value] of Object.entries(change)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    return next;
  }, { replace: true });

  const [today] = useState(karachiToday);
  const report = REPORTS.find(entry => entry.value === params.get('report'))?.value ?? 'returning';
  // Not straight from the address: that comes a moment later, and a date being typed would be lost.
  const [range, setRange] = useState<CrmRange>(() => ({ from: params.get('from') ?? startOf(today), to: params.get('to') ?? today }));
  const error = rangeError(range);
  const orderType = oneOf(ORDER_TYPES, params.get('order_type'));
  const sort = !seesSpend || params.get('sort') === 'orders' ? 'orders' as const : 'spend' as const;
  const kind = oneOf(KIND_OPTIONS.map(option => option.value as FollowUpKind), params.get('kind'));
  const filters: Record<string, string | undefined> = { ...range, ...(report === 'top' ? { order_type: orderType, sort } : report === 'calls' ? { kind } : {}) };
  const csv = useCsvDownload(() => downloadCrmReport(report, filters), describePosError, 'CSV nahi bani');

  const [group, month] = [oneOf(GROUPS, params.get('group')), params.get('month')];
  const chosen: MonthChoice | null = group && month && /^20\d\d-(0[1-9]|1[0-2])$/.test(month) ? { group, month } : null;

  const date = (label: string, name: 'from' | 'to') => (
    <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink-secondary sm:flex-row sm:items-center sm:gap-2">
      {label}
      <input type="date" className={`${FIELD} sm:w-[150px]`} value={range[name]} max="2099-12-31" onChange={event => {
        const { value } = event.target;
        setRange(current => ({ ...current, [name]: value }));
        // A half-typed date stays out of the address.
        set({ ...(isValidCalendarDate(value) ? { [name]: value } : {}), month: null, group: null });
      }} />
    </label>
  );
  const body: Record<CrmReportCode, () => ReactNode> = {
    returning: () => <Returning range={range} phone={phone} chosen={chosen} onChoose={choice => set({ ...choice })} />,
    top: () => <Top query={{ ...range, order_type: orderType, sort }} seesSpend={seesSpend} phone={phone} />,
    calls: () => <Calls query={{ ...range, kind }} />,
    feedback: () => <Feedback range={range} />,
    lists: () => <Lists range={range} part={oneOf(LIST_PARTS, params.get('list')) ?? 'regular'} onPart={list => set({ list })} />,
  };

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink">
      <PageIntro title="CRM reports" actions={takesFile ? <Button variant="secondary" loading={csv.downloading} disabled={error !== null} onClick={() => void csv.exportCsv()}>CSV</Button> : undefined} />
      {phone ? (
        <label className="flex flex-col gap-1 text-[13px] font-semibold text-ink-secondary">
          Report
          <select className={FIELD} value={report} onChange={event => set({ report: event.target.value })}>
            {REPORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      ) : (
        <div role="tablist" aria-label="Reports" className="flex overflow-x-auto border-b border-line">
          {REPORTS.map(option => (
            <button key={option.value} type="button" role="tab" id={`crm-tab-${option.value}`} aria-selected={report === option.value} aria-controls="crm-report" onClick={() => set({ report: option.value })}
              className={`-mb-px min-h-11 border-b-2 px-3 text-[13.5px] font-semibold whitespace-nowrap ${report === option.value ? 'border-action text-ink' : 'border-transparent text-ink-secondary hover:text-ink'}`}>
              {option.label}
            </button>
          ))}
        </div>
      )}
      <section aria-label="Filters" className="grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap sm:items-center">
        {date('Se', 'from')}
        {date('Tak', 'to')}
        {report === 'top' ? (
          <>
            <CompactChoice label="Order ki qisam" value={orderType ?? ''} onChange={value => set({ order_type: value || null })}
              options={[{ value: '', label: 'Sab orders' }, ...ORDER_TYPES.map(value => ({ value, label: ORDER_TYPE_LABELS[value] }))]} />
            {seesSpend ? <CompactChoice label="Tarteeb" value={sort} onChange={value => set({ sort: value })} options={[{ value: 'spend', label: 'Khareedari se' }, { value: 'orders', label: 'Orders se' }]} /> : null}
          </>
        ) : null}
        {report === 'calls' ? <CompactChoice label="Call ki qisam" value={kind ?? ''} onChange={value => set({ kind: value || null })} options={[{ value: '', label: 'Sab qismein' }, ...KIND_OPTIONS]} /> : null}
      </section>
      <div {...(phone ? {} : { role: 'tabpanel', id: 'crm-report', 'aria-labelledby': `crm-tab-${report}` })} className="flex min-w-0 flex-col gap-4">
        {error ? <p role="alert" className="text-[13px] font-medium text-danger-700">{error}</p> : body[report]()}
      </div>
      {report === 'feedback' ? null : <p className="text-[13px] text-ink-secondary">Dine-in ke orders par abhi customer nahi lagta, is liye woh in reports mein nahi.</p>}
    </div>
  );
}

function Returning({ range, phone, chosen, onChoose }: { range: CrmRange; phone: boolean; chosen: MonthChoice | null; onChoose: (choice: MonthChoice) => void }) {
  const { load, retry } = useReport(JSON.stringify(range), () => getCrmReturning(range));
  const row = load.status === 'live' ? load.report.months.find(entry => entry.month === chosen?.month) : undefined;
  const [calling, setCalling] = useState<CrmMonthCustomer | null>(null);
  const [token, setToken] = useState(0);
  const done = () => {
    setCalling(null);
    setToken(value => value + 1);
  };
  return (
    <>
      <Loaded load={load} retry={retry}>{report => <ReturningBody report={report} phone={phone} chosen={chosen} onChoose={onChoose} />}</Loaded>
      {chosen ? <MonthCustomers choice={chosen} total={row && { NEW: row.new, RETURNED: row.returned, LOST: row.lost }[chosen.group]} phone={phone} token={token} onCall={setCalling} /> : null}
      {calling ? <MakeCallsDialog customers={[{ id: calling.id, name: calling.name }]} onMade={done} onClose={done} /> : null}
    </>
  );
}
function Top({ query, seesSpend, phone }: { query: Parameters<typeof getCrmTop>[0]; seesSpend: boolean; phone: boolean }) {
  const { load, retry } = useReport(JSON.stringify(query), () => getCrmTop(query));
  return <Loaded load={load} retry={retry}>{report => <TopBody report={report} seesSpend={seesSpend} phone={phone} />}</Loaded>;
}
function Calls({ query }: { query: Parameters<typeof getCrmCalls>[0] }) {
  const { load, retry } = useReport(JSON.stringify(query), () => getCrmCalls(query));
  return <Loaded load={load} retry={retry}>{report => <CallsBody report={report} />}</Loaded>;
}
function Feedback({ range }: { range: CrmRange }) {
  const { load, retry } = useReport(JSON.stringify(range), () => getCrmFeedback(range));
  return <Loaded load={load} retry={retry}>{report => <FeedbackBody report={report} />}</Loaded>;
}
function Lists({ range, part, onPart }: { range: CrmRange; part: ListPart; onPart: (part: ListPart) => void }) {
  const { load, retry } = useReport(JSON.stringify(range), () => getCrmLists(range));
  return <Loaded load={load} retry={retry}>{report => <ListsBody report={report} part={part} onPart={onPart} />}</Loaded>;
}
