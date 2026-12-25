import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useDebouncedValue } from '../../../lib/paging';
import { useMediaQuery } from '../../../lib/use-media-query';
import { OrderDetail } from '../order/OrderDetail';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { PrintPortal } from '../pay/receipt/print';
import { percent } from './item-sales-parts';
import { downloadTimingCsv, getTiming } from './sales-api';
import { clock, count, dayMonth, spanText } from './sales-format';
import {
  Card, CARD, Choice, Field, FIELD, Kpi, KpiGrid, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useFilterAddress, useReport, ViewFilters,
  type SheetColumn,
} from './sales-parts';
import type {
  DeliveryRow, DepartmentRow, Limits, Stage, TimedOrder, TimingFilters, TimingGroups, TimingOrders, TimingReport, TimingSummary, TimingView, TypeRow, Untimed,
} from './timing-types';

/**
 * Kitchen aur delivery ka waqt `/pos/reports/timing` (Mahir 8.5, docs/engineering/mahir-8.5-timing-waiter-contract.md;
 * design docs/design/mahir-8.5/Main, Group, Orders): how long the kitchen and the riders took, against the two limits
 * of "Waqt ki hadein" (no limit is fixed here). `pos.report.view`; with `pos.order.view` an order of the list opens
 * the Counter's order detail, read-only. No customer name, phone or address on this page.
 */
export function TimingPage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title="Kitchen aur delivery ka waqt">
      <TimingScreen key={key} search={search} />
    </ReportGate>
  );
}

export const LIMITS_PATH = '/pos-setup/time-limits';
export const TIMING_PAGE_SIZE = 50;
const TITLE = 'Kitchen aur delivery ka waqt';
const VIEWS: { value: TimingView; label: string }[] = [
  { value: 'summary', label: 'Khulasa' },
  { value: 'groups', label: 'Department, area, rider' },
  { value: 'orders', label: 'Der wale orders' },
];
const STAGES: { value: Stage; label: string }[] = [
  { value: 'total', label: 'Darwaze tak (kul)' },
  { value: 'kitchen', label: 'Kitchen' },
  { value: 'wait', label: 'Intezar' },
  { value: 'road', label: 'Raste mein' },
];
const STAGE_NAMES: Record<Stage, string> = { total: 'Kul waqt', kitchen: 'Kitchen', wait: 'Intezar', road: 'Raste mein' };
const OVER_MAX = 1440;

