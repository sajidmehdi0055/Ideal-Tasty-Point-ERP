import { describe, expect, it } from 'vitest';
import { clipBytes, definitionOf, MAX_PAYLOAD_BYTES, payloadBytes, PAYLOAD_ALLOW_LIST } from '../../src/notifications/domain/templates.js';

/**
 * pos-5-contract.md 21.3 (QA F2, Security MINOR-1): the approval NEED and "card refunded in cash" payloads always
 * fit the notification CHECK (octet_length(payload::text) ≤ 2 048), with every fact at its schema maximum in 3-byte
 * characters; the summary is clipped first, then the reason.
 */
const three = (n: number) => 'ﷺ'.repeat(n);
const uuid = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
const at = '2026-12-14T23:59:59.999+05:00';
const render = (type: string, facts: Record<string, unknown>) => {
  const definition = definitionOf(type);
  if (!definition || definition.role === 'RESOLVE') throw new Error(type);
  return definition.render(facts);
};
const need = (kind: 'DISCOUNT' | 'CANCEL' | 'REFUND', extra: Record<string, unknown> = {}) => ({
  request_id: uuid, request_number: 2147483647, kind, order_number: 2147483647, token_no: 2147483647,
  table_name: three(120), counter_name: three(120), requested_by_name: three(120), bill_number: 2147483647,
  summary: three(600), amount: '999999999999.99', bill_total_before: '999999999999.99', bill_total_after: '999999999999.99',
  reason: three(200), unpaid_bill_printed: { printed_at: at, total: '999999999999.99' }, ...extra,
});

describe('payload size (21.3)', () => {
  it.each([
    ['pos.discount_approval_needed', 'DISCOUNT'], ['pos.cancel_approval_needed', 'CANCEL'], ['pos.refund_approval_needed', 'REFUND'],
  ] as const)('%s with every fact at its maximum in 3-byte characters fits', (type, kind) => {
    const rendered = render(type, need(kind));
    expect(payloadBytes(rendered.payload)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    const payload = rendered.payload as Record<string, string>;
    expect(payload.summary!.endsWith('…')).toBe(true);
    expect(payload.reason!.endsWith('…')).toBe(true);
    expect(Object.keys(payload).every(k => PAYLOAD_ALLOW_LIST[type]!.includes(k))).toBe(true);
    expect(payload).toMatchObject({ request_id: uuid, amount: '999999999999.99' });
  });

  it('the summary is clipped first: with realistic names only the summary is shortened, the reason stays whole', () => {
    const rendered = render('pos.cancel_approval_needed', need('CANCEL', { table_name: 'T4', counter_name: 'POS 1', requested_by_name: three(100) }));
    const payload = rendered.payload as Record<string, string>;
    expect(payloadBytes(payload)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(payload.summary!.endsWith('…')).toBe(true);
    expect(payload.reason).toBe(three(200));
    expect(payload.requested_by_name).toBe(three(100));
  });

  it('a payload that fits is unchanged', () => {
    const facts = need('DISCOUNT', { table_name: null, counter_name: 'POS 1', requested_by_name: 'Ali', summary: '10 % on the order', reason: 'Regular customer' });
    expect(render('pos.discount_approval_needed', facts).payload).toMatchObject({ summary: '10 % on the order', reason: 'Regular customer' });
  });

  it('pos.refund_cash_payout with every fact at its maximum in 3-byte characters fits (reason first)', () => {
    const facts = {
      refund_id: uuid, day_id: uuid, refund_number: 2147483647, bill_number: 2147483647, order_number: 2147483647,
      counter_name: three(120), refunded_by_name: three(120), approved_by_name: three(120), approval_request_number: 2147483647,
      parts: Array.from({ length: 5 }, () => ({ method_name: three(120), amount: '999999999999.99' })), cash_paid_out: '999999999999.99',
      reason: three(200),
    };
    const payload = render('pos.refund_cash_payout', facts).payload as Record<string, unknown>;
    expect(payloadBytes(payload)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect((payload.reason as string).endsWith('…')).toBe(true);
    expect(payload).toMatchObject({ refund_id: uuid, cash_paid_out: '999999999999.99' });
    // Realistic names (database limits: method 40, user 100, counter 40): only the reason is clipped.
    const real = render('pos.refund_cash_payout', {
      ...facts, counter_name: three(40), refunded_by_name: three(100), approved_by_name: three(100),
      parts: Array.from({ length: 5 }, () => ({ method_name: three(40), amount: '999999999999.99' })),
    }).payload as Record<string, unknown>;
    expect(payloadBytes(real)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(real.refunded_by_name).toBe(three(100));
    expect((real.parts as { method_name: string }[])[0]!.method_name).toBe(three(40));
  });

  it('clipBytes keeps whole characters and ends with "…"', () => {
    expect(clipBytes('abc', 100)).toBe('abc');
    const clipped = clipBytes(three(10), 14);
    expect(payloadBytes(clipped)).toBeLessThanOrEqual(14);
    expect(clipped).toBe(`${three(3)}…`);
  });
});
