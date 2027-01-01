import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Badge, Button, ErrorState, Input, LoadingState, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { formatTime, karachiToday } from '../../../lib/format';
import { newIdempotencyKey } from '../../stock/receiving/idempotency';
import { getRiderOutstanding, listPaymentMethods, receiveFromRider } from '../api';
import { describePosError } from '../messages';
import { formatRs, paisaOf } from '../money';
import { retryable, withTimeout } from '../order/send-utils';
import { autoPrintEnabled } from '../pay/receipt/print';
import type { ChangeOut, PaymentMethod, ReceiveBody, ReceiveResult, RiderHandover, RiderHandoverBrief, RiderOutstanding } from '../types';
import { RiderReceiptPrint } from './receipt/RiderReceipt';
import { carriedFrom, isLate, minutesPast, receivedFor, receiveMethods, receiveTotals, type ReceiveMethodKind } from './rider-math';

const REFERENCE_MAX = 60;

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; data: RiderOutstanding };

/** "Already received at POS 2 by Ali · 14:05" (6.7 HANDOVER_NOT_OUT). */
export function receivedElsewhere(handover: Pick<RiderHandoverBrief, 'receipt' | 'settled_at' | 'status'>): string {
  if (handover.status === 'DUE') return 'Put in Due orders: the customer pays it';
  const receipt = handover.receipt;
  if (!receipt) return 'Already received elsewhere';
  return `Already received at ${receipt.counter_name} by ${receipt.received_by_name}${handover.settled_at ? ` · ${formatTime(handover.settled_at)}` : ''}`;
}

/**
 * Payment received from a rider (docs/engineering/pos-4-contract.md 14.5,
 * 6.7, 8; R-61, PKQ-42): one `GET /api/pos/riders/:id/outstanding`, then
 * every OUT order (carried ones of earlier days marked "from 12 Dec") and
 * every change slip ticked (netting); per order Cash (default), Card or
 * Online with its reference; paid-before orders "Delivered · Rs 0"; the
 * totals with "Take Rs 3,900 cash from Imran" large. Unticked orders and
 * change stay on him. "Receive & print" makes one POST with
 * `expected_total` and an `Idempotency-Key` (a new key whenever the ticks or
 * methods change); the money goes into my own open shift. Enter = Receive
 * when valid; on the result panel Enter = close (POS-3 MINOR-2 rule).
 */