function TimingScreen({ search }: { search: string }) {
  const user = useCurrentUser();
  const canSetLimits = can(user, 'pos.setup');
  const canOpenOrder = can(user, 'pos.order.view');
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [view, setView] = useState<TimingView>(VIEWS.find(option => option.value === asked.get('view'))?.value ?? 'summary');
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'YESTERDAY');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [stage, setStage] = useState<Stage>(STAGES.find(option => option.value === asked.get('stage'))?.value ?? 'total');
  // Until the reader types (null), and when the field is emptied, the list uses the limit of the stage, from the setting.
  const [typed, setTyped] = useState<string | null>(asked.get('over'));
  const over = useDebouncedValue((typed ?? '').trim(), 300);
  const ofList = view === 'orders';
  const overError = ofList && over !== '' && !(/^[0-9]{1,4}$/.test(over) && Number(over) <= OVER_MAX) ? `Minute 0 se ${count(OVER_MAX)} tak poora number likhein.` : undefined;
  const error = range.error ?? overError;
  const filters: TimingFilters | null =
    range.days && !overError ? { view, ...range.days, order_type: orderType || undefined, stage: ofList && stage !== 'total' ? stage : undefined, over: (ofList && over) || undefined } : null;
  const filtersChanged = useFilterAddress(filters && { ...filters });

  // The cursor of every page of the list opened so far; other filters start again at the first page.
  const filterKey = JSON.stringify(filters);
  const [paging, setPaging] = useState<{ key: string; cursors: string[] }>({ key: '', cursors: [] });
  const cursors = paging.key === filterKey ? paging.cursors : [];
  const cursor = cursors.at(-1) ?? null;
  const { load, retry } = useReport<TimingReport>(filters ? `${filterKey}${cursor ?? ''}` : null, () => getTiming(filters!, cursor));
  const report = load.status === 'live' ? load.report : null;
  const about = report ? `${spanText(report.from, report.to)} · ${count(report.days)} din · ${ordersText(report.orders)}` : '';
  const first = cursors.length * TIMING_PAGE_SIZE + 1;
  const list = report?.view === 'orders' ? report : null;
  const shown = list && list.rows.length > 0 ? `${count(list.listed)} mein se ${count(first)} se ${count(first + list.rows.length - 1)}` : '';
  const chosen = [orderType && `Order type: ${ORDER_TYPE_LABELS[orderType]}`, list && shown && `is kaghaz par ${shown}`].filter(Boolean);

  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [printJob, setPrintJob] = useState<{ id: number; node: ReactNode } | null>(null);
  const print = useCallback((node: ReactNode) => setPrintJob(job => ({ id: (job?.id ?? 0) + 1, node })), []);
  const donePrinting = useCallback(() => setPrintJob(null), []);
  const isPhone = useMediaQuery('(max-width: 639px)');
  const empty = report !== null && (report.days === 0 || report.orders === 0);

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="timing-report">
      <ReportHeader
        title={TITLE}
        about={about || ' '}
        disabled={!report || empty}
        download={() => downloadTimingCsv(filters!)}
        print={{ about: [about, ...chosen].join(' · '), body: report ? <TimingBody report={report} layout="paper" canSetLimits={false} /> : null }}
      />
      <ViewFilters label="Kaise dekhna hai" view={view} options={VIEWS} onView={setView} onChange={filtersChanged} error={error}>
        {range.fields}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        {ofList ? (
          <>
            <Choice
              label="Kaunsa waqt"
              value={stage}
              options={STAGES}
              onChange={value => {
                setStage(value as Stage);
                setTyped(null);
              }}
            />
            <Field label="Kitne minute se zyada">
              <input
                type="text"
                inputMode="numeric"
                className={FIELD}
                // Until the reader types, the field shows the limit the list is using.
                value={typed ?? (list?.over != null && over === '' ? String(list.over) : '')}
                placeholder={list && over === '' ? (list.over === null ? 'had set nahi' : `had: ${list.over}`) : ''}
                onChange={event => setTyped(event.target.value)}
              />
            </Field>
          </>
        ) : null}
      </ViewFilters>
      {error ? null : load.status === 'loading' ? (
        <LoadingState label="Waqt ka hisaab ban raha hai…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Waqt ki report nahi ban saki" message={load.message} onRetry={retry} />
      ) : load.report.days === 0 ? (
        <EmptyState title="In dinon mein koi business day nahi" message="Koi aur muddat chunein." />
      ) : load.report.orders === 0 ? (
        <EmptyState title="Koi order nahi" message={orderType ? 'Filter badal kar dekhein.' : 'Is muddat mein koi order nahi likha gaya.'} />
      ) : (
        <>
          <TimingBody report={load.report} layout={isPhone ? 'phone' : 'desktop'} canSetLimits={canSetLimits} onOpen={canOpenOrder ? row => setOpenOrder(row.id) : undefined} />
          {list && list.rows.length > 0 ? (
            <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-ink-secondary" data-testid="timing-shown">
                {shown}
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" className="h-11" disabled={cursors.length === 0} onClick={() => setPaging({ key: filterKey, cursors: cursors.slice(0, -1) })}>
                  Pichhla
                </Button>
                <Button
                  variant="secondary"
                  className="h-11"
                  disabled={list.next_cursor === null}
                  onClick={() => list.next_cursor !== null && setPaging({ key: filterKey, cursors: [...cursors, list.next_cursor] })}
                >
                  Agla
                </Button>
              </div>
            </nav>
          ) : null}
          {list && list.rows.length > 0 ? <p className="text-ink-secondary">Print mein sirf is page ke orders aate hain; CSV mein poori list hoti hai.</p> : null}
        </>
      )}
      {openOrder ? (
        <OrderDetail
          orderId={openOrder}
          row={undefined}
          canAddItems={false}
          canHandOver={false}
          handOverBusy={false}
          onAddItems={() => {}}
          onHandOver={() => {}}
          onClose={() => setOpenOrder(null)}
          payment={{ canPay: false, payBlocked: null, canReprint: false, onPay: () => {}, print }}
        />
      ) : null}
      {printJob ? (
        <PrintPortal key={printJob.id} onDone={donePrinting}>
          {printJob.node}
        </PrintPortal>
      ) : null}
    </div>
  );
}

