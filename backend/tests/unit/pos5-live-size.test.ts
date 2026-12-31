import { describe, expect, it } from 'vitest';
import {
  jsonbTextBytes, kdsSpareFields, kdsTicketFields, KDS_TICKET_MAX_FIELD_BYTES, LIVE_ROW_MAX_FIELD_BYTES, posOrderFields,
} from '../../src/pos/domain/order-live.js';
import type { KdsTicket, KdsTicketLine, PosOrderRow } from '../../src/pos/domain/order-types.js';

/**
 * pos-5-contract.md 21.1 (QA F1) and 21.2 (Security MINOR-4): the KDS_SPARE and POS_ORDER live rows never exceed the
 * 1 024-byte data_change limit, whatever the names; built from the schema maxima in 3-byte (and 4-byte) characters.
 */
const three = (n: number) => 'ﷺ'.repeat(n); // 3 bytes in UTF-8
const four = (n: number) => '\u{1F355}'.repeat(n); // 4 bytes in UTF-8, one character for char_length
const uuid = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
const iso = '2026-12-14T23:59:59.999999+05:00';
/** What the writer adds: "live_version": "<19 digits>". */
const withVersion = (fields: Record<string, unknown>) => jsonbTextBytes({ ...fields, live_version: '9223372036854775807' });

describe('KDS_SPARE live row (21.1, QA F1)', () => {
  const spare = (text: (n: number) => string) => ({
    id: uuid, department_id: uuid, menu_item_id: uuid, menu_item_size_id: uuid,
    item_name: text(120), size_name: text(40), // pos_order_line: item_name ≤ 120, size_name ≤ 40
    quantity: 2147483647, used: 2147483647, status: 'WASTED', order_number: 999999999999, token_no: 2147483647, created_at: iso,
    closed_by_name: text(100), closed_at: iso, close_reason: text(200), // display_name ≤ 100, close_reason ≤ 200
  });

  it.each([['3-byte', three], ['4-byte', four]])('every text at its maximum in %s characters: ≤ 1 024 bytes, names_omitted', (_label, text) => {
    const full = spare(text);
    expect(jsonbTextBytes(full)).toBeGreaterThan(LIVE_ROW_MAX_FIELD_BYTES);
    const fields = kdsSpareFields(full);
    expect(withVersion(fields)).toBeLessThanOrEqual(LIVE_ROW_MAX_FIELD_BYTES);
    expect(fields).toMatchObject({ names_omitted: true, close_reason: null, closed_by_name: null, id: uuid, status: 'WASTED' });
    expect([...(fields.item_name as string)].length).toBeLessThanOrEqual(40);
  });

  it('drops only what it must: a long reason alone goes first, the names stay', () => {
    const fields = kdsSpareFields({ ...spare(three), item_name: 'Chicken Tikka', size_name: 'Large', closed_by_name: 'Ahmed' });
    expect(fields).toMatchObject({ close_reason: null, closed_by_name: 'Ahmed', item_name: 'Chicken Tikka', size_name: 'Large', names_omitted: true });
    expect(withVersion(fields)).toBeLessThanOrEqual(LIVE_ROW_MAX_FIELD_BYTES);
  });

  it('a row that fits is unchanged (no flag)', () => {
    const fields = kdsSpareFields({ ...spare(three), item_name: 'Pizza', size_name: 'Medium', closed_by_name: 'Ahmed', close_reason: 'Burnt' });
    expect(fields).not.toHaveProperty('names_omitted');
    expect(fields.close_reason).toBe('Burnt');
  });
});

