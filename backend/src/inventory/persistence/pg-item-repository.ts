import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { ItemListResult, ItemRepository } from '../application/item-repository.js';
import type { Item, ItemInput, ItemListQuery } from '../domain/item.js';
import { appendItemAudit } from './item-audit.js';
import { emitRequisitionEvents, type RequisitionSnapshot } from './outbox-events.js';
import { loadRequisitionSnapshots } from './requisition-store.js';
import { writeLiveChanges } from './live-changes.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { readerFor, withTransaction } from './transaction.js';

type ItemRow = Omit<Item, 'created_at' | 'updated_at'> & {
  created_at: Date;
  updated_at: Date;
};

const ITEM_SELECT_COLUMNS = `im.id, im.item_code, im.branch_id, im.item_name, im.primary_item_type,
  um.name AS base_uom, im.brand, im.needs_kitchen_approval, im.name_ur, im.active, im.created_at, im.updated_at`;
const ITEM_RETURNING_COLUMNS = `id, item_code, branch_id, item_name, primary_item_type, brand, needs_kitchen_approval, name_ur, active, created_at, updated_at`;

function toItem(row: ItemRow): Item {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

/** Makes a user search term literal inside an ILIKE pattern (escape character: backslash). */
function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, match => `\\${match}`);
}

/** Thrown inside the item-setting transaction when the demands to lock changed meanwhile: roll back and retry. */
class DemandSetChanged extends Error {}

/** Attempts of the item-setting change before 409 ITEM_BUSY (P1 notifications design 6.2). */
export const ITEM_SETTING_ATTEMPTS = 3;
/** Longest wait for one lock in one attempt; with three attempts the save answers within a few seconds at worst. */
export const ITEM_SETTING_LOCK_TIMEOUT_MS = 1000;

/** 55P03 lock_not_available: lock_timeout reached. */
function isLockTimeout(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '55P03';
}

export interface PgItemRepositoryOptions {
  /** Test seam: runs after the demands are locked and before the item row is locked. */
  beforeItemLock?: () => Promise<void>;
}

/**
 * Open / Partly sent demands of the branch with an undecided, unclosed line of
 * the item: the demands whose waiting lines a change of "Needs approval" can change.
 */
async function demandsAffectedByItem(client: PoolClient, itemId: string, branchId: string): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    `SELECT DISTINCT r.id FROM stock_requisition r
     JOIN stock_location k ON k.id = r.kitchen_location_id
     JOIN stock_requisition_line l ON l.stock_requisition_id = r.id
     JOIN stock_requisition_line_progress p ON p.line_id = l.id
     WHERE l.item_id = $1 AND k.branch_id = $2 AND r.status IN ('OPEN', 'PARTLY_SENT') AND NOT p.closed
       AND NOT EXISTS (SELECT 1 FROM stock_requisition_decision d WHERE d.stock_requisition_line_id = l.id)
     ORDER BY r.id`,
    [itemId, branchId],
  );
  return result.rows.map(r => r.id);
}

export class PgItemRepository implements ItemRepository {
  constructor(private readonly pool: Pool, private readonly options: PgItemRepositoryOptions = {}) {}