const ordersText = (orders: number) => `${count(orders)} ${orders === 1 ? 'order' : 'orders'}`;
/** Whole minutes; "—" where there is no time. */
const minutes = (value: number | null) => (value === null ? '—' : count(value));
const minutesText = (value: number | null) => (value === null ? '—' : `${count(value)} min`);
const wholeShare = (part: number, whole: number) => (whole > 0 ? `${Math.round((part * 100) / whole)}%` : '—');
const shareText = (share: string | null) => (share === null ? '—' : `${percent(share)}%`);
const Strong = ({ children }: { children: ReactNode }) => <strong className="font-extrabold">{children}</strong>;
const Under = ({ children }: { children: ReactNode }) => <div className="mt-0.5 text-ink-secondary">{children}</div>;

/** On a phone the main figure stands right after the name; on paper there are no bars and no links. */
type Layout = 'desktop' | 'phone' | 'paper';
interface BodyProps {
  layout: Layout;
  canSetLimits: boolean;
  onOpen?: ((row: TimedOrder) => void) | undefined;
}

function TimingBody({ report, ...props }: BodyProps & { report: TimingReport }) {
  return (
    <>
      {report.view === 'summary' ? <SummaryView report={report} {...props} /> : report.view === 'groups' ? <GroupsView report={report} {...props} /> : <OrdersView report={report} {...props} />}
      <LimitsNote limits={report.limits} {...props} />
    </>
  );
}

// --- The limits (T-5) ------------------------------------------------------------------------------------------

/** Where the limits are set: a link for whoever may set them, else who to ask. */
function WhoSets({ layout, canSetLimits, verb = 'set karein' }: BodyProps & { verb?: string }) {
  if (layout === 'paper') return null;
  return canSetLimits ? (
    <Link to={LIMITS_PATH} className="font-bold text-info-700 hover:underline">
      Waqt ki hadein {verb}
    </Link>
  ) : (
    <span>Owner ya Manager {verb}.</span>
  );
}

/** T-5: there is no delivery limit until someone sets one. */
function NoLimit(props: BodyProps) {
  return (
    <div role="status" className={`${CARD} flex flex-wrap items-center gap-x-3.5 gap-y-2 border-warning-600 bg-warning-50 py-3 print:p-2`} data-testid="no-delivery-limit">
      <span className="font-extrabold">Delivery ki had set nahi</span>
      <span className="text-ink-secondary">Is liye "had ke andar" aur "had se zyada" ka hisaab nahi ban sakta.</span>
      <WhoSets {...props} />
    </div>
  );
}

/** T-5: today's limits judge every day of the range. */
function LimitsNote({ limits, ...props }: BodyProps & { limits: Limits }) {
  return (
    <p className="leading-normal text-ink-secondary print:text-[9.5px]" data-testid="limits-note">
      Hadein: kitchen {count(limits.kitchen_minutes)} min, delivery {limits.delivery_minutes === null ? 'set nahi' : `${count(limits.delivery_minutes)} min`}. Yeh aaj ki setting hai aur muddat ke har
      din par wahi lagti hai; had badlein to purane dinon ka hisaab bhi nayi had se banta hai. {limits.delivery_minutes === null ? null : <WhoSets {...props} verb="badlein" />}
    </p>
  );
}
const withinLabel = (limits: Limits) => (limits.delivery_minutes === null ? 'Had ke andar' : `${count(limits.delivery_minutes)} min ke andar`);

// --- The two lines of T-2 --------------------------------------------------------------------------------------

