import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { addDays, isValidCalendarDate, karachiToday } from '../../../lib/format';
import { ORDER_TYPE_LABELS } from '../order-types';
import { downloadPackCsv, getPack } from './sales-api';
import { amount, changeText, count, dayMonth, dayShort, dayText, oneDecimal, weekdayName, wholeRupees } from './sales-format';
import { Card, FIELD, Field, FilterBar, Kpi, KpiGrid, Note, ReportGate, ReportHeader, Sheet, useReport } from './sales-parts';
import type { LastYearRow, PackFigures, PackReport, PackRowKey } from './sales-types';

/**
 * Din ka pack `/pos/reports/pack` (Mahir 8.1, docs/engineering/mahir-8.1-z-report-contract.md D-7; design
 * docs/design/mahir-8.1/DayPack.dc.html): one business day against the same weekday a week before and the same date a
 * month before, the month so far, and last year once this software holds it. `pos.report.view`.
 */
export function DayPackPage() {
  return (
    <ReportGate title="Din ka pack">
      <DayPackScreen />
    </ReportGate>
  );
}

function DayPackScreen() {
  // DASH-1: the dashboard's "Us din ka pack dekhein" opens a given day (`?date=`).
  const [params] = useSearchParams();
  const linked = params.get('date');
  const [asked, setAsked] = useState<string | null>(linked && isValidCalendarDate(linked) ? linked : null);
  const [typed, setTyped] = useState<string | null>(null);
  const { load, retry } = useReport<PackReport>(asked ?? 'newest', () => getPack(asked ?? undefined));
  const report = load.status === 'live' ? load.report : null;
  const date = asked ?? report?.date ?? '';
  const go = (next: string) => {
    setTyped(null);
    setAsked(next);
  };
  const about = 'Ek din ka muqabla: pichle hafte ka wohi din, aur pichle mahine ki wohi tareekh.';
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="day-pack">
      <ReportHeader
        title="Din ka pack"
        about={about}
        disabled={!report?.day}
        download={() => downloadPackCsv(date)}
        print={{ about: report ? `${dayText(report.date)}${report.status === 'OPEN' ? ' (ab tak)' : ''}` : '', body: report ? <PackBody report={report} /> : null }}
      />
      <FilterBar>
        <Field label={`Din${date ? ` · ${dayText(date)}` : ''}`}>
          <input
            type="date"
            className={FIELD}
            value={typed ?? date}
            max={karachiToday()}
            onChange={event => {
              if (isValidCalendarDate(event.target.value)) go(event.target.value);
              else setTyped(event.target.value);
            }}
          />
        </Field>
        <Button variant="secondary" className="h-11" disabled={!date} onClick={() => go(addDays(date, -1))}>
          Pichla din
        </Button>
        <Button variant="secondary" className="h-11" disabled={!date || date >= karachiToday()} onClick={() => go(addDays(date, 1))}>
          Agla din
        </Button>
        {report?.status === 'OPEN' ? <p className="flex h-11 items-center font-semibold text-ink-secondary">Din abhi khula hai: figures ab tak ke hain.</p> : null}
      </FilterBar>
      {load.status === 'loading' ? (
        <LoadingState label="Pack ban raha hai…" rows={6} />
      ) : load.status === 'error' ? (
        <ErrorState title="Din ka pack nahi ban saka" message={load.message} onRetry={retry} />
      ) : load.report.day ? (
        <PackBody report={load.report} />
      ) : (
        <EmptyState title={`${dayText(load.report.date)} ko koi business day nahi`} message="Koi aur din chunein." />
      )}
    </div>
  );
}

const ROW_LABELS: Record<PackRowKey, string> = {
  sale: 'Sale (Rs)',
  DINE_IN: 'Dine-in orders',
  TAKEAWAY: 'Takeaway orders',
  DELIVERY: 'Delivery orders',
  MARKET_DELIVERY: 'Market Delivery orders',
  CAR_SERVICE: 'Car Service orders',
  orders: 'Sab orders',
  average: 'Ausat bill (Rs)',
};
function figure(figures: PackFigures | null, key: PackRowKey): string {
  if (!figures) return '—';
  if (key === 'sale') return amount(figures.sale);
  if (key === 'average') return wholeRupees(figures.average);
  return count(key === 'orders' ? figures.orders : figures.by_type[key]);
}

function Change({ value, against }: { value: string | null; against: string }) {
  const tone = value === null || Number(value) === 0 ? 'text-ink-secondary' : value.startsWith('-') ? 'text-danger-700' : 'text-success-700';
  return (
    <div className={`mt-0.5 font-bold print:text-[9px] ${tone}`}>
      {changeText(value)} <span className="font-medium text-ink-secondary">{against}</span>
    </div>
  );
}

