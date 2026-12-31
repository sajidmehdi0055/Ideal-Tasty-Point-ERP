import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { dispatchLiveData } from '../../../lib/live';
import { useRiders } from '../riders/use-riders';
import { ApiError } from '../../../lib/api-client';
import { describePosError } from '../messages';
import { computeBill } from '../money';
import { chargeError, reasonError } from '../riders/DeliveryChargeDialog';
import { minutesText } from '../riders/DeliverySetupPage';
import { handoverCandidates } from '../riders/HandoverDialog';
import { amountDueNow, backByIso, carriedFrom, isLate, minutesPast, receiveTotals, riderOrder, sumMoney } from '../riders/rider-math';
import { outstandingText } from '../riders/RidersPanel';
import { GST_EXCL, GST_INCL } from './pos3-fixtures';
import { ASLAM, H1, H2, H3, IMRAN, ROW_DELIVERY, ROW_DELIVERY_2, riderRow } from './pos4-fixtures';

/* POS-4 money and rider sums (docs/engineering/pos-4-contract.md 5.1 – 5.4, 6.12): BigInt paisa, never floats. */

describe('the delivery charge in the bill (5.1 vectors)', () => {
  it('is in the tax base and the total', () => {
    expect(computeBill('1700.00', GST_EXCL, '150.00')).toMatchObject({ subtotal: '1700.00', delivery_charge: '150.00', tax: { amount: '296.00' }, total: '2146.00' });
    expect(computeBill('850.00', GST_INCL, '200.00')).toMatchObject({ subtotal: '850.00', delivery_charge: '200.00', tax: { amount: '144.83' }, total: '1050.00' });
    // 850 + 0 → as POS-3 (no delivery line).
    expect(computeBill('850.00', GST_EXCL, '0.00')).toEqual(computeBill('850.00', GST_EXCL));
    expect(computeBill('850.00', { tax: null }, '150.00')).toEqual({ subtotal: '850.00', delivery_charge: '150.00', tax: null, total: '1000.00' });
  });
});

describe('rider sums (5.2 – 5.4)', () => {
  it('amount due now: nothing when paid, else items + the charge now + exclusive tax', () => {
    expect(amountDueNow({ payment_state: 'UNPAID', items_total: '1700.00', delivery_charge: '150.00' }, GST_EXCL)).toBe('2146.00');
    expect(amountDueNow({ payment_state: 'PAID', items_total: '1700.00', delivery_charge: '150.00' }, GST_EXCL)).toBe('0.00');
    expect(sumMoney(['1850.00', '1050.00', 100000n])).toBe('3900.00');
  });

  it('receive totals: orders, change, cash = cash parts + change, non-cash, expected_total', () => {
    expect(receiveTotals([{ handover: H1, kind: 'CASH' }, { handover: H2, kind: 'ONLINE' }, { handover: H3, kind: 'CASH' }], [{ amount: '1000.00' }])).toEqual({
      orders: '2900.00', change: '1000.00', cash: '2850.00', nonCash: '1050.00', expected: '3900.00',
    });
    expect(receiveTotals([], [{ amount: '500.00' }])).toMatchObject({ cash: '500.00', expected: '500.00' });
  });

  it('late, minutes past, back by, carried from (server clock)', () => {
    const now = Date.parse('2026-12-13T12:42:00.000Z');
    expect(isLate('2026-12-13T12:30:00.000Z', 0, now)).toBe(true);
    expect(isLate('2026-12-13T12:30:00.000Z', -20 * 60_000, now)).toBe(false); // the device runs 20 min ahead
    expect(minutesPast('2026-12-13T12:30:00.000Z', 0, now)).toBe(12);
    expect(backByIso([45, 60], 0, Date.parse('2026-12-13T12:00:00.000Z'))).toBe('2026-12-13T13:00:00.000Z');
    expect(backByIso([], 0)).toBeNull();
    expect(carriedFrom('2026-12-12', '2026-12-13')).toBe('from 12 Dec');
    expect(carriedFrom('2026-12-13', '2026-12-13')).toBeNull();
    expect(carriedFrom('2026-12-12', null)).toBeNull();
  });

  it('panel order: riders out first (oldest first), then by name; the outstanding text', () => {
    const late = riderRow({ id: 'r9', name: 'Zubair', out_orders: 1, orders_due: '500.00', outstanding: '500.00', oldest_handed_at: '2026-12-13T10:00:00.000Z' });
    expect([ASLAM, IMRAN, late].sort(riderOrder).map(row => row.name)).toEqual(['Zubair', 'Imran', 'Aslam']);
    expect(outstandingText(IMRAN)).toBe('2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900');
    expect(outstandingText(late)).toBe('1 order · Rs 500 → Rs 500');
  });

  it('hand-over candidates: delivery orders not with a rider, not Done, no credit approval waiting', () => {
    const rows = [ROW_DELIVERY, ROW_DELIVERY_2, { ...ROW_DELIVERY_2, id: 'x1', rider_id: 'r1' }, { ...ROW_DELIVERY_2, id: 'x2', payment_state: 'APPROVAL_PENDING' as const }, { ...ROW_DELIVERY_2, id: 'x3', order_type: 'TAKEAWAY' as const },
      { ...ROW_DELIVERY_2, id: 'x4', payment_state: 'CANCELLED' as const }, { ...ROW_DELIVERY_2, id: 'x5', payment_state: 'WRITTEN_OFF' as const }];
    expect(handoverCandidates(rows, new Set(['o9'])).map(row => row.id)).toEqual(['o10']);
  });
});