function Missing({ title, text, why, any, testId }: { title: string; text: string; why: string; any: boolean; testId: string }) {
  return (
    <div className={`${CARD} flex flex-wrap items-center gap-x-3.5 gap-y-2 py-3 print:p-2`} data-testid={testId}>
      <span className="font-extrabold">{title}</span>
      <span className={`inline-block rounded-full px-2.5 py-1 font-bold ${any ? 'bg-danger-50 text-danger-700' : 'bg-canvas-muted text-ink-secondary'}`}>{text}</span>
      {any ? <span className="text-ink-secondary">{why}</span> : null}
    </div>
  );
}
function MissingLines({ notReady, notDelivered }: { notReady: Untimed; notDelivered: Untimed }) {
  return (
    <>
      <Missing
        testId="not-ready"
        title={'Kitchen ne "Tayyar" nahi dabaya'}
        any={notReady.orders > 0}
        text={`${count(notReady.of)} mein se ${ordersText(notReady.orders)} (${wholeShare(notReady.orders, notReady.of)})`}
        why="In orders ka kitchen waqt maloom nahi, is liye yeh ausat mein shamil nahi."
      />
      <Missing
        testId="not-delivered"
        title={'"Delivered" nahi dabaya gaya'}
        any={notDelivered.orders > 0}
        text={`${count(notDelivered.of)} delivery orders mein se ${count(notDelivered.orders)}`}
        why="In ka darwaze tak ka waqt maloom nahi, is liye yeh ausat mein shamil nahi."
      />
    </>
  );
}

// --- Khulasa ---------------------------------------------------------------------------------------------------

const BAND_LABELS = ['0–10 min', '11–20', '21–30', '31–40', '41–50', '50 se zyada'];
interface BandRow {
  name: string;
  cells: number[];
  total: number;
}