describe('POS_ORDER live row (21.2, Security MINOR-4)', () => {
  const order = (text: (n: number) => string): PosOrderRow => ({
    id: uuid, order_number: 999999999999, business_day_id: uuid, token_no: 2147483647,
    table_name: text(40), customer_name: text(60), counter_name: text(40), // pos_table ≤ 40, customer_name ≤ 60, pos_counter ≤ 40
    kitchen_status: 'IN_KITCHEN', tickets_total: 32767, tickets_ready: 32767, items_total: '999999999999.99', grand_total: '999999999999.99',
    created_at: iso, ready_at: iso, done_at: iso, payment_state: 'APPROVAL_PENDING', rider_id: uuid, pending_approval: 'DISCOUNT',
    // Mahir 1.3: the longest type, the reference at its maximum (30) and the customer id.
    order_type: 'MARKET_DELIVERY', order_reference: text(30), customer_id: uuid,
    // Mahir 1.4 (5.4): + the waiter at its maximum name (40) and the most covers.
    waiter_id: uuid, waiter_name: text(40), covers: 99,
    // Mahir 1.11 (7): + the planned rider's id.
    planned_rider_id: uuid, in_due_since: '2026-12-31T10:00:00.000000Z',
    live_version: '9223372036854775807',
  });

  it.each([['3-byte', three], ['4-byte', four]])('every name at its maximum in %s characters: ≤ 1 024 bytes, names_omitted', (_label, text) => {
    const fields = posOrderFields(order(text));
    expect(withVersion(fields)).toBeLessThanOrEqual(LIVE_ROW_MAX_FIELD_BYTES);
    expect(fields).toMatchObject({ customer_name: null, table_name: null, counter_name: null, waiter_name: null, names_omitted: true, order_number: 999999999999 });
    // Mahir 1.11 (7): the planned rider's id stays; the reference is left out (null) when the row still does not fit
    // without the names. Since the time in Due orders (UI Counter 7) that is so in 3-byte characters too; an Urdu
    // reference (2 bytes a character) stays, and the screens read the order again for what was left out.
    expect(fields).toMatchObject({ planned_rider_id: uuid, order_reference: null });
    const usual = { order_number: 160710, token_no: 221, tickets_total: 9, tickets_ready: 9, items_total: '99999.99', grand_total: '99999.99', in_due_since: null };
    expect(posOrderFields({ ...order(text), ...usual, order_reference: 'و'.repeat(30) })).toMatchObject({ names_omitted: true, order_reference: 'و'.repeat(30) });
  });

  it('a row that fits keeps its names (no flag)', () => {
    const fields = posOrderFields({ ...order(three), order_reference: 'FP-88123', table_name: 'T4', customer_name: 'Sara', counter_name: 'POS 1', waiter_name: 'Ali' });
    expect(fields).toMatchObject({ table_name: 'T4', customer_name: 'Sara', counter_name: 'POS 1', waiter_name: 'Ali', covers: 99 });
    expect(fields).not.toHaveProperty('names_omitted');
  });
});

describe('KDS_TICKET live row with the order kitchen remark (Mahir 1.5 5.4)', () => {
  const line = (text: (n: number) => string): KdsTicketLine => ({
    id: uuid, kind: 'ITEM', item_name: text(120), item_name_ur: text(120), size_name: text(40), size_name_ur: text(40), quantity: 2147483647,
    deal_name: null, deal_name_ur: null, part_label: null, addons: [], instruction: text(140), status: 'NEW',
    cancelled_quantity: 0, spare_available: null, from_spare: false, takeback_allowed: false, prep_minutes: 240,
  });
  const ticket = (lines: KdsTicketLine[], remark: string | null): KdsTicket => ({
    id: uuid, order_id: uuid, order_number: 999999999999, token_no: 2147483647, order_type: 'MARKET_DELIVERY', order_reference: three(30),
    table_name: three(40), waiter_name: three(40), covers: 99, kitchen_remark: remark,
    customer_name: three(60), taken_by_name: three(100), department_id: uuid, department_name: three(60), batch_no: 99,
    status: 'NEW', order_done: false, sent_at: iso, ready_at: iso, cancel_alert: true, lines, live_version: '9223372036854775807',
  });

  it('a 140-character kitchen remark (3-byte characters) with full lines stays within the card limit, lines kept', () => {
    const fields = kdsTicketFields(ticket([line(three), line(three), line(three)], three(140)));
    expect(fields).toMatchObject({ kitchen_remark: three(140) });
    expect(fields).not.toHaveProperty('lines_omitted');
    expect(fields).not.toHaveProperty('bill_remark');
    expect(withVersion(fields)).toBeLessThanOrEqual(KDS_TICKET_MAX_FIELD_BYTES);
  });

  it('a card too big for the limit drops its lines but keeps the kitchen remark', () => {
    const fields = kdsTicketFields(ticket(Array.from({ length: 50 }, () => line(three)), three(140)));
    expect(fields).toMatchObject({ kitchen_remark: three(140), lines: null, lines_omitted: true });
    expect(withVersion(fields)).toBeLessThanOrEqual(KDS_TICKET_MAX_FIELD_BYTES);
  });

  it('a kitchen remark over 140 characters is refused by the live shape', () => {
    expect(() => kdsTicketFields(ticket([], 'x'.repeat(141)))).toThrow();
  });
});
