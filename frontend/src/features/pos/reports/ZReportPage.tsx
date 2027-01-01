import { useCallback, useState } from 'react';
import { Button, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { PrinterIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { ORDER_TYPE_LABELS } from '../order-types';
import { PrintPortal } from '../pay/receipt/print';
import { downloadZCsv, getZReport } from './sales-api';
import { amount, clock, count, dayMonth, dayShort, isNegative, isZero, rangeText, unique, wholeRupees } from './sales-format';
import { Card, Choice, FilterBar, Kpi, KpiGrid, Note, ReportGate, ReportHeader, Sheet, Signed, useDayRange, useReport } from './sales-parts';
import type { PaymentRow, ShiftBrief, ZReport, ZReportFilters } from './sales-types';
import { cashLines, cashDifferenceText, departmentName, paymentName, taxInside } from './z-lines';
import { ZSlip80 } from './ZSlip80';

/**
 * Z-report `/pos/reports/z` (Mahir 8.1, docs/engineering/mahir-8.1-z-report-contract.md; design
 * docs/design/mahir-8.1/Main.dc.html): the sale, order types, payment methods, drawer cash, cancellations and
 * departments of a range of business days, or of a chosen shift or cashier. `pos.report.view`. Every figure comes
 * from the server.
 */
export function ZReportPage() {
  return (
    <ReportGate title="the Z-report">
      <ZReportScreen />
    </ReportGate>
  );
}

const shiftLabel = (shift: ShiftBrief, oneDay: boolean) => `${oneDay ? '' : `${dayShort(shift.business_date)} · `}${shift.counter_name} · ${shift.cashier_name}`;

function aboutText(report: ZReport): string {
  const only = report.days.length === 1 ? report.days[0] : undefined;
  const parts = [rangeText(report.from, report.to)];
  if (only) parts.push(only.closed_at ? `din band ${dayMonth(only.closed_at)}, ${clock(only.closed_at)}` : `ab tak, ${clock(report.server_time)} (din khula hai)`);
  else parts.push(`${report.days.length} din${report.days.some(day => day.status === 'OPEN') ? ' (aaj ab tak)' : ''}`);
  parts.push(`${report.shift_count} ${report.shift_count === 1 ? 'shift' : 'shifts'}`);
  return parts.join(' · ');
}

function ZReportScreen() {
  const user = useCurrentUser();
  const range = useDayRange();
  const [shiftId, setShiftId] = useState('');
  const [cashierId, setCashierId] = useState('');
  const [options, setOptions] = useState<{ range: string; shifts: ShiftBrief[] }>({ range: '', shifts: [] });
  const [slipAt, setSlipAt] = useState<string | null>(null);
  const doneSlip = useCallback(() => setSlipAt(null), []);

  const rangeKey = range.days ? `${range.days.from}:${range.days.to}` : '';
  // A shift belongs to one day: another range starts again with all shifts and cashiers.
  const [chosenIn, setChosenIn] = useState('');
  const kept = chosenIn === rangeKey;
  const filters: ZReportFilters | null = range.days
    ? { ...range.days, shift_id: (kept && shiftId) || undefined, cashier_id: (kept && cashierId) || undefined }
    : null;
  const { load, retry } = useReport<ZReport>(filters ? JSON.stringify(filters) : null, async () => {
    const report = await getZReport(filters!);
    setOptions({ range: rangeKey, shifts: report.shift_options });
    return report;
  });
  const shifts = options.range === rangeKey ? options.shifts : [];
  const report = load.status === 'live' && filters ? load.report : null;
  const usable = report !== null && report.days.length > 0;
  const choose = (part: 'shift' | 'cashier', value: string) => {
    setShiftId(part === 'shift' ? value : kept ? shiftId : '');
    setCashierId(part === 'cashier' ? value : kept ? cashierId : '');
    setChosenIn(rangeKey);
  };
  const shift = shifts.find(entry => entry.shift_id === filters?.shift_id);
  const cashier = shifts.find(entry => entry.cashier_id === filters?.cashier_id);
  const oneDay = range.days !== null && range.days.from === range.days.to;
  const who = { shift: shift ? shiftLabel(shift, oneDay) : 'sab', cashier: cashier?.cashier_name ?? 'sab' };

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="z-report">
      <ReportHeader
        title="Z-report"
        about={report ? aboutText(report) : 'Din ki sale, paisa, galla, cancel aur department ek jagah.'}
        disabled={!usable}
        download={() => downloadZCsv(filters!)}
        printLabel="A4 / PDF"
        print={{
          about: report ? `${aboutText(report)} · Shift: ${who.shift} · Cashier: ${who.cashier}` : '',
          body: report ? <ZReportBody report={report} /> : null,
        }}
        lead={
          <Button onClick={() => setSlipAt(new Date().toISOString())} disabled={!usable}>
            <PrinterIcon className="h-4 w-4" /> Slip print (80 mm)
          </Button>
        }
      />
      <FilterBar error={range.error}>
        {range.fields}
        <Choice
          label="Shift"
          value={filters?.shift_id ?? ''}
          options={[{ value: '', label: 'Sab shifts' }, ...shifts.map(entry => ({ value: entry.shift_id, label: shiftLabel(entry, oneDay) }))]}
          onChange={value => choose('shift', value)}
        />
        <Choice label="Cashier" value={filters?.cashier_id ?? ''} options={[{ value: '', label: 'Sab' }, ...unique(shifts, 'cashier')]} onChange={value => choose('cashier', value)} />
      </FilterBar>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Z-report ban rahi hai…" rows={6} />
      ) : load.status === 'error' ? (
        <ErrorState title="Z-report nahi ban saki" message={load.message} onRetry={retry} />
      ) : !usable ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur din chunein." />
      ) : (
        <ZReportBody report={load.report} />
      )}
      {report && slipAt ? (
        <PrintPortal onDone={doneSlip}>
          <ZSlip80 report={report} shift={who.shift} cashier={who.cashier} printedBy={user.display_name} printedAt={slipAt} />
        </PrintPortal>
      ) : null}
    </div>
  );
}

