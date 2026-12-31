import { z } from 'zod';
import {
  approvalNeededFacts, arrivalResolvedFacts, approvalResolvedFacts, countSubmittedFacts, excessReceivedFacts, readyResolvedFacts,
  readyToSendFacts, reviewResolvedFacts, transferArrivedFacts, wentNegativeFacts, belowAlertFacts,
} from '../../inventory/domain/events.js';
import { creditApprovalNeededFacts, creditApprovalResolvedFacts, creditRequestLabel } from '../../pos/domain/credit-events.js';
import { localClock, riderOverdueFacts, riderOverdueResolvedFacts } from '../../pos/domain/rider-events.js';
import { recipeChangeNeededFacts, recipeChangeResolvedFacts } from '../../inventory/domain/recipe-events.js';
import { WASTAGE_REASON_LABEL, wastageNeededFacts, wastageResolvedFacts } from '../../inventory/domain/wastage-events.js';
import { ADJUSTMENT_DECIDER_ROLES } from '../../inventory/domain/stock-adjustment.js';
import { adjustmentNeededFacts, adjustmentResolvedFacts } from '../../inventory/domain/stock-adjustment-events.js';
import { supplierPaymentNeededFacts, supplierPaymentResolvedFacts } from '../../inventory/domain/supplier-ledger-events.js';
import { roleLabel } from '../../inventory/domain/recipe.js';
import {
  approvalNeededFacts as posApprovalNeededFacts, approvalRequestLabel, approvalResolvedFacts as posApprovalResolvedFacts, blacklistApprovalNeededFacts,
  dayClosedFacts,
  refundCashPayoutFacts, riderWrittenOffFacts,
} from '../../pos/domain/approval-events.js';
import { staffLeftFacts } from '../../staff/domain/staff.js';

/**
 * Event types the Notifications module consumes, with their recipients, kind,
 * buttons and texts (P1 notifications design 6.1, owner NQ-1, NQ-4). Every
 * text is built here from the event's facts (2.3: never balances); the module
 * never reads Inventory tables. Titles and bodies are short and safe for a
 * lock screen (NQ-4); the in-app panel may show the payload too.
 */

/** In-app path only (2.2): exactly one leading slash and a fixed character class. Same rule as the database CHECK. */
export const LINK_PATTERN = /^\/(?!\/)[A-Za-z0-9/_?=&.-]*$/;
export const linkSchema = z.string().max(500).regex(LINK_PATTERN, 'link must be an in-app path');

export type NotificationKind = 'ACTION' | 'INFO';
export type NotificationAction = 'APPROVE' | 'REJECT';

export interface Rendered {
  title: string;
  body: string;
  payload: Record<string, unknown>;
  link: string;
  actions: NotificationAction[];
}

interface NeedDefinition {
  role: 'NEED' | 'INFO';
  kind: NotificationKind;
  /** Recipients hold this code at processing time; re-checked on every read and delivery (2.4). */
  requiredPermission: string;
  /** Only users with the Kitchen role whose kitchen set holds the event's location (transfer.arrived). */
  kitchenOnly: boolean;
  /**
   * Mahir 4.6: only holders whose login role (the base role of a custom role) is one of these, at selection and again at
   * push delivery; absent = every holder. For approvals that the API and the database accept from these roles only.
   */
  recipientRoles?: readonly string[];
  render: (facts: unknown) => Rendered;
}

interface ResolveDefinition {
  role: 'RESOLVE';
  /** The need event type this one resolves (2.6). */
  resolves: string;
  resolution: (facts: unknown) => Resolution;
}

/** POS-4 (pos-4-contract.md 19.2 item 16): a "rider late" resolution also names the receiving POS (`counter_name`). */
export interface Resolution { outcome: string; by_name: string | null; at: string; counter_name?: string | null }

export type EventDefinition = NeedDefinition | ResolveDefinition;

export const MAX_TITLE = 120;
export const MAX_BODY = 400;
export const MAX_PAYLOAD_BYTES = 2048;
/** More waiting lines than this → no buttons, "Open" only (6.1). */
export const MAX_ACTION_LINES = 10;

const clip = (value: string, max: number) => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);
const items = (n: number) => `${n} item${n === 1 ? '' : 's'}`;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * The length in bytes of a payload as the notification CHECK measures it (octet_length(payload::text)): JSON with
 * a space after every ':' and ','.
 */
