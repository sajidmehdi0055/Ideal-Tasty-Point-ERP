import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { BatchAccess, ProductionRepository } from '../application/production-repository.js';
import type { RetryIdentity } from '../application/recipe-repository.js';
import { toPage, type Page } from '../domain/paging.js';
import { BATCH_OWNER_MANAGER_ROLES, type BatchInput, type BatchItem, type BatchListQuery, type BatchRow } from '../domain/production.js';
import { APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE, type StockMovement } from '../domain/stock.js';
import { readActor, withActorRole, type ActorRow } from './actor-row.js';
import { lockStockPair } from './pair-lock.js';
import { sessionIdOf } from './recipe-audit.js';
import { appendStockMovementAudit } from './stock-audit.js';
import { readerFor, withTransaction } from './transaction.js';

type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';
const UNIQUE_VIOLATION = '23505';
const fieldOf = (error: unknown, field: 'code' | 'message' | 'constraint'): string =>
  typeof error === 'object' && error !== null && field in error ? String((error as Record<string, unknown>)[field]) : '';

const locationNotFound = () => new AppError(404, 'LOCATION_NOT_FOUND', 'Kitchen not found');
const batchNotFound = () => new AppError(404, 'BATCH_NOT_FOUND', 'Batch not found');
const isOwnerOrManager = (role: string) => BATCH_OWNER_MANAGER_ROLES.includes(role);

interface BatchDbRow {
  id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL'; location_id: string; location_name: string;
  item_id: string; item_code: string; item_name: string; base_uom: string; needs_kitchen_approval: boolean;
  pack_variant_id: string | null; pack_label: string | null; quantity: string; quantity_base: string; note: string | null; reason: string | null;
  reversal_of: string | null; reversal_of_number: string | null;
  reversed_id: string | null; reversed_number: string | null; reversed_at: Date | null; reversed_by_name: string | null;
  recorded_by: string; recorded_by_name: string; recorded_role: string; created_at: Date; created_at_text: string; business_date: string;
  today: boolean;
}

const BATCH_SELECT = `
  SELECT b.id, b.batch_number, b.kind, b.location_id, sl.name AS location_name,
         b.item_id, im.item_code, im.item_name, bu.name AS base_uom, im.needs_kitchen_approval,
         b.pack_variant_id,
         CASE WHEN b.pack_variant_id IS NULL THEN NULL ELSE pu.name || ' of ' || trim_scale(b.conversion_factor)::text || ' ' || bu.name END AS pack_label,
         trim_scale(b.quantity)::text AS quantity, trim_scale(b.quantity_base)::text AS quantity_base, b.note, b.reason,
         b.reversal_of, ob.batch_number AS reversal_of_number,
         rv.id AS reversed_id, rv.batch_number AS reversed_number, rv.created_at AS reversed_at, ru.display_name AS reversed_by_name,
         b.recorded_by, u.display_name AS recorded_by_name, b.recorded_role, b.created_at, b.created_at::text AS created_at_text,
         b.business_date::text AS business_date, b.business_date = (now() AT TIME ZONE 'Asia/Karachi')::date AS today
  FROM production_batch b
  JOIN stock_location sl ON sl.id = b.location_id
  JOIN item_master im ON im.id = b.item_id
  JOIN uom_master bu ON bu.id = b.base_uom_id
  JOIN app_user u ON u.id = b.recorded_by
  LEFT JOIN pack_variant pv ON pv.id = b.pack_variant_id
  LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
  LEFT JOIN production_batch ob ON ob.id = b.reversal_of
  LEFT JOIN production_batch rv ON rv.reversal_of = b.id
  LEFT JOIN app_user ru ON ru.id = rv.recorded_by`;

/**
 * May this caller reverse the batch now (7.3, PKQ-76, MINOR-6)? Owner /
 * Manager: any batch not yet reversed. Anyone else with "Record batches":
 * only on the batch's own day, never a batch an Owner / Manager recorded nor
 * one of an item that needs kitchen approval (now).
 */
function canReverse(row: BatchDbRow, role: string, access: BatchAccess): boolean {
  if (!access.canRecord || row.kind !== 'BATCH' || row.reversed_id !== null) return false;
  if (isOwnerOrManager(role)) return true;
  return row.today && !isOwnerOrManager(row.recorded_role) && !row.needs_kitchen_approval;
}

