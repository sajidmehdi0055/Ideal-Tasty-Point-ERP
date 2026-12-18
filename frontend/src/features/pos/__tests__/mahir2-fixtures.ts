import type { OrderCancellationRow, OrderListSummary, PosOrderListRow, PosOrderRow } from '../types';
import { orderRow } from './pos2-fixtures';

/** Mahir 2 Part A (order lists) test data: `view=full` rows, the summary, cancellations. */

export function listRow(overrides: Partial<PosOrderListRow> & Pick<PosOrderRow, 'id'>): PosOrderListRow {
  return {
    ...orderRow({ id: overrides.id }),
    pos_table_id: null,
    placed_by: 'u-sana', placed_by_name: 'Sana Riaz',
    bill_id: null, bill_number: null, paid_at: null, shift_id: null, received_by: null, received_by_name: null,
    payment_methods: [], rider_name: null, delivery_area_id: null, area_name: null, area_name_ur: null,
    subtotal: '4450.00', cancelled_total: '0.00', discount_total: '0.00', tax_amount: '0.00', delivery_charge: '0.00', grand_total: '4450.00',
    paid: '0.00', due: '4450.00',
    ...overrides,
  };
}

export const SUMMARY: OrderListSummary = {
  count: 64, subtotal: '61200.00', cancelled_total: '0.00', discount_total: '1180.00', tax_amount: '0.00', delivery_charge: '1550.00',
  grand_total: '61570.00', paid: '58420.00', due: '3150.00',
};

export function cancellation(overrides: Partial<OrderCancellationRow> & Pick<OrderCancellationRow, 'id'>): OrderCancellationRow {
  return {
    scope: 'LINES', reason: 'Customer ne mana kiya', amount: '80.00', kept_as_spare: 0,
    requested_by_name: 'Ali', approved_by_name: null, approval_request_number: null, refund_number: null, created_at: '2026-12-13T07:55:00.000Z',
    order_id: 'o42', order_number: 1042, order_type: 'DELIVERY', token_no: 12, order_reference: null, business_day_id: 'day1',
    lines: [
      {
        line_id: 'l1', line_no: 1, kind: 'ITEM', label: 'Raita', quantity: 1, amount: '80.00', stage: 'AFTER_READY', needs_seen: false,
        seen_by_name: null, seen_at: null, spare_id: 'sp1', spare_state: 'WASTED',
      },
    ],
    ...overrides,
  };
}
