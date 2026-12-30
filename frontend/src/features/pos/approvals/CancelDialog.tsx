import { useState } from 'react';
import { Badge, Button, Modal } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { cancelOrderItems, getOrder } from '../api';
import { describePosError } from '../messages';
import { formatRs, fromPaisa } from '../money';
import { Stepper } from '../order/shared';
import type { ApprovalRequest, CancelInput, CancelStage, Cancellation, PosOrder } from '../types';
import { activeDiscount, cancelValuePaisa, dealValuePaisa, itemValuePaisa, previewCancel, type CancelPick } from './discount-math';
import { BeforeAfter, CANCEL_REASON_CHIPS, FoodBackQuestion, newestPrint, PrintedBillBanner, PrintedBillConfirm, printOf, ReasonField, reasonError, STAGE_TEXT, useActionKey, type UnpaidPrint } from './parts';

type Line = PosOrder['lines'][number];

export type CancelOutcome =
  | { kind: 'CANCELLED'; order: PosOrder; cancellation: Cancellation; foodCameBack: boolean }
  | { kind: 'ASKED'; order: PosOrder; request: ApprovalRequest };

/** 14.3: the kitchen state of a line now (the server records the stage again at the cancel). */
export function lineStage(order: Pick<PosOrder, 'kitchen_status' | 'lines'>, line: Line): CancelStage {
  if (order.kitchen_status === 'DONE') return 'AFTER_DONE';
  if (line.kind === 'DEAL') return order.lines.some(part => part.parent_line_id === line.id && part.status === 'READY') ? 'AFTER_READY' : 'BEFORE_READY';
  return line.status === 'READY' ? 'AFTER_READY' : 'BEFORE_READY';
}

function lineName(line: Line): string {
  return `${line.item_name}${line.size_name !== 'Regular' ? ` ${line.size_name}` : ''}`;
}

/**
 * The line under "Order cancelled". Served food that came back is kept as a spare only in an open business day (5.3), so
 * a cancelled served line and no spare means that no day was open: the person is told, or nobody writes the wastage.
 */
export function cancelledDetail(cancellation: Pick<Cancellation, 'kept_as_spare' | 'lines'>, foodCameBack: boolean): string {
  const served = cancellation.lines.some(line => line.kind !== 'DEAL' && line.stage === 'AFTER_DONE');
  return foodCameBack && served && cancellation.kept_as_spare === 0
    ? 'Nothing was kept as a spare: no business day was open. If the food is thrown away, write the wastage by hand.'
    : 'The kitchen sees it until it taps Seen.';
}

/** The ITEM and DEAL lines with something left (deal parts follow their deal, O-7). */
export function cancellableLines(order: Pick<PosOrder, 'lines'>): Line[] {
  return order.lines.filter(line => (line.kind === 'ITEM' || line.kind === 'DEAL') && line.left_quantity > 0);
}

/**
 * The cancel picker (14.3), also "Items returned" of the refund dialog (14.4): a quantity stepper per item line
 * (0 … left), a deal as one tick with its parts listed, the kitchen state per line ("In kitchen", "Ready — food
 * made, kept as a spare" in amber, "Served"); a discounted line only whole ("Its discount is removed").
 */
