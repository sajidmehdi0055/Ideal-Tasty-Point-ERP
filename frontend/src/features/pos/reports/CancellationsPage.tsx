import { useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useMediaQuery } from '../../../lib/use-media-query';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { FreeText, GroupCard, GroupGrid, KHUD, Mark, MarkedLine, Moment, ordersText, PeopleChoice, sized, Strong, tokenColumn, Under, usePeople, type Layout } from './cancel-discount-parts';
import type { CancellationsFilters, CancellationsReport, CancelItems, CancelledItem, CancelSummary, CancelView, DeletedDraft, DeletedDrafts } from './cancel-discount-types';
import { percent } from './item-sales-parts';
import { Pager, useOrderOpener, usePages } from './list-parts';
import { downloadCancellationsCsv, getCancellations } from './sales-api';
import { amount, count, dayShort, spanText } from './sales-format';
import {
  Card, Choice, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters, type SheetColumn,
} from './sales-parts';

/**
 * Cancellations `/pos/reports/cancellations` (Mahir 8.6, docs/engineering/mahir-8.6-cancellations-discounts-contract.md;
 * design docs/design/mahir-8.6/Main, Items, Drafts): what was cancelled, on the day it was cancelled, and the held orders
 * that were deleted. `pos.report.view`; with `pos.order.view` a token opens the Counter's order detail, read-only. No
 * customer name, phone or address on this page.
 */
export function CancellationsPage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title={TITLE}>
      <CancellationsScreen key={key} search={search} />
    </ReportGate>
  );
}

const TITLE = 'Cancellations';
const VIEWS: { value: CancelView; label: string }[] = [
  { value: 'summary', label: 'Khulasa' },
  { value: 'items', label: 'Items ki list' },
  { value: 'drafts', label: 'Deleted drafts' },
];
type Scope = NonNullable<CancellationsFilters['scope']>;
type Made = NonNullable<CancellationsFilters['made']>;
const SCOPES: { value: Scope | ''; label: string }[] = [
  { value: '', label: 'Sab' },
  { value: 'whole', label: 'Poore orders' },
  { value: 'items', label: 'Sirf kuch items' },
];
const MADE: { value: Made | ''; label: string }[] = [
  { value: '', label: 'Sab' },
  { value: 'yes', label: 'Ban chuka tha' },
  { value: 'no', label: 'Nahi bana tha' },
];
const oneOf = <T extends string>(options: { value: T | ''; label: string }[], value: string | null) => options.find(option => option.value === value)?.value ?? '';

