import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, ErrorState, Input, LoadingState, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { getCurrentShift, getOrderBill, refundBill } from '../api';
import { describePosError } from '../messages';
import { billNumberText, formatRs, fromPaisa, paisaOf, parseAmount } from '../money';
import { karachiToday } from '../../../lib/format';
import { RefundSlips } from '../pay/receipt/RefundSlip';
import type { ApprovalRequest, Bill, BillPayment, Money, PayKind, PosOrder, Refund, RefundInput, RefundReceipt } from '../types';
import { CancelPicker, cancellableLines } from './CancelDialog';
import { paidAtTwoRates, proposeRefundSplit, refundTax, refundTaxTwoRates, returnedItemsRefund, spreadRefund } from './discount-math';
import { FoodBackQuestion, REFUND_REASON_CHIPS, ReasonField, reasonError, useActionKey } from './parts';

/** A payment part as the refund dialog needs it: its `id` and `refunded` (pos-5-contract 20 a, Master addition). */
export type RefundablePayment = BillPayment;

export type RefundOutcome =
  | { kind: 'REFUNDED'; order: PosOrder; refund: Refund; receipt: RefundReceipt }
  | { kind: 'ASKED'; order: PosOrder; request: ApprovalRequest };

/** 5.4 (PKQ-67): the last refund day of a bill paid on `paidDate` (inclusive, 7 days). */
export function lastRefundDate(paidDate: string): string {
  const [year, month, day] = paidDate.split('-').map(Number);
  const at = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + 7));
  return at.toISOString().slice(0, 10);
}

/** Too old to refund: the payment's Karachi date + 7 is before today (Karachi) or before the open day's date. */
export function refundTooOld(paidAt: string, openDate: string | null, now: Date = new Date()): boolean {
  const last = lastRefundDate(karachiToday(new Date(paidAt)));
  const today = karachiToday(now);
  return last < today || (openDate !== null && last < openDate);
}

interface PartDraft {
  payment: RefundablePayment;
  left: bigint;
  amount: string;
  payout: PayKind;
  reference: string;
}

/**
 * The refund dialog of a paid bill (docs/engineering/pos-5-contract.md 14.4): the bill and its parts with what
 * is left of each, refunds so far, "Refundable Rs 765"; optional "Items returned" (the cancel picker; the
 * kitchen is told when the order is not Done); the amount (default the returned items' value, or the whole
 * refundable) split per part — credit first, then card / online, then cash; cash "From my drawer (Rs 5,465)",
 * never above it; "Pay back in cash" for a card / JazzCash part (PKQ-66: an approver directly, a Cashier asks);
 * never cash for credit; a bill older than 7 days: "Bills older than 7 days are not refunded" and no button
 * (PKQ-67); no open shift: the cash part is disabled. "Refund" / "Ask for approval". Prints the refund slip
 * (two copies) on success; `REFUNDABLE_CHANGED` re-reads.
 */