export function CancelPicker({
  order,
  picks,
  onChange,
  disabled = false,
}: {
  order: PosOrder;
  picks: ReadonlyMap<string, number>;
  onChange: (next: Map<string, number>) => void;
  disabled?: boolean;
}) {
  const set = (id: string, quantity: number) => {
    const next = new Map(picks);
    if (quantity > 0) next.set(id, quantity);
    else next.delete(id);
    onChange(next);
  };
  return (
    <ul className="flex flex-col divide-y divide-line rounded-control border border-line" aria-label="Items to cancel">
      {cancellableLines(order).map(line => {
        const stage = lineStage(order, line);
        const picked = picks.get(line.id) ?? 0;
        const discounted = activeDiscount(order.discounts, line.id) !== null;
        const whole = line.kind === 'DEAL' || discounted;
        const parts = order.lines.filter(part => part.parent_line_id === line.id);
        return (
          <li key={line.id} className="flex flex-wrap items-center gap-3 px-3 py-2" data-testid={`cancel-line-${line.id}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">
                {line.left_quantity} × {lineName(line)} <span className="font-normal text-ink-secondary">· {formatRs(fromPaisa(line.kind === 'DEAL' ? dealValuePaisa(order.lines, line) : itemValuePaisa(line, line.left_quantity)))}</span>
              </span>
              {parts.length > 0 ? <span className="block text-[12px] text-ink-secondary">{parts.map(part => `${part.quantity} × ${lineName(part)}`).join(', ')}</span> : null}
              <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <Badge tone={stage === 'AFTER_READY' ? 'warning' : stage === 'AFTER_DONE' ? 'neutral' : 'info'}>{STAGE_TEXT[stage]}</Badge>
                {line.cancelled_quantity > 0 ? <span className="text-[12px] text-ink-muted">{line.cancelled_quantity} cancelled before</span> : null}
                {discounted && picked > 0 ? <span className="text-[12px] font-semibold text-warning-700">Its discount is removed</span> : null}
              </span>
            </span>
            {whole ? (
              <label className="inline-flex min-h-11 items-center gap-2 text-[14px] font-semibold text-ink">
                <input
                  type="checkbox"
                  className="h-6 w-6"
                  checked={picked > 0}
                  disabled={disabled}
                  onChange={event => set(line.id, event.target.checked ? line.left_quantity : 0)}
                  aria-label={`Cancel ${lineName(line)}${discounted ? ' (whole: it has a discount)' : ''}`}
                />
                {line.kind === 'DEAL' ? 'Cancel deal' : 'Cancel all'}
              </label>
            ) : (
              <Stepper value={picked} max={line.left_quantity} onChange={value => set(line.id, value)} label={`Cancel ${lineName(line)}`} disabled={disabled} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Cancel items / Cancel order (docs/engineering/pos-5-contract.md 14.3): the picker, "Cancel order" =
 * everything, the value and the new total, a reason (chips). "Cancel now" for a holder of `pos.cancel.approve`,
 * "Ask for approval" otherwise. After an unpaid-bill print the amber banner shows and "Cancel now" asks to
 * confirm (`printed_bill_ack`; `409 UNPAID_BILL_PRINTED` re-opens the confirmation, re-check N-1). An order
 * out with a rider is cancelled only whole ("Cancel order (customer refused)").
 */
export function CancelDialog({
  order: initial,
  mode,
  whole: initialWhole = false,
  knownPrint: screenPrint = null,
  initial: asked = null,
  onDone,
  onClose,
}: {
  order: PosOrder;
  mode: 'DIRECT' | 'REQUEST';
  /** Opened as "Cancel order". */
  whole?: boolean;
  knownPrint?: UnpaidPrint | null;
  /** "Ask again" after STALE / REJECTED: the cancel asked before (14.6). */
  initial?: CancelInput | null;
  onDone: (outcome: CancelOutcome) => void;
  onClose: () => void;
}) {
  const [order, setOrder] = useState(initial);
  // 20 b: the order's newest print (so the banner shows up front) or the one this screen made.
  const knownPrint = newestPrint(screenPrint, order.unpaid_bill_printed);
  const riderOut = order.payment_state === 'WITH_RIDER';
  const [whole, setWhole] = useState(initialWhole || riderOut || asked?.scope === 'ORDER');
  const [picks, setPicks] = useState<Map<string, number>>(() => new Map((asked?.lines ?? []).map(line => [line.line_id, line.quantity])));
  const [reason, setReason] = useState(asked?.reason ?? '');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmPrint, setConfirmPrint] = useState<UnpaidPrint | null>(null);
  const [foodBack, setFoodBack] = useState<boolean | null>(asked?.food_came_back ?? null);
  const keyFor = useActionKey();
  const direct = mode === 'DIRECT';

  const chosen: CancelPick[] = whole
    ? cancellableLines(order).map(line => ({ line_id: line.id, quantity: line.left_quantity }))
    : [...picks].map(([line_id, quantity]) => ({ line_id, quantity }));
  const preview = whole ? { amount: fromPaisa(cancelValuePaisa(order, chosen)), newTotal: '0.00' } : previewCancel(order, chosen);
  const nothing = chosen.length === 0;
  // 20 c: handed-over food (after Done, or out with a rider) — the canceller says whether it came back.
  const askBack = !nothing && (riderOut || order.kitchen_status === 'DONE');

  async function submit(ack = false) {
    setTouched(true);
    if (nothing || reasonError(reason) || (askBack && foodBack === null)) return;
    if (direct && !ack && knownPrint) {
      setConfirmPrint(knownPrint);
      return;
    }
    const input: CancelInput = {
      scope: whole ? 'ORDER' : 'LINES',
      ...(whole ? {} : { lines: chosen }),
      reason: reason.trim(),
      expected_amount: preview.amount,
      ...(ack ? { printed_bill_ack: true } : {}),
      ...(askBack && foodBack !== null ? { food_came_back: foodBack } : {}),
    };
    setSaving(true);
    setProblem(null);
    try {
      const answer = await cancelOrderItems(order.id, input, keyFor(input));
      setConfirmPrint(null);
      if (answer.cancellation) onDone({ kind: 'CANCELLED', order: answer.order, cancellation: answer.cancellation, foodCameBack: input.food_came_back === true });
      else onDone({ kind: 'ASKED', order: answer.order, request: answer.approval_request });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'UNPAID_BILL_PRINTED' && error instanceof ApiError && printOf(error.details)) {
        setConfirmPrint(printOf(error.details));
        return;
      }
      setConfirmPrint(null);
      if (code === 'CANCEL_CHANGED' || code === 'QUANTITY_EXCEEDS_LEFT' || code === 'LINE_HAS_DISCOUNT') {
        try {
          const fresh = await getOrder(order.id);
          setOrder(fresh);
          setPicks(new Map());
        } catch {
          // keep the figures shown
        }
      }
      setProblem(describePosError(error));
    } finally {
      setSaving(false);
    }
  }

  const title = riderOut ? 'Cancel order (customer refused)' : whole ? 'Cancel order' : 'Cancel items';
  return (
    <Modal
      open
      size="medium"
      title={title}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Keep the order
          </Button>
          <Button variant="danger" onClick={() => void submit()} loading={saving && !confirmPrint} disabled={nothing || confirmPrint !== null}>
            {direct ? 'Cancel now' : 'Ask for approval'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="cancel-dialog">
        <PrintedBillBanner print={knownPrint} />
        {riderOut ? (
          <p className="rounded-control bg-info-50 px-3 py-2 text-[13.5px] font-semibold text-info-700">
            This order is out with a rider: it is cancelled only as a whole, and leaves what the rider owes.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What to cancel">
            {[false, true].map(option => (
              <button
                key={String(option)}
                type="button"
                role="radio"
                aria-checked={whole === option}
                onClick={() => setWhole(option)}
                className={`min-h-11 rounded-control border px-4 text-[14px] font-bold ${whole === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
              >
                {option ? 'Cancel order (everything)' : 'Some items'}
              </button>
            ))}
          </div>
        )}
        {!whole ? <CancelPicker order={order} picks={picks} onChange={setPicks} disabled={saving} /> : (
          <ul className="flex flex-col text-[13.5px] text-ink" aria-label="Everything left">
            {cancellableLines(order).map(line => (
              <li key={line.id}>
                {line.left_quantity} × {lineName(line)} · <span className="text-ink-secondary">{STAGE_TEXT[lineStage(order, line)]}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[15px] font-bold text-ink" data-testid="cancel-live">
          {formatRs(preview.amount)} · New total {formatRs(preview.newTotal)}
        </p>
        <BeforeAfter label="Cancelled" amount={preview.amount} before={order.figures.bill_total} after={preview.newTotal} />
        {askBack ? <FoodBackQuestion value={foodBack} onChange={setFoodBack} showError={touched} disabled={saving} /> : null}
        <p className="text-[12.5px] text-ink-muted">Food already made is kept as a spare for another customer — not wastage. The kitchen sees the cancel until it taps Seen.</p>
        <ReasonField value={reason} onChange={setReason} chips={CANCEL_REASON_CHIPS} showError={touched} disabled={saving} />
        {!direct ? <p className="text-[12.5px] text-ink-secondary">An Owner or Manager approves it; nothing reaches the kitchen until then.</p> : null}
        {touched && nothing ? <p className="text-[13px] font-medium text-warning-700">Choose what to cancel.</p> : null}
        {confirmPrint ? (
          <PrintedBillConfirm print={confirmPrint} question="Cancel anyway?" confirmLabel="Yes, cancel" busy={saving} onConfirm={() => void submit(true)} onBack={() => setConfirmPrint(null)} />
        ) : null}
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