function toBatchRow(row: BatchDbRow, role: string, access: BatchAccess): BatchRow {
  return {
    id: row.id, batch_number: row.batch_number, kind: row.kind,
    location: { id: row.location_id, name: row.location_name },
    item: { id: row.item_id, code: row.item_code, name: row.item_name, base_uom: row.base_uom },
    pack_variant_id: row.pack_variant_id, pack_label: row.pack_label, quantity: row.quantity, quantity_base: row.quantity_base,
    note: row.note, reason: row.reason,
    reversal_of: row.reversal_of === null ? null : { id: row.reversal_of, batch_number: row.reversal_of_number! },
    reversed_by: row.reversed_id === null ? null : {
      id: row.reversed_id, batch_number: row.reversed_number!, at: row.reversed_at!.toISOString(), by_name: row.reversed_by_name ?? '',
    },
    recorded_by: { id: row.recorded_by, name: row.recorded_by_name, role: row.recorded_role },
    created_at: row.created_at.toISOString(), business_date: row.business_date,
    can_reverse: canReverse(row, role, access),
  };
}

async function readBatch(db: Db, id: string): Promise<BatchDbRow | null> {
  return (await db.query<BatchDbRow>(`${BATCH_SELECT} WHERE b.id = $1`, [id])).rows[0] ?? null;
}

/** The only location a Kitchen login works at here: its main kitchen (review m-1); null = any of the branch. */
const kitchenOf = (actor: ActorRow): string | null | 'NONE' => (actor.role === 'KITCHEN' ? actor.kitchen_location_id ?? 'NONE' : null);

