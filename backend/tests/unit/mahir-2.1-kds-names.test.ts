import { describe, expect, it } from 'vitest';
import { kdsTicketLiveFields } from '../../src/pos/domain/order-live.js';

/* Mahir slice 2.1 (mahir-2.1-kds-cards-contract.md Q-1, PKQ-107 "Customer aur cashier dono"): the kitchen card
 * carries the customer name and the order taker's name — never the phone, address or a price. */
const ID = '00000000-0000-4000-8000-000000000001';
const iso = '2026-12-18T09:00:00.000000Z';
const card = {
  id: ID, order_id: ID, order_number: 1, token_no: 23, order_type: 'DELIVERY', order_reference: null, table_name: null, waiter_name: null, covers: null,
  kitchen_remark: null, customer_name: 'Imran Ali', taken_by_name: 'Ayesha', customer_allergy: null, department_id: ID, department_name: 'BBQ', batch_no: 1, status: 'NEW',
  order_done: false, sent_at: iso, ready_at: null, cancel_alert: false, lines: [],
};

describe('KDS_TICKET names (PKQ-107)', () => {
  it('carries customer_name (≤ 60, nullable) and taken_by_name (1 … 100)', () => {
    expect(kdsTicketLiveFields.safeParse(card).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_name: null }).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_name: 'x'.repeat(61) }).success).toBe(false);
    expect(kdsTicketLiveFields.safeParse({ ...card, taken_by_name: '' }).success).toBe(false);
    expect(kdsTicketLiveFields.safeParse({ ...card, taken_by_name: undefined }).success).toBe(false);
  });

  it('never carries the phone, the address or money', () => {
    for (const extra of [{ customer_phone: '0300' }, { delivery_address: 'X' }, { total: '100.00' }, { taken_by: ID }]) {
      expect(kdsTicketLiveFields.safeParse({ ...card, ...extra }).success).toBe(false);
    }
  });
});
