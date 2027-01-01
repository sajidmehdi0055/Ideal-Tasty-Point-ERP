import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Badge, Button, Input, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { getCurrentShift, getOrder, handOverToRider, listHandoverCandidates } from '../api';
import { CUSTOMER_DELIVERY_TEXT, describePosError } from '../messages';
import { formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { riderCanTake } from '../order-types';
import { orderLabel } from '../order/shared';
import { retryable, withTimeout } from '../order/send-utils';
import { BillReceipt } from '../pay/receipt/Receipts';
import type {
  BillSettings,
  DeliveryArea,
  HandoverBody,
  HandoverResult,
  Money,
  NotReadyTicket,
  PosOrder,
  PosOrderRow,
  RiderHandoverBrief,
  RiderRow,
  ShiftSummary,
} from '../types';
import { RiderSlipPrint } from './receipt/RiderSlip';
import {
  amountDueNow,
  backByIso,
  CHANGE_MAX,
  CHANGE_QUICK,
  isOut,
  riderLate,
  riderSlipPrintEnabled,
  setRiderSlipPrint,
  SLIP_ORDERS_MAX,
  sumMoney,
} from './rider-math';

/** The rider chosen last on this device comes first (14.3 "last used first"). */
export const LAST_RIDER_KEY = 'pos.last_rider_id';

function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

type Detail = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; order: PosOrder };

/**
 * Orders this dialog may add: delivery orders of the day not yet with a rider, not cancelled or written off, no credit approval waiting —
 * the board's (In kitchen / Ready, live) first, then the server's Ready / Done ones not handed over
 * (review fix Nit-2, 22: `GET /api/pos/orders/handover-candidates`); one row per order, the board's row wins.
 */
export function handoverCandidates(rows: readonly PosOrderRow[], exclude: ReadonlySet<string>, more: readonly PosOrderRow[] = []): PosOrderRow[] {
  const seen = new Set(exclude);
  const offered: PosOrderRow[] = [];
  for (const row of [...rows, ...more]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    // Mahir 1.3 (F-10, D-6): delivery-like; a Market Delivery order only once its bill is on credit.
    if (riderCanTake(row.order_type, row.payment_state, row.in_due_since) && !row.rider_id) offered.push(row);
  }
  return offered;
}

/**
 * Hand over to a rider (docs/engineering/pos-4-contract.md 14.3, 6.6, 7;
 * R-60, PKQ-09a, PKQ-31, PKQ-39): the rider picker (active riders with what
 * each owes and his orders out, late in red, last used first); the order
 * opened and other delivery orders of the day not yet handed over (the
 * board's, and the Ready / Done ones from the server, 22; tick to add,
 * ≤ 10), each "Collect Rs 1,850" or "Paid"; change from my own drawer
 * (quick 500 · 1 000 · 2 000, never more than the drawer; hidden without an
 * open shift); "Bring back Rs 3,900 · back by 14:30"; not-Ready orders need
 * the PKQ-31 confirmation. "Hand over & print" makes one POST with an
 * `Idempotency-Key` (never optimistic); Retry after a lost answer sends the
 * same key and body. The rider slip and the customer copies print once.
 */