async function insertMovement(client: PoolClient, auth: AuthContext, itemId: string, locationId: string,
  type: 'PRODUCTION_OUTPUT' | 'PRODUCTION_REVERSAL', delta: string): Promise<StockMovement> {
  const row = (await client.query<Omit<StockMovement, 'created_at'> & { created_at: Date }>(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
     VALUES ($1, $2, $3, $4, $5, NULL) RETURNING id, item_id, location_id, movement_type, quantity_delta::text AS quantity_delta, reason, created_at`,
    [randomUUID(), itemId, locationId, type, delta],
  )).rows[0]!;
  const movement: StockMovement = { ...row, created_at: row.created_at.toISOString() };
  // Marks the pair moved: the transaction writes its live STOCK_POSITION at the end (existing hook).
  await appendStockMovementAudit(client, auth, movement);
  return movement;
}

async function appendProductionAudit(client: Db, auth: AuthContext, batchId: string, action: 'RECORD' | 'REVERSE', after: Record<string, unknown>) {
  // actor_id = the batch's recorded_by = the session user; actor_role stamped by the database (MINOR-2).
  await client.query(
    `INSERT INTO production_audit (id, branch_id, batch_id, action, actor_id, session_id, after_data) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [randomUUID(), auth.branchId, batchId, action, auth.userId, sessionIdOf(auth), JSON.stringify(after)],
  );
}

/**
 * PRD-0 batches on PostgreSQL (2.4 "Record a batch" / "Reverse a batch"):
 * retry identity -> the caller's row FOR SHARE -> location FOR SHARE -> item
 * FOR SHARE -> pack FOR SHARE -> the item:location pair lock (the order of
 * opening stock, adjustments and transfers). The batch trigger repeats every
 * rule from the user row (2.2 part 6).
 */
export class PgProductionRepository implements ProductionRepository {
  constructor(private readonly pool: Pool) {}

  private async retry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        if (fieldOf(error, 'code') === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === 'production_batch_request_unique' && attempt === 0) continue;
        throw mapRace(error);
      }
    }
  }

  /** (1) The retry identity: same key and body -> the stored row as it is now; another body -> 409. */
  private async prior(client: PoolClient, retry: RetryIdentity, auth: AuthContext, access: BatchAccess): Promise<BatchRow | null> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`production-batch:${auth.branchId}:${auth.userId}:${retry.key}`]);
    const prior = (await client.query<{ id: string; request_hash: string }>(
      'SELECT id, request_hash FROM production_batch WHERE branch_id = $1 AND recorded_by = $2 AND request_key = $3',
      [auth.branchId, auth.userId, retry.key],
    )).rows[0];
    if (!prior) return null;
    if (prior.request_hash !== retry.hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used with a different batch entry');
    const actor = await readActor(client, auth, { lock: false });
    return toBatchRow((await readBatch(client, prior.id))!, actor.role, access);
  }

  record(input: BatchInput, retry: RetryIdentity, auth: AuthContext, access: BatchAccess) {
    return this.retry(() => withTransaction(this.pool, async client => {
      const replay = await this.prior(client, retry, auth, access);
      if (replay) return { row: replay, replay: true };
      // (2) The caller's row: role and main kitchen.
      const actor = await readActor(client, auth, { lock: true });
      const own = kitchenOf(actor);
      const locationId = input.location_id ?? (own !== null && own !== 'NONE' ? own : null);
      if (locationId === null) {
        if (own === 'NONE') throw locationNotFound();
        throw new AppError(400, 'LOCATION_REQUIRED', 'Choose the kitchen where the batch was made');
      }
      if (own !== null && locationId !== own) throw locationNotFound();
      // (3) Location FOR SHARE.
      const location = (await client.query<{ branch_id: string; location_type: string; active: boolean }>(
        'SELECT branch_id, location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [locationId],
      )).rows[0];
      if (!location || location.branch_id !== auth.branchId) throw locationNotFound();
      if (location.location_type !== 'KITCHEN') throw new AppError(409, 'BATCH_LOCATION_NOT_KITCHEN', 'Batches are recorded at a kitchen (not a store or a freezer)');
      if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'This kitchen is switched off');
      // (4) Item FOR SHARE.
      const item = (await client.query<{ branch_id: string; active: boolean; primary_item_type: string; needs_kitchen_approval: boolean }>(
        'SELECT branch_id, active, primary_item_type, needs_kitchen_approval FROM item_master WHERE id = $1 FOR SHARE', [input.item_id],
      )).rows[0];
      if (!item || item.branch_id !== auth.branchId) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
      if (!item.active) throw new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
      if (item.primary_item_type !== 'WIP_SEMI_FINISHED') {
        throw new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Only prepared (WIP / semi-finished) items are recorded as batches');
      }
      // (5) Pack FOR SHARE.
      let factor = '1';
      if (input.pack_variant_id) {
        const pack = (await client.query<{ item_id: string; active: boolean; conversion_factor: string }>(
          'SELECT item_id, active, conversion_factor::text AS conversion_factor FROM pack_variant WHERE id = $1 FOR SHARE', [input.pack_variant_id],
        )).rows[0];
        if (!pack || pack.item_id !== input.item_id || !pack.active) {
          throw new AppError(409, 'BATCH_PACK_INVALID', 'The pack is not an active pack of this item');
        }
        factor = pack.conversion_factor;
      }
      // (6) Q-046 from the user row.
      if (item.needs_kitchen_approval && !isOwnerOrManager(actor.role)) {
        throw new AppError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY', APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE);
      }
      // (7) Pair lock; (8) movement + its audit; (9) the batch row; (10) its audit.
      await lockStockPair(client, input.item_id, locationId);
      const base = (await client.query<{ base: string }>('SELECT round($1::numeric * $2::numeric, 6)::text AS base', [input.quantity, factor])).rows[0]!.base;
      if (Number(base) <= 0) throw new AppError(400, 'VALIDATION_ERROR', 'The quantity is below 0.000001 of the base unit');
      const movement = await insertMovement(client, withActorRole(auth, actor), input.item_id, locationId, 'PRODUCTION_OUTPUT', base);
      const batchId = randomUUID();
      await client.query(
        `INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason,
                                       stock_movement_id, request_key, request_hash, recorded_by, session_id)
         VALUES ($1, $2, 'BATCH', $3, $4, $5, $6, $7, NULL, NULL, $8, $9, $10, $11, $12)`,
        [batchId, auth.branchId, locationId, input.item_id, input.pack_variant_id ?? null, input.quantity, input.note ?? null, movement.id,
          retry.key, retry.hash, actor.id, sessionIdOf(auth)],
      );
      const saved = (await readBatch(client, batchId))!;
      await appendProductionAudit(client, auth, batchId, 'RECORD', {
        batch_number: saved.batch_number, location_id: locationId, item_id: input.item_id, pack_variant_id: input.pack_variant_id ?? null,
        quantity: saved.quantity, quantity_base: saved.quantity_base, note: saved.note,
      });
      return { row: toBatchRow(saved, actor.role, access), replay: false };
    }));
  }

  reverse(batchId: string, reason: string, retry: RetryIdentity, auth: AuthContext, access: BatchAccess) {
    return this.retry(() => withTransaction(this.pool, async client => {
      const replay = await this.prior(client, retry, auth, access);
      if (replay) return { row: replay, replay: true };
      const actor = await readActor(client, auth, { lock: true });
      const original = await readBatch(client, batchId);
      const own = kitchenOf(actor);
      const branchOf = original ? (await client.query<{ branch_id: string }>('SELECT branch_id FROM production_batch WHERE id = $1', [batchId])).rows[0]!.branch_id : null;
      if (!original || branchOf !== auth.branchId || (own !== null && original.location_id !== own)) throw batchNotFound();
      if (original.kind === 'REVERSAL') throw new AppError(409, 'BATCH_IS_REVERSAL', 'A reversal cannot be reversed; record a new batch instead');
      const alreadyReversed = async (row: BatchDbRow) => {
        if (row.reversed_id === null) return;
        throw new AppError(409, 'BATCH_ALREADY_REVERSED', 'This batch was already taken back',
          { reversal: toBatchRow((await readBatch(client, row.reversed_id))!, actor.role, access) });
      };
      await alreadyReversed(original);
      if (!isOwnerOrManager(actor.role) && !original.today) {
        throw new AppError(403, 'BATCH_REVERSAL_DAY_PASSED', "Only the Owner or Manager can take back a batch of an earlier day.");
      }
      // Location and item FOR SHARE, no active / pack / factor check: the reversal copies what the batch stored (m-2).
      await client.query('SELECT 1 FROM stock_location WHERE id = $1 FOR SHARE', [original.location_id]);
      const item = (await client.query<{ needs_kitchen_approval: boolean }>(
        'SELECT needs_kitchen_approval FROM item_master WHERE id = $1 FOR SHARE', [original.item_id],
      )).rows[0]!;
      if (!isOwnerOrManager(actor.role) && (isOwnerOrManager(original.recorded_role) || item.needs_kitchen_approval)) {
        throw new AppError(403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY', 'Only the Owner or Manager can take this batch back.');
      }
      await lockStockPair(client, original.item_id, original.location_id);
      // A reversal racing this one committed while we waited on the pair lock.
      await alreadyReversed((await readBatch(client, batchId))!);
      const balance = (await client.query<{ balance: string }>(
        'SELECT trim_scale(COALESCE(sum(quantity_delta), 0))::text AS balance FROM stock_movement WHERE item_id = $1 AND location_id = $2',
        [original.item_id, original.location_id],
      )).rows[0]!.balance;
      if (Number(balance) < Number(original.quantity_base)) {
        throw new AppError(409, 'REVERSAL_WOULD_GO_NEGATIVE',
          `Not enough left at ${original.location_name} to take this batch back. Record the correct batch first, then reverse this one.`,
          access.canSeeStock ? { balance, quantity_base: original.quantity_base } : undefined);
      }
      const movement = await insertMovement(client, withActorRole(auth, actor), original.item_id, original.location_id, 'PRODUCTION_REVERSAL',
        `-${original.quantity_base}`);
      const reversalId = randomUUID();
      await client.query(
        `INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason,
                                       stock_movement_id, request_key, request_hash, recorded_by, session_id)
         VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, NULL, $7, $8, $9, $10, $11, $12, $13)`,
        [reversalId, auth.branchId, original.location_id, original.item_id, original.pack_variant_id, original.quantity, batchId, reason, movement.id,
          retry.key, retry.hash, actor.id, sessionIdOf(auth)],
      );
      const saved = (await readBatch(client, reversalId))!;
      await appendProductionAudit(client, auth, reversalId, 'REVERSE', {
        batch_number: saved.batch_number, reversal_of: batchId, reversal_of_number: original.batch_number, location_id: original.location_id,
        item_id: original.item_id, pack_variant_id: original.pack_variant_id, quantity: saved.quantity, quantity_base: saved.quantity_base, reason,
      });
      return { row: toBatchRow(saved, actor.role, access), replay: false };
    }));
  }

  async list(query: BatchListQuery, auth: AuthContext, access: BatchAccess): Promise<Page<BatchRow>> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    if (own === 'NONE' || (own !== null && query.location_id !== undefined && query.location_id !== own)) return { rows: [], next_cursor: null };
    const today = (await db.query<{ today: string }>("SELECT ((now() AT TIME ZONE 'Asia/Karachi')::date)::text AS today")).rows[0]!.today;
    const noDates = query.date_from === undefined && query.date_to === undefined;
    const cursor = query.cursor ?? null;
    const result = await db.query<BatchDbRow>(
      `${BATCH_SELECT}
       WHERE b.branch_id = $1 AND ($2::uuid IS NULL OR b.location_id = $2) AND ($3::uuid IS NULL OR b.item_id = $3)
         AND ($4::date IS NULL OR b.business_date >= $4) AND ($5::date IS NULL OR b.business_date <= $5)
         AND ($6::text IS NULL OR b.kind = $6)
         AND ($7::date IS NULL OR (b.business_date, b.created_at, b.id) < ($7::date, $8::timestamptz, $9::uuid))
       ORDER BY b.business_date DESC, b.created_at DESC, b.id DESC
       LIMIT $10`,
      [auth.branchId, own ?? query.location_id ?? null, query.item_id ?? null, noDates ? today : query.date_from ?? null,
        noDates ? today : query.date_to ?? null, query.kind ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1],
    );
    return toPage(result.rows, query.limit, row => [row.business_date, row.created_at_text, row.id], row => toBatchRow(row, actor.role, access));
  }

  async get(batchId: string, auth: AuthContext, access: BatchAccess): Promise<BatchRow | null> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    const row = (await db.query<BatchDbRow>(`${BATCH_SELECT} WHERE b.id = $1 AND b.branch_id = $2`, [batchId, auth.branchId])).rows[0];
    if (!row || own === 'NONE' || (own !== null && row.location_id !== own)) return null;
    return toBatchRow(row, actor.role, access);
  }

  /** The phone's item tiles (8.8, 12.6): active WIP items with their active packs, those recorded here in the last 14 days first. */
  async items(locationId: string | null, auth: AuthContext): Promise<BatchItem[]> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    if (own === 'NONE' || (own !== null && locationId !== null && locationId !== own)) return [];
    const at = own ?? locationId;
    const result = await db.query<{ item_id: string; code: string; name: string; base_uom: string; last_used_at: Date | null;
      packs: { id: string; label: string; conversion_factor: string }[] }>(
      `SELECT im.id AS item_id, im.item_code AS code, im.item_name AS name, bu.name AS base_uom,
              (SELECT max(b.created_at) FROM production_batch b
               WHERE b.item_id = im.id AND b.location_id = $2 AND b.kind = 'BATCH'
                 AND b.business_date >= (now() AT TIME ZONE 'Asia/Karachi')::date - 14) AS last_used_at,
              COALESCE((SELECT json_agg(json_build_object('id', pv.id, 'label', pu.name || ' of ' || trim_scale(pv.conversion_factor)::text || ' ' || bu.name,
                                                          'conversion_factor', trim_scale(pv.conversion_factor)::text) ORDER BY pv.conversion_factor, pv.id)
                        FROM pack_variant pv JOIN uom_master pu ON pu.id = pv.pack_uom_id
                        WHERE pv.item_id = im.id AND pv.active), '[]'::json) AS packs
       FROM item_master im JOIN uom_master bu ON bu.id = im.base_uom_id
       WHERE im.branch_id = $1 AND im.active AND im.primary_item_type = 'WIP_SEMI_FINISHED'
       ORDER BY last_used_at DESC NULLS LAST, lower(im.item_name), im.id`,
      [auth.branchId, at],
    );
    return result.rows.map(row => ({ ...row, last_used_at: row.last_used_at === null ? null : new Date(row.last_used_at).toISOString() }));
  }
}

