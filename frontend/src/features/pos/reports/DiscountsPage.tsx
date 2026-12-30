import { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useMediaQuery } from '../../../lib/use-media-query';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { GroupCard, GroupGrid, KHUD, MarkedLine, Moment, ordersText, PeopleChoice, sized, Strong, tokenColumn, Under, usePeople, type Layout } from './cancel-discount-parts';
import { SELF, type DiscountOrders, type DiscountRow, type DiscountsFilters, type DiscountsReport, type DiscountsSummary, type DiscountView } from './cancel-discount-types';
import { averageText } from './item-sales-parts';
import { Pager, useOrderOpener, usePages } from './list-parts';
import { downloadDiscountsCsv, getDiscounts } from './sales-api';
import { amount, count, dayShort, spanText } from './sales-format';
import {
  Card, Choice, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Discounts `/pos/reports/discounts` (Mahir 8.6, docs/engineering/mahir-8.6-cancellations-discounts-contract.md; design
 * docs/design/mahir-8.6/Discounts, DiscountOrders): the discounts the Sale report counts, by who gave them, who allowed
 * them, why, order type and day, and one by one. `pos.report.view`; with `pos.order.view` a token opens the order. No
 * customer name, phone or address on this page.
 */
export function DiscountsPage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title={TITLE}>
      <DiscountsScreen key={key} search={search} />
    </ReportGate>
  );
}

const TITLE = 'Discounts';
const VIEWS: { value: DiscountView; label: string }[] = [
  { value: 'summary', label: 'Khulasa' },
  { value: 'orders', label: 'Orders ki list' },
];
const FREE = [
  { value: '', label: 'Sab discount' },
  { value: 'yes', label: 'Sirf muft orders (100%)' },
];

function DiscountsScreen({ search }: { search: string }) {
  const canOpenOrder = can(useCurrentUser(), 'pos.order.view');
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<DiscountView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'summary');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'THIS_WEEK');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [free, setFree] = useState(asked.get('free') === 'yes');
  const [by, setBy] = useState(asked.get('by') ?? '');
  const [approver, setApprover] = useState(asked.get('approved_by') ?? '');
  const givers = usePeople();
  const approvers = usePeople();
  const filters: DiscountsFilters | null = range.days && {
    view, ...range.days, order_type: orderType || undefined, free: free ? 'yes' : undefined, by: by || undefined, approved_by: approver || undefined,
  };
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const filterKey = JSON.stringify(filters);
  const pages = usePages(filterKey);
  const { load, retry } = useReport<DiscountsReport>(filters ? `${filterKey}${pages.cursor ?? ''}` : null, async () => {
    const answer = await getDiscounts(filters!, pages.cursor);
    givers.keep(answer.givers);
    approvers.keep(answer.approvers);
    return answer;
  });
  const report = load.status === 'live' ? load.report : null;
  const paged = report?.view === 'orders' && report.total.discounts > report.rows.length ? report : null;
  const shown = paged ? `${count(paged.total.discounts)} mein se ${pages.span(paged.rows.length)}` : '';
  const about = report ? `${spanText(report.from, report.to)}${report.open ? ' (ab tak)' : ''} · ${count(report.days)} din · ${ordersText(report.total.orders)}${report.view === 'summary' ? ' par discount' : ''}` : '';
  const chosen = [
    orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, free && FREE[1]!.label, by && `Kis ne diya: ${givers.nameOf(by) ?? 'maloom nahi'}`,
    approver && `Kis ne ijazat di: ${approver === SELF ? KHUD : (approvers.nameOf(approver) ?? 'maloom nahi')}`, shown && `is kaghaz par ${shown}`,
  ].filter(Boolean);
  const empty = report !== null && report.total.orders === 0;
  const order = useOrderOpener();
  const isPhone = useMediaQuery('(max-width: 639px)');
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="discounts-report">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadDiscountsCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <DiscountBody report={report} layout="paper" filtered={chosen.length > 0} /> : null }}
      />
      <ViewFilters tabs label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={range.error}>
        {range.fields}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        <Choice label="Kya" value={free ? 'yes' : ''} options={FREE} onChange={value => setFree(value === 'yes')} />
        <PeopleChoice label="Kis ne diya" value={by} options={givers.options(by)} onChange={setBy} />
        <PeopleChoice label="Kis ne ijazat di" value={approver} options={[...approvers.options(approver), { value: SELF, label: KHUD }]} onChange={setApprover} />
      </ViewFilters>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Discounts ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Discounts ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : empty ? (
        <EmptyState title="Koi discount nahi" message={chosen.length > 0 ? 'Filter badal kar dekhein.' : 'Is muddat ki sale mein koi discount nahi diya gaya.'} />
      ) : (
        <>
          <DiscountBody report={load.report} layout={isPhone ? 'phone' : 'desktop'} filtered={free || by !== '' || approver !== ''} onOpen={canOpenOrder ? order.open : undefined} />
          {paged ? (
            <>
              <Pager pages={pages} next={paged.next_cursor} shown={shown} testId="discounts-shown" />
              <p className="text-ink-secondary">Print mein sirf is page ki rows aati hain; CSV mein poori list hoti hai.</p>
            </>
          ) : null}
        </>
      )}
      {order.dialog}
    </div>
  );
}

