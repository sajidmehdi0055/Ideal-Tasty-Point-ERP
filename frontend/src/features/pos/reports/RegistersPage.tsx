import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { downloadRegistersCsv, getRegisters } from './sales-api';
import { amount, clock, count, dayMonth, dayShort, isZero, rangeText, unique } from './sales-format';
import { Card, Choice, FilterBar, Note, ReportGate, ReportHeader, Sheet, Signed, useDayRange, useReport, type SheetColumn } from './sales-parts';
import type { RegisterRow, RegistersFilters, RegistersReport, ShiftBrief } from './sales-types';
import { EXTRA_IN, EXTRA_OUT } from './z-lines';

/**
 * Registers `/pos/reports/registers` (Mahir 8.1, docs/engineering/mahir-8.1-z-report-contract.md; design
 * docs/design/mahir-8.1/Registers.dc.html): one line per shift of a range of business days, its sale, its drawer and
 * its difference. `pos.report.view`; with `pos.shift.manage` a line opens the shift on the Shifts page.
 */
export function RegistersPage() {
  return (
    <ReportGate title="Registers">
      <RegistersScreen />
    </ReportGate>
  );
}

const STATUS_OPTIONS = [
  { value: '', label: 'Sab' },
  { value: 'OPEN', label: 'Khuli' },
  { value: 'CLOSED', label: 'Band' },
];

function RegistersScreen() {
  const canOpenShift = can(useCurrentUser(), 'pos.shift.manage');
  const range = useDayRange();
  const [status, setStatus] = useState('');
  const [counterId, setCounterId] = useState('');
  const [cashierId, setCashierId] = useState('');
  const [onlyDifference, setOnlyDifference] = useState(false);
  const [options, setOptions] = useState<ShiftBrief[]>([]);
  const filters: RegistersFilters | null = range.days
    ? {
        ...range.days,
        status: (status || undefined) as RegistersFilters['status'],
        counter_id: counterId || undefined,
        cashier_id: cashierId || undefined,
        only_difference: onlyDifference ? 'true' : undefined,
      }
    : null;
  const { load, retry } = useReport<RegistersReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getRegisters(filters!);
    // A chosen counter or cashier stays in its list when the new range has no shift of his.
    setOptions(old => [...old.filter(entry => entry.counter_id === counterId || entry.cashier_id === cashierId), ...report.shift_options]);
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const filtered = Boolean(status || counterId || cashierId || onlyDifference);
  const names = (kind: 'counter' | 'cashier', chosen: string) => unique(options, kind).filter(option => option.value === chosen || report === null || report.shift_options.some(entry => (kind === 'counter' ? entry.counter_id : entry.cashier_id) === option.value));
  const title = report ? `${rangeText(report.from, report.to)} · ${report.rows.length} ${report.rows.length === 1 ? 'shift' : 'shifts'}` : '';

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="registers">
      <ReportHeader
        title="Registers"
        about={`Har shift ki ek line: kitni sale, kitna cash, kitna farq.${canOpenShift ? ' Line dabayein to shift khulti hai.' : ''}`}
        disabled={!report || report.rows.length === 0}
        download={() => downloadRegistersCsv(filters!)}
        print={{ about: title, body: report ? <RegistersBody report={report} title={title} filtered={filtered} link={false} /> : null }}
      />
      <FilterBar error={range.error}>
        {range.fields}
        <Choice label="Haalat" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
        <Choice label="Counter" value={counterId} options={[{ value: '', label: 'Sab' }, ...names('counter', counterId)]} onChange={setCounterId} />
        <Choice label="Cashier" value={cashierId} options={[{ value: '', label: 'Sab' }, ...names('cashier', cashierId)]} onChange={setCashierId} />
        <label className="flex h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="h-5 w-5" checked={onlyDifference} onChange={event => setOnlyDifference(event.target.checked)} />
          Sirf farq wali
        </label>
      </FilterBar>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Shifts aa rahi hain…" rows={5} />
      ) : load.status === 'error' ? (
        <ErrorState title="Registers nahi khul sake" message={load.message} onRetry={retry} />
      ) : load.report.rows.length === 0 ? (
        <EmptyState title="Koi shift nahi" message={filtered ? 'Filter badal kar dekhein.' : 'In dinon mein koi shift nahi khuli.'} />
      ) : (
        <RegistersBody report={load.report} title={title} filtered={filtered} link={canOpenShift} />
      )}
    </div>
  );
}

const shiftPath = (row: RegisterRow) => `/pos/shifts?open=${encodeURIComponent(row.shift_id)}`;
const when = (iso: string) => `${dayMonth(iso)} ${clock(iso)}`;

