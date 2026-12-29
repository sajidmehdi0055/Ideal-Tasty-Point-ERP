import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import {
  clip, INVENTORY_EVENTS, MAX_EVENT_LINES, trimQuantity,
  type APPROVAL_OUTCOMES, type InventoryEventFacts, type InventoryEventType, type READY_OUTCOMES,
} from '../domain/events.js';
import type { Requisition, RequisitionLine } from '../domain/requisition.js';

/**
 * Producer hooks of the Inventory module (P1 notifications design 6.2). Every
 * function runs inside the caller's business transaction, after the business
 * writes and while the record's own row lock is held (2.6), so an event exists
 * if and only if the change commits, and its entity_seq follows commit order.
 */
type Client = Pick<PoolClient, 'query'>;

export type ApprovalOutcome = typeof APPROVAL_OUTCOMES[number];
export type ReadyOutcome = typeof READY_OUTCOMES[number];

/** Validates the facts with the event's own schema (unknown keys refused, 2.3) and appends the event. */
export async function emitInventoryEvent<T extends InventoryEventType>(
  client: Client, auth: Pick<AuthContext, 'branchId'> & { userId: string | null }, eventType: T,
  event: { entityId: string; locationId: string | null; facts: InventoryEventFacts<T>; dedupeKey: string },
): Promise<void> {
  const definition = INVENTORY_EVENTS[eventType];
  const facts = definition.facts.parse(event.facts) as Record<string, unknown>;
  await appendOutboxEvent(client, {
    eventType, branchId: auth.branchId, entityType: definition.entityType, entityId: event.entityId,
    locationId: event.locationId, facts, dedupeKey: event.dedupeKey, actorId: auth.userId,
  });
}

const actorNames = new WeakMap<AuthContext, Promise<string | null>>();

/** The display name of the acting user (null for a context that is not a stored user, e.g. a CLI); read once per request context. */
export function actorName(client: Client, auth: AuthContext): Promise<string | null> {
  let name = actorNames.get(auth);
  if (!name) {
    name = client.query<{ display_name: string }>('SELECT display_name FROM app_user WHERE id::text = $1', [auth.userId])
      .then(result => (result.rows[0]?.display_name ? clip(result.rows[0].display_name) : null));
    actorNames.set(auth, name);
  }
  return name;
}

const nowIso = () => new Date().toISOString();

/** What the demand events need of a demand: a full Requisition, or the batched snapshot of the item-setting hook. */
export type RequisitionLineSnapshot = Pick<RequisitionLine,
  'id' | 'item_code' | 'item_name' | 'base_uom' | 'requested_quantity' | 'approval_state' | 'closed' | 'can_send_quantity'>;
export interface RequisitionSnapshot extends Pick<Requisition,
  'id' | 'requisition_number' | 'kitchen_location_id' | 'kitchen_location_name' | 'needed_by' | 'status' | 'created_by_name'> {
  lines: RequisitionLineSnapshot[];
}

const isOpen = (r: RequisitionSnapshot) => r.status === 'OPEN' || r.status === 'PARTLY_SENT';

/** "Needs approval" on S2 as merged: WAITING and not closed, on an Open / Partly sent demand (6.2). */
export function linesNeedingApproval(r: RequisitionSnapshot | null): RequisitionLineSnapshot[] {
  if (!r || !isOpen(r)) return [];
  return r.lines.filter(l => l.approval_state === 'WAITING' && !l.closed);
}

/** Lines the Store Keeper can send now. */
export function linesReadyToSend(r: RequisitionSnapshot | null): RequisitionLineSnapshot[] {
  if (!r || !isOpen(r)) return [];
  return r.lines.filter(l => Number(l.can_send_quantity) > 0);
}

const idSet = (lines: RequisitionLineSnapshot[]) => new Set(lines.map(l => l.id));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(v => b.has(v));

export interface RequisitionEventCause {
  /** Unique per business change on this demand, e.g. `create`, `decision:<first decision id>`. */
  key: string;
  /** Outcome shown when no line needs approval any more after this change. */
  approvalOutcome: ApprovalOutcome;
  /** Outcome shown when nothing can be sent any more after this change. */
  readyOutcome: ReadyOutcome;
}

/**
 * Compares the demand before and after one change (both read under its lock)
 * and writes the events of design 6.2:
 * - approval: the set of lines that need approval changed and is not empty →
 *   `requisition.approval_needed` (a new version, with the current lines);
 *   it became empty → `requisition.approval_resolved`;
 * - sending: a line can be sent that could not before → `requisition.ready_to_send`;
 *   nothing can be sent any more → `requisition.ready_resolved`.
 */
