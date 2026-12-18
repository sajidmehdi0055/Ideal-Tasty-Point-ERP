import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import { markPairLocked, markPairMoved } from '../../platform/outbox/record-locks.js';
import {
  validateConsumeBatch, validateTakeBackBatch, type SaleCause, type SaleConsumeInput, type SaleConsumeResult, type SaleTakeBackInput,
  type SaleTakeBackResult, type StockFromSales,
} from '../application/stock-from-sales.js';

/**
 * PostgreSQL implementation of StockFromSales (docs/engineering/pos-6-contract.md
 * 2.4, 5.2, 5.3, 17.1, 17.3). Everything runs in the caller's transaction, in
 * the one lock order of 2.4: the actor's user row FOR SHARE (the sale-actor
 * check) -> [take-back: the consumptions FOR UPDATE] -> locations FOR SHARE
 * -> [consume: recipe locks (shared) and the recipes in force] -> stock items
 * FOR SHARE -> pair locks in (item, location) order -> multi-row inserts,
 * chunked to at most 500 rows a statement. The triggers repeat every rule.
 */

/** Rows per multi-row INSERT (17.1). */
const CHUNK = 500;
const RAISED = 'P0001';

const chunks = <T>(rows: T[]): T[][] => {
  const out: T[][] = [];
  for (let at = 0; at < rows.length; at += CHUNK) out.push(rows.slice(at, at + CHUNK));
  return out;
};