interface BodyProps {
  layout: Layout;
  /** A person or "muft" is chosen: the total is then not the Sale report's. */
  filtered: boolean;
  onOpen?: ((orderId: string) => void) | undefined;
}
const DiscountBody = ({ report, ...props }: BodyProps & { report: DiscountsReport }) =>
  report.view === 'summary' ? <SummaryView report={report} {...props} /> : <OrdersView report={report} {...props} />;

function SummaryView({ report, layout, filtered }: BodyProps & { report: DiscountsSummary }) {
  const { total, free } = report;
  const table = { total, layout, perOrder: true };
  return (
    <>
      <KpiGrid>
        <Kpi label="Discount diya" value={`Rs ${amount(total.amount)}`}>
          <Under>{ordersText(total.orders)}</Under>
        </Kpi>
        <Kpi label="Sale ka hissa" value={report.sale_share === null ? '—' : `${report.sale_share}%`}>
          <Under>discount se pehle Rs {amount(report.sale_items)}</Under>
        </Kpi>
        <Kpi label="Fi order" value={`Rs ${averageText(total.per_order)}`}>
          <Under>jin orders par discount tha</Under>
        </Kpi>
        <Kpi label="Muft orders" value={count(free.orders)}>
          <Under>Rs {amount(free.amount)} · 100% discount</Under>
        </Kpi>
      </KpiGrid>
      <GroupGrid>
        <GroupCard title="Kis ne diya" first="Naam" rows={report.by_giver} nameOf={row => row.name ?? 'maloom nahi'} {...table} />
        <GroupCard title="Kis ne ijazat di" first="Naam" rows={report.by_approver} nameOf={row => (row.key === SELF ? KHUD : (row.name ?? 'maloom nahi'))} {...table}>
          <Note>"Khud" = Manager ya Owner ne khud diya, is liye ijazat nahi li.</Note>
        </GroupCard>
        <GroupCard title="Wajah" first="Wajah" rows={report.by_reason} nameOf={row => row.name ?? row.key} {...table} />
        <GroupCard title="Order type" first="Order type" rows={report.by_type} nameOf={row => ORDER_TYPE_LABELS[row.key as OrderType]} {...table} />
        <GroupCard title="Din ke hisaab se" first="Din" rows={report.by_day} nameOf={row => dayShort(row.key)} {...table} />
      </GroupGrid>
      <MarkedLine mark={null} testId="discount-note">
        {filtered ? '' : 'Total Sale report ke "Discount" ke barabar hai. '}Jo discount de kar hata diya gaya ya jis ka order cancel ho gaya, woh nahi gina jata.
        {report.open ? ' Khule din ke jo orders abhi paid nahi, un ka discount abhi shamil nahi.' : ''}
      </MarkedLine>
    </>
  );
}

const valueText = (row: DiscountRow) => (row.kind === 'PERCENT' ? `${Number(row.value).toLocaleString('en-US', { maximumFractionDigits: 2 })}%` : `Rs ${amount(row.value)}`);

function OrdersView({ report, layout, onOpen }: BodyProps & { report: DiscountOrders }) {
  const { rows, total } = report;
  const title = 'Discount wale orders';
  const rs: SheetColumn<DiscountRow> = { label: 'Rs', numeric: true, render: row => <Strong>{amount(row.amount)}</Strong> };
  const phone = layout === 'phone';
  return (
    <Card long title={title}>
      <Sheet<DiscountRow>
        label={title}
        minWidth="min-w-[1100px]"
        printClass="print:text-[8.5px]"
        rows={rows}
        rowKey={row => row.id}
        columns={[
          { label: 'Kab diya', render: row => <Moment at={row.given_at} /> },
          tokenColumn(onOpen),
          ...(phone ? [rs] : []),
          { label: 'Order type', render: row => ORDER_TYPE_LABELS[row.order_type] },
          { label: 'Kis par', render: row => (row.item === null ? 'Poora bill' : sized(row.item, row.size)) },
          { label: 'Bill Rs', numeric: true, render: row => amount(row.base) },
          {
            label: 'Discount',
            render: row => (
              <>
                {valueText(row)} {row.free ? <Badge tone="warning">muft</Badge> : null}
              </>
            ),
          },
          ...(phone ? [] : [rs]),
          { label: 'Kis ne', render: row => row.by },
          { label: 'Kis ne ijazat di', render: row => row.approved_by ?? KHUD },
          { label: 'Wajah', render: row => row.reason },
        ]}
      />
      <Note testId="discounts-total">
        {ordersText(total.orders)}
        {total.discounts === total.orders ? '' : ` · ${count(total.discounts)} discounts`} · Rs {amount(total.amount)}. "Bill Rs" = discount se pehle, jis cheez par discount laga.
        {onOpen ? ' Token dabayein to order khulta hai.' : ''}
      </Note>
    </Card>
  );
}
