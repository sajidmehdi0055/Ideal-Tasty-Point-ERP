import { gunzipSync, gzipSync } from 'node:zlib';
import Fastify from 'fastify';
import { staffLeftFacts } from '../../src/staff/domain/staff.js';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/errors.js';
import { rememberContexts, type AuthContext } from '../../src/auth/context.js';
import { INVENTORY_EVENTS, trimQuantity } from '../../src/inventory/domain/events.js';
import { decisionOutcome, linesNeedingApproval, linesReadyToSend } from '../../src/inventory/persistence/outbox-events.js';
import type { Requisition, RequisitionLine } from '../../src/inventory/domain/requisition.js';
import { registerActionAudit } from '../../src/notifications/api/action-audit.js';
import type { ActionRecord, NotificationRepository, StreamAuthenticator } from '../../src/notifications/application/ports.js';
import { NotificationStreamHub } from '../../src/notifications/application/stream-hub.js';
import { NotificationWorkerRunner } from '../../src/notifications/application/worker-runner.js';
import { formatEventId, parseEventId } from '../../src/notifications/domain/notification.js';
import {
  EVENT_DEFINITIONS, LINK_PATTERN, linkSchema, MAX_PAYLOAD_BYTES, PAYLOAD_ALLOW_LIST,
} from '../../src/notifications/domain/templates.js';
import { nodeId } from '../../src/platform/node.js';
import { lockScreenText } from '../../src/notifications/push/lock-screen.js';
import { creditApprovalNeededFacts, creditApprovalResolvedFacts } from '../../src/pos/domain/credit-events.js';
import { riderOverdueFacts, riderOverdueResolvedFacts } from '../../src/pos/domain/rider-events.js';
import { recipeChangeNeededFacts, recipeChangeResolvedFacts } from '../../src/inventory/domain/recipe-events.js';
import { supplierPaymentNeededFacts, supplierPaymentResolvedFacts } from '../../src/inventory/domain/supplier-ledger-events.js';
import { wastageNeededFacts, wastageResolvedFacts } from '../../src/inventory/domain/wastage-events.js';
import { adjustmentNeededFacts, adjustmentResolvedFacts } from '../../src/inventory/domain/stock-adjustment-events.js';
import {
  approvalNeededFacts as posApprovalNeededFacts, approvalResolvedFacts as posApprovalResolvedFacts, blacklistApprovalNeededFacts, dayClosedFacts, refundCashPayoutFacts,
  riderWrittenOffFacts,
} from '../../src/pos/domain/approval-events.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-10T03:10:01.120Z';

