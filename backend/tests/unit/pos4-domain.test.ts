import { describe, expect, it } from 'vitest';
import { computeBill } from '../../src/pos/domain/bill-math.js';
import { createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { jsonbTextBytes } from '../../src/pos/domain/order-live.js';
import { posRiderFields } from '../../src/pos/domain/rider-live.js';
import { chargeChangeSchema, dayCloseSchema, handoverSchema, receiptSchema } from '../../src/pos/domain/rider-schemas.js';
import type { RiderRow } from '../../src/pos/domain/rider-types.js';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

describe('POS-4 bill math (pos-4-contract.md 5.1): the delivery charge is a line of its own, in the tax base', () => {
  it('the new vectors; without a charge as POS-3', () => {
    expect(computeBill('1700.00', { mode: 'EXCLUSIVE', rate: '16.00' }, '150.00'))
      .toEqual({ subtotal: '1700.00', delivery_charge: '150.00', discount_total: '0.00', tax_amount: '296.00', total: '2146.00', cancelled_total: '0.00' });
    expect(computeBill('850.00', { mode: 'INCLUSIVE', rate: '16.00' }, '200.00'))
      .toEqual({ subtotal: '850.00', delivery_charge: '200.00', discount_total: '0.00', tax_amount: '144.83', total: '1050.00', cancelled_total: '0.00' });
    expect(computeBill('850.00', { mode: 'EXCLUSIVE', rate: '16.00' }, '0.00')).toEqual(computeBill('850.00', { mode: 'EXCLUSIVE', rate: '16.00' }));
    expect(computeBill('850.00', null, '150.00').total).toBe('1000.00');
  });
});

describe('POS-4 request schemas (6.4, 6.4.1, 6.6, 6.7, 6.10)', () => {
  const delivery = (extra: Record<string, unknown>) => ({
    pos_counter_id: ID, order_type: 'DELIVERY', menu_version: '1', expected_total: '100',
    lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }],
    customer_name: 'Ali', customer_phone: '0300 1234567', delivery_address: 'House 1', delivery_area_id: ID2, expected_delivery_charge: '150', ...extra,
  });
  const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) => result.error?.issues.map(i => i.path.join('.')) ?? [];

  it('a delivery order needs its area and the charge shown; other types refuse them; a cart change equal to the charge is refused', () => {
    expect(createOrderSchema.safeParse(delivery({})).success).toBe(true);
    expect(paths(createOrderSchema.safeParse(delivery({ delivery_area_id: undefined, expected_delivery_charge: undefined }))))
      .toEqual(['delivery_area_id', 'expected_delivery_charge']);
    expect(paths(createOrderSchema.safeParse({ ...delivery({}), order_type: 'TAKEAWAY', delivery_address: undefined })))
      .toEqual(['delivery_area_id', 'expected_delivery_charge']);
    expect(createOrderSchema.parse(delivery({ delivery_charge_change: { delivery_charge: '0', reason: ' Near home ' } })).delivery_charge_change)
      .toEqual({ delivery_charge: '0.00', reason: 'Near home' });
    expect(paths(createOrderSchema.safeParse(delivery({ delivery_charge_change: { delivery_charge: '150.00', reason: 'Same' } }))))
      .toEqual(['delivery_charge_change']);
    expect(createOrderSchema.safeParse(delivery({ delivery_charge_change: { delivery_charge: '10', reason: 'ab' } })).success).toBe(false);
  });

  it('hand-over: 1 … 10 distinct orders, change 0 … 100 000 (default 0); receipt: at least one order or slip, each once; charge change: a reason 3 … 200', () => {
    expect(handoverSchema.parse({ order_ids: [ID] })).toEqual({ order_ids: [ID], change_amount: '0.00' });
    expect(handoverSchema.safeParse({ order_ids: [] }).success).toBe(false);
    expect(handoverSchema.safeParse({ order_ids: [ID, ID] }).success).toBe(false);
    expect(handoverSchema.safeParse({ order_ids: Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`) }).success).toBe(false);
    expect(handoverSchema.safeParse({ order_ids: [ID], change_amount: '100000.01' }).success).toBe(false);
    expect(receiptSchema.safeParse({ handovers: [], change_slip_ids: [], expected_total: '0' }).success).toBe(false);
    expect(receiptSchema.safeParse({ handovers: [{ handover_id: ID }, { handover_id: ID }], change_slip_ids: [], expected_total: '0' }).success).toBe(false);
    expect(receiptSchema.parse({ handovers: [], change_slip_ids: [ID], expected_total: '500' })).toMatchObject({ expected_total: '500.00' });
    expect(chargeChangeSchema.safeParse({ delivery_charge: '0', expected_delivery_charge: '150', reason: 'ab' }).success).toBe(false);
    expect(chargeChangeSchema.parse({ delivery_charge: '0', expected_delivery_charge: '150', reason: 'Old customer' }).delivery_charge).toBe('0.00');
  });

  it('day close: riders_out_confirm with the digest (build note 19, MINOR-2)', () => {
    expect(dayCloseSchema.parse({})).toEqual({});
    const confirm = { handovers: 2, orders_due: '2100', change_slips: 1, change_out: '500', out_digest: 'a'.repeat(32) };
    expect(dayCloseSchema.parse({ riders_out_confirm: confirm }).riders_out_confirm).toMatchObject({ orders_due: '2100.00', change_out: '500.00' });
    expect(dayCloseSchema.safeParse({ riders_out_confirm: { ...confirm, out_digest: undefined } }).success).toBe(false);
    expect(dayCloseSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});

describe('POS_RIDER live row (11.2)', () => {
  const row = (extra: Partial<RiderRow> = {}): RiderRow => ({
    id: ID, name: 'Imran', phone: '0300 1112223', note: null, active: true, out_orders: 2, orders_due: '2100.00', change_out: '500.00',
    outstanding: '2600.00', oldest_handed_at: '2026-12-12T08:45:00.123456Z', next_due_at: '2026-12-12T09:30:00.123456Z',
    away_orders: 2, away_since: '2026-12-12T08:45:00.123456Z', returned_at: null, debt: '0.00', live_version: '7', ...extra,
  });
  it('is the row without live_version; a note that would take it over 1 KB is left out (note_omitted); never more than 1 KB', () => {
    // POS-5 (pos-5-contract.md 10.3): the live row keeps its POS-4 shape (no debt).
    expect(posRiderFields(row())).toEqual({ ...row(), live_version: undefined, debt: undefined });
    const worst = row({ name: '\u{1F600}'.repeat(40), phone: '+92 300 123 4567 890', note: '\u{1F600}'.repeat(200), orders_due: '99999999999.99',
      change_out: '99999999999.99', outstanding: '99999999999.99', out_orders: 9999 });
    const fields = posRiderFields(worst);
    expect(fields).toMatchObject({ note: null, note_omitted: true });
    expect(jsonbTextBytes({ ...fields, live_version: '9223372036854775807' })).toBeLessThanOrEqual(1024);
    expect(posRiderFields(row({ note: 'ب'.repeat(200) }))).toMatchObject({ note: 'ب'.repeat(200) });
  });
});