export function payloadBytes(value: unknown): number {
  if (Array.isArray(value)) return value.length === 0 ? 2 : 2 + value.reduce((n: number, v) => n + payloadBytes(v), 0) + 2 * (value.length - 1);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return 2;
    return 2 + entries.reduce((n, [k, v]) => n + Buffer.byteLength(JSON.stringify(k)) + 2 + payloadBytes(v), 0) + 2 * (entries.length - 1);
  }
  return Buffer.byteLength(JSON.stringify(value) ?? 'null');
}

/** The longest start of `text` (whole characters) that, with "…", is at most `maxBytes` in JSON; "…" alone at the least. */
export function clipBytes(text: string, maxBytes: number): string {
  if (payloadBytes(text) <= maxBytes) return text;
  const room = maxBytes - payloadBytes('…');
  let kept = '';
  for (const char of text) {
    if (payloadBytes(kept + char) - 2 > room) break;
    kept += char;
  }
  return `${kept}…`;
}

/**
 * pos-5-contract.md 21.3 (QA F2, Security MINOR-1): a payload over MAX_PAYLOAD_BYTES fails the notification CHECK
 * and was never delivered. The texts named are clipped by bytes, in order, each only as much as still needed
 * (`parts.method_name`: every part's method name alike), until the payload fits.
 */
export function fitPayload(payload: Record<string, unknown>, order: readonly string[]): Record<string, unknown> {
  let fitted = payload;
  for (const key of order) {
    const over = payloadBytes(fitted) - MAX_PAYLOAD_BYTES;
    if (over <= 0) return fitted;
    if (key === 'parts.method_name' && Array.isArray(fitted.parts) && fitted.parts.length > 0) {
      const parts = fitted.parts as { method_name: string }[];
      const each = Math.ceil(over / parts.length);
      fitted = { ...fitted, parts: parts.map(part => ({ ...part, method_name: clipBytes(part.method_name, payloadBytes(part.method_name) - each) })) };
      continue;
    }
    const value = fitted[key];
    if (typeof value === 'string') fitted = { ...fitted, [key]: clipBytes(value, payloadBytes(value) - over) };
  }
  return fitted;
}

function finish(rendered: Rendered): Rendered {
  return {
    ...rendered,
    title: clip(rendered.title, MAX_TITLE),
    body: clip(rendered.body, MAX_BODY),
    link: linkSchema.parse(rendered.link),
  };
}

function resolutionOf(schema: z.ZodType<{ outcome: string; by_name: string | null; at: string }>) {
  return (facts: unknown): Resolution => {
    const f = schema.parse(facts);
    return { outcome: f.outcome, by_name: f.by_name, at: f.at };
  };
}

/** POS-5 (pos-5-contract.md 11): one NEED definition per approval kind; title and body without amount or reason. */
function approvalNeed(kind: 'DISCOUNT' | 'CANCEL' | 'REFUND', permission: string, label: string): NeedDefinition {
  return {
    role: 'NEED', kind: 'ACTION', requiredPermission: permission, kitchenOnly: false,
    render: (raw) => {
      const f = posApprovalNeededFacts.parse(raw);
      if (f.kind !== kind) throw new Error(`An approval event of kind ${f.kind} is not a ${kind} event`);
      const where = kind === 'REFUND' && f.bill_number !== null ? `Bill ${f.bill_number}`
        : f.token_no !== null ? `Token ${f.token_no}` : f.table_name !== null ? `Table ${f.table_name}` : `Order #${f.order_number}`;
      return finish({
        title: `${label} approval: ${approvalRequestLabel(f.request_number)}`,
        body: `${where} · ${f.requested_by_name} at ${f.counter_name}`,
        // 21.3: the summary first, then the reason (then the names, only for texts beyond the database's limits).
        payload: fitPayload({
          request_id: f.request_id, request_number: f.request_number, kind: f.kind, order_number: f.order_number, token_no: f.token_no,
          table_name: f.table_name, counter_name: f.counter_name, requested_by_name: f.requested_by_name, bill_number: f.bill_number,
          summary: f.summary, amount: f.amount, bill_total_before: f.bill_total_before, bill_total_after: f.bill_total_after, reason: f.reason,
          unpaid_bill_printed: f.unpaid_bill_printed,
        }, ['summary', 'reason', 'requested_by_name', 'counter_name', 'table_name']),
        link: `/pos/approvals?open=${f.request_id}`, actions: ['APPROVE', 'REJECT'],
      });
    },
  };
}