function PackBody({ report }: { report: PackReport }) {
  const { day, month_to_date: month } = report;
  const change = (key: PackRowKey) => report.changes.find(row => row.key === key)?.week ?? null;
  const against = `pichle ${weekdayName(report.date)} se`;
  const [firstDay, lastDay] = [Number(month.from.slice(8)), `${dayMonth(`${report.date}T12:00:00+05:00`)}`];
  return (
    <>
      <KpiGrid>
        <Kpi label="Sale" value={`Rs ${figure(day, 'sale')}`}>
          <Change value={change('sale')} against={against} />
        </Kpi>
        <Kpi label="Orders" value={figure(day, 'orders')}>
          <Change value={change('orders')} against={against} />
        </Kpi>
        <Kpi label="Ausat bill" value={`Rs ${figure(day, 'average')}`}>
          <Change value={change('average')} against={against} />
        </Kpi>
        <Kpi label="Delivery orders" value={figure(day, 'DELIVERY')}>
          <Change value={change('DELIVERY')} against={against} />
        </Kpi>
      </KpiGrid>
      <Card title="Din ki sale">
        <Sheet
          label="Din ki sale"
          minWidth="min-w-[700px]"
          rows={report.changes}
          rowKey={row => row.key}
          columns={[
            { label: '', width: '26%', render: row => ROW_LABELS[row.key] },
            { label: dayShort(report.date), numeric: true, width: '15%', render: row => figure(day, row.key) },
            { label: dayShort(report.week_date), numeric: true, width: '15%', render: row => figure(report.week, row.key) },
            { label: 'Farq', numeric: true, width: '14%', render: row => changeText(row.week) },
            { label: report.month_date ? dayShort(report.month_date) : 'Pichla mahina', numeric: true, width: '15%', render: row => figure(report.month, row.key) },
            { label: 'Farq', numeric: true, width: '15%', render: row => changeText(row.month) },
          ]}
        />
        {!report.week || !report.month ? (
          <Note testId="missing-note">
            &quot;—&quot; = {[!report.week ? `${dayShort(report.week_date)} ko koi business day nahi` : null, !report.month ? (report.month_date ? `${dayShort(report.month_date)} ko koi business day nahi` : 'pichle mahine mein yeh tareekh nahi') : null].filter(Boolean).join('; ')}.
          </Note>
        ) : null}
      </Card>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-start gap-4 print:grid-cols-2 print:gap-2">
        <Card title={`Mahina ab tak: ${firstDay} se ${lastDay}`}>
          <Sheet
            label="Mahina ab tak"
            rows={[
              ...month.by_type.map(row => ({ key: row.order_type as string, label: ORDER_TYPE_LABELS[row.order_type], total: count(row.orders), perDay: oneDecimal(row.per_day) })),
              { key: 'sale', label: 'Sale (Rs)', total: amount(month.sale), perDay: month.sale_per_day === null ? '—' : wholeRupees(month.sale_per_day) },
            ]}
            rowKey={row => row.key}
            columns={[
              { label: 'Orders', width: '46%', render: row => row.label },
              { label: 'Ab tak', numeric: true, width: '27%', render: row => row.total },
              { label: 'Rozana ausat', numeric: true, width: '27%', render: row => row.perDay },
            ]}
            total={['Sab orders', count(month.orders), oneDecimal(month.orders_per_day)]}
          />
          <Note>
            Ausat bill Rs {wholeRupees(month.average)}. Rozana ausat = ab tak ÷ {count(month.days)} din.
          </Note>
        </Card>
        <Card title="Pichle saal se muqabla">
          <LastYear report={report} />
        </Card>
      </div>
    </>
  );
}

function LastYear({ report }: { report: PackReport }) {
  const last = report.last_year;
  if (!last) {
    const month = `${dayMonth(`${report.date}T12:00:00+05:00`).split(' ')[1]} ${Number(report.date.slice(0, 4)) - 1}`;
    return (
      <p className="leading-relaxed" data-testid="no-last-year">
        {month} ka poora record is software mein nahi, is liye yeh hissa khali rahega. Jab yahan pichle saal ka data hoga, sale aur orders ka farq % mein khud dikhega.
      </p>
    );
  }
  const rows: { key: string; label: string; row: LastYearRow }[] = [
    { key: 'day', label: dayText(last.date), row: last.day },
    { key: 'month', label: 'Mahina, isi tareekh tak', row: last.month_to_date },
  ];
  return (
    <Sheet
      label="Pichle saal se muqabla"
      rows={rows}
      rowKey={entry => entry.key}
      columns={[
        { label: 'Pichla saal', render: entry => entry.label },
        { label: 'Sale (Rs)', numeric: true, render: entry => amount(entry.row.sale) },
        { label: 'Farq', numeric: true, render: entry => changeText(entry.row.sale_change) },
        { label: 'Orders', numeric: true, render: entry => count(entry.row.orders) },
        { label: 'Farq', numeric: true, render: entry => changeText(entry.row.orders_change) },
      ]}
    />
  );
}