export async function emitRequisitionEvents(
  client: Client, auth: AuthContext, before: RequisitionSnapshot | null, after: RequisitionSnapshot, cause: RequisitionEventCause,
): Promise<void> {
  const needBefore = idSet(linesNeedingApproval(before));
  const needLines = linesNeedingApproval(after);
  const needAfter = idSet(needLines);
  const readyBefore = idSet(linesReadyToSend(before));
  const readyLines = linesReadyToSend(after);
  const base = `req:${after.id}`;
  const by = () => actorName(client, auth);

  if (needAfter.size > 0 && !sameSet(needBefore, needAfter)) {
    await emitInventoryEvent(client, auth, 'requisition.approval_needed', {
      entityId: after.id, locationId: after.kitchen_location_id, dedupeKey: `${base}:approval:${cause.key}`,
      facts: {
        requisition_id: after.id, requisition_number: after.requisition_number, kitchen_name: clip(after.kitchen_location_name),
        created_by_name: after.created_by_name ? clip(after.created_by_name) : null, needed_by: after.needed_by,
        waiting_lines: needLines.slice(0, MAX_EVENT_LINES).map(l => ({
          line_id: l.id, item_code: l.item_code, item_name: clip(l.item_name, 60),
          requested_quantity: trimQuantity(l.requested_quantity), unit: clip(l.base_uom, 40),
        })),
        waiting_count: needLines.length,
      },
    });
  } else if (needAfter.size === 0 && needBefore.size > 0) {
    await emitInventoryEvent(client, auth, 'requisition.approval_resolved', {
      entityId: after.id, locationId: after.kitchen_location_id, dedupeKey: `${base}:approval:resolved:${cause.key}`,
      facts: {
        requisition_id: after.id, requisition_number: after.requisition_number, outcome: cause.approvalOutcome,
        by_name: await by(), at: nowIso(),
      },
    });
  }

  if (readyLines.some(l => !readyBefore.has(l.id))) {
    await emitInventoryEvent(client, auth, 'requisition.ready_to_send', {
      entityId: after.id, locationId: after.kitchen_location_id, dedupeKey: `${base}:ready:${cause.key}`,
      facts: {
        requisition_id: after.id, requisition_number: after.requisition_number, kitchen_name: clip(after.kitchen_location_name),
        lines_ready: readyLines.length, needed_by: after.needed_by,
      },
    });
  } else if (readyLines.length === 0 && readyBefore.size > 0) {
    await emitInventoryEvent(client, auth, 'requisition.ready_resolved', {
      entityId: after.id, locationId: after.kitchen_location_id, dedupeKey: `${base}:ready:resolved:${cause.key}`,
      facts: {
        requisition_id: after.id, requisition_number: after.requisition_number, outcome: cause.readyOutcome,
        by_name: await by(), at: nowIso(),
      },
    });
  }
}

/** Outcome of a decide call for `requisition.approval_resolved` (4.3 "Approved by Ali"). */
export function decisionOutcome(decisions: readonly { decision: 'APPROVE' | 'REJECT' }[]): ApprovalOutcome {
  if (decisions.every(d => d.decision === 'APPROVE')) return 'APPROVED';
  if (decisions.every(d => d.decision === 'REJECT')) return 'REJECTED';
  return 'MIXED';
}

interface TransferRef { id: string; transfer_number: string; from_location_id: string; to_location_id: string; requisition_number: string | null }

async function locationNames(client: Client, ids: string[]): Promise<Map<string, string>> {
  const result = await client.query<{ id: string; name: string }>('SELECT id, name FROM stock_location WHERE id = ANY($1::uuid[])', [ids]);
  return new Map(result.rows.map(r => [r.id, clip(r.name)]));
}

/** Into a kitchen or one of its freezers, from outside that kitchen (S2 `inventory_is_into_kitchen`). */
export async function isIntoKitchen(client: Client, fromId: string, toId: string): Promise<boolean> {
  const result = await client.query<{ into: boolean }>('SELECT inventory_is_into_kitchen($1::uuid, $2::uuid) AS into', [fromId, toId]);
  return result.rows[0]?.into === true;
}

/** `transfer.arrived` (6.1): only for a transfer into a kitchen; the destination scopes it to that kitchen's login. */
export async function emitTransferArrived(client: Client, auth: AuthContext, transfer: TransferRef, lineCount: number): Promise<void> {
  if (!await isIntoKitchen(client, transfer.from_location_id, transfer.to_location_id)) return;
  const names = await locationNames(client, [transfer.from_location_id, transfer.to_location_id]);
  await emitInventoryEvent(client, auth, 'transfer.arrived', {
    entityId: transfer.id, locationId: transfer.to_location_id, dedupeKey: `trf:${transfer.id}:sent`,
    facts: {
      transfer_id: transfer.id, transfer_number: transfer.transfer_number,
      from_name: names.get(transfer.from_location_id) ?? '?', to_name: names.get(transfer.to_location_id) ?? '?',
      requisition_number: transfer.requisition_number, line_count: lineCount,
    },
  });
}

/** `transfer.arrival_resolved`: received or cancelled, for a transfer that raised `transfer.arrived`. */
export async function emitArrivalResolved(
  client: Client, auth: AuthContext, transfer: TransferRef, outcome: 'RECEIVED' | 'CANCELLED',
): Promise<void> {
  if (!await isIntoKitchen(client, transfer.from_location_id, transfer.to_location_id)) return;
  await emitInventoryEvent(client, auth, 'transfer.arrival_resolved', {
    entityId: transfer.id, locationId: transfer.to_location_id, dedupeKey: `trf:${transfer.id}:arrival:resolved`,
    facts: {
      transfer_id: transfer.id, transfer_number: transfer.transfer_number, outcome,
      by_name: await actorName(client, auth), at: nowIso(),
    },
  });
}