/** One valid facts object per Inventory event type (2.3: what the producers write). */
const SAMPLE_FACTS: Record<string, Record<string, unknown>> = {
  'requisition.approval_needed': {
    requisition_id: id(1), requisition_number: 'REQ-000042', kitchen_name: 'Upper Kitchen', created_by_name: 'Upper Kitchen Login', needed_by: null,
    waiting_lines: [{ line_id: id(2), item_code: 'ITM-000001', item_name: 'Chicken', requested_quantity: '12', unit: 'kg' },
      { line_id: id(3), item_code: 'ITM-000002', item_name: 'Mutton', requested_quantity: '5', unit: 'kg' }],
    waiting_count: 2,
  },
  'requisition.approval_resolved': { requisition_id: id(1), requisition_number: 'REQ-000042', outcome: 'APPROVED', by_name: 'Ali', at: AT },
  'requisition.ready_to_send': { requisition_id: id(1), requisition_number: 'REQ-000042', kitchen_name: 'Upper Kitchen', lines_ready: 3, needed_by: AT },
  'requisition.ready_resolved': { requisition_id: id(1), requisition_number: 'REQ-000042', outcome: 'SENT', by_name: 'Store', at: AT },
  'stock.went_negative': { item_id: id(4), item_code: 'ITM-000003', item_name: 'Chicken', location_id: id(5), location_name: 'Main Store', document_number: 'TRF-000311' },
  // Mahir 4.1 (contract 5.6): item only, no quantity or level.
  'stock.below_alert': { item_id: id(4), item_code: 'ITM-000003', item_name: 'Chicken' },
  'transfer.excess_received': {
    transfer_id: id(6), transfer_number: 'TRF-000311', from_name: 'Main Store', to_name: 'Upper Kitchen', received_by_name: 'Cook',
    lines: [{ item_name: 'Onion', sent_quantity: '3', received_quantity: '4', unit: 'kg' }], excess_line_count: 1,
  },
  'transfer.arrived': { transfer_id: id(6), transfer_number: 'TRF-000312', from_name: 'Main Store', to_name: 'Upper Kitchen', requisition_number: 'REQ-000042', line_count: 2 },
  'transfer.arrival_resolved': { transfer_id: id(6), transfer_number: 'TRF-000312', outcome: 'RECEIVED', by_name: 'Cook', at: AT },
  'count.submitted': { count_id: id(7), count_number: 'CNT-000007', location_name: 'Main Store', round: 1, line_count: 12, submitted_by_name: 'Keeper' },
  'count.review_resolved': { count_id: id(7), count_number: 'CNT-000007', outcome: 'FINALISED', by_name: 'Manager', at: AT },
  // POS-3 (pos-3-contract.md 9.2).
  'pos.credit_approval_needed': {
    request_id: id(8), request_number: 12, customer_name: 'Ali Traders', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 2',
    requested_by_name: 'Cashier One', bill_total: '1700.00', credit_amount: '1700.00', outstanding_before: '600.00', advance_before: '0.00',
    credit_limit: '1000.00', over_by: '1300.00', note: 'regular customer',
  },
  'pos.credit_approval_resolved': { request_id: id(8), request_number: 12, outcome: 'APPROVED', by_name: 'Imran', at: AT },
  // POS-4 (pos-4-contract.md 9.3).
  'pos.rider_overdue': {
    handover_id: id(10), rider_id: id(11), rider_name: 'Imran', order_number: 1043, token_no: 23, area_name: 'Gulberg', handed_by_name: 'Cashier One',
    handed_at: '2026-12-12T08:45:00.000000Z', due_at: '2026-12-12T09:30:00.000000Z',
  },
  'pos.rider_overdue_resolved': { handover_id: id(10), outcome: 'RECEIVED', by_name: 'Ali', at: AT, counter_name: 'POS 2' },
  // RCP-1 (rcp-1-prd-0-contract.md 10).
  'recipe.change_approval_needed': {
    version_id: id(12), target_kind: 'SIZE', item_name: 'Tikka Pizza', size_name: 'Large', version_no: 3, proposed_by_name: 'Kashif',
    proposed_role: 'MANAGER', lines_added: 2, lines_removed: 0, lines_changed: 1, change_note: 'More cheese 0.18 kg per owner taste',
  },
  'recipe.change_approval_resolved': { version_id: id(12), outcome: 'APPROVED', by_name: 'Imran', at: AT },
  // Mahir 4.4 (mahir-4.4-supplier-ledger-contract.md 5): no balance, no reason; the amount only in the payload.
  'supplier.payment_approval_needed': {
    payment_id: id(24), kind: 'PAYMENT', payment_number: 'SP-000012', supplier_name: 'Karachi Poultry', direction: 'TO_SUPPLIER', method: 'CASH',
    amount: '40000.00', written_by_name: 'Bilal', written_role: 'CASHIER',
  },
  'supplier.payment_approval_resolved': { payment_id: id(24), outcome: 'APPROVED', by_name: 'Imran', at: AT },
  // Mahir 5.5 (mahir-5.5-wastage-contract.md): no value, no note.
  'wastage.approval_needed': {
    wastage_id: id(14), wastage_number: 'WST-000007', kind: 'FOOD', item_name: 'Tikka Pizza', size_name: 'Large', quantity: '2', unit: 'plate',
    location_name: 'Pizza Kitchen', reason: 'BURNT', recorded_by_name: 'Kashif',
  },
  'wastage.approval_resolved': { wastage_id: id(14), outcome: 'REJECTED', by_name: 'Imran', at: AT },
  // Mahir 4.6 (mahir-4.6-adjustment-contract.md 1.6): no item, no quantity, no value, no note.
  'stock.adjustment_approval_needed': { adjustment_id: id(15), adjustment_number: 'ADJ-000012', location_name: 'Main Store', line_count: 3, written_by_name: 'Kashif' },
  'stock.adjustment_approval_resolved': { adjustment_id: id(15), outcome: 'APPROVED', by_name: 'Imran', at: AT },
  // POS-5 (pos-5-contract.md 11).
  'pos.discount_approval_needed': { request_id: id(20), request_number: 12, kind: 'DISCOUNT', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 2',
    requested_by_name: 'Ali', bill_number: null, summary: '10 % on the order', amount: '255.00', bill_total_before: '2550.00',
    bill_total_after: '2295.00', reason: 'Regular customer', unpaid_bill_printed: { printed_at: AT, total: '2550.00' } },
  'pos.discount_approval_resolved': { request_id: id(20), request_number: 12, outcome: 'APPROVED', by_name: 'Ahmed', at: AT },
  'pos.cancel_approval_needed': { request_id: id(20), request_number: 12, kind: 'CANCEL', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 2',
    requested_by_name: 'Ali', bill_number: null, summary: '10 % on the order', amount: '255.00', bill_total_before: '2550.00',
    bill_total_after: '2295.00', reason: 'Regular customer', unpaid_bill_printed: { printed_at: AT, total: '2550.00' } },
  'pos.cancel_approval_resolved': { request_id: id(20), request_number: 12, outcome: 'APPROVED', by_name: 'Ahmed', at: AT },
  'pos.refund_approval_needed': { request_id: id(20), request_number: 12, kind: 'REFUND', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 2',
    requested_by_name: 'Ali', bill_number: 1201, summary: '10 % on the order', amount: '255.00', bill_total_before: '2550.00',
    bill_total_after: '2295.00', reason: 'Regular customer', unpaid_bill_printed: null },
  'pos.refund_approval_resolved': { request_id: id(20), request_number: 12, outcome: 'APPROVED', by_name: 'Ahmed', at: AT },
  // Mahir 1.11 Amendment 1 (contract 13.4): no order, no money.
  'pos.blacklist_approval_needed': { request_id: id(24), request_number: 13, kind: 'BLACKLIST', customer_name: 'Sara Khan', requested_by_name: 'Ali',
    reason: 'Fake orders' },
  'pos.blacklist_approval_resolved': { request_id: id(24), request_number: 13, outcome: 'APPROVED', by_name: 'Ahmed', at: AT },
  'pos.day_closed': { day_id: id(21), business_date: '2026-12-13', closed_by_name: 'Ahmed', closed_at: AT },
  'pos.rider_written_off': { writeoff_id: id(22), writeoff_number: 3, rider_name: 'Imran', written_by_name: 'Ahmed', orders_count: 2, total: '1150.00',
    before_due_confirmed: false, reason: 'Never came back' },
  'pos.refund_cash_payout': { refund_id: id(23), day_id: id(21), refund_number: 12, bill_number: 1201, order_number: 1043, counter_name: 'POS 1',
    refunded_by_name: 'Ahmed', approved_by_name: null, approval_request_number: null, parts: [{ method_name: 'Card', amount: '850.00' }],
    cash_paid_out: '850.00', reason: 'Customer returned the pizza' },
  'staff.left_login_open': { staff_id: id(25), name: 'Ali Raza', left_on: '2026-12-31', by_name: 'Kashif' },
};
/** The POS facts schemas, by event type. */
const POS_EVENTS: Record<string, { facts: { safeParse: (v: unknown) => { success: boolean } } }> = {
  'pos.credit_approval_needed': { facts: creditApprovalNeededFacts },
  'pos.credit_approval_resolved': { facts: creditApprovalResolvedFacts },
  'pos.rider_overdue': { facts: riderOverdueFacts },
  'pos.rider_overdue_resolved': { facts: riderOverdueResolvedFacts },
  // RCP-1 recipe events (Inventory facts outside INVENTORY_EVENTS: their producer is the recipe repository).
  'recipe.change_approval_needed': { facts: recipeChangeNeededFacts },
  'recipe.change_approval_resolved': { facts: recipeChangeResolvedFacts },
  // Mahir 4.4 supplier payment events (producer: the supplier ledger repository).
  'supplier.payment_approval_needed': { facts: supplierPaymentNeededFacts },
  'supplier.payment_approval_resolved': { facts: supplierPaymentResolvedFacts },
  // Mahir 5.5 wastage events (producer: the wastage repository).
  'wastage.approval_needed': { facts: wastageNeededFacts },
  'wastage.approval_resolved': { facts: wastageResolvedFacts },
  // Mahir 4.6 stock adjustment events (producer: the stock adjustment repository).
  'stock.adjustment_approval_needed': { facts: adjustmentNeededFacts },
  'stock.adjustment_approval_resolved': { facts: adjustmentResolvedFacts },
  'pos.discount_approval_needed': { facts: posApprovalNeededFacts },
  'pos.discount_approval_resolved': { facts: posApprovalResolvedFacts },
  'pos.cancel_approval_needed': { facts: posApprovalNeededFacts },
  'pos.cancel_approval_resolved': { facts: posApprovalResolvedFacts },
  'pos.refund_approval_needed': { facts: posApprovalNeededFacts },
  'pos.refund_approval_resolved': { facts: posApprovalResolvedFacts },
  'pos.blacklist_approval_needed': { facts: blacklistApprovalNeededFacts },
  'pos.blacklist_approval_resolved': { facts: posApprovalResolvedFacts },
  'pos.day_closed': { facts: dayClosedFacts },
  'pos.rider_written_off': { facts: riderWrittenOffFacts },
  'pos.refund_cash_payout': { facts: refundCashPayoutFacts },
  'staff.left_login_open': { facts: staffLeftFacts },
};

