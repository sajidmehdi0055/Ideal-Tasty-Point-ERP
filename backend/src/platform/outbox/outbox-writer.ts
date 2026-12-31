import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { nodeId } from '../node.js';

/**
 * Transactional outbox (P1 notifications design 2.1, 2.2, 6.2). Platform code,
 * not Notifications code: P4 sync may read the same outbox later.
 */
/**
 * POS_CREDIT_REQUEST: POS-3 credit approvals (pos-3-contract.md 9.2, migration 202612140010 part 15).
 * POS_RIDER_HANDOVER: POS-4 "rider late" (pos-4-contract.md 9, migration 202612150010 part 12).
 * RECIPE_CHANGE: RCP-1 recipe change approvals (rcp-1-prd-0-contract.md 10, migration 202612160030 part 8); entity id = the version id.
 */
/** POS-5 (pos-5-contract.md 11, migration 202612200010 part 14): approval requests, the day close, write-offs, card refunded in cash. */
/** WASTAGE: Mahir 5.5 wastage approvals (mahir-5.5-wastage-contract.md 4, migration 202612310070 part 8); entity id = the entry id. */
/** SUPPLIER_PAYMENT: Mahir 4.4 supplier payment approvals (mahir-4.4-supplier-ledger-contract.md 5, migration 202612310390 part 2); entity id = the payment or reversal id. */
/** STOCK_ADJUSTMENT: Mahir 4.6 stock adjustment approvals (mahir-4.6-adjustment-contract.md 1.6, migration 202612310450 part 1); entity id = the document id. */
/** STAFF: Mahir 11.5 "left, login still open" (mahir-11.5-staff-contract.md 6, migration 202612310900 part 1); entity id = the staff id. */
export const ENTITY_TYPES = [
  'REQUISITION', 'TRANSFER', 'COUNT', 'STOCK_POSITION', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER', 'RECIPE_CHANGE',
  'POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND', 'WASTAGE', 'SUPPLIER_PAYMENT', 'STOCK_ADJUSTMENT', 'STAFF',
] as const;
export type OutboxEntityType = typeof ENTITY_TYPES[number];

export interface OutboxEventInput {
  eventType: string;
  branchId: string;
  entityType: OutboxEntityType;
  /** STOCK_POSITION: the item id; the location is in locationId. */
  entityId: string;
  /** Used for Kitchen / location scoping of recipients (2.4); null = none. */
  locationId: string | null;
  /** Already validated by the producer's zod schema (2.3: never balances). */
  facts: Record<string, unknown>;
  /** UNIQUE: a repeated producer call (or a replayed sync batch) adds nothing (2.5). */
  dedupeKey: string;
  /** Who caused it; never notified of their own action (2.4). */
  actorId: string | null;
  /**
   * POS-4 (pos-4-contract.md 9.2): the event is not due before this time (an
   * ISO timestamp read from the database); the worker claims only due events.
   * Absent: due at once (clock_timestamp()).
   */
  notBefore?: string;
}

/**
 * Appends one event in the caller's business transaction, so the event exists
 * if and only if the change commits. Must be called while the record's own row
 * lock is held (2.6): `entity_seq` is drawn here, so two events of one record
 * are numbered in commit order. `pg_notify` is delivered at COMMIT only.
 * Returns false when an event with the same dedupe key already exists.
 */
export async function appendOutboxEvent(client: Pick<PoolClient, 'query'>, event: OutboxEventInput): Promise<boolean> {
  // One round trip: the insert, and the wake-up only when a row was inserted.
  const inserted = await client.query(
    `WITH ins AS (
       INSERT INTO outbox_event (id, event_type, home_node, branch_id, entity_type, entity_id, location_id, facts, dedupe_key, actor_id, entity_seq,
                                 next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, nextval('outbox_entity_seq'), COALESCE($11::timestamptz, clock_timestamp()))
       ON CONFLICT (dedupe_key) DO NOTHING RETURNING 1)
     SELECT pg_notify('outbox', '') FROM ins`,
    [randomUUID(), event.eventType, nodeId(), event.branchId, event.entityType, event.entityId, event.locationId,
      JSON.stringify(event.facts), event.dedupeKey, event.actorId, event.notBefore ?? null],
  );
  return (inserted.rowCount ?? 0) > 0;
}