export function RefundDialog({
  order,
  mode,
  hasShift,
  openDate,
  print,
  onDone,
  onClose,
}: {
  order: PosOrder;
  mode: 'DIRECT' | 'REQUEST';
  hasShift: boolean;
  /** The OPEN business day's date (refunds are written in it). */
  openDate: string | null;
  print: (node: ReactNode) => void;
  onDone: (outcome: RefundOutcome) => void;
  onClose: () => void;
}) {
  const [bill, setBill] = useState<Bill | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const [drawer, setDrawer] = useState<Money | null>(null);
  const [parts, setParts] = useState<PartDraft[]>([]);
  const [picks, setPicks] = useState<Map<string, number>>(new Map());
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [printed, setPrinted] = useState(false);
  const [foodBack, setFoodBack] = useState<boolean | null>(null);
  const keyFor = useActionKey();
  const direct = mode === 'DIRECT';

  const refundable = paisaOf(order.figures.refundable);

  useEffect(() => {
    let ignore = false;
    getOrderBill(order.id).then(
      answer => {
        if (ignore) return;
        if (!answer.bill) {
          setLoadError('This order has no paid bill.');
          return;
        }
        setBill(answer.bill);
        setParts(draftsOf(answer.bill, refundable, hasShift));
      },
      (error: unknown) => {
        if (!ignore) setLoadError(describePosError(error));
      },
    );
    return () => {
      ignore = true;
    };
  }, [order.id, token, refundable, hasShift]);

  useEffect(() => {
    if (!hasShift) return undefined;
    let ignore = false;
    getCurrentShift().then(
      answer => {
        if (!ignore) setDrawer(answer.shift?.figures.expected_cash ?? null);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [hasShift]);

  // Items returned: the default amount follows them (value less discount share, plus exclusive tax).
  const chosen = useMemo(() => [...picks].map(([line_id, quantity]) => ({ line_id, quantity })), [picks]);
  function choose(next: Map<string, number>) {
    setPicks(next);
    const picked = [...next].map(([line_id, quantity]) => ({ line_id, quantity }));
    const amount = picked.length > 0 ? paisaOf(returnedItemsRefund(order, picked, bill !== null && paidAtTwoRates(bill))) : refundable;
    if (bill) setParts(draftsOf(bill, amount, hasShift));
  }

  const total = parts.reduce((sum, part) => sum + (parseAmount(part.amount) ?? 0n), 0n);
  const cashOut = parts.reduce((sum, part) => sum + (part.payout === 'CASH' ? (parseAmount(part.amount) ?? 0n) : 0n), 0n);
  const cashToCard = parts.some(part => part.payout === 'CASH' && part.payment.method_kind !== 'CASH' && (parseAmount(part.amount) ?? 0n) > 0n);
  const tooOld = bill ? refundTooOld(bill.paid_at, openDate) : false;
  const refundsBefore = bill?.refunds ?? order.refunds;
  const taxBefore = refundsBefore.reduce((sum, refund) => sum + paisaOf(refund.tax_amount), 0n);
  let taxShare: Money | null = '0.00';
  if (bill?.tax && paidAtTwoRates(bill)) taxShare = refundTaxTwoRates(bill, new Map(parts.map(part => [part.payment.id, parseAmount(part.amount) ?? 0n])), fromPaisa(taxBefore));
  else if (bill?.tax) taxShare = refundTax(fromPaisa(total), bill.tax.amount, bill.total, fromPaisa(taxBefore), total === refundable);

  const partProblem = (part: PartDraft): string | null => {
    const paisa = parseAmount(part.amount);
    if (part.amount.trim() === '') return null;
    if (paisa === null) return 'Enter an amount like 300.';
    if (paisa > part.left) return `Not more than ${formatRs(fromPaisa(part.left))} (left of this payment).`;
    return null;
  };
  // 20 c: items returned after Done (or out with a rider) — did the food come back to the counter?
  const askBack = picks.size > 0 && (order.kitchen_status === 'DONE' || order.rider_handover?.status === 'OUT');
  let blocker: string | null = null;
  if (total <= 0n) blocker = 'Enter what to refund.';
  else if (total > refundable) blocker = `Not more than ${formatRs(fromPaisa(refundable))} (refundable).`;
  else if (parts.some(part => partProblem(part) !== null)) blocker = 'Check the marked parts.';
  else if (cashOut > 0n && !hasShift) blocker = 'Open your shift to refund cash.';
  else if (cashOut > 0n && drawer !== null && cashOut > paisaOf(drawer)) blocker = `Not more cash than your drawer holds (${formatRs(drawer)}).`;
  else if (askBack && foodBack === null) blocker = 'Say whether the food came back.';

  function update(index: number, change: Partial<PartDraft>) {
    setParts(current => current.map((part, at) => (at === index ? { ...part, ...change } : part)));
  }

  async function submit() {
    setTouched(true);
    if (!bill || blocker || tooOld || reasonError(reason)) return;
    const everything = chosen.length > 0 && cancellableLines(order).every(line => (picks.get(line.id) ?? 0) >= line.left_quantity);
    const input: RefundInput = {
      parts: parts
        .filter(part => (parseAmount(part.amount) ?? 0n) > 0n)
        .map(part => ({
          payment_id: part.payment.id,
          amount: fromPaisa(parseAmount(part.amount) ?? 0n),
          payout_kind: part.payout,
          ...(part.payout !== 'CASH' && part.payout !== 'CREDIT' && part.reference.trim() ? { reference: part.reference.trim() } : {}),
        })),
      reason: reason.trim(),
      expected_refundable: order.figures.refundable,
      ...(chosen.length > 0
        ? {
            cancel: {
              ...(everything ? { scope: 'ORDER' as const } : { scope: 'LINES' as const, lines: chosen }),
              ...(askBack && foodBack !== null ? { food_came_back: foodBack } : {}),
            },
          }
        : {}),
    };
    setSaving(true);
    setProblem(null);
    try {
      const answer = await refundBill(bill.id, input, keyFor(input));
      if (answer.refund) {
        // The slip prints once (two copies), never again on a re-render.
        if (!printed) {
          setPrinted(true);
          print(<RefundSlips receipt={answer.receipt} payouts={answer.refund.parts} />);
        }
        onDone({ kind: 'REFUNDED', order: answer.order, refund: answer.refund, receipt: answer.receipt });
      } else {
        onDone({ kind: 'ASKED', order: answer.order, request: answer.approval_request });
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'REFUNDABLE_CHANGED' || code === 'REFUND_PART_EXCEEDS_PAYMENT' || code === 'REFUND_EXCEEDS_BILL') setToken(value => value + 1);
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }

  let body;
  if (loadError) body = <ErrorState title="Couldn't read the bill" message={loadError} onRetry={() => setToken(value => value + 1)} />;
  else if (!bill) body = <LoadingState label="Reading the bill…" rows={3} />;
  else
    body = (
      <div className="flex flex-col gap-3" data-testid="refund-dialog">
        <p className="text-[15px] font-semibold text-ink">
          Bill {billNumberText(bill)} · {formatRs(bill.total)}
          {refundsBefore.length > 0 ? ` · refunded ${formatRs(order.figures.refunded_total)}` : ''} ·{' '}
          <strong data-testid="refundable">Refundable {formatRs(order.figures.refundable)}</strong>
        </p>
        {refundsBefore.length > 0 ? (
          <ul className="text-[12.5px] text-ink-secondary" aria-label="Refunds so far">
            {refundsBefore.map(refund => (
              <li key={refund.id}>
                Refund {refund.refund_number} · {formatRs(refund.amount)} · {refund.refunded_by_name} · {refund.reason}
              </li>
            ))}
          </ul>
        ) : null}
        {tooOld ? (
          <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[14px] font-bold text-danger-700" data-testid="refund-too-old">
            Bills older than 7 days are not refunded (paid {karachiToday(new Date(bill.paid_at))}; the last refund day was {lastRefundDate(karachiToday(new Date(bill.paid_at)))}).
          </p>
        ) : (
          <>
            {cancellableLines(order).length > 0 ? (
              <details className="rounded-control border border-line px-3 py-2" open={picks.size > 0}>
                <summary className="cursor-pointer text-[13.5px] font-semibold text-ink">Items returned (optional)</summary>
                <div className="mt-2 flex flex-col gap-1">
                  <CancelPicker order={order} picks={picks} onChange={choose} disabled={saving} />
                  {order.kitchen_status !== 'DONE' && picks.size > 0 ? <p className="text-[12px] text-ink-secondary">The kitchen is told about these items.</p> : null}
                  {askBack ? <FoodBackQuestion value={foodBack} onChange={setFoodBack} showError={touched} disabled={saving} /> : null}
                </div>
              </details>
            ) : null}
            <ul className="flex flex-col gap-2" aria-label="Refund parts">
              {parts.map((part, index) => {
                const kind = part.payment.method_kind;
                const cashDisabled = !hasShift;
                return (
                  <li key={part.payment.part_no} className="flex flex-col gap-1.5 rounded-control border border-line px-3 py-2" data-testid={`refund-part-${part.payment.part_no}`}>
                    <div className="flex flex-wrap items-end gap-2">
                      <span className="min-w-0 flex-1 text-[13.5px]">
                        <span className="block font-semibold text-ink">
                          {part.payment.method_name} {formatRs(part.payment.amount)}
                          {part.payment.customer ? ` · ${part.payment.customer.name}` : ''}
                        </span>
                        <span className="block text-[12px] text-ink-secondary">Left {formatRs(fromPaisa(part.left))}</span>
                      </span>
                      <div className="w-36">
                        <Input
                          label="Refund (Rs)"
                          value={part.amount}
                          inputMode="decimal"
                          disabled={saving || (part.payout === 'CASH' && cashDisabled)}
                          onChange={event => update(index, { amount: event.target.value })}
                          error={partProblem(part) ?? undefined}
                          autoComplete="off"
                        />
                      </div>
                    </div>
                    {kind === 'CASH' ? (
                      <p className="text-[12.5px] text-ink-secondary">{hasShift ? `From my drawer${drawer ? ` (${formatRs(drawer)})` : ''}` : 'Open your shift to refund cash.'}</p>
                    ) : null}
                    {kind === 'CARD' || kind === 'ONLINE' || kind === 'BANK' ? (
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="inline-flex min-h-10 items-center gap-2 text-[13px] font-semibold text-ink">
                          <input
                            type="checkbox"
                            className="h-5 w-5"
                            checked={part.payout === 'CASH'}
                            disabled={saving || cashDisabled}
                            onChange={event => update(index, { payout: event.target.checked ? 'CASH' : kind })}
                          />
                          Pay back in cash
                        </label>
                        {part.payout === 'CASH' ? (
                          <span className="text-[12.5px] font-medium text-warning-700">
                            {direct ? `From my drawer${drawer ? ` (${formatRs(drawer)})` : ''} — recorded with your name and the reason` : 'Needs Manager / Owner approval'}
                          </span>
                        ) : (
                          <div className="w-44">
                            <Input label="Reference (optional)" value={part.reference} onChange={event => update(index, { reference: event.target.value })} autoComplete="off" disabled={saving} />
                          </div>
                        )}
                      </div>
                    ) : null}
                    {kind === 'CREDIT' ? <p className="text-[12.5px] text-ink-secondary">Back into the customer&apos;s credit account (never paid out in cash).</p> : null}
                  </li>
                );
              })}
            </ul>
            <p className="text-[15px] font-bold text-ink" data-testid="refund-total">
              Refund {formatRs(fromPaisa(total))}
              {taxShare !== null && paisaOf(taxShare) > 0n ? <span className="text-[12.5px] font-normal text-ink-secondary"> · includes tax {formatRs(taxShare)}</span> : null}
              {cashOut > 0n ? <span className="text-[12.5px] font-normal text-ink-secondary"> · cash out {formatRs(fromPaisa(cashOut))}</span> : null}
            </p>
            {cashToCard ? <p className="text-[12.5px] font-medium text-warning-700">Card / JazzCash refunded as cash: the Owners are told; the day report lists it.</p> : null}
            <ReasonField value={reason} onChange={setReason} chips={REFUND_REASON_CHIPS} showError={touched} disabled={saving} />
            {!direct && cashOut > 0n ? <p className="text-[12.5px] font-medium text-ink-secondary">Cash will be paid from your drawer when approved; keep your shift open.</p> : null}
            {!direct && cashOut === 0n ? <p className="text-[12.5px] text-ink-secondary">An Owner or Manager approves it.</p> : null}
            {touched && blocker ? <p className="text-[13px] font-medium text-warning-700">{blocker}</p> : null}
          </>
        )}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    );

  return (
    <Modal
      open
      size="medium"
      title={`Refund — ${order.bill ? `Bill ${billNumberText(order.bill)}` : `#${order.order_number}`}`}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Close
          </Button>
          {bill && !tooOld ? (
            <Button variant="danger" onClick={() => void submit()} loading={saving}>
              {direct ? 'Refund' : 'Ask for approval'}
            </Button>
          ) : null}
        </>
      }
    >
      {body}
    </Modal>
  );
}

/** The parts of the bill with what is left of each, filled with the proposed split of `amount` (Mahir 11.3: at two tax rates in proportion). */
function draftsOf(bill: Bill, amount: bigint, hasShift: boolean): PartDraft[] {
  const payments: RefundablePayment[] = bill.payments;
  const left = (payment: RefundablePayment) => {
    const rest = paisaOf(payment.amount) - paisaOf(payment.refunded);
    return rest > 0n ? rest : 0n;
  };
  // Without a shift no cash can go out: the cash parts are left out of the proposal.
  const split = (paidAtTwoRates(bill) ? spreadRefund : proposeRefundSplit)(
    payments.filter(payment => hasShift || payment.method_kind !== 'CASH').map(payment => ({ payment_id: String(payment.part_no), method_kind: payment.method_kind, left: left(payment) })),
    amount,
  );
  return payments.map(payment => {
    const take = split.get(String(payment.part_no)) ?? 0n;
    return { payment, left: left(payment), amount: take > 0n ? fromPaisa(take) : '', payout: payment.method_kind, reference: '' };
  });
}
