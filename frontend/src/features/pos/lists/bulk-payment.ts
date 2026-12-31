import { newIdempotencyKey } from '../../../lib/idempotency';
import { payOrder, receiveFromRider } from '../api';
import { sumMoney } from '../riders/rider-math';
import type { DeliveryListRow, Money, PaymentInput, PaymentMethod, PosOrderRow, ReceiveBody, RiderReceipt, RiderRow, Receipt } from '../types';

/**
 * UI Counter 6 "Bulk payment" (docs/engineering/ui-counter-6-bulk-actions-contract.md 3): one method for all the ticked
 * bills, sent through the two existing requests — ONE rider receipt per rider for the orders out with him, one bill
 * payment per order not with a rider. Each request is one transaction on the server with its own checks (shift,
 * permission, amounts) and its own Idempotency-Key, so a repeat never takes a bill twice.
 */
export type PayWay = 'RIDER' | 'BILL';
export interface BulkItem {
  row: DeliveryListRow;
  way: PayWay;
}
export interface PaidAnswer {
  orders: PosOrderRow[];
  rider: RiderRow | null;
  paper: { kind: 'BILL'; receipt: Receipt } | { kind: 'RIDER'; receipt: RiderReceipt } | null;
}
export interface PayJob {
  key: string;
  rows: readonly DeliveryListRow[];
  total: Money;
  send: () => Promise<PaidAnswer>;
}

/**
 * What one bill or hand-over takes by this method (Mahir 11.3, contract 10 pass B 4): with two tax rates in force a
 * digital method pays the row's digital total, every other method (and tax off or one rate) the cash total `due`.
 */
export function payAmount(row: Pick<DeliveryListRow, 'due' | 'digital_total'>, method: Pick<PaymentMethod, 'tax_group'>): Money {
  return method.tax_group === 'DIGITAL' ? (row.digital_total ?? row.due) : row.due;
}

/** The requests of one bulk payment, built once (body and key fixed: a retry repeats exactly the same request). */
export function payJobs(items: readonly BulkItem[], method: PaymentMethod, reference: string): PayJob[] {
  const withReference = method.kind !== 'CASH' && reference !== '' ? { reference } : {};
  const jobs: PayJob[] = [];
  const byRider = new Map<string, DeliveryListRow[]>();
  for (const { row, way } of items) {
    if (way === 'RIDER') {
      byRider.set(row.rider_id!, [...(byRider.get(row.rider_id!) ?? []), row]);
      continue;
    }
    const key = newIdempotencyKey();
    const amount = payAmount(row, method);
    const body: PaymentInput = {
      expected_bill_total: amount,
      parts: amount === '0.00' ? [] : [{ method_id: method.id, amount, ...(method.kind === 'CASH' ? { tendered: amount } : {}), ...withReference }],
    };
    jobs.push({
      key,
      rows: [row],
      total: amount,
      send: async () => {
        const answer = await payOrder(row.id, body, key);
        // Without a credit part (a bulk payment has none) the answer is always the paid bill.
        return { orders: [answer.order], rider: null, paper: answer.receipt ? { kind: 'BILL', receipt: answer.receipt } : null };
      },
    });
  }
  for (const [riderId, rows] of byRider) {
    const key = newIdempotencyKey();
    const body: ReceiveBody = {
      handovers: rows.map(row => ({ handover_id: row.handover_id!, method_id: method.id, ...withReference })),
      change_slip_ids: [],
      expected_total: sumMoney(rows.map(row => payAmount(row, method))),
    };
    jobs.push({
      key,
      rows,
      total: body.expected_total,
      send: async () => {
        const answer = await receiveFromRider(riderId, body, key);
        return { orders: answer.orders, rider: answer.rider, paper: { kind: 'RIDER', receipt: answer.receipt } };
      },
    });
  }
  return jobs;
}
