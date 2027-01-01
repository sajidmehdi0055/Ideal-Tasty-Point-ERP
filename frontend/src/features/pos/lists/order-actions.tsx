import { useCallback, useState, type ReactNode } from 'react';
import { Button, Modal, useToast } from '../../../design-system/components';
import { PrinterIcon } from '../../../design-system/icons';
import { getOrder, getOrderBill, getRiderSlip, printUnpaidBill as recordUnpaidPrint, reprintBill } from '../api';
import { describePosError } from '../messages';
import { BillReceipt } from '../pay/receipt/Receipts';
import { handoverCandidates } from '../riders/HandoverDialog';
import { RiderSlipPrint } from '../riders/receipt/RiderSlip';
import { PrintSlip } from '../order/KitchenSlip';
import { orderHandle, orderLabel } from '../order/shared';
import type { OrderTicket, PosOrder, PosOrderRow } from '../types';

/**
 * The row actions of the order lists (moved from the Counter v2 Order history, now Done orders — Mahir 2.3, 2.6,
 * 2.7; docs/engineering/mahir-2-order-lists-contract.md 3): Bill print (the bill reprint, or the recorded unpaid
 * bill), Kitchen slip print (the department slip), and the rules of "Receive bill" and "Rider chunein".
 */

/** "Rider chunein": a delivery order not yet with a rider — the hand-over dialog's own rule for the orders it takes. */
export function riderAssignable(row: PosOrderRow): boolean {
  return handoverCandidates([row], new Set()).length > 0;
}

/** The bill print of a row: the stored bill's reprint once paid; the recorded unpaid bill before (as in the order detail). */
export function billPrintKind(row: Pick<PosOrderRow, 'payment_state'>): 'REPRINT' | 'UNPAID' | null {
  if (row.payment_state === 'PAID') return 'REPRINT';
  if (row.payment_state === 'UNPAID' || row.payment_state === 'APPROVAL_PENDING') return 'UNPAID';
  return null;
}

/** Bill print is offered: an unpaid bill always; a paid bill's counted reprint with `pos.bill.reprint`. */
export function billPrintAllowed(row: Pick<PosOrderRow, 'payment_state'>, canReprint: boolean): boolean {
  const kind = billPrintKind(row);
  return kind === 'UNPAID' || (kind === 'REPRINT' && canReprint);
}

/** "Receive bill" (pay later): `pos.payment.take` with an open shift, an unpaid order, no approval waiting. */
export function receivable(row: Pick<PosOrderRow, 'payment_state' | 'pending_approval'>, canPay: boolean): boolean {
  return canPay && row.payment_state === 'UNPAID' && !row.pending_approval;
}

/**
 * Mahir 2.4 "Edit order" / "Cancel items" (owner answer 2: only before payment): an unpaid order with no approval
 * waiting — the order detail's own Add items rule (R-49 / PKQ-27). Add items also needs the kitchen not Done.
 */
export function editable(row: Pick<PosOrderRow, 'payment_state' | 'pending_approval'>): boolean {
  return row.payment_state === 'UNPAID' && !row.pending_approval;
}

/** UI Counter 7 "Due" (lock): `pos.payment.take`, unpaid at the counter or with a rider, no approval waiting; Market Delivery is on its customer's account only. */
export function dueOffered(row: Pick<PosOrderRow, 'payment_state' | 'pending_approval' | 'order_type' | 'in_due_since'>, canTakePayment: boolean): boolean {
  return canTakePayment && (row.payment_state === 'UNPAID' || row.payment_state === 'WITH_RIDER') && !row.pending_approval && !row.in_due_since && row.order_type !== 'MARKET_DELIVERY';
}

/** Mahir 2.4 "Refund": a paid order with no request waiting (the refund dialog's own rules decide the rest). */
export function refundOffered(row: Pick<PosOrderRow, 'payment_state' | 'pending_approval'>): boolean {
  return row.payment_state === 'PAID' && !row.pending_approval;
}

/** What a bill print needs of an order (a list row, or a Dispatcher hand-over's order). */
export type BillPrintTarget = Pick<PosOrderRow, 'id' | 'payment_state' | 'order_type' | 'token_no' | 'table_name' | 'order_number'>;