/** One line of an outgoing ledger write, with the balance before and after it (ADR-0018 warning path). */
export interface OutgoingCrossing {
  item_id: string; item_code: string; item_name: string; location_id: string; location_name: string;
  current_balance: string; balance_after: string; movementId: string;
}

/**
 * `stock.went_negative` only when a balance crosses from zero or above to
 * below zero (owner NQ-1), never with the balance itself (2.3).
 */
export async function emitWentNegative(client: Client, auth: AuthContext, lines: OutgoingCrossing[], documentNumber: string): Promise<void> {
  for (const line of lines) {
    if (!(Number(line.current_balance) >= 0 && Number(line.balance_after) < 0)) continue;
    await emitInventoryEvent(client, auth, 'stock.went_negative', {
      entityId: line.item_id, locationId: line.location_id, dedupeKey: `neg:${line.item_id}:${line.location_id}:${line.movementId}`,
      facts: {
        item_id: line.item_id, item_code: line.item_code, item_name: clip(line.item_name), location_id: line.location_id,
        location_name: clip(line.location_name), document_number: documentNumber,
      },
    });
  }
}

/**
 * `stock.below_alert` (Mahir 4.1, contract 5.6, D-11): once per crossing of the item's store total from at or
 * above its alert level to below it; written in the transaction that crosses, after the moved pairs, under the
 * item's stock-alert row lock. `actorId`: null (the stock-low check runs once at the end of the transaction).
 * Mahir 6.9 (4a): with `kitchen` the crossing is of that kitchen's own stock and level.
 */
export async function emitBelowAlert(
  client: Client, branchId: string, actorId: string | null,
  crossing: { item_id: string; item_code: string; item_name: string; location_id: string; ledger_seq: string },
  kitchen?: { id: string; name: string },
): Promise<void> {
  await emitInventoryEvent(client, { branchId, userId: actorId }, 'stock.below_alert', {
    entityId: crossing.item_id, locationId: crossing.location_id,
    dedupeKey: `low:${crossing.item_id}:${kitchen ? `${kitchen.id}:` : ''}${crossing.ledger_seq}`,
    facts: {
      item_id: crossing.item_id, item_code: crossing.item_code, item_name: clip(crossing.item_name),
      ...(kitchen ? { kitchen_id: kitchen.id, kitchen_name: clip(kitchen.name) } : {}),
    },
  });
}

/** `transfer.excess_received` (6.1): transfer quantities only, never balances. */
export async function emitExcessReceived(
  client: Client, auth: AuthContext, transfer: TransferRef,
  lines: { item_name: string; sent_quantity: string; received_quantity: string; unit: string }[],
): Promise<void> {
  if (lines.length === 0) return;
  const names = await locationNames(client, [transfer.from_location_id, transfer.to_location_id]);
  await emitInventoryEvent(client, auth, 'transfer.excess_received', {
    entityId: transfer.id, locationId: transfer.from_location_id, dedupeKey: `trf:${transfer.id}:excess`,
    facts: {
      transfer_id: transfer.id, transfer_number: transfer.transfer_number,
      from_name: names.get(transfer.from_location_id) ?? '?', to_name: names.get(transfer.to_location_id) ?? '?',
      received_by_name: await actorName(client, auth),
      lines: lines.slice(0, MAX_EVENT_LINES).map(l => ({
        item_name: clip(l.item_name, 60), sent_quantity: trimQuantity(l.sent_quantity),
        received_quantity: trimQuantity(l.received_quantity), unit: clip(l.unit, 40),
      })),
      excess_line_count: lines.length,
    },
  });
}

interface CountRef { id: string; count_number: string; location_id: string; location_name: string; round: number }

/** `count.submitted` (6.1): line count and round only (blind count 5.6). */
export async function emitCountSubmitted(client: Client, auth: AuthContext, count: CountRef, lineCount: number): Promise<void> {
  await emitInventoryEvent(client, auth, 'count.submitted', {
    entityId: count.id, locationId: count.location_id, dedupeKey: `cnt:${count.id}:submitted:${count.round}`,
    facts: {
      count_id: count.id, count_number: count.count_number, location_name: clip(count.location_name), round: count.round,
      line_count: lineCount, submitted_by_name: await actorName(client, auth),
    },
  });
}

/** `count.review_resolved`: sent back, finalised or cancelled. */
export async function emitCountReviewResolved(
  client: Client, auth: AuthContext, count: CountRef, outcome: 'SENT_BACK' | 'FINALISED' | 'CANCELLED',
): Promise<void> {
  await emitInventoryEvent(client, auth, 'count.review_resolved', {
    entityId: count.id, locationId: count.location_id, dedupeKey: `cnt:${count.id}:review:resolved:${count.round}`,
    facts: { count_id: count.id, count_number: count.count_number, outcome, by_name: await actorName(client, auth), at: nowIso() },
  });
}