function ZReportBody({ report }: { report: ZReport }) {
  const { total, cash, cancelled } = report;
  // The counts add up to the orders, unless a bill was paid by two methods (the tax difference is of a bill counted already).
  const partsCount = report.payments.reduce((sum, row) => sum + (row.kind === 'EARLIER_ORDERS' ? -row.count : row.kind === 'TAX_DIFFERENCE' ? 0 : row.count), 0);
  const earlier = report.payments.find(row => row.kind === 'EARLIER_ORDERS');
  const open = cash.open_shifts > 0;
  return (
    <>
      {report.chosen ? (
        <Note testId="chosen-note">
          Sirf chuni hui shift / cashier ke wasool kiye hue bills. Jo order abhi paid nahi, rider ke paas hai, ya paisa lene se pehle poora cancel hua, woh kisi shift mein nahi, is liye yahan shamil nahi. Refund mein sirf shift se diya hua cash hai; card ya bank par wapas kiya hua refund "Sab shifts" mein dikhta hai.
        </Note>
      ) : null}
      <KpiGrid>
        <Kpi label="Total sale" value={`Rs ${amount(total.sale)}`} />
        <Kpi label="Orders" value={count(total.orders)} />
        <Kpi label="Ausat bill" value={`Rs ${wholeRupees(total.average)}`} />
        <Kpi label="Cash ka farq" value={cashDifferenceText(cash.closed_difference)} tone={isNegative(cash.closed_difference) ? 'bad' : undefined}>
          {open ? <div className="text-[13px] text-ink-secondary print:text-[9px]">{count(cash.open_shifts)} khuli shift ki ginti baqi</div> : null}
        </Kpi>
      </KpiGrid>
      <Card title="Order type">
        <Sheet
          label="Order type"
          minWidth="min-w-[760px]"
          rows={report.by_order_type}
          rowKey={row => row.order_type}
          columns={[
            { label: 'Type', width: '20%', render: row => ORDER_TYPE_LABELS[row.order_type] },
            { label: 'Orders', numeric: true, width: '9%', render: row => count(row.orders) },
            { label: 'Items', numeric: true, width: '13%', render: row => amount(row.items) },
            { label: 'Discount', numeric: true, width: '12%', render: row => amount(row.discounts) },
            { label: 'Delivery', numeric: true, width: '12%', render: row => amount(row.delivery_charges) },
            { label: 'Tax', numeric: true, width: '8%', render: row => amount(row.tax) },
            { label: 'Sale', numeric: true, width: '12%', render: row => amount(row.sale) },
            { label: '%', numeric: true, width: '7%', render: row => row.share ?? '—' },
            { label: 'Ausat', numeric: true, width: '7%', render: row => wholeRupees(row.average) },
          ]}
          total={['Total', count(total.orders), amount(total.items), amount(total.discounts), amount(total.delivery_charges), amount(total.tax), amount(total.sale), total.share === null ? '—' : '100', wholeRupees(total.average)]}
        />
        <Note testId="items-note">
          Items mein se cancel nikal diya hai ({amount(total.items_sent)} − {amount(total.cancelled)}). Refund Rs {amount(report.refunds)}, alag dikhta hai.
          {report.not_paid ? ` ${count(report.not_paid.orders)} order abhi paid nahi (items Rs ${amount(report.not_paid.amount)}): Items mein hain, Orders aur Sale mein nahi.` : ''}
          {isZero(taxInside(report)) ? '' : ` Tax mein se Rs ${amount(taxInside(report))} qeemat mein pehle se shamil hai.`}
        </Note>
        {isZero(report.slip_tax_difference) ? null : (
          <Note testId="slip-tax-note">
            Tax mein Rs {amount(report.slip_tax_difference)} bills se zyada hai: rider ki slip ya Due cash rate par tha, paisa baad ke din digital rate par aaya. Dene wala tax Day report ki tax table mein hai.
          </Note>
        )}
      </Card>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-4 print:grid-cols-2 print:gap-2">
        <div className="flex min-w-0 flex-col gap-4 print:gap-2">
          <Card title="Paisa kis tarah aaya">
            <Sheet<PaymentRow>
              label="Paisa kis tarah aaya"
              rows={report.payments}
              rowKey={row => `${row.kind}:${row.method_kind}:${row.name}`}
              columns={[
                { label: 'Tareeqa', width: '50%', render: paymentName },
                { label: 'Bills', numeric: true, width: '20%', render: row => count(row.count) },
                { label: 'Rs', numeric: true, width: '30%', render: row => amount(row.amount) },
              ]}
              total={['Total sale', count(total.orders), amount(total.sale)]}
            />
            {earlier ? (
              <Note testId="earlier-note">Upar ke tareeqon mein Rs {amount(earlier.amount).replace('−', '')} pehle ke dinon ke orders ka hai (rider ya Due ka paisa baad mein aaya), is liye ghataya gaya.</Note>
            ) : null}
            {partsCount > total.orders ? <Note>Jo bill do tareeqon se paid hua, woh dono mein gina hai.</Note> : null}
            {report.not_paid ? (
              <Note testId="not-paid-note">
                Abhi paid nahi: {count(report.not_paid.orders)} order, items Rs {amount(report.not_paid.amount)}. Sale mein shamil nahi.
              </Note>
            ) : null}
          </Card>
          <Card title="Cancel">
            <Sheet
              label="Cancel"
              rows={[
                { label: 'Poora order', ...cancelled.whole },
                { label: 'Order ka hissa', ...cancelled.part },
              ]}
              rowKey={row => row.label}
              columns={[
                { label: 'Kya', width: '32%', render: row => row.label },
                { label: 'Orders', numeric: true, width: '16%', render: row => count(row.orders) },
                { label: 'Bana hua', numeric: true, width: '18%', render: row => amount(row.made) },
                { label: 'Nahi bana', numeric: true, width: '18%', render: row => amount(row.not_made) },
                { label: 'Rs', numeric: true, width: '16%', render: row => amount(row.total) },
              ]}
              total={['Total', count(cancelled.total.orders), amount(cancelled.total.made), amount(cancelled.total.not_made), amount(cancelled.total.total)]}
            />
          </Card>
        </div>
        <Card title="Galle ka cash">
          <Sheet
            label="Galle ka cash"
            rows={cashLines(cash)}
            rowKey={row => row.key}
            columns={[
              { label: 'Hisaab', width: '68%', render: row => (row.strong ? <strong className="font-extrabold">{row.label}</strong> : row.label) },
              { label: 'Rs', numeric: true, width: '32%', render: row => (row.strong ? <strong className="font-extrabold">{amount(row.value)}</strong> : amount(row.value)) },
            ]}
            total={['Farq', <Signed key="farq" value={cash.difference} text={amount(cash.difference)} />]}
          />
          {open ? (
            <Note testId="open-shifts-note">
              {count(cash.open_shifts)} shift abhi khuli, ginti baqi.
              {cash.closed_difference !== null && !isZero(cash.closed_difference) ? ` Band shifts ka farq ${amount(cash.closed_difference)}.` : ''}
            </Note>
          ) : null}
        </Card>
        <Card title="Department ki sale">
          <Sheet
            label="Department ki sale"
            rows={report.departments}
            rowKey={row => row.department_id ?? 'deals'}
            columns={[
              { label: 'Department', width: '40%', render: departmentName },
              { label: 'Tadaad', numeric: true, width: '18%', render: row => count(row.quantity) },
              { label: '%', numeric: true, width: '16%', render: row => row.share ?? '—' },
              { label: 'Rs', numeric: true, width: '26%', render: row => amount(row.amount) },
            ]}
            total={['Total items', count(report.departments_total.quantity), isZero(report.departments_total.amount) ? '—' : '100', amount(report.departments_total.amount)]}
          />
          <Note>Discount se pehle, delivery charges ke baghair. Upar &quot;Items&quot; ke barabar.</Note>
        </Card>
      </div>
    </>
  );
}
