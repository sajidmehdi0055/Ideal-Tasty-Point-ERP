import { z } from 'zod';
import {
  approvalNeededFacts, arrivalResolvedFacts, approvalResolvedFacts, countSubmittedFacts, excessReceivedFacts, readyResolvedFacts,
  poAssignedFacts, readyToSendFacts, reviewResolvedFacts, transferArrivedFacts, wentNegativeFacts,
} from '../../inventory/domain/events.js';
import { advanceGivenFacts, matchDifferenceFacts, purchaseSubmittedFacts } from '../../purchaser/domain/events.js';
import { creditApprovalNeededFacts, creditApprovalResolvedFacts, creditRequestLabel } from '../../pos/domain/credit-events.js';
import { localClock, riderOverdueFacts, riderOverdueResolvedFacts } from '../../pos/domain/rider-events.js';
import { recipeChangeNeededFacts, recipeChangeResolvedFacts } from '../../inventory/domain/recipe-events.js';
import { roleLabel } from '../../inventory/domain/recipe.js';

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
   * PUR-1 (pur-1-contract.md 11): only the holder whose user id equals this
   * fact of the event (po.assigned: the named assignee), never anyone else.
   */
  recipientFact?: string;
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
  'pos.rider_overdue_resolved': {
    role: 'RESOLVE', resolves: 'pos.rider_overdue',
    resolution: (raw) => {
      const f = riderOverdueResolvedFacts.parse(raw);
      return { outcome: f.outcome, by_name: f.by_name, at: f.at, counter_name: f.counter_name };
    },
  },
  /* PUR-1 (pur-1-contract.md 11): INFO, no amount, no reason. */
  'po.assigned': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'purchaser.po.view', kitchenOnly: false, recipientFact: 'assigned_user_id',
    render: (raw) => {
      const f = poAssignedFacts.parse(raw);
      return finish({
        title: `New purchase order: ${f.po_number}`,
        body: `${f.supplier_name} · ${items(f.line_count)}${f.assigned_by_name ? ` · from ${f.assigned_by_name}` : ''}`,
        payload: { po_number: f.po_number, supplier_name: f.supplier_name, line_count: f.line_count, assigned_by_name: f.assigned_by_name },
        link: `/buy/orders/${f.purchase_order_id}`, actions: [],
      });
    },
  },
  'purchaser.purchase_submitted': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'receipt.create', kitchenOnly: false,
    render: (raw) => {
      const f = purchaseSubmittedFacts.parse(raw);
      return finish({
        title: `Purchase to receive: ${f.purchase_number} (${f.po_number})`,
        body: `${f.purchaser_name} · ${f.shop_name} · ${items(f.line_count)}${f.no_bill ? ' · No bill' : ''}`,
        payload: {
          purchase_number: f.purchase_number, po_number: f.po_number, purchaser_name: f.purchaser_name, shop_name: f.shop_name,
          line_count: f.line_count, no_bill: f.no_bill, purchased_on: f.purchased_on,
        },
        link: `/receiving?purchase_order_id=${f.purchase_order_id}`, actions: [],
      });
    },
  },
  /* PUR-2 (pur-2-contract.md 11): INFO, no amount, quantity, rate or reason. */
  'purchaser.advance_given': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'purchaser.account.own', kitchenOnly: false, recipientFact: 'purchaser_user_id',
    render: (raw) => {
      const f = advanceGivenFacts.parse(raw);
      return finish({
        title: 'Advance recorded',
        body: `By ${f.given_by_name} · ${f.source === 'POS_DRAWER' ? 'from a POS drawer' : 'in hand'}`,
        payload: { given_by_name: f.given_by_name, source: f.source },
        link: '/buy/account', actions: [],
      });
    },
  },
  'purchaser.match_difference': {
    role: 'INFO', kind: 'INFO', requiredPermission: 'purchaser.match.review', kitchenOnly: false,
    render: (raw) => {
      const f = matchDifferenceFacts.parse(raw);
      return finish({
        title: `Purchase difference: ${f.po_number}`,
        body: `${f.item_name} · ${f.purchaser_name}`,
        payload: { po_number: f.po_number, item_name: f.item_name, purchaser_name: f.purchaser_name },
        link: `/purchaser-matching?purchase_order_id=${f.purchase_order_id}`, actions: [],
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
  // PUR-1 (pur-1-contract.md 11): no amount, no stock, no typed reason.
  'po.assigned': ['po_number', 'supplier_name', 'line_count', 'assigned_by_name'],
  'purchaser.purchase_submitted': ['purchase_number', 'po_number', 'purchaser_name', 'shop_name', 'line_count', 'no_bill', 'purchased_on'],
  // PUR-2 (pur-2-contract.md 11): who and where from; which PO line and purchaser. No amount, quantity, rate or reason.
  'purchaser.advance_given': ['given_by_name', 'source'],
  'purchaser.match_difference': ['po_number', 'item_name', 'purchaser_name'],
};

export function definitionOf(eventType: string): EventDefinition | undefined {
  return EVENT_DEFINITIONS[eventType];
}

/** The need event types that have buttons or a resolve event (actionable, 2.6). */
export const NEED_EVENT_TYPES: readonly string[] = Object.entries(EVENT_DEFINITIONS)
  .filter(([, d]) => d.role === 'NEED').map(([type]) => type);

/** Notification outcomes shown when resolved (8.1). */
export const OUTCOMES = ['APPROVED', 'REJECTED', 'MIXED', 'NOT_NEEDED', 'SENT', 'CLOSED', 'CANCELLED', 'RECEIVED', 'SENT_BACK',
  'FINALISED', 'SUPERSEDED', 'WITHDRAWN'] as const;