function SummaryView({ report, ...props }: BodyProps & { report: TimingSummary }) {
  const { kitchen, door, limits, by_type: byType, total } = report;
  const { layout } = props;
  const limit = limits.delivery_minutes;
  const phone = layout === 'phone';
  const bandRows: BandRow[] = [
    { name: 'Kitchen: tayyar hone tak', cells: report.bands.kitchen, total: kitchen.orders },
    { name: 'Delivery: darwaze tak', cells: report.bands.door, total: door.orders },
  ];
  const ordersColumn: SheetColumn<BandRow> = { label: 'Orders', numeric: true, render: row => <Strong>{count(row.total)}</Strong> };
  const whole: SheetColumn<TypeRow> = { label: 'Kul waqt', numeric: true, render: row => <Strong>{minutes(row.total)}</Strong> };
  const typeTitle = 'Order type ke hisaab se ausat waqt (minute)';
  const bandTitle = 'Kitne orders kitne minute mein';
  return (
    <>
      <KpiGrid>
        <Kpi label="Kitchen ka ausat waqt" value={minutesText(kitchen.average)}>
          <Under>order likhne se tayyar tak · {ordersText(kitchen.orders)}</Under>
        </Kpi>
        <Kpi label="Order se darwaze tak" value={minutesText(door.average)}>
          <Under>delivery ka ausat · {ordersText(door.orders)}</Under>
        </Kpi>
        <Kpi label={limit === null ? 'Had ke andar pohncha' : `${count(limit)} min ke andar pohncha`} value={door.within === null ? '—' : count(door.within)}>
          <Under>{door.within === null ? 'delivery ki had set nahi' : `${wholeShare(door.within, door.orders)} · ${count(door.orders)} mein se`}</Under>
        </Kpi>
        <Kpi label={limit === null ? 'Had se zyada laga' : `${count(limit)} min se zyada laga`} value={door.over === null ? '—' : count(door.over)}>
          <Under>
            {door.over === null ? '' : `${wholeShare(door.over, door.orders)} · `}sab se lamba {minutesText(door.longest)}
          </Under>
        </Kpi>
      </KpiGrid>
      {limit === null ? <NoLimit {...props} /> : null}
      <MissingLines notReady={report.not_ready} notDelivered={report.not_delivered} />
      <Card title={bandTitle}>
        <Sheet<BandRow>
          label={bandTitle}
          minWidth="min-w-[820px]"
          rows={bandRows}
          rowKey={row => row.name}
          columns={[
            { label: 'Order likhne se', render: row => row.name },
            ...(phone ? [ordersColumn] : []),
            ...BAND_LABELS.map((label, index): SheetColumn<BandRow> => ({
              label,
              numeric: true,
              render: row => {
                const value = row.cells[index] ?? 0;
                const top = Math.max(...row.cells, 1);
                return (
                  <>
                    <div>
                      <Strong>{count(value)}</Strong> <span className="text-ink-secondary">{wholeShare(value, row.total)}</span>
                    </div>
                    {layout === 'paper' ? null : (
                      <div className="mt-1.5 h-1.5 rounded-full bg-canvas-sunken" aria-hidden="true">
                        <div className="ml-auto h-1.5 rounded-full bg-primary-600" style={{ width: `${Math.round((value * 100) / top)}%` }} />
                      </div>
                    )}
                  </>
                );
              },
            })),
            ...(phone ? [] : [ordersColumn]),
          ]}
        />
        <Note>Kitchen = order likhne se "Tayyar" tak. Delivery = order likhne se "Delivered" tak. Minute poore gine jate hain (10 min 59 sec = 10).</Note>
      </Card>
      <Card title={typeTitle}>
        <Sheet<TypeRow>
          label={typeTitle}
          minWidth="min-w-[820px]"
          rows={byType}
          rowKey={row => row.order_type}
          columns={[
            { label: 'Order type', render: row => ORDER_TYPE_LABELS[row.order_type] },
            ...(phone ? [whole] : []),
            { label: 'Orders', numeric: true, render: row => count(row.orders) },
            { label: 'Kitchen', numeric: true, render: row => minutes(row.kitchen) },
            { label: 'Tayyar ho kar intezar', numeric: true, render: row => minutes(row.wait) },
            { label: 'Raste mein', numeric: true, render: row => minutes(row.road) },
            ...(phone ? [] : [whole]),
            { label: 'Sab se lamba', numeric: true, render: row => minutes(row.longest) },
          ]}
          total={['Total', ...(phone ? ['—'] : []), count(total.orders), minutes(total.kitchen), minutes(total.wait), minutes(total.road), ...(phone ? [] : ['—']), minutes(total.longest)]}
        />
        <Note>
          Kitchen = order likhne se tayyar tak. Intezar = tayyar hone se customer ya rider ko dene tak. Raste mein = rider ko dene se "Delivered" tak. Kul waqt = delivery mein darwaze tak, baqi mein
          customer ko dene tak. Har ausat sirf un orders ka hai jin ka woh waqt likha gaya. Cancel orders shamil nahi.
        </Note>
      </Card>
    </>
  );
}

// --- Department, area, rider -------------------------------------------------------------------------------------