function CancellationsScreen({ search }: { search: string }) {
  const canOpenOrder = can(useCurrentUser(), 'pos.order.view');
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<CancelView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'summary');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'THIS_WEEK');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [scope, setScope] = useState(oneOf(SCOPES, asked.get('scope')));
  const [made, setMade] = useState(oneOf(MADE, asked.get('made')));
  // Who cancelled and who deleted a draft are two filters.
  const ofDrafts = view === 'drafts';
  const [by, setBy] = useState(ofDrafts ? '' : (asked.get('by') ?? ''));
  const [deleter, setDeleter] = useState(ofDrafts ? (asked.get('by') ?? '') : '');
  const person = ofDrafts ? deleter : by;
  const cancellers = usePeople();
  const deleters = usePeople();
  const people = ofDrafts ? deleters : cancellers;
  const filters: CancellationsFilters | null = range.days && {
    view, ...range.days, ...(ofDrafts ? {} : { order_type: orderType || undefined, scope: scope || undefined, made: made || undefined }), by: person || undefined,
  };
  const filtersChanged = useFilterAddress(filters && { ...filters });
  const filterKey = JSON.stringify(filters);
  const pages = usePages(filterKey);
  const { load, retry } = useReport<CancellationsReport>(filters ? `${filterKey}${pages.cursor ?? ''}` : null, async () => {
    const answer = await getCancellations(filters!, pages.cursor);
    people.keep(answer.people);
    return answer;
  });
  const report = load.status === 'live' ? load.report : null;
  const listed = !report || report.view === 'summary' ? 0 : report.view === 'items' ? report.total.lines : report.total.drafts;
  const paged = report !== null && report.view !== 'summary' && listed > report.rows.length ? report : null;
  const shown = paged ? `${count(listed)} mein se ${pages.span(paged.rows.length)}` : '';
  const what = !report ? '' : report.view === 'summary' ? `${ordersText(report.total.orders)} mein cancel` : report.view === 'items' ? linesText(listed) : draftsText(listed);
  const about = report ? `${spanText(report.from, report.to)}${report.open ? ' (ab tak)' : ''} · ${count(report.days)} din · ${what}` : '';
  const chosen = [
    !ofDrafts && orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, !ofDrafts && scope && SCOPES.find(option => option.value === scope)?.label,
    !ofDrafts && made && `Khana: ${MADE.find(option => option.value === made)?.label}`, person && `${ofDrafts ? 'Kis ne delete kiya' : 'Kis ne kiya'}: ${people.nameOf(person) ?? 'maloom nahi'}`,
    shown && `is kaghaz par ${shown}`,
  ].filter(Boolean);
  const filtered = Boolean(person || (!ofDrafts && (orderType || scope || made)));
  const empty = report !== null && (report.view === 'summary' ? report.total.orders === 0 : listed === 0);
  const order = useOrderOpener();
  const isPhone = useMediaQuery('(max-width: 639px)');
  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="cancellations-report">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadCancellationsCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <CancelBody report={report} layout="paper" /> : null }}
      />
      <ViewFilters tabs label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={range.error}>
        {range.fields}
        {ofDrafts ? (
          <PeopleChoice label="Kis ne delete kiya" value={deleter} options={deleters.options(deleter)} onChange={setDeleter} />
        ) : (
          <>
            <OrderTypeChoice value={orderType} onChange={setOrderType} />
            <Choice label="Kya cancel hua" value={scope} options={SCOPES} onChange={value => setScope(value as Scope | '')} />
            <Choice label="Khana" value={made} options={MADE} onChange={value => setMade(value as Made | '')} />
            <PeopleChoice label="Kis ne kiya" value={by} options={cancellers.options(by)} onChange={setBy} />
          </>
        )}
      </ViewFilters>
      {range.error ? null : load.status === 'loading' ? (
        <LoadingState label="Cancellations ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Cancellations ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : (
        <>
          {empty ? (
            <>
              <PendingLine report={load.report} />
              {load.report.days === 0 ? (
                <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
              ) : (
                <EmptyState
                  title={ofDrafts ? 'Koi draft delete nahi hua' : 'Kuch cancel nahi hua'}
                  message={filtered ? 'Filter badal kar dekhein.' : ofDrafts ? 'Is muddat mein kisi ne hold kiya hua order delete nahi kiya.' : 'Is muddat mein koi order ya item cancel nahi hua.'}
                />
              )}
            </>
          ) : (
            <CancelBody report={load.report} layout={isPhone ? 'phone' : 'desktop'} onOpen={canOpenOrder ? order.open : undefined} />
          )}
          {paged ? (
            <>
              <Pager pages={pages} next={paged.next_cursor} shown={shown} testId="cancellations-shown" />
              <p className="text-ink-secondary">Print mein sirf is page ki rows aati hain; CSV mein poori list hoti hai.</p>
            </>
          ) : null}
        </>
      )}
      {order.dialog}
    </div>
  );
}

const linesText = (lines: number) => `${count(lines)} ${lines === 1 ? 'line' : 'lines'}`;
const itemsText = (items: number) => `${count(items)} ${items === 1 ? 'item' : 'items'}`;
const draftsText = (drafts: number) => `${count(drafts)} ${drafts === 1 ? 'draft' : 'drafts'}`;

interface BodyProps {
  layout: Layout;
  onOpen?: ((orderId: string) => void) | undefined;
}
function CancelBody({ report, ...props }: BodyProps & { report: CancellationsReport }) {
  if (report.view === 'drafts') return <DraftsView report={report} {...props} />;
  return (
    <>
      {report.view === 'summary' ? <SummaryView report={report} {...props} /> : <ItemsView report={report} {...props} />}
    </>
  );
}

/** Cancelled after the newest day closed, before another was opened: in no figure of the page. */
function PendingLine({ report }: { report: CancellationsReport }) {
  if (report.view === 'drafts' || report.pending === null) return null;
  const { orders, amount: value } = report.pending;
  return (
    <MarkedLine mark={<Mark tone="warning">Agle din mein</Mark>} testId="pending">
      {ordersText(orders)}, Rs {amount(value)}. Din band hone ke baad cancel {orders === 1 ? 'hua' : 'hue'} aur agla din abhi nahi khula, is liye upar ya neeche kisi hisaab mein shamil nahi; agla din
      khulte hi us din mein gina jayega.
    </MarkedLine>
  );
}