/** Database refusals that slipped past the checks (races) -> the clean answers of 8.8. */
function mapRace(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const code = fieldOf(error, 'code');
  const message = fieldOf(error, 'message');
  if (code === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === 'production_batch_reversal_of_key') {
    return new AppError(409, 'BATCH_ALREADY_REVERSED', 'This batch was already taken back');
  }
  if (code !== RAISED) return error;
  if (message.startsWith('ACTOR_INVALID')) return new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
  if (message.startsWith('BATCH_NOT_YOUR_KITCHEN')) return locationNotFound();
  if (message.startsWith('LOCATION_INACTIVE')) return new AppError(409, 'LOCATION_INACTIVE', 'This kitchen is switched off');
  if (message.startsWith('ITEM_INACTIVE')) return new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
  if (message.startsWith('BATCH_ITEM_NOT_WIP')) return new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Only prepared (WIP / semi-finished) items are recorded as batches');
  if (/^BATCH_PACK_(INACTIVE|NOT_OF_ITEM)/.test(message)) return new AppError(409, 'BATCH_PACK_INVALID', 'The pack is not an active pack of this item');
  if (message.startsWith('APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY')) {
    return new AppError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY', APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE);
  }
  if (message.startsWith('BATCH_REVERSAL_DAY_PASSED')) {
    return new AppError(403, 'BATCH_REVERSAL_DAY_PASSED', 'Only the Owner or Manager can take back a batch of an earlier day.');
  }
  if (message.startsWith('BATCH_REVERSAL_OWNER_MANAGER_ONLY')) {
    return new AppError(403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY', 'Only the Owner or Manager can take this batch back.');
  }
  return error;
}