function GroupsView({ report, ...props }: BodyProps & { report: TimingGroups }) {
  const { departments, departments_total: all, areas, riders, delivery_total: delivered, limits } = report;
  const phone = props.layout === 'phone';
  const average: SheetColumn<DepartmentRow> = { label: 'Ausat min', numeric: true, render: row => <Strong>{minutes(row.average)}</Strong> };
  const door: SheetColumn<DeliveryRow> = { label: 'Darwaze tak', numeric: true, render: row => <Strong>{minutes(row.door)}</Strong> };
  const within = withinLabel(limits);
  const withinOf = (row: DeliveryRow) => (row.within === null ? '—' : count(row.within));
  const departmentTitle = 'Department ke hisaab se: kitchen ka waqt';
  const areaTitle = 'Area ke hisaab se: delivery ka waqt (minute)';
  const riderTitle = 'Rider ke hisaab se: delivery ka waqt (minute)';
  const untimed = all.tickets - all.timed;
  /** The columns of an area's row; a rider's has no kitchen and wait (they are not his). */
  const deliveryColumns = (first: string, none: string, rider: boolean): SheetColumn<DeliveryRow>[] => [
    { label: first, render: row => row.name ?? (row.id === null ? none : 'maloom nahi') },
    ...(phone ? [door] : []),
    { label: 'Orders', numeric: true, render: row => count(row.orders) },
    { label: 'Delivered likha', numeric: true, render: row => count(row.delivered) },
    ...(rider ? [] : [
      { label: 'Kitchen', numeric: true, render: (row: DeliveryRow) => minutes(row.kitchen) },
      { label: 'Intezar', numeric: true, render: (row: DeliveryRow) => minutes(row.wait) },
    ]),
    { label: 'Raste mein', numeric: true, render: row => minutes(row.road) },
    ...(phone ? [] : [door]),
    { label: within, numeric: true, render: withinOf },
    { label: '%', numeric: true, render: row => shareText(row.share) },
  ];
  const deliveryTotal = (rider: boolean) => [
    'Total', ...(phone ? [minutes(delivered.door)] : []), count(delivered.orders), count(delivered.delivered), ...(rider ? [] : [minutes(delivered.kitchen), minutes(delivered.wait)]),
    minutes(delivered.road), ...(phone ? [] : [minutes(delivered.door)]), withinOf(delivered), shareText(delivered.share),
  ];
  return (
    <>
      {limits.delivery_minutes === null ? <NoLimit {...props} /> : null}
      <MissingLines notReady={report.not_ready} notDelivered={report.not_delivered} />
      <Card title={departmentTitle}>
        <Sheet<DepartmentRow>
          label={departmentTitle}
          minWidth="min-w-[760px]"
          rows={departments}
          rowKey={row => row.department_id ?? ''}
          columns={[
            { label: 'Department', render: row => row.name ?? 'maloom nahi' },
            ...(phone ? [average] : []),
            { label: 'Tickets', numeric: true, render: row => count(row.tickets) },
            ...(phone ? [] : [average]),
            { label: 'Sab se lamba', numeric: true, render: row => minutes(row.longest) },
            { label: `${count(limits.kitchen_minutes)} min se zyada`, numeric: true, render: row => count(row.over) },
            { label: '% der', numeric: true, render: row => shareText(row.share) },
          ]}
          total={['Total', ...(phone ? [minutes(all.average)] : []), count(all.tickets), ...(phone ? [] : [minutes(all.average)]), minutes(all.longest), count(all.over), shareText(all.share)]}
        />
        <Note>
          Ticket = ek order ka woh hissa jo ek department ne banaya. Waqt = ticket screen par aane se "Tayyar" tak. Ek order kai departments mein jata hai, is liye order ka kitchen waqt us ke sab se
          der wale department ka hota hai.
        </Note>
        {untimed > 0 ? <Note testId="untimed-tickets">{count(untimed)} tickets par "Tayyar" nahi dabaya gaya: woh Tickets mein gine hain, ausat aur "% der" mein nahi.</Note> : null}
      </Card>
      <Card title={areaTitle}>
        <Sheet<DeliveryRow> label={areaTitle} minWidth="min-w-[860px]" rows={areas} rowKey={row => row.id ?? ''} columns={deliveryColumns('Area', 'Area nahi likha', false)} total={deliveryTotal(false)} />
      </Card>
      <Card title={riderTitle}>
        <Sheet<DeliveryRow> label={riderTitle} minWidth="min-w-[760px]" rows={riders} rowKey={row => row.id ?? ''} columns={deliveryColumns('Rider', 'Rider ko nahi diya', true)} total={deliveryTotal(true)} />
        <Note>
          Darwaze tak ka waqt kitchen se shuru hota hai, is liye der hamesha rider ki nahi hoti: "Raste mein" rider ka apna waqt hai. Rider waqt par wapas aaya ya nahi, woh Rider hub ke "Karkardagi"
          mein hai.
        </Note>
      </Card>
    </>
  );
}

// --- Der wale orders ---------------------------------------------------------------------------------------------

const orderName = (row: { token_no: number | null; order_number: number }) => (row.token_no === null ? `Order ${row.order_number}` : `#${row.token_no}`);

