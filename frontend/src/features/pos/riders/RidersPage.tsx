import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../../design-system/components';
import { PrinterIcon, TruckIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatTime, karachiToday } from '../../../lib/format';
import { usePagedList } from '../../../lib/paging';
import { useExtraLiveTopics } from '../../notifications/NotificationsProvider';
import {
  getBillSettings,
  getCurrentShift,
  getRiderOutstanding,
  getRiderReceipt,
  getRiderSlip,
  getRidersOutstanding,
  listPaymentMethods,
  listRiderHandovers,
  listRiderReceipts,
  listRiderWriteoffs,
} from '../api';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { PrintPortal } from '../pay/receipt/print';
import type { BillSettings, PaymentMethod, RiderHandoverBrief, RiderOutstanding, RiderReceipt, RiderRow, RiderWriteoff } from '../types';
import { DebtDialog } from './DebtDialog';
import { ReceiveDialog } from './ReceiveDialog';
import { WriteoffDialog } from './WriteoffDialog';
import { RiderReceiptPrint } from './receipt/RiderReceipt';
import { RiderSlipPrint } from './receipt/RiderSlip';
import { carriedFrom, isLate, isOut, riderLate } from './rider-math';
import { RiderReturnDialog } from './RiderReturnDialog';
import { outstandingText, RiderStateBadge } from './RidersPanel';
import { useMinuteTick, useRiders } from './use-riders';

/**
 * Riders (`/pos/riders`, docs/engineering/pos-4-contract.md 14.6;
 * `pos.rider.view`): what each rider owes (late first), live from POS_RIDER;
 * expand a rider for his orders out (carried ones "from 12 Dec"), change and
 * last receipts, with Receive (needs the caller's open shift). History:
 * hand-overs (OUT / SETTLED / late; who handed, who received, where, when)
 * and rider receipts with reprint ("DUPLICATE"). The "Rider late"
 * notification links here with `?rider=<id>`.
 */
export function RidersPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.rider.view')) {
    return <NoAccessState title="You don't have access to Riders" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <RidersScreen />;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; riders: RiderRow[]; offsetMs: number };

