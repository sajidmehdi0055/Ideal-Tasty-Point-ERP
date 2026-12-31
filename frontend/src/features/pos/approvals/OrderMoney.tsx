import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Modal, useToast } from '../../../design-system/components';
import { formatTime } from '../../../lib/format';
import { getRefund, removeDiscount } from '../api';
import { APPROVER_TEXT, describePosError, unpaidPrintText } from '../messages';
import { formatMoney, formatRs, paisaOf } from '../money';
import { RefundSlips } from '../pay/receipt/RefundSlip';
import { type ApprovalRequest, type CancelInput, type Discount, type DiscountInput, type PosOrder, type PosStart } from '../types';
import { CancelDialog, cancelledDetail } from './CancelDialog';
import { DiscountDialog } from './DiscountDialog';
import { ReasonField, reasonError, STAGE_TEXT, type UnpaidPrint } from './parts';
import { RefundDialog } from './RefundDialog';
import { WaitingPanel } from './WaitingPanel';

/** POS-5 (pos-5-contract 6.3, 14.1): what the Counter passes to the order detail. */
export interface Pos5Actions {
  /** `start.can`: DIRECT (approve code), REQUEST (request code) or null per action. */
  can: PosStart['can'];
  /** The caller's own open shift (cash refunds come out of it). */
  hasShift: boolean;
  /** The OPEN business day's date. */
  openDate: string | null;
  print: (node: ReactNode) => void;
  /** Any POS-5 answer that carries the order (the board row is republished too). */
  onSaved: (order: PosOrder) => void;
}

type Dialog =
  | { kind: 'DISCOUNT'; initial?: DiscountInput | null }
  | { kind: 'CANCEL'; whole: boolean; initial?: CancelInput | null }
  | { kind: 'REFUND' }
  | { kind: 'REMOVE'; discount: Discount }
  | null;

/** An order closed for money actions: cancelled whole or written off with its rider. */
export function orderClosed(order: Pick<PosOrder, 'payment_state'>): boolean {
  return order.payment_state === 'CANCELLED' || order.payment_state === 'WRITTEN_OFF';
}

/**
 * The POS-5 part of the order detail (docs/engineering/pos-5-contract.md 14.1 – 14.6): the discounts (Remove),
 * cancellations and refunds of the order, the actions — Discount / Cancel items / Cancel order on an unpaid
 * order, "Cancel order (customer refused)" while out with a rider, Refund on a paid one — and the waiting panel.
 * Nothing is offered while a request waits (3.5); the panel shows it instead.
 */