export const EVENT_DEFINITIONS: Readonly<Record<string, EventDefinition>> = {
  'requisition.approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'requisition.approve', kitchenOnly: false,
    render: (raw) => {
      const f = approvalNeededFacts.parse(raw);
      let payload: Record<string, unknown> = {
        requisition_number: f.requisition_number, kitchen_name: f.kitchen_name, created_by_name: f.created_by_name,
        needed_by: f.needed_by, waiting_count: f.waiting_count,
        waiting_lines: f.waiting_lines.map(l => ({
          line_id: l.line_id, item_code: l.item_code, item_name: clip(l.item_name, 40), requested_quantity: l.requested_quantity, unit: l.unit,
        })),
      };
      // Never exceed the payload limit: without the lines the buttons are not offered ("Open" only).
      if (bytes(payload) > MAX_PAYLOAD_BYTES) payload = { ...payload, waiting_lines: [] };
      const listed = (payload.waiting_lines as unknown[]).length;
      const actions: NotificationAction[] = f.waiting_count <= MAX_ACTION_LINES && listed === f.waiting_count ? ['APPROVE', 'REJECT'] : [];
      return finish({
        title: `Approval needed: ${f.requisition_number} (${f.kitchen_name})`,
        body: `${items(f.waiting_count)} waiting${f.created_by_name ? ` · by ${f.created_by_name}` : ''}`,
        payload, link: `/stock/demands/${f.requisition_id}`, actions,
      });
    },
  },
  'requisition.approval_resolved': {
    role: 'RESOLVE', resolves: 'requisition.approval_needed', resolution: resolutionOf(approvalResolvedFacts),
  },
  'requisition.ready_to_send': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'requisition.fulfil', kitchenOnly: false,
    render: (raw) => {
      const f = readyToSendFacts.parse(raw);
      return finish({
        title: `Ready to send: ${f.requisition_number}`,
        body: `${f.kitchen_name}: ${items(f.lines_ready)} can be sent`,
        payload: { requisition_number: f.requisition_number, kitchen_name: f.kitchen_name, lines_ready: f.lines_ready, needed_by: f.needed_by },
        link: `/stock/demands/${f.requisition_id}`, actions: [],
      });
    },
  },
  'requisition.ready_resolved': {
    role: 'RESOLVE', resolves: 'requisition.ready_to_send', resolution: resolutionOf(readyResolvedFacts),
  },
  'stock.went_negative': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'stock.negative.view', kitchenOnly: false,
    render: (raw) => {
      const f = wentNegativeFacts.parse(raw);
      return finish({
        title: `Below zero: ${f.item_name} at ${f.location_name}`,
        body: `${f.item_code} · through ${f.document_number}`,
        payload: { item_code: f.item_code, item_name: f.item_name, location_name: f.location_name, document_number: f.document_number },
        link: '/stock/negative', actions: [],
      });
    },
  },
  /* Mahir 4.1 (contract 5.6): no quantity or level in the text (as stock.went_negative). */
  'stock.below_alert': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'stock.level.alert', kitchenOnly: false,
    render: (raw) => {
      const f = belowAlertFacts.parse(raw);
      // Mahir 6.9 (4a): a kitchen's own level; the text names the kitchen, the link opens the Low stock report on it.
      if (f.kitchen_id !== undefined && f.kitchen_name !== undefined) {
        return finish({
          title: `Stock low: ${f.item_name} at ${f.kitchen_name}`, body: `${f.item_code} · below its alert level`,
          payload: { item_code: f.item_code, item_name: f.item_name, kitchen_name: f.kitchen_name },
          link: `/stock/reports/low-stock?place=${f.kitchen_id}`, actions: [],
        });
      }
      return finish({
        title: `Stock low: ${f.item_name}`, body: `${f.item_code} · below its alert level`,
        payload: { item_code: f.item_code, item_name: f.item_name },
        link: '/stock/reorder', actions: [],
      });
    },
  },
  'transfer.excess_received': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'stock.negative.view', kitchenOnly: false,
    render: (raw) => {
      const f = excessReceivedFacts.parse(raw);
      let payload: Record<string, unknown> = {
        transfer_number: f.transfer_number, from_name: f.from_name, to_name: f.to_name, received_by_name: f.received_by_name,
        excess_line_count: f.excess_line_count,
        lines: f.lines.map(l => ({ ...l, item_name: clip(l.item_name, 40) })),
      };
      if (bytes(payload) > MAX_PAYLOAD_BYTES) payload = { ...payload, lines: [] };
      return finish({
        title: `More received than sent: ${f.transfer_number}`,
        body: `${f.from_name} to ${f.to_name} · ${items(f.excess_line_count)}${f.received_by_name ? ` · received by ${f.received_by_name}` : ''}`,
        payload, link: `/transfers?open=${f.transfer_id}`, actions: [],
      });
    },
  },
  'transfer.arrived': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'transfer.receive', kitchenOnly: true,
    render: (raw) => {
      const f = transferArrivedFacts.parse(raw);
      return finish({
        title: `Transfer arriving: ${f.transfer_number} from ${f.from_name}`,
        body: `${items(f.line_count)} for ${f.to_name}${f.requisition_number ? ` · demand ${f.requisition_number}` : ''}`,
        payload: {
          transfer_number: f.transfer_number, from_name: f.from_name, to_name: f.to_name,
          requisition_number: f.requisition_number, line_count: f.line_count,
        },
        link: `/transfers?open=${f.transfer_id}`, actions: [],
      });
    },
  },
  'transfer.arrival_resolved': {
    role: 'RESOLVE', resolves: 'transfer.arrived', resolution: resolutionOf(arrivalResolvedFacts),
  },
  'count.submitted': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'count.finalise', kitchenOnly: false,
    render: (raw) => {
      const f = countSubmittedFacts.parse(raw);
      return finish({
        title: `Count to review: ${f.count_number} (${f.location_name})`,
        body: `Round ${f.round} · ${items(f.line_count)}${f.submitted_by_name ? ` · submitted by ${f.submitted_by_name}` : ''}`,
        payload: {
          count_number: f.count_number, location_name: f.location_name, round: f.round, line_count: f.line_count,
          submitted_by_name: f.submitted_by_name,
        },
        link: `/stock/counts/${f.count_id}`, actions: [],
      });
    },
  },
  'count.review_resolved': {
    role: 'RESOLVE', resolves: 'count.submitted', resolution: resolutionOf(reviewResolvedFacts),
  },
  /*
   * POS-3 credit approval over the limit (pos-3-contract.md 9.2, PKQ-32). The
   * title and body carry no amount; the in-app payload carries the figures
   * (O-10). Approve / Reject in the app only: no lock-screen token is ever
   * minted for it (review M-2; push-sender.ts mints for requisitions only).
   */
  'pos.credit_approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'pos.credit.approve', kitchenOnly: false,
    render: (raw) => {
      const f = creditApprovalNeededFacts.parse(raw);
      const where = f.token_no !== null ? `Token ${f.token_no}` : f.table_name !== null ? `Table ${f.table_name}` : `Order #${f.order_number}`;
      return finish({
        title: `Credit approval: ${creditRequestLabel(f.request_number)}`,
        body: `${f.customer_name} · ${where} · ${f.requested_by_name} at ${f.counter_name}`,
        payload: {
          request_id: f.request_id, request_number: f.request_number, customer_name: f.customer_name, order_number: f.order_number,
          token_no: f.token_no, table_name: f.table_name, counter_name: f.counter_name, requested_by_name: f.requested_by_name,
          bill_total: f.bill_total, credit_amount: f.credit_amount, outstanding_before: f.outstanding_before,
          advance_before: f.advance_before, credit_limit: f.credit_limit, over_by: f.over_by, note: f.note,
        },
        link: `/pos/credit-approvals?open=${f.request_id}`, actions: ['APPROVE', 'REJECT'],
      });
    },
  },
  'pos.credit_approval_resolved': {
    role: 'RESOLVE', resolves: 'pos.credit_approval_needed', resolution: resolutionOf(creditApprovalResolvedFacts),
  },
  /*
   * POS-4 "rider late" (pos-4-contract.md 9.3, PKQ-40): an INFO notification
   * to holders of pos.rider.alert, scheduled at the hand-over's due time; no
   * amount and no customer (O-18); no buttons, no lock-screen token.
   */
  'pos.rider_overdue': {
    role: 'NEED', kind: 'INFO', requiredPermission: 'pos.rider.alert', kitchenOnly: false,
    render: (raw) => {
      const f = riderOverdueFacts.parse(raw);
      return finish({
        title: `Rider late: ${f.rider_name}`,
        body: `Order #${f.order_number}${f.token_no !== null ? ` (token ${f.token_no})` : ''} · ${f.area_name} · due ${localClock(f.due_at)}`,
        payload: {
          handover_id: f.handover_id, rider_id: f.rider_id, rider_name: f.rider_name, order_number: f.order_number, token_no: f.token_no,
          area_name: f.area_name, handed_by_name: f.handed_by_name, handed_at: f.handed_at, due_at: f.due_at,
        },
        link: `/pos/riders?rider=${f.rider_id}`, actions: [],
      });
    },
  },
  /*
   * RCP-1 recipe change approval (rcp-1-prd-0-contract.md 10, PKQ-26): only
   * the branch's active Owners hold recipe.approve (Owner-only), never the
   * proposer (the actor). Title and body carry no quantity, no cost and no
   * note; the proposer's note is only in the payload (RP-16). Approve /
   * Reject open the review in the app: no lock-screen token is minted.
   */
  'recipe.change_approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'recipe.approve', kitchenOnly: false,
    render: (raw) => {
      const f = recipeChangeNeededFacts.parse(raw);
      const counts = [
        f.lines_added > 0 ? `${f.lines_added} added` : null,
        f.lines_removed > 0 ? `${f.lines_removed} removed` : null,
        f.lines_changed > 0 ? `${f.lines_changed} changed` : null,
      ].filter(Boolean).join(', ');
      return finish({
        title: `Recipe change: ${f.item_name} · ${f.size_name}`,
        body: `v${f.version_no} by ${f.proposed_by_name} (${roleLabel(f.proposed_role)})${counts ? ` · ${counts}` : ''}`,
        payload: {
          version_id: f.version_id, target_kind: f.target_kind, item_name: f.item_name, size_name: f.size_name, version_no: f.version_no,
          proposed_by_name: f.proposed_by_name, proposed_role: f.proposed_role, lines_added: f.lines_added, lines_removed: f.lines_removed,
          lines_changed: f.lines_changed, change_note: f.change_note,
        },
        link: `/stock/recipe-approvals?open=${f.version_id}`, actions: ['APPROVE', 'REJECT'],
      });
    },
  },
  'recipe.change_approval_resolved': {
    role: 'RESOLVE', resolves: 'recipe.change_approval_needed', resolution: resolutionOf(recipeChangeResolvedFacts),
  },
  /*
   * Mahir 5.5 wastage approval (mahir-5.5-wastage-contract.md 4, PKQ-111): to holders of wastage.approve (the API and
   * the database accept the decision only from an Owner or Manager), never the writer (the actor). No value, no
   * note. "Open" only: a reject needs a note, so no buttons and no lock-screen token.
   */
  'wastage.approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'wastage.approve', kitchenOnly: false,
    render: (raw) => {
      const f = wastageNeededFacts.parse(raw);
      return finish({
        title: `Wastage to approve: ${f.item_name}${f.size_name ? ` · ${f.size_name}` : ''}`,
        body: `${f.wastage_number} · ${f.quantity} ${f.unit} at ${f.location_name} · ${WASTAGE_REASON_LABEL[f.reason]} · by ${f.recorded_by_name}`,
        payload: {
          wastage_id: f.wastage_id, wastage_number: f.wastage_number, kind: f.kind, item_name: f.item_name, size_name: f.size_name,
          quantity: f.quantity, unit: f.unit, location_name: f.location_name, reason: f.reason, recorded_by_name: f.recorded_by_name,
        },
        link: `/stock/wastage?open=${f.wastage_id}`, actions: [],
      });
    },
  },
  'wastage.approval_resolved': {
    role: 'RESOLVE', resolves: 'wastage.approval_needed', resolution: resolutionOf(wastageResolvedFacts),
  },
  /*
   * Mahir 4.6 stock adjustment approval (mahir-4.6-adjustment-contract.md 1.6, PKQ-200): to the logins that can decide, Owner /
   * Manager logins holding stock.adjust (recipientRoles; another login given stock.adjust by hand cannot decide and is not
   * told), never the writer (the actor). No item, no
   * quantity, no value, no note. "Open" only: a reject needs a reason, so no buttons and no lock-screen token.
   */
  'stock.adjustment_approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'stock.adjust', kitchenOnly: false, recipientRoles: ADJUSTMENT_DECIDER_ROLES,
    render: (raw) => {
      const f = adjustmentNeededFacts.parse(raw);
      return finish({
        title: `Stock adjustment to approve: ${f.adjustment_number}`,
        body: `${items(f.line_count)} at ${f.location_name} · by ${f.written_by_name}`,
        payload: {
          adjustment_id: f.adjustment_id, adjustment_number: f.adjustment_number, location_name: f.location_name, line_count: f.line_count,
          written_by_name: f.written_by_name,
        },
        link: `/stock/adjustments?open=${f.adjustment_id}`, actions: [],
      });
    },
  },
  'stock.adjustment_approval_resolved': {
    role: 'RESOLVE', resolves: 'stock.adjustment_approval_needed', resolution: resolutionOf(adjustmentResolvedFacts),
  },
  /*
   * Mahir 4.4 supplier payment approval (mahir-4.4-supplier-ledger-contract.md 5, PKQ-155): to Owners (supplier.payment.approve
   * is Owner-only), one per payment or reversal. The amount only in the payload. "Open" only: no buttons, no lock-screen token.
   */
  'supplier.payment_approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'supplier.payment.approve', kitchenOnly: false,
    render: (raw) => {
      const f = supplierPaymentNeededFacts.parse(raw);
      return finish({
        title: `${f.kind === 'REVERSAL' ? 'Payment reversal' : 'Supplier payment'} to approve: ${f.payment_number}`,
        body: `${f.supplier_name} · by ${f.written_by_name} (${roleLabel(f.written_role)})`,
        payload: {
          payment_id: f.payment_id, kind: f.kind, payment_number: f.payment_number, supplier_name: f.supplier_name, direction: f.direction,
          method: f.method, amount: f.amount, written_by_name: f.written_by_name,
        },
        link: `/supplier-payments?open=${f.payment_id}`, actions: [],
      });
    },
  },
  'supplier.payment_approval_resolved': {
    role: 'RESOLVE', resolves: 'supplier.payment_approval_needed', resolution: resolutionOf(supplierPaymentResolvedFacts),
  },
  'pos.rider_overdue_resolved': {
    role: 'RESOLVE', resolves: 'pos.rider_overdue',
    resolution: (raw) => {
      const f = riderOverdueResolvedFacts.parse(raw);
      return { outcome: f.outcome, by_name: f.by_name, at: f.at, counter_name: f.counter_name };
    },
  },
  /*
   * POS-5 (pos-5-contract.md 11, PKQ-10): approval requests of discounts,
   * cancellations and refunds. In-app decision only (no lock-screen token,
   * push-sender.ts unchanged); the payload carries the figures and the reason.
   */
  'pos.discount_approval_needed': approvalNeed('DISCOUNT', 'pos.discount.approve', 'Discount'),
  'pos.discount_approval_resolved': {
    role: 'RESOLVE', resolves: 'pos.discount_approval_needed', resolution: resolutionOf(posApprovalResolvedFacts),
  },
  'pos.cancel_approval_needed': approvalNeed('CANCEL', 'pos.cancel.approve', 'Cancel'),
  'pos.cancel_approval_resolved': {
    role: 'RESOLVE', resolves: 'pos.cancel_approval_needed', resolution: resolutionOf(posApprovalResolvedFacts),
  },
  'pos.refund_approval_needed': approvalNeed('REFUND', 'pos.refund.approve', 'Refund'),
  'pos.refund_approval_resolved': {
    role: 'RESOLVE', resolves: 'pos.refund_approval_needed', resolution: resolutionOf(posApprovalResolvedFacts),
  },
  /*
   * Mahir 1.11 Amendment 1 (contract 13.4, PKQ-150): a Cashier's blacklist waits for a holder of customer.credit.manage.
   * The customer's name and the reason are in the payload only; the lock screen shows neither (lock-screen.ts).
   */
  'pos.blacklist_approval_needed': {
    role: 'NEED', kind: 'ACTION', requiredPermission: 'customer.credit.manage', kitchenOnly: false,
    render: (raw) => {
      const f = blacklistApprovalNeededFacts.parse(raw);
      return finish({
        title: `Blacklist approval: ${approvalRequestLabel(f.request_number)}`,
        body: `${f.customer_name} · asked by ${f.requested_by_name}`,
        payload: {
          request_id: f.request_id, request_number: f.request_number, kind: f.kind, customer_name: f.customer_name,
          requested_by_name: f.requested_by_name, reason: f.reason,
        },
        link: `/pos/approvals?open=${f.request_id}`, actions: ['APPROVE', 'REJECT'],
      });
    },
  },
  'pos.blacklist_approval_resolved': {
    role: 'RESOLVE', resolves: 'pos.blacklist_approval_needed', resolution: resolutionOf(posApprovalResolvedFacts),
  },
  /* POS-5 (11): the day closed (INFO to pos.report.view holders, not the closer). */
  'pos.day_closed': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'pos.report.view', kitchenOnly: false,
    render: (raw) => {
      const f = dayClosedFacts.parse(raw);
      const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${f.business_date}T00:00:00Z`));
      return finish({
        title: `Day closed: ${date}`, body: `Closed by ${f.closed_by_name} · ${localClock(f.closed_at)}`,
        payload: { day_id: f.day_id, business_date: f.business_date, closed_by_name: f.closed_by_name, closed_at: f.closed_at },
        link: `/pos/reports/day?day=${f.day_id}`, actions: [],
      });
    },
  },
  /* POS-5 (11, Security review MINOR-5): a rider written off (INFO to Owners: pos.writeoff.alert); no amount or reason in title / body. */
  'pos.rider_written_off': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'pos.writeoff.alert', kitchenOnly: false,
    render: (raw) => {
      const f = riderWrittenOffFacts.parse(raw);
      return finish({
        title: `Rider written off: ${f.rider_name}`, body: `W-${f.writeoff_number} by ${f.written_by_name}`,
        payload: {
          writeoff_id: f.writeoff_id, writeoff_number: f.writeoff_number, rider_name: f.rider_name, written_by_name: f.written_by_name,
          orders_count: f.orders_count, total: f.total, before_due_confirmed: f.before_due_confirmed, reason: f.reason,
        },
        link: `/pos/riders?writeoff=${f.writeoff_id}`, actions: [],
      });
    },
  },
  /* POS-5 (11, revision 3): a card / JazzCash part paid back in cash (INFO to Owners: pos.refund.cash_alert). */
  'pos.refund_cash_payout': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'pos.refund.cash_alert', kitchenOnly: false,
    render: (raw) => {
      const f = refundCashPayoutFacts.parse(raw);
      return finish({
        title: `Card refunded in cash: REFUND ${f.refund_number}`,
        body: `Bill ${f.bill_number} · ${f.refunded_by_name}${f.counter_name ? ` at ${f.counter_name}` : ''}`,
        // 21.3: the reason first (then the names, only for texts beyond the database's limits).
        payload: fitPayload({
          refund_id: f.refund_id, refund_number: f.refund_number, bill_number: f.bill_number, order_number: f.order_number,
          counter_name: f.counter_name, refunded_by_name: f.refunded_by_name, approved_by_name: f.approved_by_name,
          approval_request_number: f.approval_request_number, parts: f.parts, cash_paid_out: f.cash_paid_out, reason: f.reason,
        }, ['reason', 'refunded_by_name', 'approved_by_name', 'counter_name', 'parts.method_name']),
        link: `/pos/reports/day?day=${f.day_id}&refund=${f.refund_id}`, actions: [],
      });
    },
  },
  /* Mahir 11.5 (contract 6, PKQ-387): a Manager wrote that someone left; only an Owner switches the login off. No phone. */
  'staff.left_login_open': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'users.manage', kitchenOnly: false,
    render: (raw) => {
      const f = staffLeftFacts.parse(raw);
      const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${f.left_on}T00:00:00Z`));
      const what = ' chhor gaya, login band karein';
      return finish({
        title: `${clip(f.name, MAX_TITLE - what.length)}${what}`, body: `Manager ne likha, ${date}`,
        payload: { staff_id: f.staff_id, name: f.name, by_name: f.by_name, left_on: f.left_on },
        link: `/admin/staff?open=${f.staff_id}`, actions: [],
      });
    },
  },
};