function LateLine({ late }: { late: CancelSummary['late'] }) {
  if (late.orders === 0) return null;
  const one = late.orders === 1;
  return (
    <MarkedLine mark={<Mark tone="warning">Din band hone ke baad</Mark>} testId="late">
      {ordersText(late.orders)}, Rs {amount(late.amount)}. {one ? 'Order' : 'Yeh orders'} {late.dates.map(dayShort).join(', ')} {one ? 'ka tha' : 'ke thay'} (rider ke paas ya Due mein),{' '}
      {one ? 'us din ke band hone ke baad cancel hua. Is liye Day report mein nahi aata' : 'apne din ke band hone ke baad cancel hue. Is liye Day report mein nahi aate'}; yahan us din mein{' '}
      {one ? 'gina gaya hai' : 'gine gaye hain'} jis din cancel {one ? 'hua' : 'hue'}.
    </MarkedLine>
  );
}

// --- Khulasa ---------------------------------------------------------------------------------------------------

function SummaryView({ report, layout }: BodyProps & { report: CancelSummary }) {
  const { total } = report;
  const table = { total, layout, counted: 'Items' };
  return (
    <>
      <KpiGrid>
        <Kpi label="Cancel hua" value={`Rs ${amount(total.amount)}`}>
          <Under>{itemsText(total.count)}</Under>
        </Kpi>
        <Kpi label="Orders" value={count(total.orders)}>
          <Under>
            {count(report.whole_orders)} poore · {count(report.part_orders)} mein kuch items
          </Under>
        </Kpi>
        <Kpi label="Khana ban chuka tha" value={`Rs ${amount(report.made.amount)}`}>
          <Under>{percent(report.made.share)}% cancel</Under>
        </Kpi>
        <Kpi label="Kul orders mein se" value={report.written_share === null ? '—' : `${percent(report.written_share)}%`}>
          <Under>{ordersText(report.written_orders)} likhe gaye</Under>
        </Kpi>
      </KpiGrid>
      <LateLine late={report.late} />
      <PendingLine report={report} />
      <GroupGrid>
        <GroupCard title="Kis ne cancel kiya" first="Naam" rows={report.by_person} nameOf={row => row.name ?? 'maloom nahi'} {...table} />
        <GroupCard title="Wajah" first="Wajah" rows={report.by_reason} nameOf={row => row.name ?? row.key} {...table} />
        <GroupCard title="Khana ban chuka tha?" first="Khana" rows={report.by_made} nameOf={row => (row.key === 'yes' ? 'Ban chuka tha' : 'Nahi bana tha')} {...table}>
          <Note>Ban chuka tha = kitchen ne item "Ready" kar diya tha.</Note>
        </GroupCard>
        <GroupCard title="Order type" first="Order type" rows={report.by_type} nameOf={row => ORDER_TYPE_LABELS[row.key as OrderType]} {...table} />
      </GroupGrid>
    </>
  );
}

// --- Items ki list ---------------------------------------------------------------------------------------------