export function OrderMoney({
  order,
  actions,
  knownPrint,
  onOrder,
}: {
  order: PosOrder;
  actions: Pos5Actions;
  knownPrint: UnpaidPrint | null;
  onOrder: (order: PosOrder) => void;
}) {
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const saved = (next: PosOrder) => {
    onOrder(next);
    actions.onSaved(next);
  };

  // 14.6: an approved refund request prints its slip on the requester's screen once (the live row re-read the order).
  const request = order.approval_request;
  const seen = useRef<{ id: string; status: string } | null>(request ? { id: request.id, status: request.status } : null);
  const printSlip = actions.print;
  useEffect(() => {
    const before = seen.current;
    seen.current = request ? { id: request.id, status: request.status } : null;
    if (!request || !before || before.id !== request.id || before.status !== 'PENDING' || request.status !== 'APPROVED' || request.kind !== 'REFUND') return;
    const newest = order.refunds[order.refunds.length - 1];
    if (!newest) return;
    getRefund(newest.id).then(
      answer => printSlip(<RefundSlips receipt={answer.receipt} payouts={answer.refund.parts} />),
      () => {},
    );
  }, [request, order.refunds, printSlip]);

  const waiting = order.pending_approval !== null || request?.status === 'PENDING';
  const unpaid = order.payment_state === 'UNPAID';
  // UI Counter 7: the amount of an order in Due orders is fixed; only the whole order is cancelled.
  const open = unpaid && !order.in_due_since;
  const withRider = order.payment_state === 'WITH_RIDER';
  const paid = order.payment_state === 'PAID';
  const refundable = paisaOf(order.figures.refundable) > 0n;
  const { can } = actions;

  function askAgain(asked: ApprovalRequest) {
    if (asked.kind === 'DISCOUNT') setDialog({ kind: 'DISCOUNT', initial: asked.action as DiscountInput });
    else if (asked.kind === 'CANCEL') setDialog({ kind: 'CANCEL', whole: (asked.action as CancelInput).scope === 'ORDER', initial: asked.action as CancelInput });
    else setDialog({ kind: 'REFUND' });
  }

  const asked = (request: ApprovalRequest) => toast.success({ title: `Asked for approval (AR-${request.request_number})`, detail: 'An Owner or Manager decides it; this order waits until then.' });

  return (
    <section aria-label="Discounts, cancellations and refunds" className="mt-4 flex flex-col gap-2" data-testid="order-money">
      <WaitingPanel order={order} onChanged={saved} onAskAgain={askAgain} />
      {order.discounts.length > 0 ? (
        <ul className="flex flex-col gap-1 text-[13px]" aria-label="Discounts">
          {order.discounts.map(discount => (
            <li key={discount.id} className={`flex flex-wrap items-center gap-2 ${discount.status === 'REMOVED' ? 'text-ink-muted line-through' : 'text-ink'}`}>
              <span className="min-w-0 flex-1">
                Discount {discount.kind === 'PERCENT' ? `${formatMoney(discount.value)} %` : formatRs(discount.value)} {discount.line_label ? `· ${discount.line_label}` : 'on the order'} −{formatMoney(discount.counted_amount)} ·{' '}
                {discount.reason} · {discount.approved_by_name ? `${discount.requested_by_name}, approved by ${discount.approved_by_name}${discount.approval_request_number === null ? ` (${APPROVER_TEXT.counterLabel})` : ''}` : discount.requested_by_name}
                {discount.status === 'REMOVED' ? ` · removed by ${discount.removed_by_name ?? ''}: ${discount.remove_reason ?? ''}` : ''}
              </span>
              {discount.status === 'ACTIVE' && open && !waiting && can.discount ? (
                <Button size="xs" variant="ghost" onClick={() => setDialog({ kind: 'REMOVE', discount })}>
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {order.cancellations.length > 0 ? (
        <ul className="flex flex-col gap-1 text-[13px] text-ink" aria-label="Cancellations">
          {order.cancellations.map(cancellation => (
            <li key={cancellation.id}>
              <span className="font-semibold text-danger-700">{cancellation.scope === 'ORDER' ? 'Order cancelled' : 'Cancelled'}</span> {formatRs(cancellation.amount)} ·{' '}
              {cancellation.lines.map(line => `${line.label} (${STAGE_TEXT[line.stage]}${line.needs_seen ? (line.seen_at ? `, seen ${formatTime(line.seen_at)}` : ', kitchen not seen yet') : ''})`).join(', ')} · {cancellation.reason} ·{' '}
              {cancellation.approved_by_name ? `${cancellation.requested_by_name}, approved by ${cancellation.approved_by_name}` : cancellation.requested_by_name}
              {cancellation.kept_as_spare > 0 ? ` · ${cancellation.kept_as_spare} kept as spare` : ''}
              {cancellation.refund_number !== null ? ` · with refund ${cancellation.refund_number}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {order.refunds.length > 0 ? (
        <ul className="flex flex-col gap-1 text-[13px] text-ink" aria-label="Refunds">
          {order.refunds.map(refund => (
            <li key={refund.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                Refund {refund.refund_number} · {formatRs(refund.amount)} · {refund.reason} · {refund.refunded_by_name}
                {refund.approved_by_name ? `, approved by ${refund.approved_by_name}` : ''} · {formatTime(refund.created_at)}
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void getRefund(refund.id).then(
                    answer => actions.print(<RefundSlips receipt={answer.receipt} payouts={answer.refund.parts} />),
                    (error: unknown) => setProblem(describePosError(error)),
                  )
                }
              >
                Reprint slip
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {paid && paisaOf(order.figures.refunded_total) > 0n ? (
        <p className="text-[13px] font-semibold text-ink" data-testid="refund-state">
          {refundable ? `Refunded ${formatRs(order.figures.refunded_total)} · refundable ${formatRs(order.figures.refundable)}` : <Badge tone="danger">REFUNDED</Badge>}
        </p>
      ) : null}
      {!waiting && !orderClosed(order) ? (
        <div className="flex flex-wrap gap-2" aria-label="Order actions">
          {open && can.discount ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'DISCOUNT' })} className="min-h-11">
              {can.discount === 'DIRECT' ? 'Discount' : 'Ask for discount'}
            </Button>
          ) : null}
          {unpaid && can.cancel ? (
            <>
              {open ? (
                <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'CANCEL', whole: false })} className="min-h-11">
                  Cancel items
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'CANCEL', whole: true })} className="min-h-11">
                Cancel order
              </Button>
            </>
          ) : null}
          {withRider && can.cancel ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'CANCEL', whole: true })} className="min-h-11">
              Cancel order (customer refused)
            </Button>
          ) : null}
          {paid && can.refund && refundable ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'REFUND' })} className="min-h-11">
              {can.refund === 'DIRECT' ? 'Refund' : 'Ask for refund'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {unpaid && knownPrint && !waiting ? <p className="text-[12.5px] font-medium text-warning-700">{unpaidPrintText(knownPrint)}.</p> : null}
      {problem ? (
        <p role="alert" className="text-[12.5px] font-medium text-danger-700">
          {problem}
        </p>
      ) : null}

      {dialog?.kind === 'DISCOUNT' && can.discount ? (
        <DiscountDialog
          order={order}
          mode={can.discount}
          initial={dialog.initial ?? null}
          knownPrint={knownPrint}
          onClose={() => setDialog(null)}
          onDone={outcome => {
            setDialog(null);
            saved(outcome.order);
            if (outcome.kind === 'ASKED') asked(outcome.request);
            else toast.success({ title: `Discount ${formatRs(outcome.discount.amount)} given`, detail: `New total ${formatRs(outcome.order.figures.bill_total)}.` });
          }}
        />
      ) : null}
      {dialog?.kind === 'CANCEL' && can.cancel ? (
        <CancelDialog
          order={order}
          mode={can.cancel}
          whole={dialog.whole}
          initial={dialog.initial ?? null}
          knownPrint={knownPrint}
          onClose={() => setDialog(null)}
          onDone={outcome => {
            setDialog(null);
            saved(outcome.order);
            if (outcome.kind === 'ASKED') asked(outcome.request);
            else toast.success({ title: outcome.cancellation.scope === 'ORDER' ? 'Order cancelled' : `Cancelled ${formatRs(outcome.cancellation.amount)}`, detail: cancelledDetail(outcome.cancellation, outcome.foodCameBack) });
          }}
        />
      ) : null}
      {dialog?.kind === 'REFUND' && can.refund ? (
        <RefundDialog
          order={order}
          mode={can.refund}
          hasShift={actions.hasShift}
          openDate={actions.openDate}
          print={actions.print}
          onClose={() => setDialog(null)}
          onDone={outcome => {
            setDialog(null);
            saved(outcome.order);
            if (outcome.kind === 'ASKED') asked(outcome.request);
            else toast.success({ title: `Refund ${outcome.refund.refund_number} · ${formatRs(outcome.refund.amount)}`, detail: 'The refund slip is printing (two copies).' });
          }}
        />
      ) : null}
      {dialog?.kind === 'REMOVE' ? (
        <RemoveDiscountDialog
          discount={dialog.discount}
          onClose={() => setDialog(null)}
          onRemoved={next => {
            setDialog(null);
            saved(next);
          }}
        />
      ) : null}
    </section>
  );
}

/** 6.4.1: remove a discount (raises the bill; a reason, no approval — O-11). */
function RemoveDiscountDialog({ discount, onRemoved, onClose }: { discount: Discount; onRemoved: (order: PosOrder) => void; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function remove() {
    setTouched(true);
    if (reasonError(reason)) return;
    setBusy(true);
    try {
      onRemoved((await removeDiscount(discount.id, reason.trim())).order);
    } catch (error) {
      setProblem(describePosError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      size="small"
      title="Remove the discount?"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Keep it
          </Button>
          <Button variant="danger" onClick={() => void remove()} loading={busy}>
            Remove discount
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[14px] text-ink">
          {discount.line_label ?? 'Whole order'} · −{formatRs(discount.counted_amount)} · {discount.reason}. The bill goes up by this amount.
        </p>
        <ReasonField label="Why remove it" value={reason} onChange={setReason} chips={['Customer paid full', 'Given by mistake']} showError={touched} />
        {problem ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