function RidersScreen() {
  const user = useCurrentUser();
  const canReceive = can(user, 'pos.rider.receive');
  const canReturn = can(user, 'pos.delivery.handover');
  const [returnFor, setReturnFor] = useState<RiderRow | null>(null);
  // POS-5 (pos-5-contract 14.7): the write-off (Manager / Owner) and the rider's debt (PKQ-70).
  const canWriteOff = can(user, 'pos.rider.writeoff');
  const [writeoffFor, setWriteoffFor] = useState<RiderRow | null>(null);
  const [debtFor, setDebtFor] = useState<RiderRow | null>(null);
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'OUTSTANDING' | 'HISTORY' | 'RECEIPTS' | 'WRITEOFFS'>(params.get('writeoff') ? 'WRITEOFFS' : 'OUTSTANDING');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const offsetMs = load.status === 'live' ? load.offsetMs : 0;
  const riders = useRiders(offsetMs, { badge: false });
  const resetRiders = riders.reset;
  const [token, setToken] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(params.get('rider'));
  const [receiveFor, setReceiveFor] = useState<RiderRow | null>(null);
  const [context, setContext] = useState<{ methods: PaymentMethod[]; settings: BillSettings | null; hasShift: boolean }>({ methods: [], settings: null, hasShift: false });
  const [printJob, setPrintJob] = useState<{ id: number; node: ReactNode } | null>(null);
  const print = useCallback((node: ReactNode) => setPrintJob(current => ({ id: (current?.id ?? 0) + 1, node })), []);
  const donePrinting = useCallback(() => setPrintJob(null), []);

  useEffect(() => {
    let ignore = false;
    getRidersOutstanding().then(
      answer => {
        if (ignore) return;
        resetRiders(answer.riders);
        setLoad({ status: 'live', riders: answer.riders, offsetMs: Date.parse(answer.server_time) - Date.now() || 0 });
      },
      (error: unknown) => {
        if (!ignore) setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [token, resetRiders]);

  // Receive needs the methods, the receipt text and the caller's own open shift (one read each, failures ignored).
  useEffect(() => {
    let ignore = false;
    void Promise.allSettled([
      listPaymentMethods({ active: true }),
      getBillSettings(),
      can(user, 'pos.shift.own') ? getCurrentShift() : Promise.resolve({ shift: null }),
    ]).then(([methods, settings, shift]) => {
      if (ignore) return;
      setContext({
        methods: methods.status === 'fulfilled' ? methods.value : [],
        settings: settings.status === 'fulfilled' ? settings.value : null,
        hasShift: shift.status === 'fulfilled' && shift.value.shift !== null && shift.value.shift.status === 'OPEN',
      });
    });
    return () => {
      ignore = true;
    };
  }, [user, token]);

  useExtraLiveTopics(['POS_RIDER'], hello => {
    if (hello.fresh) setToken(value => value + 1);
  });

  const now = useMinuteTick();
  const sorted = useMemo(() => {
    const late = (row: RiderRow) => riderLate(row, offsetMs, now);
    return [...riders.rows].sort((a, b) => Number(late(b)) - Number(late(a)) || Number(isOut(b)) - Number(isOut(a)));
  }, [riders.rows, offsetMs, now]);
  const owed = riders.rows.reduce((total, row) => total + paisaOf(row.outstanding), 0n);

  let body;
  if (tab === 'HISTORY') body = <HandoverHistory print={print} settings={context.settings} />;
  else if (tab === 'RECEIPTS') body = <ReceiptHistory print={print} settings={context.settings} />;
  else if (tab === 'WRITEOFFS') body = <WriteoffHistory highlight={params.get('writeoff')} />;
  else if (load.status === 'loading') body = <LoadingState label="Loading riders…" rows={4} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load the riders" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else if (sorted.length === 0) body = <EmptyState icon={<TruckIcon />} title="No rider yet" message="An Owner or Manager adds riders under Delivery setup." />;
  else
    body = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Riders">
        {sorted.map(row => {
          const open = expanded === row.id;
          return (
            <li key={row.id} className="flex flex-col gap-2 px-4 py-3" data-testid={`riders-page-${row.id}`}>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="flex min-h-12 min-w-0 flex-1 flex-col items-start text-left max-sm:basis-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : row.id)}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[16px] font-bold text-ink">{row.name}</span>
                    <span className="whitespace-nowrap text-[12.5px] text-ink-muted">{row.phone}</span>
                    {!row.active ? <Badge tone="neutral">Switched off</Badge> : null}
                    {isOut(row) ? <RiderStateBadge row={row} offsetMs={offsetMs} now={now} /> : null}
                  </span>
                  <span className="text-[13px] text-ink-secondary">{isOut(row) ? outstandingText(row) : 'Nothing out'}</span>
                  {paisaOf(row.debt ?? '0.00') > 0n ? (
                    <span className="text-[13px] font-semibold text-danger-700" data-testid={`rider-debt-${row.id}`}>
                      Owes from write-off {formatRs(row.debt)}
                    </span>
                  ) : null}
                </button>
                <span className="text-[18px] font-extrabold tabular-nums text-ink max-sm:mr-auto">{formatRs(row.outstanding)}</span>
                {row.away_orders > 0 && canReturn ? (
                  <Button variant="secondary" onClick={() => setReturnFor(row)} className="min-h-11" aria-label={`Rider wapas: ${row.name}`}>
                    Rider wapas ✓
                  </Button>
                ) : null}
                {isOut(row) && canReceive ? (
                  <Button onClick={() => setReceiveFor(row)} className="min-h-11">
                    Receive
                  </Button>
                ) : null}
                {paisaOf(row.debt ?? '0.00') > 0n && canReceive ? (
                  <Button variant="secondary" onClick={() => setDebtFor(row)} className="min-h-11">
                    Receive debt
                  </Button>
                ) : null}
                {isOut(row) && canWriteOff ? (
                  <Button variant="ghost" onClick={() => setWriteoffFor(row)} className="min-h-11">
                    Write off…
                  </Button>
                ) : null}
              </div>
              {open ? <RiderExpand riderId={row.id} version={row.live_version} print={print} settings={context.settings} /> : null}
            </li>
          );
        })}
      </ul>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Riders"
        description={
          load.status === 'live'
            ? `Riders owe ${formatRs(owed)} in all. A rider pays at any POS; the money goes into that cashier's shift.`
            : 'What each rider owes, his orders out and the money received from him.'
        }
      />
      <div role="tablist" aria-label="Riders" className="flex flex-wrap gap-2">
        {(
          [
            ['OUTSTANDING', 'Outstanding'],
            ['HISTORY', 'Hand-overs'],
            ['RECEIPTS', 'Rider receipts'],
            ['WRITEOFFS', 'Write-offs'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`min-h-11 whitespace-nowrap rounded-control border px-4 text-[14px] font-semibold ${tab === id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {canReceive && !context.hasShift && tab === 'OUTSTANDING' ? (
        <p className="text-[12.5px] font-medium text-warning-700" data-testid="riders-no-shift">
          Receive needs your own open shift (the money goes into your drawer). Open it on the Counter or My shift.
        </p>
      ) : null}
      <section aria-label="Riders list" className="rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      {receiveFor ? (
        <ReceiveDialog
          riderId={receiveFor.id}
          riderName={receiveFor.name}
          methods={context.methods}
          hasShift={context.hasShift}
          canReceive={canReceive}
          openDate={null}
          offsetMs={offsetMs}
          receiptText={{ header: context.settings?.receipt_header ?? null, footer: context.settings?.receipt_footer ?? null }}
          print={print}
          onReceived={result => riders.apply(result.rider)}
          onClose={() => setReceiveFor(null)}
        />
      ) : null}
      {returnFor ? (
        <RiderReturnDialog
          rider={returnFor}
          onDone={row => {
            riders.apply(row);
            setReturnFor(null);
          }}
          onClose={() => setReturnFor(null)}
        />
      ) : null}
      {writeoffFor ? (
        <WriteoffDialog
          rider={writeoffFor}
          onDone={result => {
            riders.apply(result.rider);
            setWriteoffFor(null);
          }}
          onClose={() => setWriteoffFor(null)}
        />
      ) : null}
      {debtFor ? (
        <DebtDialog
          rider={debtFor}
          hasShift={context.hasShift}
          receiptText={{ header: context.settings?.receipt_header ?? null, footer: context.settings?.receipt_footer ?? null }}
          print={print}
          onDone={result => {
            riders.apply(result.rider);
            setDebtFor(null);
          }}
          onClose={() => setDebtFor(null)}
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

/** One rider expanded: his orders out (oldest due first), change and last receipts (one read each; again when his row changes). */
function RiderExpand({ riderId, version, print, settings }: { riderId: string; version: string; print: (node: ReactNode) => void; settings: BillSettings | null }) {
  const [data, setData] = useState<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; out: RiderOutstanding; receipts: RiderReceipt[]; offset: number }
  >({ status: 'loading' });
  useEffect(() => {
    let ignore = false;
    Promise.all([getRiderOutstanding(riderId), listRiderReceipts({ rider_id: riderId, limit: 5 })]).then(
      ([out, receipts]) => {
        if (!ignore) setData({ status: 'live', out, receipts: receipts.rows, offset: Date.parse(out.server_time) - Date.now() || 0 });
      },
      (error: unknown) => {
        if (!ignore) setData({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [riderId, version]);
  if (data.status === 'loading') return <LoadingState label="Loading his orders…" rows={2} />;
  if (data.status === 'error') return <p className="text-[13px] text-danger-700">{data.message}</p>;
  const offset = data.offset;
  return (
    <div className="flex flex-col gap-2 rounded-control bg-canvas-muted px-3 py-2 text-[13px]" data-testid={`rider-expand-${riderId}`}>
      {data.out.handovers.length === 0 && data.out.change.length === 0 ? <p className="text-ink-secondary">Nothing out.</p> : null}
      <ul className="flex flex-col gap-1" aria-label="Orders out">
        {data.out.handovers.map(handover => {
          const carried = carriedFrom(handover.business_date, karachiToday(new Date(data.out.server_time)));
          const late = handover.returned_at === null && isLate(handover.due_at, offset);
          return (
            <li key={handover.id} className="flex flex-wrap items-center gap-2" data-testid={`expand-handover-${handover.id}`}>
              <span className="font-semibold text-ink">
                #{handover.order_number}
                {handover.token_no !== null ? ` · Token ${handover.token_no}` : ''}
              </span>
              <span>
                {handover.customer_name} · {handover.area.name}
              </span>
              <span className={late ? 'font-semibold text-danger-700' : 'text-ink-secondary'}>due {formatTime(handover.due_at)}</span>
              {handover.returned_at ? <Badge tone="info">Wapas {formatTime(handover.returned_at)}</Badge> : null}
              {carried ? <Badge tone="warning">{carried}</Badge> : null}
              <span className="ml-auto font-semibold tabular-nums">{handover.paid_before ? 'Paid before' : formatRs(handover.amount_due)}</span>
              <Button size="xs" variant="ghost" onClick={() => void getRiderSlip(handover.slip_id).then(slip => print(<RiderSlipPrint slip={slip} header={settings?.receipt_header ?? null} footer={settings?.receipt_footer ?? null} />), () => undefined)}>
                <PrinterIcon className="h-4 w-4" /> Slip {handover.slip_number}
              </Button>
            </li>
          );
        })}
        {data.out.change.map(slip => (
          <li key={slip.slip_id} className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink">Change from slip {slip.slip_number}</span>
            <span className="text-ink-secondary">
              {formatTime(slip.handed_at)} · {slip.handed_by_name} · {slip.counter_name}
            </span>
            <span className="ml-auto font-semibold tabular-nums">{formatRs(slip.amount)}</span>
          </li>
        ))}
      </ul>
      {data.receipts.length > 0 ? (
        <p className="text-ink-secondary">
          Last receipts:{' '}
          {data.receipts.map(receipt => `${receipt.receipt_number} (${formatRs(receipt.cash_total)}, ${receipt.counter_name}, ${formatTime(receipt.created_at)})`).join(' · ')}
        </p>
      ) : null}
    </div>
  );
}

type HistoryFilter = 'ALL' | 'OUT' | 'SETTLED' | 'LATE';

function HandoverHistory({ print, settings }: { print: (node: ReactNode) => void; settings: BillSettings | null }) {
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const load = useCallback(
    (cursor: string | null) =>
      listRiderHandovers({
        ...(filter === 'OUT' || filter === 'SETTLED' ? { status: filter } : {}),
        ...(filter === 'LATE' ? { late: true } : {}),
        limit: 50,
        cursor,
      }),
    [filter],
  );
  const { state, loadMore, retry } = usePagedList<RiderHandoverBrief>(`handovers-${filter}`, load, describePosError);
  let list;
  if (state.status === 'loading') list = <LoadingState label="Loading hand-overs…" rows={4} />;
  else if (state.status === 'error') list = <ErrorState title="Couldn't load hand-overs" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0) list = <EmptyState title="No hand-over" message="Hand-overs of the day appear here." />;
  else
    list = (
      <ul className="flex flex-col divide-y divide-line" aria-label="Hand-overs">
        {state.rows.map(handover => (
          <li key={handover.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px]" data-testid={`history-${handover.id}`}>
            <span className="font-semibold text-ink">
              #{handover.order_number}
              {handover.token_no !== null ? ` · T${handover.token_no}` : ''}
            </span>
            <span>
              {handover.rider_name} · {handover.area.name}
            </span>
            {handover.status === 'OUT' && handover.returned_at ? (
              <Badge tone="info">Wapas {formatTime(handover.returned_at)}</Badge>
            ) : (
              <Badge tone={handover.status === 'OUT' ? 'warning' : 'success'}>{handover.status === 'OUT' ? 'Out' : 'Received'}</Badge>
            )}
            <span className="text-ink-secondary">
              handed {formatDateTime(handover.handed_at)} by {handover.handed_by_name} · due {formatTime(handover.due_at)}
              {handover.receipt ? ` · received at ${handover.receipt.counter_name} by ${handover.receipt.received_by_name}${handover.settled_at ? ` ${formatTime(handover.settled_at)}` : ''}` : ''}
            </span>
            <span className="ml-auto font-semibold tabular-nums">{handover.paid_before ? 'Paid before' : formatRs(handover.amount_due)}</span>
            <Button size="xs" variant="ghost" onClick={() => void getRiderSlip(handover.slip_id).then(slip => print(<RiderSlipPrint slip={slip} header={settings?.receipt_header ?? null} footer={settings?.receipt_footer ?? null} />), () => undefined)}>
              <PrinterIcon className="h-4 w-4" /> Slip {handover.slip_number}
            </Button>
          </li>
        ))}
      </ul>
    );
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap gap-2 px-4 py-3" role="group" aria-label="Filter hand-overs">
        {(['ALL', 'OUT', 'SETTLED', 'LATE'] as const).map(entry => (
          <Button key={entry} size="sm" variant={filter === entry ? 'primary' : 'secondary'} onClick={() => setFilter(entry)} aria-pressed={filter === entry}>
            {entry === 'ALL' ? 'All' : entry === 'OUT' ? 'Out' : entry === 'SETTLED' ? 'Received' : 'Late'}
          </Button>
        ))}
      </div>
      {list}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="hand-overs" state={state.more} onLoadMore={loadMore} /> : null}
    </div>
  );
}

function ReceiptHistory({ print, settings }: { print: (node: ReactNode) => void; settings: BillSettings | null }) {
  const load = useCallback((cursor: string | null) => listRiderReceipts({ limit: 50, cursor }), []);
  const { state, loadMore, retry } = usePagedList<RiderReceipt>('rider-receipts', load, describePosError);
  const [problem, setProblem] = useState<string | null>(null);
  async function reprint(id: string) {
    setProblem(null);
    try {
      const receipt = await getRiderReceipt(id);
      print(<RiderReceiptPrint receipt={receipt} duplicate header={settings?.receipt_header ?? null} footer={settings?.receipt_footer ?? null} />);
    } catch (error) {
      setProblem(describePosError(error));
    }
  }
  if (state.status === 'loading') return <LoadingState label="Loading rider receipts…" rows={4} />;
  if (state.status === 'error') return <ErrorState title="Couldn't load rider receipts" message={state.message} onRetry={retry} />;
  if (state.rows.length === 0) return <EmptyState title="No rider receipt yet" message="Money received from riders appears here." />;
  return (
    <div className="flex flex-col">
      {problem ? (
        <p role="alert" className="px-4 pt-3 text-[13px] text-danger-700">
          {problem}
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line" aria-label="Rider receipts">
        {state.rows.map(receipt => (
          <li key={receipt.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px]" data-testid={`receipt-row-${receipt.id}`}>
            <span className="font-semibold text-ink">Rider receipt {receipt.receipt_number}</span>
            <span>{receipt.rider.name}</span>
            <span className="text-ink-secondary">
              {formatDateTime(receipt.created_at)} · {receipt.counter_name} · {receipt.received_by_name} · {receipt.lines.length} {receipt.lines.length === 1 ? 'order' : 'orders'}
            </span>
            <span className="ml-auto font-semibold tabular-nums">cash {formatRs(receipt.cash_total)}</span>
            <Button size="xs" variant="ghost" onClick={() => void reprint(receipt.id)} aria-label={`Reprint rider receipt ${receipt.receipt_number}`}>
              <PrinterIcon className="h-4 w-4" /> Reprint
            </Button>
          </li>
        ))}
      </ul>
      {state.nextCursor ? <LoadMore noun="receipts" state={state.more} onLoadMore={loadMore} /> : null}
    </div>
  );
}

/** POS-5 (14.7): the write-off history — W-3, the rider, orders and change, total, reason, by, "before due time". */
function WriteoffHistory({ highlight }: { highlight: string | null }) {
  const load = useCallback((cursor: string | null) => listRiderWriteoffs({ limit: 50, cursor }), []);
  const { state, loadMore, retry } = usePagedList<RiderWriteoff>('rider-writeoffs', load, describePosError);
  if (state.status === 'loading') return <LoadingState label="Loading write-offs…" rows={3} />;
  if (state.status === 'error') return <ErrorState title="Couldn't load write-offs" message={state.message} onRetry={retry} />;
  if (state.rows.length === 0) return <EmptyState title="No write-off" message="A Manager or the Owner writes off what a rider never brought back." />;
  return (
    <>
      <ul className="flex flex-col divide-y divide-line" aria-label="Write-offs">
        {state.rows.map(writeoff => (
          <li key={writeoff.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 text-[13.5px] ${writeoff.id === highlight ? 'bg-warning-50' : ''}`}>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-ink">
                W-{writeoff.writeoff_number} · {writeoff.rider.name} · {formatRs(writeoff.total)}
                {writeoff.before_due_confirmed ? ' · before due time' : ''}
              </span>
              <span className="block text-ink-secondary">
                {writeoff.handovers.length} {writeoff.handovers.length === 1 ? 'order' : 'orders'} {formatRs(writeoff.orders_total)} · change {formatRs(writeoff.change_total)} · {writeoff.reason} · {writeoff.written_by_name} ·{' '}
                {formatDateTime(writeoff.created_at)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {state.nextCursor ? <LoadMore noun="write-offs" state={state.more} onLoadMore={loadMore} /> : null}
    </>
  );
}