function RegistersBody({ report, title, filtered, link }: { report: RegistersReport; title: string; filtered: boolean; link: boolean }) {
  const navigate = useNavigate();
  const { rows, totals } = report;
  const manyDays = report.from !== report.to;
  /** The counter; with its cashier when the counter had more than one shift that day. */
  const drawerName = (row: RegisterRow) =>
    rows.filter(other => other.counter_id === row.counter_id && other.business_date === row.business_date).length > 1 ? `${row.counter_name} · ${row.cashier_name}` : row.counter_name;
  const open = (row: RegisterRow, text: string): ReactNode =>
    link ? (
      <Link to={shiftPath(row)} onClick={event => event.stopPropagation()} className="font-bold text-info-700 hover:underline" aria-label={`${row.cashier_name} ki shift kholein, ${row.counter_name}, ${dayShort(row.business_date)}`}>
        {text}
      </Link>
    ) : (
      text
    );
  const extraIn = EXTRA_IN.filter(part => rows.some(row => !isZero(row[part.key])));
  const extraOut = EXTRA_OUT.filter(part => rows.some(row => !isZero(row[part.key])));
  const money = (label: string, key: 'opening' | 'cash_sales' | 'collections' | 'refunds' | 'expenses' | 'handover' | 'expected' | 'counted' | (typeof extraIn)[number]['key'] | (typeof extraOut)[number]['key']) => ({
    column: { label, numeric: true, render: (row: RegisterRow) => amount(row[key]) } satisfies SheetColumn<RegisterRow>,
    total: amount(totals[key]),
  });
  const drawer = [
    money('Shuru', 'opening'),
    money('+ Cash sale', 'cash_sales'),
    money('+ Udhaar wapas', 'collections'),
    ...extraIn.map(part => money(`+ ${part.label}`, part.key)),
    money('− Refund', 'refunds'),
    money('− Kharcha', 'expenses'),
    money('− Handover', 'handover'),
    ...extraOut.map(part => money(`− ${part.label}`, part.key)),
    money('Hona chahiye', 'expected'),
    money('Gina gaya', 'counted'),
  ];
  const different = rows.filter(row => row.difference !== null && !isZero(row.difference));
  const stillOpen = rows.filter(row => row.status === 'OPEN').length;
  const day: SheetColumn<RegisterRow>[] = manyDays ? [{ label: 'Din', render: row => <span className="whitespace-nowrap">{dayShort(row.business_date)}</span> }] : [];
  return (
    <>
      <Card title={title}>
        <Sheet<RegisterRow>
          label="Shifts"
          onRow={link ? row => void navigate(shiftPath(row)) : undefined}
          minWidth="min-w-[760px]"
          rows={rows}
          rowKey={row => row.shift_id}
          columns={[
            { label: 'Counter', width: '10%', render: row => open(row, row.counter_name) },
            ...day,
            { label: 'Cashier', width: '12%', render: row => row.cashier_name },
            { label: 'Khula', width: '17%', render: row => when(row.opened_at) },
            { label: 'Band', width: '17%', render: row => (row.closed_at ? `${when(row.closed_at)}${row.closed_by_name && row.closed_by_name !== row.cashier_name ? ` (${row.closed_by_name})` : ''}` : 'Abhi khuli') },
            { label: 'Cash', numeric: true, width: '11%', render: row => amount(row.sale_cash) },
            { label: 'Card / JazzCash', numeric: true, width: '12%', render: row => amount(row.sale_card) },
            { label: 'Udhaar', numeric: true, width: '10%', render: row => amount(row.sale_credit) },
            { label: 'Total sale', numeric: true, width: '11%', render: row => amount(row.sale) },
          ]}
          total={['Total', ...day.map(() => ''), '', '', '', amount(totals.sale_cash), amount(totals.sale_card), amount(totals.sale_credit), amount(totals.sale)]}
        />
      </Card>
      <Card title="Galle ka cash">
        <Sheet<RegisterRow>
          label="Galle ka cash"
          minWidth={extraIn.length + extraOut.length > 0 ? 'min-w-[980px]' : 'min-w-[760px]'}
          rows={rows}
          rowKey={row => row.shift_id}
          columns={[
            { label: 'Counter', render: drawerName },
            ...day,
            ...drawer.map(part => part.column),
            { label: 'Farq', numeric: true, render: row => <Signed value={row.difference} text={amount(row.difference)} /> },
          ]}
          total={['Total', ...day.map(() => ''), ...drawer.map(part => part.total), <Signed key="farq" value={totals.difference} text={amount(totals.difference)} />]}
        />
        {stillOpen > 0 ? (
          <Note testId="open-note">
            {count(stillOpen)} shift abhi khuli hai: us ki ginti baqi, &quot;Gina gaya&quot; aur &quot;Farq&quot; ka total sirf band shifts ka hai.
          </Note>
        ) : null}
      </Card>
      {different.length > 0 ? (
        <Card title="Farq ki wajah">
          <ul className="flex flex-col gap-1 leading-relaxed" data-testid="differences">
            {different.map(row => (
              <li key={row.shift_id}>
                {manyDays ? `${dayShort(row.business_date)} · ` : ''}
                {row.counter_name} · {row.cashier_name}: Rs {amount(row.counted)} gine, Rs {amount(row.expected)} hone chahiye thay.
                {row.close_note ? ` Note: "${row.close_note}".` : ''}{' '}
                {row.reviewed_by_name ? `${row.reviewed_by_name} ne check kiya${row.review_note ? `: "${row.review_note}"` : ''}.` : 'Abhi Manager ne check nahi kiya.'}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {!filtered ? (
        <p className="text-ink-secondary" data-testid="registers-note">
          Total sale Rs {amount(totals.sale)}, jo shifts ne wasool ki (pehle ke dinon ke orders ka rider ya Due ka paisa bhi).
          {report.with_rider.orders > 0 ? ` Rs ${amount(report.with_rider.amount)} abhi riders ke paas hai, is liye kisi shift mein nahi.` : ''}
        </p>
      ) : null}
    </>
  );
}