/** The paper of one bill: the recorded unpaid bill (POS-5 6.15: every such print goes through the recording route, M-3) or the counted reprint. */
export async function billPrintNode(row: BillPrintTarget): Promise<ReactNode> {
  if (billPrintKind(row) === 'UNPAID') return <BillReceipt receipt={(await recordUnpaidPrint(row.id)).receipt} />;
  const stored = await getOrderBill(row.id);
  if (!stored.bill) throw new Error('This order has no bill yet.');
  const answer = await reprintBill(stored.bill.id);
  return <BillReceipt receipt={answer.receipt} refunds={answer.bill} />;
}

/** Several papers as one print job, each on its own page (UI Counter 6: bulk print). */
export function PrintPages({ pages }: { pages: readonly ReactNode[] }) {
  return pages.map((page, index) => (
    <div key={index} style={index < pages.length - 1 ? { breakAfter: 'page' } : undefined}>
      {page}
    </div>
  ));
}

export interface OrderPrints {
  /** `bill-<id>` / `slip-<id>` while a print is being made, else null. */
  busy: string | null;
  printBill: (row: BillPrintTarget) => Promise<void>;
  printKitchenSlip: (row: PosOrderRow) => Promise<void>;
  /** The kitchen slip being printed and the slip chooser (render it once in the list). */
  overlay: ReactNode;
}

export function useOrderPrints(print: (node: ReactNode) => void): OrderPrints {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [slip, setSlip] = useState<{ order: PosOrder; ticket: OrderTicket } | null>(null);
  const [chooser, setChooser] = useState<PosOrder | null>(null);
  const doneSlip = useCallback(() => setSlip(null), []);

  async function printBill(row: BillPrintTarget) {
    if (!billPrintKind(row)) return;
    setBusy(`bill-${row.id}`);
    try {
      print(await billPrintNode(row));
    } catch (error) {
      toast.error({ title: `Couldn't print the bill of ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setBusy(null);
    }
  }

  async function printKitchenSlip(row: PosOrderRow) {
    setBusy(`slip-${row.id}`);
    try {
      const order = await getOrder(row.id);
      if (order.tickets.length === 1) setSlip({ order, ticket: order.tickets[0]! });
      else if (order.tickets.length > 1) setChooser(order);
      else toast.error({ title: `${orderHandle(row)} has no kitchen ticket` });
    } catch (error) {
      toast.error({ title: `Couldn't load ${orderHandle(row)}`, detail: describePosError(error) });
    } finally {
      setBusy(null);
    }
  }

  const overlay = (
    <>
      {slip ? <PrintSlip order={slip.order} ticket={slip.ticket} onDone={doneSlip} /> : null}
      {chooser ? (
        <Modal open size="small" title={`Kitchen slips — ${orderLabel(chooser)}`} onClose={() => setChooser(null)}>
          <ul className="flex flex-col gap-2" aria-label="Kitchen tickets">
            {chooser.tickets.map(ticket => (
              <li key={ticket.id}>
                <Button
                  variant="secondary"
                  className="w-full justify-start"
                  onClick={() => {
                    setSlip({ order: chooser, ticket });
                    setChooser(null);
                  }}
                  aria-label={`Print kitchen slip: ${ticket.department_name}${ticket.batch_no > 1 ? ` (batch ${ticket.batch_no})` : ''}`}
                >
                  <PrinterIcon className="h-4 w-4" /> {ticket.department_name}
                  {ticket.batch_no > 1 ? ` · Added items (batch ${ticket.batch_no})` : ''}
                </Button>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </>
  );

  return { busy, printBill, printKitchenSlip, overlay };
}

/** Prints a rider slip again (Dispatcher; the Delivery orders table, whose unpaid bill is on the slip while the order is out). */
export function useRiderSlipPrint(print: (node: ReactNode) => void, receiptText: ReceiptText) {
  const toast = useToast();
  return async (slipId: string, label: string) => {
    try {
      print(await riderSlipNode(slipId, receiptText));
    } catch (error) {
      toast.error({ title: `Couldn't print ${label}`, detail: describePosError(error) });
    }
  };
}

export type ReceiptText = { header: string | null; footer: string | null };
export async function riderSlipNode(slipId: string, receiptText: ReceiptText): Promise<ReactNode> {
  return <RiderSlipPrint slip={await getRiderSlip(slipId)} header={receiptText.header} footer={receiptText.footer} />;
}