  /** base_uom is resolved against uom_master here, keeping the Item/ItemInput
   * contract (base_uom as a plain name string) stable while storage uses a FK. */
  private async resolveActiveUom(client: PoolClient, name: string): Promise<{ id: string; name: string }> {
    const result = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM uom_master WHERE lower(btrim(name)) = lower(btrim($1)) AND active = true',
      [name],
    );
    const uom = result.rows[0];
    if (!uom) throw new AppError(400, 'INVALID_BASE_UOM', 'base_uom must reference an existing active UOM');
    return uom;
  }

  async create(input: ItemInput, auth: AuthContext): Promise<Item> {
    return withTransaction(this.pool, async (client) => {
      const uom = await this.resolveActiveUom(client, input.base_uom);
      const result = await client.query<Omit<ItemRow, 'base_uom'>>(
        `INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand, needs_kitchen_approval, name_ur)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ITEM_RETURNING_COLUMNS}`,
        [randomUUID(), auth.branchId, input.item_name, input.primary_item_type, uom.id, input.brand, input.needs_kitchen_approval ?? false,
          input.name_ur ?? null],
      );
      const row = result.rows[0];
      if (!row) throw new Error('Item insert did not return a record');
      const item = toItem({ ...row, base_uom: uom.name });
      await appendItemAudit(client, auth, 'CREATE', null, item);
      return item;
    });
  }

  /**
   * A change of "Needs approval" (ADR-0019 OQ-2) changes which lines of open
   * demands wait, so its notification events belong to those demands and need
   * their locks (P1 notifications design 6.2, lock order 1.6: demands first,
   * in id order, then the item). Retried when a demand of the item committed
   * between reading the set and locking the item; after three tries 409 ITEM_BUSY.
   */
  async update(id: string, input: Partial<ItemInput>, auth: AuthContext): Promise<Item | null> {
    try {
      return await this.updateItem(id, input, auth);
    } catch (error) {
      // RCP-1 (rcp-1-prd-0-contract.md 3.13, review M-2): the trigger item_master_recipe_in_force.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0001' && 'message' in error
        && String(error.message).startsWith('ITEM_IN_ACTIVE_RECIPE')) {
        throw new AppError(409, 'ITEM_IN_ACTIVE_RECIPE',
          'This item is used by a recipe in force or waiting for approval; change those recipes first (its base unit and active status cannot change)');
      }
      throw error;
    }
  }

  private async updateItem(id: string, input: Partial<ItemInput>, auth: AuthContext): Promise<Item | null> {
    if (input.needs_kitchen_approval === undefined) return withTransaction(this.pool, client => this.updateLocked(client, id, input, auth, null));
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await withTransaction(this.pool, async (client) => {
          const current = await client.query<{ needs_kitchen_approval: boolean }>(
            'SELECT needs_kitchen_approval FROM item_master WHERE id = $1 AND branch_id = $2', [id, auth.branchId],
          );
          const setting = current.rows[0]?.needs_kitchen_approval;
          if (setting === undefined) return null;
          if (setting === input.needs_kitchen_approval) return this.updateLocked(client, id, input, auth, { setting, demandIds: [] });
          // A bounded wait for every lock of this attempt (QA note: never minutes behind a queue of writers).
          await client.query(`SET LOCAL lock_timeout = '${ITEM_SETTING_LOCK_TIMEOUT_MS}ms'`);
          // 1-2. The demands this change touches, locked in id order with one query (rule 1), read in two.
          const demandIds = await demandsAffectedByItem(client, id, auth.branchId);
          if (demandIds.length > 0) {
            await client.query('SELECT 1 FROM stock_requisition WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [demandIds]);
            for (const demandId of demandIds) markRecordLocked(client, 'REQUISITION', demandId);
          }
          const snapshots = await loadRequisitionSnapshots(client, demandIds, auth.branchId);
          const before = demandIds.flatMap(demandId => snapshots.get(demandId) ?? []);
          await this.options.beforeItemLock?.();
          // 3-5. The item (rule 5), the re-check, the update and the events under the demand locks.
          return this.updateLocked(client, id, input, auth, { setting, demandIds, before });
        });
      } catch (error) {
        if (!(error instanceof DemandSetChanged) && !isLockTimeout(error)) throw error;
        if (attempt >= ITEM_SETTING_ATTEMPTS) {
          throw new AppError(409, 'ITEM_BUSY', 'Demands are being saved for this item; try again');
        }
      }
    }
  }

  private async updateLocked(
    client: PoolClient, id: string, input: Partial<ItemInput>, auth: AuthContext,
    demands: { setting: boolean; demandIds: string[]; before?: RequisitionSnapshot[] } | null,
  ): Promise<Item | null> {
    const existing = await client.query<ItemRow>(
      `SELECT ${ITEM_SELECT_COLUMNS} FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id
       WHERE im.id = $1 AND im.branch_id = $2 FOR UPDATE OF im`,
      [id, auth.branchId],
    );
    const row = existing.rows[0];
    if (!row) return null;
    if (demands) {
      // A concurrent setting change, or a demand of the item that committed
      // before the item lock: the locked set is stale, start again.
      if (row.needs_kitchen_approval !== demands.setting) throw new DemandSetChanged();
      if (demands.before && (await demandsAffectedByItem(client, id, auth.branchId)).some(d => !demands.demandIds.includes(d))) {
        throw new DemandSetChanged();
      }
    }
    const before = toItem(row);
    const newUom = input.base_uom === undefined ? null : await this.resolveActiveUom(client, input.base_uom);
    const result = await client.query<Omit<ItemRow, 'base_uom'>>(
      `UPDATE item_master SET item_name = $3, primary_item_type = $4,
        base_uom_id = COALESCE($5, base_uom_id), brand = $6, needs_kitchen_approval = $7, name_ur = $8, updated_at = clock_timestamp()
       WHERE id = $1 AND branch_id = $2 RETURNING ${ITEM_RETURNING_COLUMNS}`,
      [id, auth.branchId, input.item_name ?? before.item_name,
        input.primary_item_type ?? before.primary_item_type, newUom?.id ?? null,
        input.brand ?? before.brand, input.needs_kitchen_approval ?? before.needs_kitchen_approval,
        input.name_ur === undefined ? before.name_ur : input.name_ur],
    );
    const updated = result.rows[0];
    if (!updated) throw new Error('Locked item update did not return a record');
    const after = toItem({ ...updated, base_uom: newUom?.name ?? before.base_uom });
    await appendItemAudit(client, auth, 'UPDATE', before, after);
    if (demands?.before && demands.before.length > 0) {
      const cause = `item:${id}:${randomUUID()}`;
      const afterById = await loadRequisitionSnapshots(client, demands.before.map(d => d.id), auth.branchId);
      for (const demandBefore of demands.before) {
        const demandAfter = afterById.get(demandBefore.id)!;
        await emitRequisitionEvents(client, auth, demandBefore, demandAfter, { key: cause, approvalOutcome: 'NOT_NEEDED', readyOutcome: 'NOT_NEEDED' });
      }
      // Live data (L1): approval states change the demands' list rows (lines_waiting, lines_ready).
      await writeLiveChanges(client, auth, { requisitions: demands.before.map(d => d.id) });
    }
    return after;
  }

  /** Branch-scoped; fetches one row beyond the limit to tell whether the list was cut off. */
  async list(query: ItemListQuery, auth: AuthContext): Promise<ItemListResult> {
    const pattern = query.search === undefined ? null : `%${escapeLikePattern(query.search)}%`;
    const result = await readerFor(this.pool).query<ItemRow>(
      `SELECT ${ITEM_SELECT_COLUMNS} FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id
       WHERE im.branch_id = $1
         AND ($2::text IS NULL OR im.item_name ILIKE $2 ESCAPE '\\' OR im.item_code ILIKE $2 ESCAPE '\\')
         AND ($3::boolean IS NULL OR im.active = $3)
       ORDER BY im.item_name, im.item_code
       LIMIT $4`,
      [auth.branchId, pattern, query.active ?? null, query.limit + 1],
    );
    const truncated = result.rows.length > query.limit;
    return { items: result.rows.slice(0, query.limit).map(toItem), truncated };
  }

  async get(id: string, auth: AuthContext): Promise<Item | null> {
    const result = await readerFor(this.pool).query<ItemRow>(
      `SELECT ${ITEM_SELECT_COLUMNS} FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id
       WHERE im.id = $1 AND im.branch_id = $2`,
      [id, auth.branchId],
    );
    const row = result.rows[0];
    return row ? toItem(row) : null;
  }
}