export function ReceiveDialog({
  riderId,
  riderName,
  methods,
  hasShift,
  canReceive,
  openDate,
  offsetMs,
  receiptText,
  onReceived,
  print,
  onOpenShift,
  onClose,
  onlyOrderId,
}: {
  riderId: string;
  riderName: string;
  methods: readonly PaymentMethod[];
  /** The caller has an open shift (the money goes into it, R-61). */
  hasShift: boolean;
  /** `pos.rider.receive`; without it the list is read-only. */
  canReceive: boolean;
  /** The OPEN day's date ("2026-12-13"), for the "from 12 Dec" marks. */
  openDate: string | null;
  offsetMs: number;
  receiptText: { header: string | null; footer: string | null };
  onReceived: (result: ReceiveResult) => void;
  print: (node: ReactNode) => void;
  onOpenShift?: (() => void) | undefined;
  onClose: () => void;
  /**
   * UI Counter 5, "Make payment" on one bill (owner PKQ-336: each bill is paid on its own, by whichever cashier takes
   * it): the dialog opens with only this order ticked; his other orders and the change stay on him unless ticked here.
   */
  onlyOrderId?: string | undefined;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [untickedChange, setUntickedChange] = useState<ReadonlySet<string>>(new Set());
  const [methodOf, setMethodOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [referenceOf, setReferenceOf] = useState<ReadonlyMap<string, string>>(new Map());
  const [gone, setGone] = useState<{ handover: RiderHandover | RiderHandoverBrief; text: string }[]>([]);
  const [lineErrors, setLineErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [noShift, setNoShift] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; body: ReceiveBody; key: string } | null>(null);
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const keyRef = useRef<{ key: string; body: string } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  /** What the dialog has shown already: with `onlyOrderId`, anything new comes unticked. */
  const shownIds = useRef(new Set<string>());
  const accept = useCallback(
    (data: RiderOutstanding) => {
      if (onlyOrderId !== undefined) {
        const fresh = (id: string) => !shownIds.current.has(id);
        const others = data.handovers.filter(handover => fresh(handover.id) && handover.order_id !== onlyOrderId).map(handover => handover.id);
        const slips = data.change.filter(slip => fresh(slip.slip_id)).map(slip => slip.slip_id);
        setUnticked(current => new Set([...current, ...others]));
        setUntickedChange(current => new Set([...current, ...slips]));
        for (const id of [...data.handovers.map(handover => handover.id), ...slips]) shownIds.current.add(id);
      }
      setLoad({ status: 'live', data });
    },
    [onlyOrderId],
  );
  // The result panel takes the focus, so Enter closes (POS-3 MINOR-2 rule).
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  // QA MINOR-1 (22): the Modal focuses on open, before the lines are here (then its close button had the focus and Enter
  // closed the dialog). Once the rider's lines arrive, the first line's tick box takes the focus, so Enter = Receive.
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusedLines = useRef(false);
  useEffect(() => {
    if (load.status !== 'live' || focusedLines.current) return;
    focusedLines.current = true;
    // "Make payment" on one bill: that bill's box (the only one ticked), not the first.
    const first =
      bodyRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:checked:not(:disabled)') ??
      bodyRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)');
    first?.focus();
  }, [load.status]);

  /** Mahir 11.3: read again when the server counts another total: a method may have moved to the other tax rate. */
  const [methodsNow, setMethodsNow] = useState<readonly PaymentMethod[] | null>(null);
  const offered = useMemo(() => receiveMethods(methodsNow ?? methods), [methods, methodsNow]);
  const cash = offered.find(method => method.kind === 'CASH') ?? null;

  useEffect(() => {
    let ignore = false;
    getRiderOutstanding(riderId).then(
      data => {
        if (!ignore) accept(data);
      },
      (error: unknown) => {
        if (!ignore) setLoad(current => (current.status === 'live' ? current : { status: 'error', message: describePosError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [riderId, token, accept]);

  const data = load.status === 'live' ? load.data : null;
  const handovers = data?.handovers ?? [];
  const change = data?.change ?? [];
  const ticked = handovers.filter(handover => !unticked.has(handover.id));
  const tickedChange = change.filter(slip => !untickedChange.has(slip.slip_id));
  const kindOf = useCallback(
    (handover: RiderHandover): ReceiveMethodKind => {
      const method = offered.find(entry => entry.id === methodOf.get(handover.id)) ?? cash;
      return method && method.kind !== 'CREDIT' ? method.kind : 'CASH';
    },
    [offered, methodOf, cash],
  );
  /** Mahir 11.3: with two tax rates the amount follows the method's group. */
  const groupOf = (handover: RiderHandover) => (offered.find(entry => entry.id === methodOf.get(handover.id)) ?? cash)?.tax_group;
  const totals = receiveTotals(
    ticked.map(handover => ({ handover, kind: kindOf(handover), group: groupOf(handover) })),
    tickedChange,
  );

  const referenceProblems = new Map<string, string>();
  for (const handover of ticked) {
    if (handover.paid_before) continue;
    const method = offered.find(entry => entry.id === methodOf.get(handover.id));
    const reference = (referenceOf.get(handover.id) ?? '').trim();
    if (method?.reference_required && reference === '') referenceProblems.set(handover.id, 'Type the reference.');
    else if (reference.length > REFERENCE_MAX) referenceProblems.set(handover.id, `Use at most ${REFERENCE_MAX} characters.`);
  }

  let blocked: string | null = null;
  if (!data) blocked = 'Loading…';
  else if (!hasShift || noShift) blocked = 'Open your shift to receive money (it goes into your drawer).';
  else if (ticked.length === 0 && tickedChange.length === 0) {
    blocked =
      onlyOrderId !== undefined && !handovers.some(handover => handover.order_id === onlyOrderId)
        ? 'This bill is already received; it is not with the rider any more.'
        : 'Tick at least one order or the change.';
  }
  else if (referenceProblems.size > 0) blocked = 'Type the reference of each card / online payment.';

  function touched() {
    keyRef.current = null;
    setFailure(null);
    setProblem(null);
  }

  function body(): ReceiveBody {
    return {
      handovers: ticked.map(handover => {
        if (handover.paid_before) return { handover_id: handover.id };
        const method = offered.find(entry => entry.id === methodOf.get(handover.id)) ?? cash;
        const reference = (referenceOf.get(handover.id) ?? '').trim();
        return {
          handover_id: handover.id,
          ...(method ? { method_id: method.id } : {}),
          ...(method && method.kind !== 'CASH' && reference !== '' ? { reference } : {}),
        };
      }),
      change_slip_ids: tickedChange.map(slip => slip.slip_id),
      expected_total: totals.expected,
    };
  }

  async function deliver(request: ReceiveBody, key: string) {
    setSending(true);
    setProblem(null);
    setFailure(null);
    try {
      const answer = await withTimeout(receiveFromRider(riderId, request, key));
      setResult(answer);
      if (autoPrintEnabled()) print(<RiderReceiptPrint receipt={answer.receipt} header={receiptText.header} footer={receiptText.footer} />);
      onReceived(answer);
    } catch (error) {
      if (retryable(error)) {
        setFailure({ message: 'The payment did not reach the server (or its answer was lost). Retry sends it again safely — it is never taken twice.', body: request, key });
        return;
      }
      keyRef.current = null;
      refused(error);
    } finally {
      setSending(false);
    }
  }

  function refused(error: unknown) {
    const message = describePosError(error);
    setProblem(message);
    if (!(error instanceof ApiError)) return;
    const details = error.details ?? {};
    switch (error.code) {
      case 'RIDER_TOTAL_CHANGED': {
        const fresh = details.outstanding as RiderOutstanding | undefined;
        if (fresh && Array.isArray(fresh.handovers)) {
          const still = new Set(fresh.handovers.map(handover => handover.id));
          setGone(current => [...current, ...handovers.filter(handover => !still.has(handover.id)).map(handover => ({ handover, text: 'Already received elsewhere' }))]);
          accept(fresh);
        } else setToken(value => value + 1);
        if (handovers.some(handover => handover.digital_total)) listPaymentMethods({ active: true }).then(setMethodsNow, () => {});
        return;
      }
      case 'HANDOVER_NOT_OUT': {
        const briefs = Array.isArray(details.handovers) ? (details.handovers as RiderHandoverBrief[]) : [];
        setGone(current => [...current, ...briefs.map(handover => ({ handover, text: receivedElsewhere(handover) }))]);
        const ids = new Set(briefs.map(handover => handover.id));
        setLoad(current =>
          current.status === 'live' ? { status: 'live', data: { ...current.data, handovers: current.data.handovers.filter(handover => !ids.has(handover.id)) } } : current,
        );
        setToken(value => value + 1);
        return;
      }
      case 'CHANGE_NOT_OUT':
        setToken(value => value + 1);
        return;
      case 'NO_OPEN_SHIFT':
        setNoShift(true);
        return;
      case 'REFERENCE_REQUIRED':
        if (typeof details.handover_id === 'string') setLineErrors(new Map([[details.handover_id, 'This method needs a reference.']]));
        return;
      default:
    }
  }

  function submit() {
    if (blocked || sending || result || !canReceive) return;
    const request = body();
    const text = JSON.stringify(request);
    if (!keyRef.current || keyRef.current.body !== text) keyRef.current = { key: newIdempotencyKey(), body: text };
    void deliver(request, keyRef.current.key);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.tagName === 'BUTTON' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return;
    event.preventDefault();
    if (result) onClose();
    else submit();
  }

  const late = (handover: RiderHandover) => handover.returned_at === null && isLate(handover.due_at, offsetMs);
  let content;
  if (result) {
    content = (
      <div ref={resultRef} className="flex flex-col items-center gap-3 py-6 text-center outline-none" data-testid="receive-result" tabIndex={-1}>
        <p className="text-[18px] font-bold text-success-700">Received · Rider receipt {result.receipt.receipt_number}</p>
        <p className="text-[32px] font-extrabold tabular-nums text-ink">Take {formatRs(result.receipt.cash_total)}</p>
        {paisaOf(result.receipt.non_cash_total) > 0n ? <p className="text-[14px] text-ink-secondary">Card / online {formatRs(result.receipt.non_cash_total)}</p> : null}
        <p className="text-[13px] text-ink-secondary">
          {paisaOf(result.rider.outstanding) > 0n ? `${riderName} still owes ${formatRs(result.rider.outstanding)}.` : `${riderName} owes nothing now.`}
        </p>
      </div>
    );
  } else if (load.status === 'loading') content = <LoadingState label="Loading what the rider owes…" rows={3} />;
  else if (load.status === 'error') content = <ErrorState title="Couldn't load the rider's orders" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else
    content = (
      <div className="flex flex-col gap-3">
        {handovers.length === 0 && change.length === 0 ? <p className="text-[13.5px] text-ink-secondary">{riderName} has nothing out.</p> : null}
        {handovers.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Orders out">
            {handovers.map((handover, index) => {
              const isTicked = !unticked.has(handover.id);
              const carried = carriedFrom(handover.business_date, openDate ?? (data ? karachiToday(new Date(data.server_time)) : null));
              const method = methodOf.get(handover.id) ?? cash?.id ?? '';
              const chosen = offered.find(entry => entry.id === method);
              const referenceProblem = lineErrors.get(handover.id) ?? (isTicked ? referenceProblems.get(handover.id) : undefined);
              return (
                <li key={handover.id} className="flex flex-col gap-2 px-3 py-2 text-[13.5px]" data-testid={`receive-line-${handover.id}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-action"
                        checked={isTicked}
                        disabled={!canReceive}
                        data-autofocus={index === 0 ? '' : undefined}
                        onChange={() => {
                          touched();
                          setUnticked(current => {
                            const next = new Set(current);
                            if (next.has(handover.id)) next.delete(handover.id);
                            else next.add(handover.id);
                            return next;
                          });
                        }}
                        aria-label={`Receive order ${handover.order_number}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-ink">
                          #{handover.order_number}
                          {handover.token_no !== null ? ` · Token ${handover.token_no}` : ''} · {handover.customer_name}
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-secondary">
                          <span>{handover.area.name}</span>
                          <span className={late(handover) ? 'font-semibold text-danger-700' : ''}>
                            due {formatTime(handover.due_at)}
                            {late(handover) ? ` · late ${minutesPast(handover.due_at, offsetMs)} min` : ''}
                          </span>
                          {carried ? <Badge tone="warning">{carried}</Badge> : null}
                        </span>
                      </span>
                    </label>
                    <span className="shrink-0 text-[15px] font-bold tabular-nums text-ink">
                      {handover.paid_before ? 'Delivered · Rs 0' : formatRs(receivedFor({ handover, group: groupOf(handover) }))}
                    </span>
                  </div>
                  {!handover.paid_before && isTicked && canReceive ? (
                    <div className="flex flex-wrap items-end gap-2 pl-8">
                      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`Method for order ${handover.order_number}`}>
                        {offered.map(entry => (
                          <button
                            key={entry.id}
                            type="button"
                            role="radio"
                            aria-checked={method === entry.id}
                            onClick={() => {
                              touched();
                              setMethodOf(current => new Map(current).set(handover.id, entry.id));
                            }}
                            className={`min-h-10 rounded-control border px-3 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                              method === entry.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
                            }`}
                          >
                            {entry.name}
                          </button>
                        ))}
                      </div>
                      {chosen && chosen.kind !== 'CASH' ? (
                        <div className="w-44">
                          <Input
                            label="Reference"
                            required={chosen.reference_required}
                            value={referenceOf.get(handover.id) ?? ''}
                            onChange={event => {
                              touched();
                              setLineErrors(new Map());
                              setReferenceOf(current => new Map(current).set(handover.id, event.target.value));
                            }}
                            error={referenceProblem}
                            autoComplete="off"
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {gone.length > 0 ? (
          <ul className="flex flex-col gap-1 rounded-control bg-canvas-muted px-3 py-2 text-[13px]" aria-label="Received elsewhere">
            {gone.map(entry => (
              <li key={entry.handover.id} className="text-ink-secondary" data-testid={`receive-gone-${entry.handover.id}`}>
                <span className="line-through">#{entry.handover.order_number}</span> — {entry.text}
              </li>
            ))}
          </ul>
        ) : null}
        {change.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Change out">
            {change.map((slip: ChangeOut) => (
              <li key={slip.slip_id} className="flex items-center gap-3 px-3 py-2 text-[13.5px]" data-testid={`receive-change-${slip.slip_id}`}>
                <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-action"
                    checked={!untickedChange.has(slip.slip_id)}
                    disabled={!canReceive}
                    onChange={() => {
                      touched();
                      setUntickedChange(current => {
                        const next = new Set(current);
                        if (next.has(slip.slip_id)) next.delete(slip.slip_id);
                        else next.add(slip.slip_id);
                        return next;
                      });
                    }}
                    aria-label={`Change from slip ${slip.slip_number}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-ink">Change from slip {slip.slip_number}</span>
                    <span className="block text-[12px] text-ink-secondary">
                      given {formatTime(slip.handed_at)} by {slip.handed_by_name} · {slip.counter_name}
                    </span>
                  </span>
                </label>
                <span className="shrink-0 text-[15px] font-bold tabular-nums text-ink">{formatRs(slip.amount)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {untickedChange.size > 0 ? <p className="text-[12.5px] text-ink-secondary">Unticked change stays with {riderName} for his next trip.</p> : null}

        <div className="flex flex-col gap-1 rounded-control border border-line bg-canvas-muted px-4 py-3" data-testid="receive-totals">
          <p className="flex justify-between text-[13.5px] text-ink-secondary">
            <span>Orders</span>
            <span className="tabular-nums">{formatRs(totals.orders)}</span>
          </p>
          <p className="flex justify-between text-[13.5px] text-ink-secondary">
            <span>Change</span>
            <span className="tabular-nums">{formatRs(totals.change)}</span>
          </p>
          <p className="text-[24px] font-extrabold text-success-700" data-testid="receive-cash">
            Take {formatRs(totals.cash)} cash from {riderName}
          </p>
          {paisaOf(totals.nonCash) > 0n ? (
            <p className="text-[13px] font-semibold text-ink-secondary" data-testid="receive-non-cash">
              Card / online {formatRs(totals.nonCash)} — check the reference
            </p>
          ) : null}
        </div>
      </div>
    );

  return (
    <Modal
      open
      size="medium"
      title={`${riderName} — payment received`}
      onClose={onClose}
      dismissible={!sending}
      footer={
        result ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={sending}>
              {canReceive ? 'Cancel' : 'Close'}
            </Button>
            {canReceive && failure ? (
              <Button variant="danger" onClick={() => void deliver(failure.body, failure.key)} loading={sending}>
                Retry
              </Button>
            ) : canReceive ? (
              <Button onClick={submit} disabled={blocked !== null} loading={sending} className="min-h-12" aria-keyshortcuts="Enter">
                Receive &amp; print
              </Button>
            ) : null}
          </>
        )
      }
    >
      <div ref={bodyRef} onKeyDown={onKeyDown} data-testid="receive-dialog" className="flex flex-col gap-3">
        {content}
        {!result && canReceive && blocked && blocked !== 'Loading…' ? (
          <p className="text-[12.5px] font-medium text-warning-700" data-testid="receive-blocked">
            {blocked}
            {(!hasShift || noShift) && onOpenShift ? (
              <Button size="xs" variant="secondary" className="ml-2" onClick={onOpenShift}>
                Open shift
              </Button>
            ) : null}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
            {failure.message}
          </p>
        ) : null}
        {problem && !result ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700" data-testid="receive-problem">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