function OrdersView({ report, ...props }: BodyProps & { report: TimingOrders }) {
  const { stage, over, rows, listed, timed, share, longest, slowest, limits } = report;
  const { layout, onOpen } = props;
  const title = 'Der wale orders, sab se lamba pehle (minute)';
  const oneDay = report.from === report.to;
  // The stage the list is of stands out; on a phone it comes right after the order.
  const stageColumn = (key: Stage, label: string): SheetColumn<TimedOrder> => ({ label, numeric: true, render: row => (key === stage ? <Strong>{minutes(row[key])}</Strong> : minutes(row[key])) });
  const stageColumns = ([['kitchen', 'Kitchen'], ['wait', 'Intezar'], ['road', 'Raste mein'], ['total', 'Kul waqt']] as const).map(([key, label]) => ({ key, column: stageColumn(key, label) }));
  const phone = layout === 'phone';
  if (over === null) {
    // T-5: nothing is listed without a limit, and the page says why.
    return stage === 'total' ? (
      <>
        <NoLimit {...props} />
        <EmptyState title="Had ke baghair list nahi banti" message={'Delivery ki had set hone tak upar "Kitne minute se zyada" mein minute khud likhein.'} />
      </>
    ) : (
      <EmptyState title={`${STAGE_NAMES[stage]} ki koi had nahi hoti`} message={'Upar "Kitne minute se zyada" mein minute likhein.'} />
    );
  }
  return (
    <>
      {limits.delivery_minutes === null ? <NoLimit {...props} /> : null}
      <KpiGrid>
        <Kpi label={`${count(over)} min se zyada lage`} value={ordersText(listed)}>
          <Under>
            {count(timed)} orders mein se · {shareText(share)}
          </Under>
        </Kpi>
        <Kpi label="Sab se lamba" value={minutesText(longest?.minutes ?? null)}>
          <Under>{longest ? [`order ${orderName(longest)}`, longest.area].filter(Boolean).join(' · ') : ' '}</Under>
        </Kpi>
        <Kpi label="Sab se zyada der kahan" value={slowest ? STAGE_NAMES[slowest.stage] : '—'}>
          <Under>{slowest ? `${count(listed)} mein se ${count(slowest.orders)} orders mein` : ' '}</Under>
        </Kpi>
      </KpiGrid>
      {rows.length === 0 ? (
        <EmptyState title="Koi order itni der ka nahi" message={`${STAGE_NAMES[stage]} mein kisi order ko ${count(over)} minute se zyada nahi lage.`} />
      ) : (
        <Card long title={title}>
          <Sheet<TimedOrder>
            label={title}
            minWidth="min-w-[980px]"
            rows={rows}
            rowKey={row => row.id}
            columns={[
              {
                label: 'Order',
                render: row =>
                  onOpen ? (
                    <button type="button" className="font-bold text-info-700 hover:underline" onClick={() => onOpen(row)} aria-label={`Order ${orderName(row)} kholein`}>
                      {orderName(row)}
                    </button>
                  ) : (
                    orderName(row)
                  ),
              },
              ...(phone ? stageColumns.filter(entry => entry.key === stage).map(entry => entry.column) : []),
              { label: 'Type', render: row => ORDER_TYPE_LABELS[row.order_type] },
              { label: 'Likha gaya', numeric: true, render: row => <span className="whitespace-nowrap">{oneDay ? clock(row.written_at) : `${dayMonth(row.written_at)}, ${clock(row.written_at)}`}</span> },
              ...stageColumns.filter(entry => !phone || entry.key !== stage).map(entry => entry.column),
              { label: 'Area', render: row => row.area ?? '—' },
              { label: 'Rider', render: row => row.rider ?? '—' },
              { label: 'Der wala department', render: row => row.late_department ?? '—' },
            ]}
          />
          <Note>
            {onOpen ? 'Order dabayein to us ki tafseel khulti hai. ' : ''}Customer ka naam, phone aur pata is report mein nahi. "Der wala department" = jo department sab se aakhir mein tayyar hua.
          </Note>
        </Card>
      )}
    </>
  );
}