/** Exact decimal sums: numeric(18,6) quantities as integer millionths (never floating point, 5.2 step 3). */
const SCALE = 1_000_000n;
function toMicro(text: string): bigint {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole) * SCALE + BigInt((fraction + '000000').slice(0, 6));
  return negative ? -value : value;
}
function fromMicro(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / SCALE}.${(abs % SCALE).toString().padStart(6, '0')}`;
}

/** SALE_ACTOR_INVALID from the database (user switched off or permission removed after the route check) -> 403 (5.4). */
function mapActorError(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === RAISED && 'message' in error
    && String(error.message).startsWith('SALE_ACTOR_INVALID')) {
    return new AppError(403, 'SALE_ACTOR_INVALID', 'You may no longer do this; sign in again');
  }
  return error;
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapActorError(error);
  }
}

/** Step 1: the sale-actor check of rule 8 (the user row FOR SHARE inside the function); the role to stamp the audit. */
async function actorRole(tx: PoolClient, userId: string, branchId: string, cause: SaleCause | 'TAKE_BACK'): Promise<string> {
  return (await tx.query<{ role: string }>({
    name: 'pos6-sale-actor', text: 'SELECT inventory_sale_actor_role($1::uuid, $2, $3) AS role', values: [userId, branchId, cause],
  })).rows[0]!.role;
}

async function lockLocations(tx: PoolClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.query({
    name: 'pos6-lock-locations', text: 'SELECT id FROM stock_location WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', values: [[...new Set(ids)]],
  });
}

async function lockItems(tx: PoolClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.query({
    name: 'pos6-lock-items', text: 'SELECT id FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', values: [[...new Set(ids)]],
  });
}

/** Step 6: every pair of the call, sorted (item, location), one statement; recorded for the live writer. */
async function lockPairs(tx: PoolClient, pairs: { itemId: string; locationId: string }[]): Promise<void> {
  const sorted = [...new Map(pairs.map(pair => [`${pair.itemId}:${pair.locationId}`, pair])).values()]
    .sort((a, b) => (a.itemId === b.itemId ? (a.locationId < b.locationId ? -1 : 1) : a.itemId < b.itemId ? -1 : 1));
  if (sorted.length === 0) return;
  // unnest returns the rows in array order; each lock is the ledger trigger's key (pair-lock.ts).
  await tx.query({
    name: 'pos6-lock-pairs',
    text: `SELECT pg_advisory_xact_lock(hashtextextended(p.item_id || ':' || p.location_id, 0))
           FROM unnest($1::text[], $2::text[]) AS p(item_id, location_id)`,
    values: [sorted.map(pair => pair.itemId), sorted.map(pair => pair.locationId)],
  });
  for (const pair of sorted) markPairLocked(tx, pair.itemId, pair.locationId);
}

interface MovementRow { id: string; consumptionId: string; itemId: string; locationId: string; quantityBase: string; reverses: string | null }

/** Step 7 tail: the movements, their links, their audits (stamped from the consumption by the database). */
async function writeMovements(tx: PoolClient, branchId: string, actor: { userId: string; role: string }, type: 'SALE' | 'SALE_REVERSAL',
  rows: MovementRow[]): Promise<void> {
  for (const part of chunks(rows)) {
    const written = (await tx.query<{ id: string; created_at: Date }>({
      name: 'pos6-insert-movements',
      text: `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
             SELECT m.id, m.item_id, m.location_id, $4, m.delta, NULL
             FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $5::numeric[]) AS m(id, item_id, location_id, delta)
             RETURNING id, created_at`,
      values: [part.map(row => row.id), part.map(row => row.itemId), part.map(row => row.locationId), type,
        part.map(row => (type === 'SALE' ? `-${row.quantityBase}` : row.quantityBase))],
    })).rows;
    const createdAt = new Map(written.map(row => [row.id, row.created_at.toISOString()]));
    await tx.query({
      name: 'pos6-insert-links',
      text: `INSERT INTO sale_movement (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base, reverses_movement_id)
             SELECT l.movement_id, $1, l.consumption_id, $2, l.item_id, l.location_id, l.quantity_base, l.reverses
             FROM unnest($3::uuid[], $4::uuid[], $5::uuid[], $6::uuid[], $7::numeric[], $8::uuid[])
               AS l(movement_id, consumption_id, item_id, location_id, quantity_base, reverses)`,
      values: [branchId, type, part.map(row => row.id), part.map(row => row.consumptionId), part.map(row => row.itemId),
        part.map(row => row.locationId), part.map(row => row.quantityBase), part.map(row => row.reverses)],
    });
    // The audit (CREATE, after = the movement), as appendStockMovementAudit does; it also marks the pair moved (live STOCK_POSITION at COMMIT).
    for (const row of part) markPairMoved(tx, branchId, row.itemId, row.locationId);
    await tx.query({
      name: 'pos6-insert-audits',
      text: `INSERT INTO stock_movement_audit (id, stock_movement_id, branch_id, actor_id, actor_role, action, before_data, after_data)
             SELECT a.id, a.movement_id, $1, $2, $3, 'CREATE', NULL, a.after_data
             FROM unnest($4::uuid[], $5::uuid[], $6::jsonb[]) AS a(id, movement_id, after_data)`,
      values: [branchId, actor.userId, actor.role, part.map(() => randomUUID()), part.map(row => row.id),
        part.map(row => JSON.stringify({
          id: row.id, item_id: row.itemId, location_id: row.locationId, movement_type: type,
          quantity_delta: type === 'SALE' ? `-${row.quantityBase}` : row.quantityBase, reason: null, created_at: createdAt.get(row.id),
        }))],
    });
  }
}

interface Planned {
  input: SaleConsumeInput;
  id: string;
  kind: 'DEDUCTED' | 'FROM_SPARE' | 'NO_RECIPE' | 'NO_LOCATION';
  sourceConsumptionId: string | null;
  parts: { partNo: number; kind: 'SIZE' | 'ADDON'; targetId: string; quantity: number; versionId: string | null }[];
  totals: Map<string, bigint>;
}

export class PgStockFromSales implements StockFromSales {
  async consumeOnReady(tx: PoolClient, input: SaleConsumeInput): Promise<SaleConsumeResult> {
    return (await this.consumeOnReadyBatch(tx, [input]))[0]!;
  }

  async reverseOnTakeBack(tx: PoolClient, input: SaleTakeBackInput): Promise<SaleTakeBackResult> {
    return (await this.reverseOnTakeBackBatch(tx, [input]))[0]!;
  }

  consumeOnReadyBatch(tx: PoolClient, rawInputs: SaleConsumeInput[]): Promise<SaleConsumeResult[]> {
    return guarded(async () => {
      const inputs = validateConsumeBatch(rawInputs);
      if (inputs.length === 0) return [];
      const { branchId, actor } = inputs[0]!;
      // (1) The actor (FOR SHARE) and the role to stamp, once per cause of the call.
      let role = '';
      for (const cause of [...new Set(inputs.map(input => input.cause))].sort()) role = await actorRole(tx, actor.userId, branchId, cause);
      // Already there (rule 5): the same (line, ready_seq) -> ALREADY_DONE, nothing written.
      const existing = new Map((await tx.query<{ id: string; order_line_id: string; ready_seq: number }>({
        name: 'pos6-existing',
        text: `SELECT c.id, c.order_line_id, c.ready_seq FROM sale_consumption c
               JOIN unnest($1::uuid[], $2::int[]) AS k(line_id, ready_seq) ON k.line_id = c.order_line_id AND k.ready_seq = c.ready_seq`,
        values: [inputs.map(input => input.orderLineId), inputs.map(input => input.readySeq)],
      })).rows.map(row => [`${row.order_line_id}:${row.ready_seq}`, row.id]));
      const fresh = inputs.filter(input => !existing.has(`${input.orderLineId}:${input.readySeq}`));
      // Spares (rule 3): the single un-reversed consumption of the cancelled line.
      const spareInputs = fresh.filter(input => input.fromSpare);
      const sources = new Map<string, string>();
      if (spareInputs.length > 0) {
        for (const row of (await tx.query<{ id: string; order_line_id: string }>({
          name: 'pos6-spare-sources',
          text: `SELECT id, order_line_id FROM sale_consumption WHERE order_line_id = ANY($1::uuid[]) AND branch_id = $2 AND reversed_at IS NULL`,
          values: [spareInputs.map(input => input.fromSpare!.sourceOrderLineId), branchId],
        })).rows) sources.set(row.order_line_id, row.id);
        for (const input of spareInputs) {
          if (!sources.has(input.fromSpare!.sourceOrderLineId)) {
            throw new Error(`SPARE_SOURCE_NOT_FOUND: no open consumption of line ${input.fromSpare!.sourceOrderLineId} (spare ${input.fromSpare!.spareId}, line ${input.orderLineId})`);
          }
        }
      }
      // (3) Locations FOR SHARE (id order).
      await lockLocations(tx, fresh.flatMap(input => (input.locationId ? [input.locationId] : [])));
      // (4) Recipes in force for the located, non-spare lines: shared recipe locks in id order (17.3), then one read.
      const located = fresh.filter(input => !input.fromSpare && input.locationId !== null);
      const targets = [...new Set(located.flatMap(input => [input.menuItemSizeId, ...input.addons.map(addon => addon.addonId)]))];
      const versions = new Map<string, string>();
      const lines = new Map<string, { itemId: string; quantityBase: string; orderTypes: string[] | null }[]>();
      if (targets.length > 0) {
        await tx.query({
          name: 'pos6-recipe-locks',
          text: `SELECT pg_advisory_xact_lock_shared(hashtextextended('menu_recipe:' || r.id::text, 0))
                 FROM (SELECT id FROM menu_recipe WHERE target_id = ANY($1::uuid[]) ORDER BY id) AS r`,
          values: [targets],
        });
        for (const row of (await tx.query<{ target_id: string; version_id: string; item_id: string | null; quantity_base: string | null;
          order_types: string[] | null }>({
          name: 'pos6-recipes-in-force',
          text: `SELECT r.target_id, v.id AS version_id, l.item_id, l.quantity_base::text AS quantity_base, l.order_types
                 FROM menu_recipe r
                 JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
                 LEFT JOIN menu_recipe_line l ON l.version_id = v.id
                 WHERE r.target_id = ANY($1::uuid[])
                 ORDER BY r.target_id, l.line_no`,
          values: [targets],
        })).rows) {
          versions.set(row.target_id, row.version_id);
          if (!lines.has(row.target_id)) lines.set(row.target_id, []);
          if (row.item_id !== null) lines.get(row.target_id)!.push({ itemId: row.item_id, quantityBase: row.quantity_base!, orderTypes: row.order_types });
        }
      }
      // Kinds (5.2 step 2, P6-6, P6-13) and quantities (rule 2).
      const planned: Planned[] = fresh.map(input => {
        const base = { input, id: randomUUID(), sourceConsumptionId: null, parts: [], totals: new Map<string, bigint>() };
        if (input.fromSpare) return { ...base, kind: 'FROM_SPARE', sourceConsumptionId: sources.get(input.fromSpare.sourceOrderLineId)! };
        if (input.locationId === null) return { ...base, kind: 'NO_LOCATION' };
        const sizeVersion = versions.get(input.menuItemSizeId) ?? null;
        const parts: Planned['parts'] = [
          { partNo: 1, kind: 'SIZE', targetId: input.menuItemSizeId, quantity: 1, versionId: sizeVersion },
          ...input.addons.map((addon, index) => ({
            partNo: index + 2, kind: 'ADDON' as const, targetId: addon.addonId, quantity: addon.quantity, versionId: versions.get(addon.addonId) ?? null,
          })),
        ];
        if (sizeVersion === null) return { ...base, kind: 'NO_RECIPE', parts };
        const totals = new Map<string, bigint>();
        for (const part of parts) {
          if (part.versionId === null) continue;
          for (const line of lines.get(part.targetId) ?? []) {
            // Mahir 5.1: a line limited to order types counts only for those (NULL = all); all filtered -> DEDUCTED, 0 movements.
            if (line.orderTypes !== null && !line.orderTypes.includes(input.orderType)) continue;
            totals.set(line.itemId, (totals.get(line.itemId) ?? 0n) + toMicro(line.quantityBase) * BigInt(part.quantity * input.quantity));
          }
        }
        for (const [itemId, total] of totals) if (total === 0n) totals.delete(itemId);
        return { ...base, kind: 'DEDUCTED', parts, totals };
      });
      // (5) Stock items FOR SHARE (id order); (6) pair locks of the whole call.
      const pairs = planned.flatMap(plan => [...plan.totals.keys()].map(itemId => ({ itemId, locationId: plan.input.locationId! })));
      await lockItems(tx, pairs.map(pair => pair.itemId));
      await lockPairs(tx, pairs);
      // (7) consumptions -> parts -> SALE movements -> links -> audits.
      for (const part of chunks(planned)) {
        await tx.query({
          name: 'pos6-insert-consumptions',
          text: `INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity,
                                               movement_count, spare_id, source_consumption_id, actor_id, session_id)
                 SELECT c.id, $1, c.line_id, c.ready_seq, c.kind, c.cause, c.location_id, c.size_id, c.quantity, c.movement_count, c.spare_id,
                        c.source_id, $2, $3
                 FROM unnest($4::uuid[], $5::uuid[], $6::int[], $7::text[], $8::text[], $9::uuid[], $10::uuid[], $11::int[], $12::int[],
                             $13::uuid[], $14::uuid[])
                   AS c(id, line_id, ready_seq, kind, cause, location_id, size_id, quantity, movement_count, spare_id, source_id)`,
          values: [branchId, actor.userId, actor.sessionId, part.map(plan => plan.id), part.map(plan => plan.input.orderLineId),
            part.map(plan => plan.input.readySeq), part.map(plan => plan.kind), part.map(plan => plan.input.cause),
            part.map(plan => plan.input.locationId), part.map(plan => plan.input.menuItemSizeId), part.map(plan => plan.input.quantity),
            part.map(plan => plan.totals.size), part.map(plan => plan.input.fromSpare?.spareId ?? null), part.map(plan => plan.sourceConsumptionId)],
        });
      }
      const partRows = planned.flatMap(plan => plan.parts.map(p => ({ consumptionId: plan.id, ...p })));
      for (const part of chunks(partRows)) {
        await tx.query({
          name: 'pos6-insert-parts',
          text: `INSERT INTO sale_consumption_part (consumption_id, part_no, target_kind, target_id, quantity, recipe_version_id)
                 SELECT * FROM unnest($1::uuid[], $2::int[], $3::text[], $4::uuid[], $5::int[], $6::uuid[])`,
          values: [part.map(row => row.consumptionId), part.map(row => row.partNo), part.map(row => row.kind), part.map(row => row.targetId),
            part.map(row => row.quantity), part.map(row => row.versionId)],
        });
      }
      const movements: MovementRow[] = planned.flatMap(plan => [...plan.totals.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([itemId, total]) => ({ id: randomUUID(), consumptionId: plan.id, itemId, locationId: plan.input.locationId!, quantityBase: fromMicro(total), reverses: null })));
      await writeMovements(tx, branchId, { userId: actor.userId, role }, 'SALE', movements);
      const byLine = new Map(planned.map(plan => [plan.input.orderLineId, plan]));
      return inputs.map((input): SaleConsumeResult => {
        const done = existing.get(`${input.orderLineId}:${input.readySeq}`);
        if (done) return { status: 'ALREADY_DONE', consumptionId: done };
        const plan = byLine.get(input.orderLineId)!;
        const missing = plan.parts.filter(p => p.versionId === null).map(p => ({ kind: p.kind, id: p.targetId }));
        switch (plan.kind) {
          case 'FROM_SPARE': return { status: 'FROM_SPARE', consumptionId: plan.id, sourceConsumptionId: plan.sourceConsumptionId! };
          case 'NO_LOCATION': return { status: 'NO_LOCATION', consumptionId: plan.id };
          case 'NO_RECIPE': return { status: 'NO_RECIPE', consumptionId: plan.id, missing };
          default: return {
            status: 'DEDUCTED', consumptionId: plan.id, recipeVersionIds: plan.parts.flatMap(p => (p.versionId ? [p.versionId] : [])),
            movementCount: plan.totals.size, missing: missing.map(m => ({ kind: 'ADDON' as const, id: m.id })),
          };
        }
      });
    });
  }

  reverseOnTakeBackBatch(tx: PoolClient, rawInputs: SaleTakeBackInput[]): Promise<SaleTakeBackResult[]> {
    return guarded(async () => {
      const inputs = validateTakeBackBatch(rawInputs);
      if (inputs.length === 0) return [];
      const { branchId, actor } = inputs[0]!;
      // (1) The actor; (2) the consumptions FOR UPDATE (id order) and their stored SALE links.
      const role = await actorRole(tx, actor.userId, branchId, 'TAKE_BACK');
      const found = (await tx.query<{ id: string; order_line_id: string; ready_seq: number; location_id: string | null; reversed: boolean }>({
        name: 'pos6-lock-consumptions',
        text: `SELECT c.id, c.order_line_id, c.ready_seq, c.location_id, c.reversed_at IS NOT NULL AS reversed
               FROM sale_consumption c
               JOIN unnest($1::uuid[], $2::int[]) AS k(line_id, ready_seq) ON k.line_id = c.order_line_id AND k.ready_seq = c.ready_seq
               WHERE c.branch_id = $3
               ORDER BY c.id FOR UPDATE OF c`,
        values: [inputs.map(input => input.orderLineId), inputs.map(input => input.readySeq), branchId],
      })).rows;
      const byKey = new Map(found.map(row => [`${row.order_line_id}:${row.ready_seq}`, row]));
      const open = found.filter(row => !row.reversed);
      const sales = open.length === 0 ? [] : (await tx.query<{ movement_id: string; consumption_id: string; item_id: string; location_id: string; quantity_base: string }>({
        name: 'pos6-stored-sales',
        text: `SELECT movement_id, consumption_id, item_id, location_id, quantity_base::text AS quantity_base
               FROM sale_movement WHERE consumption_id = ANY($1::uuid[]) AND direction = 'SALE' ORDER BY consumption_id, item_id`,
        values: [open.map(row => row.id)],
      })).rows;
      // (3) stored locations, (5) stored items FOR SHARE (no active check, rule 6); (6) the stored pairs.
      await lockLocations(tx, open.flatMap(row => (row.location_id ? [row.location_id] : [])));
      await lockItems(tx, sales.map(row => row.item_id));
      await lockPairs(tx, sales.map(row => ({ itemId: row.item_id, locationId: row.location_id })));
      // (7) the take-back stamps -> SALE_REVERSAL per stored SALE -> links -> audits.
      if (open.length > 0) {
        await tx.query({
          name: 'pos6-stamp-takeback',
          text: 'UPDATE sale_consumption SET reversed_by = $2, reversed_session_id = $3 WHERE id = ANY($1::uuid[])',
          values: [open.map(row => row.id), actor.userId, actor.sessionId],
        });
      }
      await writeMovements(tx, branchId, { userId: actor.userId, role }, 'SALE_REVERSAL', sales.map(row => ({
        id: randomUUID(), consumptionId: row.consumption_id, itemId: row.item_id, locationId: row.location_id, quantityBase: row.quantity_base,
        reverses: row.movement_id,
      })));
      const counts = new Map<string, number>();
      for (const row of sales) counts.set(row.consumption_id, (counts.get(row.consumption_id) ?? 0) + 1);
      return inputs.map((input): SaleTakeBackResult => {
        const row = byKey.get(`${input.orderLineId}:${input.readySeq}`);
        if (!row) return { status: 'NOTHING_TO_REVERSE', consumptionId: null };
        if (row.reversed) return { status: 'ALREADY_REVERSED', consumptionId: row.id };
        return { status: 'REVERSED', consumptionId: row.id, movementCount: counts.get(row.id) ?? 0 };
      });
    });
  }
}