/**
 * Keys each event type may put in a notification payload (2.3 allow-list; a
 * unit test checks every template against it). No balance, book quantity,
 * counted quantity or difference is ever on this list.
 */
export const PAYLOAD_ALLOW_LIST: Readonly<Record<string, readonly string[]>> = {
  'requisition.approval_needed': ['requisition_number', 'kitchen_name', 'created_by_name', 'needed_by', 'waiting_count', 'waiting_lines',
    'waiting_lines.line_id', 'waiting_lines.item_code', 'waiting_lines.item_name', 'waiting_lines.requested_quantity', 'waiting_lines.unit'],
  'requisition.ready_to_send': ['requisition_number', 'kitchen_name', 'lines_ready', 'needed_by'],
  'stock.went_negative': ['item_code', 'item_name', 'location_name', 'document_number'],
  'stock.below_alert': ['item_code', 'item_name', 'kitchen_name'],
  'transfer.excess_received': ['transfer_number', 'from_name', 'to_name', 'received_by_name', 'excess_line_count', 'lines',
    'lines.item_name', 'lines.sent_quantity', 'lines.received_quantity', 'lines.unit'],
  'transfer.arrived': ['transfer_number', 'from_name', 'to_name', 'requisition_number', 'line_count'],
  'count.submitted': ['count_number', 'location_name', 'round', 'line_count', 'submitted_by_name'],
  // POS-3 (O-10, Security design review): the amounts, the customer name and the note, in-app only.
  'pos.credit_approval_needed': ['request_id', 'request_number', 'customer_name', 'order_number', 'token_no', 'table_name', 'counter_name',
    'requested_by_name', 'bill_total', 'credit_amount', 'outstanding_before', 'advance_before', 'credit_limit', 'over_by', 'note'],
  // POS-4 (O-18): who, which order and area, when; no amount, no customer.
  'pos.rider_overdue': ['handover_id', 'rider_id', 'rider_name', 'order_number', 'token_no', 'area_name', 'handed_by_name', 'handed_at', 'due_at'],
  // RCP-1 (10, RP-16): no quantity, no cost; the proposer's note only here (never title, body, lock screen, push or resolve facts).
  'recipe.change_approval_needed': ['version_id', 'target_kind', 'item_name', 'size_name', 'version_no', 'proposed_by_name', 'proposed_role',
    'lines_added', 'lines_removed', 'lines_changed', 'change_note'],
  // Mahir 5.5 (contract 4): what, how much, where, the fixed reason code and who; no value, no note.
  'wastage.approval_needed': ['wastage_id', 'wastage_number', 'kind', 'item_name', 'size_name', 'quantity', 'unit', 'location_name', 'reason',
    'recorded_by_name'],
  // Mahir 4.6 (contract 1.6): which document, where, how many lines and who; no item, no quantity, no value, no note.
  'stock.adjustment_approval_needed': ['adjustment_id', 'adjustment_number', 'location_name', 'line_count', 'written_by_name'],
  // Mahir 4.4 (contract 5): which payment, how much and who, in-app only; no balance, no reason.
  'supplier.payment_approval_needed': ['payment_id', 'kind', 'payment_number', 'supplier_name', 'direction', 'method', 'amount', 'written_by_name'],
  // POS-5 (pos-5-contract.md 11): the request's figures and reason, in-app only (C.0.4 exception, as POS-3 O-10).
  ...Object.fromEntries(['pos.discount_approval_needed', 'pos.cancel_approval_needed', 'pos.refund_approval_needed'].map(type => [type, [
    'request_id', 'request_number', 'kind', 'order_number', 'token_no', 'table_name', 'counter_name', 'requested_by_name', 'bill_number', 'summary',
    'amount', 'bill_total_before', 'bill_total_after', 'reason', 'unpaid_bill_printed', 'unpaid_bill_printed.printed_at', 'unpaid_bill_printed.total',
  ]])),
  // Mahir 1.11 Amendment 1: the customer's name and the reason, in-app only (no order, no money).
  'pos.blacklist_approval_needed': ['request_id', 'request_number', 'kind', 'customer_name', 'requested_by_name', 'reason'],
  'pos.day_closed': ['day_id', 'business_date', 'closed_by_name', 'closed_at'],
  'pos.rider_written_off': ['writeoff_id', 'writeoff_number', 'rider_name', 'written_by_name', 'orders_count', 'total', 'before_due_confirmed', 'reason'],
  'pos.refund_cash_payout': ['refund_id', 'refund_number', 'bill_number', 'order_number', 'counter_name', 'refunded_by_name', 'approved_by_name',
    'approval_request_number', 'parts', 'parts.method_name', 'parts.amount', 'cash_paid_out', 'reason'],
  // Mahir 11.5: who left, when, and who wrote it; no phone.
  'staff.left_login_open': ['staff_id', 'name', 'by_name', 'left_on'],
};

export function definitionOf(eventType: string): EventDefinition | undefined {
  return EVENT_DEFINITIONS[eventType];
}