export function HandoverDialog({
  initial,
  candidates,
  riders,
  areas,
  billSettings,
  myShift,
  offsetMs,
  onDone,
  print,
  onClose,
  initialRiderId,
}: {
  /**
   * Mahir 1.11 (F-6, D-10): the opening order's planned rider ("Rider tay"): preselected when he is active; the
   * cashier may pick another (the hand-over is the record of who took it).
   */
  initialRiderId?: string | null | undefined;
  /** The order the dialog was opened from (row or detail). */
  initial: PosOrderRow | PosOrder;
  /** The board's rows (other delivery orders are offered from them). */
  candidates: readonly PosOrderRow[];
  riders: readonly RiderRow[];
  areas: readonly DeliveryArea[];
  billSettings: BillSettings;
  /** The caller's open shift: change comes out of it (PKQ-09a); null hides the change field. */
  myShift: ShiftSummary | null;
  offsetMs: number;
  onDone: (result: HandoverResult) => void;
  print: (node: ReactNode) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([initial.id]);
  const [details, setDetails] = useState<ReadonlyMap<string, Detail>>(() =>
    'lines' in initial ? new Map([[initial.id, { status: 'live', order: initial }]]) : new Map(),
  );
  const lastRider = useMemo(() => {
    const store = local();
    return store ? safeStorageGet(store, LAST_RIDER_KEY) : null;
  }, []);
  const offered = useMemo(() => {
    const active = riders.filter(rider => rider.active);
    return [...active].sort((a, b) => (a.id === lastRider ? -1 : b.id === lastRider ? 1 : a.name.localeCompare(b.name)));
  }, [riders, lastRider]);
  const [riderId, setRiderId] = useState<string | null>(() =>
    initialRiderId && riders.some(rider => rider.id === initialRiderId && rider.active) ? initialRiderId : null,
  );
  const [change, setChange] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [drawer, setDrawer] = useState<Money | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [lineErrors, setLineErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [notReadyFromServer, setNotReadyFromServer] = useState<ReadonlyMap<string, NotReadyTicket[]>>(new Map());
  const [failure, setFailure] = useState<{ message: string; body: HandoverBody; riderId: string; key: string } | null>(null);
  const [autoPrint, setAutoPrint] = useState(riderSlipPrintEnabled);
  const keyRef = useRef<{ key: string; body: string } | null>(null);

  // The caller's drawer (change never more than it, 14.3): one read of the open shift.
  useEffect(() => {
    if (!myShift) return undefined;
    let ignore = false;
    getCurrentShift().then(
      answer => {
        if (!ignore && answer.shift) setDrawer(answer.shift.figures.expected_cash);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [myShift]);

  // Review fix Nit-2 (22): the day's Done (and Ready) delivery orders not handed over yet, which the board no longer holds.
  const [serverCandidates, setServerCandidates] = useState<PosOrderRow[]>([]);
  useEffect(() => {
    let ignore = false;
    listHandoverCandidates().then(
      rows => {
        if (!ignore) setServerCandidates(rows);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, []);

  // Each ticked order's detail (its delivery charge and area): one read per order, once.
  const requested = useRef<Set<string>>(new Set('lines' in initial ? [initial.id] : []));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const missing = selected.filter(id => !requested.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) requested.current.add(id);
    setDetails(current => {
      const next = new Map(current);
      for (const id of missing) next.set(id, { status: 'loading' });
      return next;
    });
    for (const id of missing) {
      getOrder(id).then(
        order => {
          if (mounted.current) setDetails(current => new Map(current).set(id, { status: 'live', order }));
        },
        (error: unknown) => {
          if (mounted.current) setDetails(current => new Map(current).set(id, { status: 'error', message: describePosError(error) }));
        },
      );
    }
  }, [selected]);

  const others = useMemo(() => handoverCandidates(candidates, new Set([initial.id]), serverCandidates), [candidates, initial.id, serverCandidates]);
  const rowOfId = (id: string): PosOrderRow | PosOrder | undefined =>
    id === initial.id ? initial : (candidates.find(row => row.id === id) ?? serverCandidates.find(row => row.id === id));

  // Figures of the ticked orders.
  const orders = selected.map(id => ({ id, row: rowOfId(id), detail: details.get(id) }));
  const loaded = orders.every(entry => entry.detail?.status === 'live');
  const dues = orders.map(entry => (entry.detail?.status === 'live' ? amountDueNow(entry.detail.order, billSettings) : '0.00'));
  const minutes = orders
    .map(entry => {
      const detail = entry.detail;
      if (detail?.status !== 'live') return undefined;
      return areas.find(area => area.id === detail.order.delivery_area?.id)?.return_minutes;
    })
    .filter((value): value is number => typeof value === 'number');
  const notReady = orders.filter(entry => {
    const kitchen = entry.detail?.status === 'live' ? entry.detail.order.kitchen_status : entry.row?.kitchen_status;
    return (kitchen !== undefined && kitchen !== 'READY' && kitchen !== 'DONE') || notReadyFromServer.has(entry.id);
  });
  const noArea = orders.filter(entry => entry.detail?.status === 'live' && !entry.detail.order.delivery_area);

  const changePaisa = change.trim() === '' ? 0n : parseAmount(change);
  let changeError: string | null = null;
  if (changePaisa === null) changeError = 'Enter an amount like 500.';
  else if (changePaisa > paisaOf(CHANGE_MAX)) changeError = `Not more than ${formatRs(CHANGE_MAX)}.`;
  else if (drawer !== null && changePaisa > paisaOf(drawer)) changeError = `Not more than your drawer (${formatRs(drawer)}).`;
  const changeMoney = changePaisa !== null && changePaisa > 0n ? fromPaisa(changePaisa) : '0.00';
  const ordersDue = sumMoney(dues);
  const bringBack = sumMoney([ordersDue, changeMoney]);
  const backBy = backByIso(minutes, offsetMs);

  let blocked: string | null = null;
  if (!riderId) blocked = 'Choose the rider.';
  else if (!loaded) blocked = 'Loading the orders…';
  else if (noArea.length > 0) blocked = 'An order without a delivery area cannot be handed to a rider.';
  else if (changeError) blocked = changeError;
  else if (notReady.length > 0 && !confirmed) blocked = 'Confirm the orders the kitchen has not marked Ready.';

  function touched() {
    keyRef.current = null;
    setFailure(null);
  }

  function toggle(id: string) {
    touched();
    setLineErrors(new Map());
    setSelected(current => (current.includes(id) ? current.filter(entry => entry !== id) : current.length >= SLIP_ORDERS_MAX ? current : [...current, id]));
  }

  async function deliver(body: HandoverBody, rider: string, key: string) {
    setSending(true);
    setProblem(null);
    setFailure(null);
    try {
      const result = await withTimeout(handOverToRider(rider, body, key));
      const store = local();
      if (store) safeStorageSet(store, LAST_RIDER_KEY, rider);
      if (autoPrint) {
        print(
          <>
            <RiderSlipPrint slip={result.slip} header={billSettings.receipt_header} footer={billSettings.receipt_footer} />
            {result.customer_bills.map((bill, index) => (
              <div key={index} style={{ breakBefore: 'page' }} data-testid="customer-copy">
                <BillReceipt receipt={bill} />
              </div>
            ))}
          </>,
        );
      }
      onDone(result);
    } catch (error) {
      if (retryable(error)) {
        setFailure({
          message: 'The hand-over did not reach the server (or its answer was lost). Retry sends it again safely — it is never done twice.',
          body,
          riderId: rider,
          key,
        });
        return;
      }
      keyRef.current = null;
      refused(error);
    } finally {
      setSending(false);
    }
  }

  function refused(error: unknown) {
    if (!(error instanceof ApiError)) {
      setProblem(describePosError(error));
      return;
    }
    const details = error.details ?? {};
    const ids = Array.isArray(details.order_ids) ? (details.order_ids as string[]) : [];
    const marks = new Map<string, string>();
    switch (error.code) {
      case 'ORDER_NOT_READY': {
        const list = Array.isArray(details.orders) ? (details.orders as { order_id: string; tickets: NotReadyTicket[] }[]) : [];
        setNotReadyFromServer(new Map(list.map(entry => [entry.order_id, entry.tickets ?? []])));
        setConfirmed(false);
        setProblem('The kitchen has not marked some orders Ready. Confirm to hand them over anyway.');
        return;
      }
      case 'ALREADY_HANDED_OVER': {
        const handovers = Array.isArray(details.handovers) ? (details.handovers as RiderHandoverBrief[]) : [];
        for (const handover of handovers) marks.set(handover.order_id, `Already with ${handover.rider_name} (slip ${handover.slip_number}, ${formatTime(handover.handed_at)})`);
        break;
      }
      case 'CHANGE_EXCEEDS_DRAWER':
        if (typeof details.expected_cash === 'string') setDrawer(details.expected_cash);
        break;
      default:
        for (const id of ids) marks.set(id, describePosError(error).replace(/ \(\d{3} · [A-Z_]+\)$/, ''));
    }
    setLineErrors(marks);
    setProblem(describePosError(error));
  }

  function submit() {
    if (blocked || sending || !riderId) return;
    const body: HandoverBody = {
      order_ids: [...selected],
      ...(changeMoney !== '0.00' ? { change_amount: changeMoney } : {}),
      ...(notReady.length > 0 ? { confirm_not_ready: true } : {}),
    };
    const text = JSON.stringify({ riderId, body });
    if (!keyRef.current || keyRef.current.body !== text) keyRef.current = { key: newIdempotencyKey(), body: text };
    void deliver(body, riderId, keyRef.current.key);
  }

  /** QA MINOR-5 (22): a radio group — the arrow keys move to and choose the next / previous rider; Tab leaves the group (one stop). */
  function onRiderKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || offered.length === 0) return;
    event.preventDefault();
    const from = (event.target as HTMLElement).getAttribute('data-rider-radio') ?? riderId ?? offered[0]!.id;
    const at = offered.findIndex(entry => entry.id === from);
    const next = offered[(Math.max(at, 0) + step + offered.length) % offered.length]!;
    touched();
    setRiderId(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-rider-radio="${next.id}"]`)?.focus();
  }

  const rider = riderId ? offered.find(entry => entry.id === riderId) : undefined;
  return (
    <Modal
      open
      size="medium"
      title={`Hand over to rider — ${orderLabel(initial)}`}
      onClose={onClose}
      dismissible={!sending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          {failure ? (
            <Button variant="danger" onClick={() => void deliver(failure.body, failure.riderId, failure.key)} loading={sending}>
              Retry
            </Button>
          ) : (
            <Button onClick={submit} disabled={blocked !== null} loading={sending} className="min-h-12">
              Hand over &amp; print
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4" data-testid="handover-dialog">
        <section aria-label="Rider" className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Rider</h3>
          {offered.length === 0 ? (
            <p className="text-[13px] text-warning-700">No active rider. An Owner or Manager adds riders under Delivery setup.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3" role="radiogroup" aria-label="Rider" onKeyDown={onRiderKey}>
              {offered.map((entry, index) => {
                const late = riderLate(entry, offsetMs);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="radio"
                    aria-checked={riderId === entry.id}
                    tabIndex={entry.id === (riderId ?? offered[0]?.id) ? 0 : -1}
                    data-rider-radio={entry.id}
                    data-autofocus={index === 0 ? '' : undefined}
                    onClick={() => {
                      touched();
                      setRiderId(entry.id);
                    }}
                    className={`min-h-14 rounded-control border px-3 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                      riderId === entry.id ? 'border-action bg-action text-on-action' : late ? 'border-danger-600 bg-danger-50 text-ink' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                    }`}
                    data-testid={`rider-${entry.id}`}
                  >
                    <span className="block text-[15px] font-bold">{entry.name}</span>
                    <span className={`block text-[12px] ${riderId === entry.id ? '' : late ? 'font-semibold text-danger-700' : 'text-ink-secondary'}`}>
                      {isOut(entry)
                        ? `owes ${formatRs(entry.outstanding)} · ${entry.away_orders > 0 ? `${entry.away_orders} out${late ? ' · late' : ''}` : 'wapas'}`
                        : 'nothing out'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {rider && rider.away_orders > 0 ? (
            <p className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700" data-testid="handover-returns">
              {rider.name} abhi bahar likha hai ({rider.away_orders} {rider.away_orders === 1 ? 'order' : 'orders'}
              {rider.away_since ? `, ${formatTime(rider.away_since)} se` : ''}). Naya order dene se us ki wapsi abhi ke waqt par khud likh di jayegi.
              {paisaOf(rider.outstanding) > 0n ? ` Us ke paas ka paisa (${formatRs(rider.outstanding)}) us ke zimme hi rahega.` : ''}
            </p>
          ) : null}
        </section>

        <section aria-label="Orders for this rider" className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Orders</h3>
          <ul className="flex flex-col divide-y divide-line rounded-control border border-line">
            {[initial.id, ...others.map(row => row.id)].map((id, index) => {
              const row = rowOfId(id);
              if (!row) return null;
              const ticked = selected.includes(id);
              const detail = details.get(id);
              const kitchen = detail?.status === 'live' ? detail.order.kitchen_status : row.kitchen_status;
              const paid = (detail?.status === 'live' ? detail.order.payment_state : row.payment_state) === 'PAID';
              const due = detail?.status === 'live' ? amountDueNow(detail.order, billSettings) : null;
              const mark = lineErrors.get(id);
              const waiting = notReadyFromServer.get(id);
              return (
                <li key={id} className={`flex flex-wrap items-center gap-3 px-3 py-2 text-[13.5px] ${mark ? 'bg-danger-50' : ''}`} data-testid={`handover-order-${id}`}>
                  <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      className="h-5 w-5 accent-action"
                      checked={ticked}
                      disabled={index === 0 || (!ticked && selected.length >= SLIP_ORDERS_MAX)}
                      onChange={() => toggle(id)}
                      aria-label={`Hand over ${orderLabel(row)}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink">
                        {orderLabel(row)}
                        {row.customer_name ? ` · ${row.customer_name}` : ''}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-secondary">
                        {kitchen === 'READY' ? <Badge tone="success">Ready</Badge> : kitchen === 'DONE' ? <Badge tone="neutral">Done</Badge> : <Badge tone="warning">In kitchen</Badge>}
                        {detail?.status === 'live' && detail.order.delivery_area ? <span>{detail.order.delivery_area.name}</span> : null}
                        {ticked && kitchen !== 'READY' && kitchen !== 'DONE' ? <span className="font-semibold text-warning-700">Kitchen has not pressed Ready</span> : null}
                        {index > 0 && row.planned_rider_id ? (
                          <span className="font-semibold text-info-700" data-testid="handover-plan">
                            {CUSTOMER_DELIVERY_TEXT.planLabel(riders.find(entry => entry.id === row.planned_rider_id)?.name ?? '—')}
                          </span>
                        ) : null}
                        {waiting && waiting.length > 0 ? <span className="text-warning-700">({waiting.map(ticket => ticket.department_name).join(', ')})</span> : null}
                        {detail?.status === 'live' && !detail.order.delivery_area ? <span className="font-semibold text-danger-700">No delivery area</span> : null}
                      </span>
                    </span>
                  </label>
                  <span className="shrink-0 text-right text-[14px] font-bold tabular-nums text-ink" data-testid="handover-collect">
                    {detail?.status === 'error' ? (
                      <span className="text-[12px] font-medium text-danger-700">{detail.message}</span>
                    ) : paid ? (
                      'Paid'
                    ) : due !== null ? (
                      `Collect ${formatRs(due)}`
                    ) : ticked ? (
                      '…'
                    ) : null}
                  </span>
                  {mark ? (
                    <p role="alert" className="w-full text-[12.5px] font-medium text-danger-700">
                      {mark}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {selected.length >= SLIP_ORDERS_MAX ? <p className="text-[12px] text-ink-muted">At most {SLIP_ORDERS_MAX} orders on one slip.</p> : null}
          {notReady.length > 0 ? (
            <label className="flex min-h-11 items-center gap-3 rounded-control bg-warning-50 px-3 py-2 text-[13.5px] font-semibold text-warning-700">
              <input type="checkbox" className="h-5 w-5 accent-action" checked={confirmed} onChange={event => {
                touched();
                setConfirmed(event.target.checked);
              }} />
              <span>
                Hand over anyway — the items not marked Ready will count as Ready, recorded in my name.{' '}
                <span lang="ur-Latn" className="font-normal">Woh cheezen tab &lsquo;Tayyar&rsquo; maani jayengi.</span>
              </span>
            </label>
          ) : null}
        </section>

        <section aria-label="Change for the rider" className="flex flex-col gap-1.5">
          <h3 className="text-[13px] font-bold uppercase tracking-wide text-ink-secondary">Change (khula)</h3>
          {myShift ? (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-40">
                  <Input
                    label="Change given (Rs)"
                    value={change}
                    inputMode="decimal"
                    onChange={event => {
                      touched();
                      setChange(event.target.value);
                    }}
                    error={change.trim() !== '' && changeError ? changeError : undefined}
                    autoComplete="off"
                  />
                </div>
                {CHANGE_QUICK.map(amount => (
                  <Button
                    key={amount}
                    variant="secondary"
                    className="min-h-10"
                    onClick={() => {
                      touched();
                      setChange(amount.replace(/\.00$/, ''));
                    }}
                  >
                    {formatRs(amount)}
                  </Button>
                ))}
              </div>
              <p className="text-[12.5px] text-ink-secondary" data-testid="handover-drawer">
                From my drawer{drawer !== null ? ` (${formatRs(drawer)} in drawer)` : ''}
              </p>
            </>
          ) : (
            <p className="text-[12.5px] text-ink-secondary" data-testid="handover-no-shift">
              Open your shift to give change.
            </p>
          )}
        </section>

        <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-control border border-action bg-canvas-muted px-4 py-3" data-testid="handover-bring-back">
          <span className="text-[16px] font-bold text-ink">{rider ? `${rider.name} brings back` : 'Bring back'}</span>
          <span className="text-[26px] font-extrabold tabular-nums text-ink">{formatRs(bringBack)}</span>
          {backBy ? <span className="w-full text-right text-[13px] font-semibold text-ink-secondary">back by {formatTime(backBy)}</span> : null}
        </div>

        <label className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <input
            type="checkbox"
            className="h-4 w-4 accent-action"
            checked={autoPrint}
            onChange={event => {
              setAutoPrint(event.target.checked);
              setRiderSlipPrint(event.target.checked);
            }}
          />
          Print rider slip (this device)
        </label>
        {blocked && blocked !== 'Loading the orders…' && blocked !== changeError && !failure ? <p className="text-[12.5px] font-medium text-warning-700" data-testid="handover-blocked">{blocked}</p> : null}
        {failure ? (
          <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
            {failure.message}
          </p>
        ) : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700" data-testid="handover-problem">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