describe('delivery charge change checks (14.2a)', () => {
  it('0 … the area charge, not the charge now; a reason of 3 … 200 characters', () => {
    expect(chargeError('100', '150.00', '150.00')).toBeNull();
    expect(chargeError('0', '150.00', '150.00')).toBeNull();
    expect(chargeError('151', '150.00', '150.00')).toBe('Not more than Rs 150.');
    expect(chargeError('150', '150.00', '150.00')).toBe('This is the charge already.');
    expect(chargeError('abc', '150.00', '150.00')).toBe('Enter an amount like 100 or 0.');
    expect(reasonError('ab')).toMatch(/at least 3/);
    expect(reasonError('x'.repeat(201))).toMatch(/at most 200/);
    expect(reasonError('Near home')).toBeNull();
    expect(minutesText(45)).toBe('45 min');
    expect(minutesText(90)).toBe('1 h 30 min');
  });
});

describe('POS-4 error messages (6.12)', () => {
  const CODES: [number, string][] = [
    [404, 'DELIVERY_AREA_NOT_FOUND'], [404, 'POS_RIDER_NOT_FOUND'], [404, 'RIDER_HANDOVER_NOT_FOUND'], [404, 'RIDER_SLIP_NOT_FOUND'], [404, 'RIDER_RECEIPT_NOT_FOUND'],
    [409, 'DUPLICATE_DELIVERY_AREA_NAME'], [409, 'DUPLICATE_RIDER_NAME'], [409, 'DELIVERY_AREA_INACTIVE'], [409, 'DELIVERY_CHARGE_CHANGED'],
    [409, 'DELIVERY_CHARGE_ABOVE_AREA'], [409, 'ORDER_HAS_NO_DELIVERY_AREA'], [409, 'RIDER_INACTIVE'], [409, 'NOT_A_DELIVERY_ORDER'],
    [409, 'ALREADY_HANDED_OVER'], [409, 'CHANGE_EXCEEDS_DRAWER'], [409, 'ORDER_WITH_RIDER'], [409, 'HANDOVER_NOT_OUT'], [409, 'HANDOVER_OTHER_RIDER'],
    [409, 'CHANGE_NOT_OUT'], [409, 'RIDER_TOTAL_CHANGED'], [409, 'DAY_HAS_RIDERS_OUT'], [409, 'TAX_LOCKED_RIDERS_OUT'],
  ];
  it.each(CODES)('%i %s has its own plain-English message with the code for support', (status, code) => {
    const message = describePosError(new ApiError(status, code, 'raw server text'));
    expect(message).not.toContain('raw server text');
    expect(message).toContain(`(${status} · ${code})`);
  });

  it('names the figures the answer carries', () => {
    expect(describePosError(new ApiError(409, 'CHANGE_EXCEEDS_DRAWER', 'x', undefined, { expected_cash: '4850.00' }))).toContain('(Rs 4,850)');
    expect(describePosError(new ApiError(409, 'ORDER_WITH_RIDER', 'x', undefined, { rider_name: 'Imran' }))).toContain('out with Imran');
    expect(describePosError(new ApiError(409, 'DELIVERY_CHARGE_ABOVE_AREA', 'x', undefined, { area_delivery_charge: '150.00' }))).toContain('(Rs 150)');
  });
});

describe('POS_RIDER live rows (integration, 19.2 item 1: note_omitted)', () => {
  it('a row sent without its note (over 1 KB) keeps the note already held; a full row replaces it', () => {
    const { result } = renderHook(() => useRiders(0, { badge: false }));
    act(() => result.current.reset([{ ...IMRAN, note: 'Bike LEA-1234', live_version: '10' }]));
    const { live_version: _v, ...fields } = { ...IMRAN, outstanding: '999.00' };
    void _v;
    act(() => dispatchLiveData({ type: 'POS_RIDER', id: IMRAN.id, version: '11', op: 'UPSERT', fields: { ...fields, note: null, note_omitted: true } }));
    expect(result.current.byId(IMRAN.id)).toMatchObject({ note: 'Bike LEA-1234', outstanding: '999.00', live_version: '11' });
    expect(result.current.byId(IMRAN.id)).not.toHaveProperty('note_omitted');
    act(() => dispatchLiveData({ type: 'POS_RIDER', id: IMRAN.id, version: '12', op: 'UPSERT', fields: { ...fields, note: 'Evening only' } }));
    expect(result.current.byId(IMRAN.id)).toMatchObject({ note: 'Evening only', live_version: '12' });
  });
});