function keysOf(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap(v => keysOf(v, prefix)))];
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [`${prefix}${k}`, ...keysOf(v, `${prefix}${k}.`)]);
  }
  return [];
}

describe('P1a event and template rules (2.3, 6.1)', () => {
  it('every Inventory event type has a notification definition, and every schema refuses unknown keys such as a balance', () => {
    expect(Object.keys(EVENT_DEFINITIONS).sort()).toEqual([...Object.keys(INVENTORY_EVENTS), ...Object.keys(POS_EVENTS)].sort());
    for (const [type, definition] of [...Object.entries(INVENTORY_EVENTS), ...Object.entries(POS_EVENTS)]) {
      expect(definition.facts.safeParse(SAMPLE_FACTS[type]).success).toBe(true);
      for (const extra of ['balance_after', 'current_balance', 'book_quantity', 'counted_quantity', 'difference_quantity']) {
        expect({ type, extra, ok: definition.facts.safeParse({ ...SAMPLE_FACTS[type], [extra]: '1' }).success }).toEqual({ type, extra, ok: false });
      }
    }
  });

  it('each template only puts allow-listed keys in the payload; titles, bodies and links obey the limits', () => {
    for (const [type, definition] of Object.entries(EVENT_DEFINITIONS)) {
      if (definition.role === 'RESOLVE') {
        expect(definition.resolution(SAMPLE_FACTS[type])).toEqual({ outcome: expect.any(String), by_name: expect.any(String), at: AT,
          ...(type === 'pos.rider_overdue_resolved' ? { counter_name: 'POS 2' } : {}) });
        expect(EVENT_DEFINITIONS[definition.resolves]?.role).toBe('NEED');
        continue;
      }
      const rendered = definition.render(SAMPLE_FACTS[type]);
      const allowed = new Set(PAYLOAD_ALLOW_LIST[type]);
      expect({ type, extra: keysOf(rendered.payload).filter(k => !allowed.has(k)) }).toEqual({ type, extra: [] });
      expect(rendered.title.length).toBeGreaterThan(0);
      expect(rendered.title.length).toBeLessThanOrEqual(120);
      expect(rendered.body.length).toBeLessThanOrEqual(400);
      expect(rendered.link).toMatch(LINK_PATTERN);
      expect(Buffer.byteLength(JSON.stringify(rendered.payload))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    }
  });

  it('texts are short and lock-screen safe (NQ-4); only approval_needed has buttons', () => {
    const approval = EVENT_DEFINITIONS['requisition.approval_needed']!;
    if (approval.role === 'RESOLVE') throw new Error('unexpected');
    const rendered = approval.render(SAMPLE_FACTS['requisition.approval_needed']);
    expect(rendered).toMatchObject({
      title: 'Approval needed: REQ-000042 (Upper Kitchen)', body: '2 items waiting · by Upper Kitchen Login',
      link: `/stock/demands/${id(1)}`, actions: ['APPROVE', 'REJECT'],
    });
    expect(rendered.title + rendered.body).not.toMatch(/Chicken|12/);
    for (const [type, d] of Object.entries(EVENT_DEFINITIONS)) {
      // POS-5 (pos-5-contract.md 11): the three approval requests have Approve / Reject (in the app) too.
      if (d.role !== 'RESOLVE' && type !== 'requisition.approval_needed' && type !== 'pos.credit_approval_needed' && type !== 'recipe.change_approval_needed'
        && !['pos.discount_approval_needed', 'pos.cancel_approval_needed', 'pos.refund_approval_needed', 'pos.blacklist_approval_needed'].includes(type)) {
        expect(d.render(SAMPLE_FACTS[type]).actions).toEqual([]);
      }
    }
    expect((EVENT_DEFINITIONS['transfer.arrived'] as { kitchenOnly: boolean }).kitchenOnly).toBe(true);
  });

  it('RCP-1 recipe change (10, RP-16): Owners only, no quantity / cost / note in title, body, lock screen or resolve; the note only in the payload', () => {
    const need = EVENT_DEFINITIONS['recipe.change_approval_needed']!;
    if (need.role === 'RESOLVE') throw new Error('unexpected');
    expect(need).toMatchObject({ requiredPermission: 'recipe.approve', kind: 'ACTION', kitchenOnly: false });
    const facts = SAMPLE_FACTS['recipe.change_approval_needed']!;
    const rendered = need.render(facts);
    expect(rendered).toEqual({
      title: 'Recipe change: Tikka Pizza · Large', body: 'v3 by Kashif (Manager) · 2 added, 1 changed',
      payload: facts, link: `/stock/recipe-approvals?open=${id(12)}`, actions: ['APPROVE', 'REJECT'],
    });
    expect(rendered.title + rendered.body).not.toMatch(/cheese|0\.18|kg/);
    expect(PAYLOAD_ALLOW_LIST['recipe.change_approval_needed']).toContain('change_note');
    for (const [type, list] of Object.entries(PAYLOAD_ALLOW_LIST)) if (type !== 'recipe.change_approval_needed') expect(list).not.toContain('change_note');
    const lock = lockScreenText({ id: id(13), event_type: 'recipe.change_approval_needed', kind: 'ACTION', link: rendered.link, actions: rendered.actions,
      change_seq: '1', payload: rendered.payload });
    expect(lock).toEqual({ title: 'Recipe change waiting', body: 'Tikka Pizza · Large' });
    const resolve = EVENT_DEFINITIONS['recipe.change_approval_resolved']!;
    if (resolve.role !== 'RESOLVE') throw new Error('unexpected');
    expect(resolve.resolution(SAMPLE_FACTS['recipe.change_approval_resolved'])).toEqual({ outcome: 'APPROVED', by_name: 'Imran', at: AT });
    expect(recipeChangeResolvedFacts.safeParse({ ...SAMPLE_FACTS['recipe.change_approval_resolved'], change_note: 'x y z' }).success).toBe(false);
    for (const outcome of ['REJECTED', 'WITHDRAWN']) {
      expect(recipeChangeResolvedFacts.safeParse({ ...SAMPLE_FACTS['recipe.change_approval_resolved'], outcome }).success).toBe(true);
    }
    // The facts schema re-applies the text rules to the note (RP-16 condition 2).
    for (const bad of [0x202e, 0x2028, 0x2800, 0x07, 0x061c].map(code => `More ${String.fromCodePoint(code)} cheese`)) {
      expect(recipeChangeNeededFacts.safeParse({ ...facts, change_note: bad }).success).toBe(false);
    }
    expect(recipeChangeNeededFacts.safeParse({ ...facts, change_note: ' padded ' }).success).toBe(false);
    expect(recipeChangeNeededFacts.safeParse({ ...facts, change_note: `zyada ${String.fromCodePoint(0x200c, 0x200f)}paneer` }).success).toBe(true);
    expect(recipeChangeNeededFacts.safeParse({ ...facts, change_note: null }).success).toBe(true);
    expect(recipeChangeNeededFacts.safeParse({ ...facts, quantity: '0.18' }).success).toBe(false);
    expect(recipeChangeNeededFacts.safeParse({ ...facts, cost: '43.50' }).success).toBe(false);
  });

  it('Mahir 11.5 "left, login still open": to users.manage holders, no phone anywhere, a long name keeps what to do', () => {
    const need = EVENT_DEFINITIONS['staff.left_login_open']!;
    if (need.role === 'RESOLVE') throw new Error('unexpected');
    expect(need).toMatchObject({ requiredPermission: 'users.manage', kind: 'INFO' });
    const facts = SAMPLE_FACTS['staff.left_login_open']!;
    const rendered = need.render(facts);
    expect(rendered).toEqual({ title: 'Ali Raza chhor gaya, login band karein', body: 'Manager ne likha, 31 Dec 2026', payload: facts, link: `/admin/staff?open=${id(25)}`, actions: [] });
    expect(need.render({ ...facts, name: 'x'.repeat(100) }).title).toMatch(/^x+… chhor gaya, login band karein$/);
    expect(lockScreenText({ id: id(13), event_type: 'staff.left_login_open', kind: 'INFO', link: rendered.link, actions: [], change_seq: '1', payload: rendered.payload }))
      .toEqual({ title: 'Login band karein', body: 'Ali Raza chhor gaya' });
    expect(staffLeftFacts.safeParse({ ...facts, phone: '0300-0000101' }).success).toBe(false);
  });

  it('POS-3 credit approval (9.2, O-10): title and body without amounts, payload with them, Approve / Reject; resolve facts outcome and who only', () => {
    const need = EVENT_DEFINITIONS['pos.credit_approval_needed']!;
    if (need.role === 'RESOLVE') throw new Error('unexpected');
    const rendered = need.render(SAMPLE_FACTS['pos.credit_approval_needed']);
    expect(rendered).toMatchObject({
      title: 'Credit approval: CR-12', body: 'Ali Traders · Token 23 · Cashier One at POS 2', link: `/pos/credit-approvals?open=${id(8)}`,
      actions: ['APPROVE', 'REJECT'],
    });
    expect(rendered.title + rendered.body).not.toMatch(/1700|1,700|600|1000|1300/);
    expect(rendered.payload).toMatchObject({ bill_total: '1700.00', credit_amount: '1700.00', outstanding_before: '600.00', over_by: '1300.00' });
    expect(need.requiredPermission).toBe('pos.credit.approve');
    const resolveKeys = Object.keys((creditApprovalResolvedFacts as unknown as { shape: Record<string, unknown> }).shape).sort();
    expect(resolveKeys).toEqual(['at', 'by_name', 'outcome', 'request_id', 'request_number']);
    for (const extra of ['credit_amount', 'customer_name', 'bill_total']) {
      expect(creditApprovalResolvedFacts.safeParse({ ...SAMPLE_FACTS['pos.credit_approval_resolved'], [extra]: '1' }).success).toBe(false);
    }
    const lock = lockScreenText({ id: id(9), event_type: 'pos.credit_approval_needed', kind: 'ACTION', link: rendered.link, actions: rendered.actions,
      change_seq: '1', payload: rendered.payload });
    expect(lock).toEqual({ title: 'Credit approval needed', body: 'CR-12 at POS 2' });
  });

  it('Mahir 1.11 Amendment 1: a Cashier\'s blacklist waits for customer.credit.manage; the lock screen has no name or reason', () => {
    const need = EVENT_DEFINITIONS['pos.blacklist_approval_needed']!;
    if (need.role === 'RESOLVE') throw new Error('unexpected');
    expect([need.kind, need.requiredPermission]).toEqual(['ACTION', 'customer.credit.manage']);
    const rendered = need.render(SAMPLE_FACTS['pos.blacklist_approval_needed']);
    expect(rendered).toMatchObject({ title: 'Blacklist approval: AR-13', body: 'Sara Khan · asked by Ali', actions: ['APPROVE', 'REJECT'],
      link: `/pos/approvals?open=${id(24)}`, payload: { kind: 'BLACKLIST', customer_name: 'Sara Khan', reason: 'Fake orders' } });
    const lock = lockScreenText({ id: id(24), event_type: 'pos.blacklist_approval_needed', kind: 'ACTION', link: rendered.link, actions: rendered.actions,
      change_seq: '1', payload: rendered.payload });
    expect(lock).toEqual({ title: 'Blacklist approval waiting', body: 'AR-13' });
    expect(EVENT_DEFINITIONS['pos.blacklist_approval_resolved']).toMatchObject({ role: 'RESOLVE', resolves: 'pos.blacklist_approval_needed' });
  });

  it('POS-4 "rider late" (9.3, O-18): INFO to pos.rider.alert, no amount, no customer, no buttons; lock screen short', () => {
    const need = EVENT_DEFINITIONS['pos.rider_overdue']!;
    if (need.role === 'RESOLVE') throw new Error('unexpected');
    expect([need.kind, need.requiredPermission, need.kitchenOnly]).toEqual(['INFO', 'pos.rider.alert', false]);
    const rendered = need.render(SAMPLE_FACTS['pos.rider_overdue']);
    // 09:30 UTC is 14:30 in Pakistan.
    expect(rendered).toMatchObject({
      title: 'Rider late: Imran', body: 'Order #1043 (token 23) · Gulberg · due 14:30', link: `/pos/riders?rider=${id(11)}`, actions: [],
    });
    for (const extra of ['amount_due', 'customer_name', 'customer_phone', 'delivery_address']) {
      expect(riderOverdueFacts.safeParse({ ...SAMPLE_FACTS['pos.rider_overdue'], [extra]: '1' }).success).toBe(false);
    }
    expect(Object.keys((riderOverdueResolvedFacts as unknown as { shape: Record<string, unknown> }).shape).sort())
      .toEqual(['at', 'by_name', 'counter_name', 'handover_id', 'outcome']);
    for (const extra of ['amount', 'customer_name']) {
      expect(riderOverdueResolvedFacts.safeParse({ ...SAMPLE_FACTS['pos.rider_overdue_resolved'], [extra]: '1' }).success).toBe(false);
    }
    const lock = lockScreenText({ id: id(9), event_type: 'pos.rider_overdue', kind: 'INFO', link: rendered.link, actions: [], change_seq: '1', payload: rendered.payload });
    expect(lock).toEqual({ title: 'Rider late', body: 'Imran · order #1043' });
  });

  it('more than 10 waiting lines, or a payload over the limit, gives "Open" only (no buttons)', () => {
    const approval = EVENT_DEFINITIONS['requisition.approval_needed']!;
    if (approval.role === 'RESOLVE') throw new Error('unexpected');
    const base = SAMPLE_FACTS['requisition.approval_needed']!;
    expect(approval.render({ ...base, waiting_count: 11 }).actions).toEqual([]);
    const longLines = Array.from({ length: 10 }, (_, i) => ({ line_id: id(100 + i), item_code: `ITM-${String(i).padStart(6, '0')}`,
      item_name: 'X'.repeat(120), requested_quantity: '123456789012.123456', unit: 'U'.repeat(40) }));
    const big = approval.render({ ...base, waiting_lines: longLines, waiting_count: 10 });
    expect(Buffer.byteLength(JSON.stringify(big.payload))).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    expect(big.actions).toEqual([]);
  });

  it('links: only in-app paths (2.2)', () => {
    for (const bad of ['//evil.example', '/\\evil', 'https://evil.example/', '/a b', 'javascript:alert(1)', 'stock', '/a@b', '/%2F%2Fevil']) {
      expect({ bad, ok: linkSchema.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
    for (const good of ['/stock/demands/abc', '/transfers?open=abc', '/stock/negative']) expect(linkSchema.safeParse(good).success).toBe(true);
  });

  it('SSE ids are v1:<node>:<seq>; anything else is not a v1 id', () => {
    expect(formatEventId('main', 42)).toBe('v1:main:42');
    expect(parseEventId('v1:main:42')).toEqual({ node: 'main', seq: 42 });
    for (const bad of [undefined, '', '42', 'v2:main:42:1', 'v1:main:-1', 'v1:ma in:4']) expect(parseEventId(bad)).toBeNull();
  });

  it('NODE_ID defaults to main and must be a short safe name', () => {
    expect(nodeId({})).toBe('main');
    expect(nodeId({ NODE_ID: 'local-1' })).toBe('local-1');
    expect(() => nodeId({ NODE_ID: 'bad node' })).toThrow(/NODE_ID/);
  });

  it('producer helpers: what needs approval, what can be sent, the decide outcome, quantities', () => {
    const line = (over: Partial<RequisitionLine>): RequisitionLine => ({
      id: id(Math.floor(Math.random() * 1e6)), line_no: 1, item_id: id(9), item_code: 'ITM-000001', item_name: 'X', base_uom: 'kg',
      requested_quantity: '1', note: null, approval_state: 'WAITING', approved_quantity: null, decision_reason: null, decided_by: null,
      decided_by_name: null, decided_at: null, decided_via: null, allowed_quantity: '0', sent_quantity: '0', closed_quantity: '0', closed: false,
      close_reason: null, can_send_quantity: '0.000000', open_quantity: '1', ...over,
    });
    const demand = (status: Requisition['status'], lines: RequisitionLine[]) => ({ status, lines }) as unknown as Requisition;
    const lines = [line({}), line({ closed: true }), line({ approval_state: 'APPROVED', can_send_quantity: '2.500000' })];
    expect(linesNeedingApproval(demand('OPEN', lines))).toHaveLength(1);
    expect(linesNeedingApproval(demand('CANCELLED', lines))).toHaveLength(0);
    expect(linesReadyToSend(demand('PARTLY_SENT', lines))).toHaveLength(1);
    expect(linesNeedingApproval(null)).toEqual([]);
    expect(decisionOutcome([{ decision: 'APPROVE' }, { decision: 'APPROVE' }])).toBe('APPROVED');
    expect(decisionOutcome([{ decision: 'REJECT' }])).toBe('REJECTED');
    expect(decisionOutcome([{ decision: 'APPROVE' }, { decision: 'REJECT' }])).toBe('MIXED');
    expect(trimQuantity('12.000000')).toBe('12');
    expect(trimQuantity('12.500000')).toBe('12.5');
    expect(trimQuantity('0.000000')).toBe('0');
  });
});

const context: AuthContext = { userId: id(50), role: 'MANAGER', branchId: 'branch-main', permissions: new Set(['requisition.approve']) };

function fakeRepository(over: Partial<NotificationRepository> = {}): NotificationRepository {
  return {
    list: vi.fn(), get: vi.fn(), markRead: vi.fn(), markDelivered: vi.fn(),
    summary: vi.fn(async () => ({ lastSeq: 7, unreadCount: 2, actionCount: 1 })),
    changesSince: vi.fn(async () => []),
    recordAction: vi.fn(async () => 'WRITTEN' as const),
    ...over,
  };
}

/** A stream whose access token has already expired: the hub answers hello (+ catch-up), then reauth, and ends. */
function streamApp(repository: NotificationRepository, auth: Partial<StreamAuthenticator> = {}, compress = false) {
  const app = Fastify();
  if (compress) {
    // Like the ADR-0021 compression hook of perf/batch-1: compresses every body it is given.
    app.addHook('onSend', async (_request, reply, payload) => {
      if (typeof payload !== 'string') return payload;
      reply.header('content-encoding', 'gzip');
      return gzipSync(payload);
    });
  }
  const hub = new NotificationStreamHub(repository, {
    open: async () => ({ context, sessionId: null, expiresAt: new Date(Date.now() + 30) }),
    recheck: async () => context,
    ...auth,
  }, { node: 'main', recheckMs: 10, pollMs: 1000, pingMs: 1000 });
  app.get('/stream', (request, reply) => hub.handle(request, reply));
  app.get('/json', async () => ({ big: 'x'.repeat(2000) }));
  return { app, hub };
}

function frames(body: string) {
  return body.split('\n\n').filter(Boolean).filter(f => !f.startsWith(':')).map((frame) => {
    const fields = Object.fromEntries(frame.split('\n').map(l => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)]));
    return { id: fields.id, event: fields.event, data: JSON.parse(fields.data ?? '{}') };
  });
}

describe('P1a notification stream hub (3.1)', () => {
  it('sends hello first, then the caller\'s changes after Last-Event-ID in order, skipping hidden rows, then reauth at token expiry', async () => {
    const notification = (seq: number) => ({ id: id(seq), seq, title: `n${seq}` }) as never;
    const repository = fakeRepository({
      changesSince: vi.fn(async (_viewer, seq: number) => (seq === 4 ? [
        { seq: 5, notification: notification(5) }, { seq: 6, notification: null }, { seq: 7, notification: notification(7) },
      ] : [])),
    });
    const { app } = streamApp(repository);
    const response = await app.inject({ method: 'GET', url: '/stream', headers: { 'last-event-id': 'v1:main:4' } });
    expect(response.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(response.headers['cache-control']).toBe('no-cache, no-transform');
    expect(response.headers['x-accel-buffering']).toBe('no');
    const got = frames(response.body);
    expect(got.map(f => f.event)).toEqual(['hello', 'notification', 'notification', 'reauth']);
    expect(got[0]!.data).toEqual({ node: 'main', last_seq: 7, unread_count: 2, action_count: 1 });
    expect(got.slice(1, 3).map(f => f.id)).toEqual(['v1:main:5', 'v1:main:7']);
    expect(vi.mocked(repository.changesSince).mock.calls[0]![0]).toMatchObject({ userId: context.userId, permissions: ['requisition.approve'] });
    await app.close();
  });

  it('answers reset for an id of another node, a malformed id, or a gap of more than 200 changes', async () => {
    for (const lastId of ['v1:cloud:3', 'garbage', 'v1:main:9']) {
      const { app } = streamApp(fakeRepository({ summary: vi.fn(async () => ({ lastSeq: lastId === 'v1:main:9' ? 500 : 7, unreadCount: 0, actionCount: 0 })) }));
      const response = await app.inject({ method: 'GET', url: '/stream', headers: { 'last-event-id': lastId } });
      expect({ lastId, events: frames(response.body).map(f => f.event) }).toEqual({ lastId, events: ['hello', 'reset', 'reauth'] });
      await app.close();
    }
  });

  it('closes with revoked when the session re-check fails', async () => {
    const { app } = streamApp(fakeRepository(), {
      open: async () => ({ context, sessionId: 's', expiresAt: new Date(Date.now() + 60_000) }),
      recheck: async () => null,
    });
    const response = await app.inject({ method: 'GET', url: '/stream' });
    expect(frames(response.body).map(f => f.event)).toEqual(['hello', 'revoked']);
    await app.close();
  });

  it('refuses before streaming when the caller is not authenticated', async () => {
    const { app } = streamApp(fakeRepository(), { open: async () => { throw new AppError(401, 'UNAUTHENTICATED', 'no'); } });
    app.setErrorHandler((error, _request, reply) => reply.code((error as AppError).status).send({ error: (error as AppError).code }));
    const response = await app.inject({ method: 'GET', url: '/stream' });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'UNAUTHENTICATED' });
    await app.close();
  });

  it('a response-compression onSend hook never touches the stream (hijacked), while it still compresses JSON', async () => {
    const { app } = streamApp(fakeRepository(), {}, true);
    const stream = await app.inject({ method: 'GET', url: '/stream', headers: { 'accept-encoding': 'gzip, br' } });
    expect(stream.headers['content-encoding']).toBeUndefined();
    expect(stream.body.startsWith('event: hello\n')).toBe(true);
    const json = await app.inject({ method: 'GET', url: '/json', headers: { 'accept-encoding': 'gzip' } });
    expect(json.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(json.rawPayload).toString()).big).toHaveLength(2000);
    await app.close();
  });

  it('keeps at most 5 streams per user (the oldest is closed) and refuses over the process limit', async () => {
    const repository = fakeRepository();
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context, sessionId: null, expiresAt: new Date(Date.now() + 60_000) }), recheck: async () => context,
    }, { node: 'main', maxStreams: 6, pingMs: 60_000 });
    const app = Fastify();
    app.get('/stream', (request, reply) => hub.handle(request, reply));
    app.setErrorHandler((error, _request, reply) => reply.code((error as AppError).status).send({ error: (error as AppError).code }));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/stream`;
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    const responses = [];
    for (const c of controllers) responses.push(await fetch(url, { signal: c.signal }));
    await new Promise(r => setTimeout(r, 50));
    expect(hub.openStreams).toBe(5);
    expect((await responses[0]!.text()).startsWith('event: hello')).toBe(true);
    hub.closeAll();
    expect(hub.openStreams).toBe(0);
    controllers.forEach(c => c.abort());
    await app.close();
  });
});

describe('P1a action link on the decisions route (4.2)', () => {
  function decisionsApp(answer: () => unknown, callerContext: AuthContext | null = context) {
    const app = Fastify({ logger: false });
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) return reply.code(error.status).send({ error: error.code });
      return reply.code(500).send({ error: 'INTERNAL_ERROR' });
    });
    const records: ActionRecord[] = [];
    const repository = fakeRepository({ recordAction: vi.fn(async (r: ActionRecord) => { records.push(r); return 'WRITTEN' as const; }) });
    // As in buildApp: the route authenticates through the remembering provider; the hook reads what it got.
    const lookups = vi.fn(async () => callerContext);
    const remembered = rememberContexts(lookups);
    registerActionAudit(app, repository, remembered.contextOf);
    app.post('/api/inventory/requisitions/:id/decisions', async (request) => { await remembered.provider(request); return answer(); });
    app.post('/api/inventory/requisitions/:id/send', async () => ({ ok: true }));
    return { app, records, repository, lookups };
  }
  const notificationId = id(77);
  const demandId = id(78);
  const post = (app: ReturnType<typeof Fastify>, headers: Record<string, string>, decision = 'APPROVE', url = `/api/inventory/requisitions/${demandId}/decisions`) =>
    app.inject({ method: 'POST', url, headers, payload: { lines: [{ line_id: id(1), decision }] } });
  const link = { 'x-notification-id': notificationId, 'x-notification-channel': 'CENTRE' };

  it('maps 2xx to APPLIED, the four "already handled" codes to ALREADY_DONE and any other 4xx to REFUSED', async () => {
    const cases: [() => unknown, string, number, string | null][] = [
      [() => ({ ok: true }), 'APPLIED', 200, null],
      ...['ALREADY_DECIDED', 'LINE_ALREADY_CLOSED', 'APPROVAL_NOT_NEEDED', 'REQUISITION_STATUS_CONFLICT'].map(code =>
        [() => { throw new AppError(409, code, 'x'); }, 'ALREADY_DONE', 409, code] as [() => unknown, string, number, string]),
      [() => { throw new AppError(403, 'FORBIDDEN', 'x'); }, 'REFUSED', 403, 'FORBIDDEN'],
      [() => { throw new AppError(404, 'REQUISITION_NOT_FOUND', 'x'); }, 'REFUSED', 404, 'REQUISITION_NOT_FOUND'],
    ];
    for (const [answer, outcome, status, code] of cases) {
      const { app, records } = decisionsApp(answer);
      const response = await post(app, link);
      expect(response.statusCode).toBe(status);
      await new Promise(r => setTimeout(r, 10));
      expect(records).toEqual([{ notificationId, userId: context.userId, role: 'MANAGER', action: 'APPROVE', channel: 'CENTRE',
        entityType: 'REQUISITION', entityId: demandId, outcome, httpStatus: status, errorCode: code }]);
      await app.close();
    }
  });

  it('reuses the route\'s own auth context: the provider is asked once per request, never again by the hook', async () => {
    const { app, records, lookups } = decisionsApp(() => ({ ok: true }));
    await post(app, link);
    await new Promise(r => setTimeout(r, 10));
    expect(records).toHaveLength(1);
    expect(lookups).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('ignores calls without the headers, with a malformed id or channel, mixed decisions, other routes, or no caller; never changes the answer', async () => {
    const { app, records } = decisionsApp(() => ({ ok: true }));
    expect((await post(app, {})).statusCode).toBe(200);
    expect((await post(app, { ...link, 'x-notification-id': 'nope' })).statusCode).toBe(200);
    expect((await post(app, { ...link, 'x-notification-channel': 'LOCK_SCREEN' })).statusCode).toBe(200);
    expect((await post(app, link, 'MAYBE')).statusCode).toBe(200);
    expect((await post(app, link, 'APPROVE', `/api/inventory/requisitions/${demandId}/send`)).statusCode).toBe(200);
    await new Promise(r => setTimeout(r, 10));
    expect(records).toEqual([]);
    await app.close();
    const anonymous = decisionsApp(() => ({ ok: true }), null);
    await post(anonymous.app, link);
    await new Promise(r => setTimeout(r, 10));
    expect(anonymous.records).toEqual([]);
    await anonymous.app.close();
  });

  it('a failure to write the row does not change the business response', async () => {
    const { app, repository } = decisionsApp(() => ({ ok: true }));
    vi.mocked(repository.recordAction).mockRejectedValue(new Error('db down'));
    const response = await post(app, link);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    await app.close();
  });
});

describe('P1a worker runner (5.3)', () => {
  it('drains until no event is due, coalesces wake-ups during a drain, and stops cleanly', async () => {
    let due = 3;
    const processOne = vi.fn(async () => {
      await new Promise(r => setTimeout(r, 2));
      if (due === 0) return false;
      due -= 1;
      return true;
    });
    const runner = new NotificationWorkerRunner({ processOne }, { error: vi.fn() }, 60_000);
    runner.start();
    runner.wake();
    runner.wake();
    await runner.idle();
    expect(due).toBe(0);
    due = 2;
    runner.wake();
    await runner.idle();
    expect(due).toBe(0);
    await runner.stop();
    due = 5;
    runner.wake();
    await runner.idle();
    expect(due).toBe(5);
  });

  it('logs and keeps running when a drain throws', async () => {
    const error = vi.fn();
    let calls = 0;
    const runner = new NotificationWorkerRunner({ processOne: async () => { calls += 1; if (calls === 1) throw new Error('boom'); return false; } }, { error }, 60_000);
    runner.start();
    await runner.idle();
    expect(error).toHaveBeenCalledWith({ errorName: 'Error' }, 'NOTIFICATION_WORKER_FAILED');
    runner.wake();
    await runner.idle();
    expect(calls).toBe(2);
    await runner.stop();
  });
});
