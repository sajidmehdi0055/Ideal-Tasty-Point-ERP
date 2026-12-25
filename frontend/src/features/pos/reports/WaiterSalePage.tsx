import { useMemo, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { queryString } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { averageText, percent } from './item-sales-parts';
import { downloadWaitersCsv, getWaiters } from './sales-api';
import { amount, count, spanText } from './sales-format';
import { Card, FilterBar, Kpi, KpiGrid, Note, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, type SheetColumn } from './sales-parts';
import type { WaiterRow, WaitersReport } from './timing-types';

/**
 * Waiter `/pos/reports/waiters` (Mahir 8.5, docs/engineering/mahir-8.5-timing-waiter-contract.md T-7; design
 * docs/design/mahir-8.5/Waiter.dc.html): the dine-in sale by waiter; the total is the Sale report's dine-in row. A
 * waiter opens Item sale for that waiter. `pos.report.view`.
 */
export function WaiterSalePage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title="Waiter">
      <WaiterSaleScreen key={key} search={search} />
    </ReportGate>
  );
}

const TITLE = 'Waiter ke hisaab se sale';
export const NO_WAITER = 'none';
const NO_WAITER_NAME = 'Waiter nahi likha';
const nameOf = (row: WaiterRow) => (row.waiter_id === null ? NO_WAITER_NAME : row.name || 'maloom nahi');

function WaiterSaleScreen({ search }: { search: string }) {
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'YESTERDAY');
  const filtersChanged = useFilterAddress(range.days && { ...range.days });
  const key = range.days ? JSON.stringify(range.days) : null;
  const { load, retry } = useReport<WaitersReport>(key, () => getWaiters(range.days!));
  const report = load.status === 'live' ? load.report : null;
  const isPhone = useMediaQuery('(max-width: 639px)');
  const orders = report?.total.orders ?? 0;
  const about = report ? `${spanText(report.from, report.to)}${report.open ? ' (ab tak)' : ''} · ${count(report.days)} din · Dine-in ke ${count(orders)} ${orders === 1 ? 'order' : 'orders'}` : '';
  const pathOf = (row: WaiterRow) => `/pos/reports/items${queryString({ view: 'item', ...range.days, waiter_id: row.waiter_id ?? NO_WAITER })}`;
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="waiter-sale">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || report.rows.length === 0}
        download={() => downloadWaitersCsv(range.days!)}
        print={{ about, body: report ? <WaiterBody report={report} layout="paper" pathOf={null} /> : null }}
      />
      <div onChange={filtersChanged}>
        <FilterBar error={range.error}>{range.fields}</FilterBar>
      </div>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Waiter ka hisaab ban raha hai…" rows={6} />
      ) : load.status === 'error' ? (
        <ErrorState title="Waiter ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : load.report.rows.length === 0 ? (
        <EmptyState title="Dine-in ka koi order nahi" message="Is muddat mein Dine-in ki koi sale nahi hui." />
      ) : (
        <WaiterBody report={load.report} layout={isPhone ? 'phone' : 'desktop'} pathOf={pathOf} />
      )}
    </div>
  );
}

const Under = ({ children }: { children: ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;
const Strong = ({ children }: { children: ReactNode }) => <strong className="font-extrabold">{children}</strong>;
const ordersText = (orders: number) => `${count(orders)} ${orders === 1 ? 'order' : 'orders'}`;

/** On a phone the sale stands right after the name; on paper there are no links. */
function WaiterBody({ report: { rows, total, open }, layout, pathOf }: { report: WaitersReport; layout: 'desktop' | 'phone' | 'paper'; pathOf: ((row: WaiterRow) => string) | null }) {
  const title = 'Waiter ke hisaab se';
  // The rows come with the most sale first, the orders without a waiter last.
  const top = rows.find(row => row.waiter_id !== null && row.orders > 0);
  const none = rows.find(row => row.waiter_id === null);
  const sale: SheetColumn<WaiterRow> = { label: 'Sale Rs', numeric: true, render: row => <Strong>{amount(row.sale)}</Strong> };
  const phone = layout === 'phone';
  return (
    <>
      <KpiGrid>
        <Kpi label="Dine-in sale" value={`Rs ${amount(total.sale)}`}>
          <Under>
            {ordersText(total.orders)} · ausat {averageText(total.per_order)}
          </Under>
        </Kpi>
        <Kpi label="Mehman" value={count(total.guests)}>
          <Under>fi mehman {total.per_guest === null ? '—' : `Rs ${averageText(total.per_guest)}`}</Under>
        </Kpi>
        <Kpi label="Sab se zyada sale" value={top ? nameOf(top) : '—'}>
          <Under>{top ? `Rs ${amount(top.sale)} · ${percent(top.share)}%` : ' '}</Under>
        </Kpi>
        <Kpi label={NO_WAITER_NAME} value={ordersText(none?.orders ?? 0)}>
          <Under>{none ? `Rs ${amount(none.sale)} · ${percent(none.share)}%` : ' '}</Under>
        </Kpi>
      </KpiGrid>
      <Card title={title}>
        <Sheet<WaiterRow>
          label={title}
          minWidth="min-w-[860px]"
          rows={rows}
          rowKey={row => row.waiter_id ?? NO_WAITER}
          columns={[
            {
              label: 'Waiter',
              render: row => (
                <>
                  {pathOf ? (
                    <Link to={pathOf(row)} className="font-bold text-info-700 hover:underline">
                      {nameOf(row)}
                    </Link>
                  ) : (
                    nameOf(row)
                  )}
                  {row.active === false ? (
                    <>
                      {' '}
                      <span className="text-ink-secondary">(band)</span>
                    </>
                  ) : null}
                </>
              ),
            },
            ...(phone ? [sale] : []),
            { label: 'Orders', numeric: true, render: row => count(row.orders) },
            { label: 'Mehman', numeric: true, render: row => count(row.guests) },
            ...(phone ? [] : [sale]),
            { label: '% sale', numeric: true, render: row => percent(row.share) },
            { label: 'Fi order', numeric: true, render: row => averageText(row.per_order) },
            { label: 'Fi mehman', numeric: true, render: row => averageText(row.per_guest) },
            { label: 'Discount', numeric: true, render: row => amount(row.discounts) },
            { label: 'Cancel hue items', numeric: true, render: row => amount(row.cancelled) },
          ]}
          total={[
            'Total', ...(phone ? [amount(total.sale)] : []), count(total.orders), count(total.guests), ...(phone ? [] : [amount(total.sale)]), total.share === null ? '—' : '100',
            averageText(total.per_order), averageText(total.per_guest), amount(total.discounts), amount(total.cancelled),
          ]}
        />
        <Note>
          Waiter sirf Dine-in order par likha jata hai, is liye yeh report Dine-in ki hai aur total Sale report ke Dine-in ke barabar hai. Mehman = order par likhi tadaad; jis order par mehman nahi
          likhe us ki sale "Fi mehman" mein shamil hai, mehman nahi.{pathOf ? ' Waiter dabayein to us ke biche hue items khulte hain.' : ''}
        </Note>
        <Note>
          Sale discount ke baad hai. "Cancel hue items" = payment se pehle cancel hua maal, poora cancel hua order bhi.{open ? ' Khule din ke jo orders abhi paid nahi, woh shamil nahi.' : ''}
        </Note>
      </Card>
    </>
  );
}