function ItemsView({ report, layout, onOpen }: BodyProps & { report: CancelItems }) {
  const { rows, total } = report;
  const title = 'Cancel hue items';
  const rs: SheetColumn<CancelledItem> = { label: 'Rs', numeric: true, render: row => <Strong>{amount(row.amount)}</Strong> };
  const phone = layout === 'phone';
  return (
    <>
      <PendingLine report={report} />
      <Card long title={title}>
        <Sheet<CancelledItem>
          label={title}
          minWidth="min-w-[1100px]"
          printClass="print:text-[8.5px]"
          rows={rows}
          rowKey={row => row.id}
          columns={[
            { label: 'Kab', render: row => <Moment at={row.cancelled_at} /> },
            tokenColumn(onOpen),
            ...(phone ? [rs] : []),
            { label: 'Order type', render: row => ORDER_TYPE_LABELS[row.order_type] },
            { label: 'Kya', render: row => <span className="whitespace-nowrap">{row.whole ? 'Poora order' : 'Item'}</span> },
            {
              label: 'Item',
              render: row => (
                <>
                  <FreeText>{sized(row.item, row.size)}</FreeText> {row.late ? <Mark tone="warning">din band ke baad</Mark> : null} {row.refunded ? <Mark>paisa wapas</Mark> : null}
                </>
              ),
            },
            { label: 'Tadaad', numeric: true, render: row => count(row.quantity) },
            ...(phone ? [] : [rs]),
            { label: 'Khana', render: row => (row.made ? <Mark tone="danger">Ban chuka</Mark> : <Mark>Nahi bana</Mark>) },
            { label: 'Kis ne', render: row => <FreeText>{row.by}</FreeText> },
            { label: 'Kis ne ijazat di', render: row => <FreeText>{row.approved_by ?? KHUD}</FreeText> },
            { label: 'Wajah', render: row => <FreeText>{row.reason}</FreeText> },
            { label: 'Kitni der baad', numeric: true, render: row => <span className="whitespace-nowrap">{count(row.minutes)} min</span> },
          ]}
        />
        <Note testId="items-total">
          {linesText(total.lines)} · {itemsText(total.items)} · Rs {amount(total.amount)}. {onOpen ? 'Token dabayein to order khulta hai. ' : ''}"Kitni der baad" = order likhne ke kitne minute baad cancel
          hua. "Khud" = Manager ya Owner ne khud kiya, ijazat nahi li. Customer ka naam aur number yahan nahi dikhta.
        </Note>
      </Card>
    </>
  );
}

// --- Deleted drafts --------------------------------------------------------------------------------------------

function DraftsView({ report, layout }: BodyProps & { report: DeletedDrafts }) {
  const { rows, total, most } = report;
  const title = 'Delete hue drafts';
  const rs: SheetColumn<DeletedDraft> = { label: 'Rs', numeric: true, render: row => <Strong>{amount(row.amount)}</Strong> };
  const phone = layout === 'phone';
  return (
    <>
      <KpiGrid>
        <Kpi label={title} value={count(total.drafts)}>
          <Under>Rs {amount(total.amount)} ka saman tha</Under>
        </Kpi>
        <Kpi label="Kis ne" value={most?.name ?? '—'}>
          <Under>{most ? `${count(total.drafts)} mein se ${count(most.drafts)}` : ' '}</Under>
        </Kpi>
        <Kpi label="Doosre ka draft" value={count(report.other_person)}>
          <Under>jis ne rakha, us ne delete nahi kiya</Under>
        </Kpi>
      </KpiGrid>
      <Card long title={title}>
        <Sheet<DeletedDraft>
          label={title}
          minWidth="min-w-[980px]"
          rows={rows}
          rowKey={row => row.id}
          columns={[
            { label: 'Kab delete hua', render: row => <Moment at={row.deleted_at} /> },
            ...(phone ? [rs] : []),
            { label: 'Counter', render: row => <FreeText>{row.counter}</FreeText> },
            { label: 'Order type', render: row => <FreeText>{row.table === null ? ORDER_TYPE_LABELS[row.order_type] : `${ORDER_TYPE_LABELS[row.order_type]} · ${row.table}`}</FreeText> },
            { label: 'Kya tha', render: row => <FreeText>{row.items.map(item => `${count(item.quantity)} × ${sized(item.name, item.size)}`).join(', ')}</FreeText> },
            ...(phone ? [] : [rs]),
            { label: 'Kis ne rakha', render: row => <FreeText>{row.held_by}</FreeText> },
            {
              label: 'Kis ne delete kiya',
              render: row => (
                <>
                  <FreeText>{row.deleted_by}</FreeText> {row.other_person ? <Mark tone="warning">doosra banda</Mark> : null}
                </>
              ),
            },
            { label: 'Kitni der rakha', numeric: true, render: row => <span className="whitespace-nowrap">{count(row.minutes)} min</span> },
          ]}
        />
        <Note>
          Draft = Counter par "Hold" kiya hua order jo kitchen ko kabhi nahi gaya. Is ka paisa sale ya cancel mein nahi gina jata; Rs us waqt ki qeemat hai. Jo draft din band hone par khud khatam hua,
          woh yahan nahi aata.
        </Note>
      </Card>
    </>
  );
}
