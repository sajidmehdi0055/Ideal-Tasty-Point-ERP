import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { ItemListResult, ItemRepository, ItemView } from '../application/item-repository.js';
import type { Item, ItemInput, ItemListQuery, ItemPatch } from '../domain/item.js';
import {
  levelsInOrder, REORDER_STATUSES, type CostHistoryQuery, type CostHistoryRow, type ItemLevels, type ItemValueSummary, type LevelStatus,
  type ReorderListQuery, type ReorderRow, type ReorderSheetRow,
} from '../domain/item-levels.js';
import { toPage, withoutCursorText, type Page } from '../domain/paging.js';
import { fieldOf } from '../../platform/pg-errors.js';
import { COST_HISTORY_COLUMNS, COST_HISTORY_FROM } from './cost-history-sql.js';
import { formatReturnNumber } from '../domain/purchase-return.js';
import { itemLevelsCtes, LEVELS_COLUMNS, type LevelsColumns } from './item-cost.js';
import { kitchenLevelError, readKitchenLevels, writeKitchenLevels } from './kitchen-levels.js';
import { onOrderSql } from './pg-purchase-order-repository.js';
import { syncStockAlertState } from './store-levels.js';
import { pgItemCategoryRepository } from './pg-item-category-repository.js';
import { appendItemAudit } from './item-audit.js';
import { emitRequisitionEvents, type RequisitionSnapshot } from './outbox-events.js';
import { loadRequisitionSnapshots } from './requisition-store.js';
import { writeLiveChanges } from './live-changes.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { readerFor, withTransaction } from './transaction.js';

type ItemRow = Omit<Item, 'created_at' | 'updated_at' | 'levels' | 'kitchen_levels'> & {
  created_at: Date;
  updated_at: Date;
};

// Mahir 4.1: category, levels and the default price; Mahir 5.6: the shelf life (the service removes default_price for callers without item.cost.view).
const ITEM_SELECT_COLUMNS = `im.id, im.item_code, im.branch_id, im.item_name, im.primary_item_type,
  um.name AS base_uom, im.brand, im.needs_kitchen_approval, im.name_ur, im.category_id, cat.name AS category_name,
  im.alert_qty::text AS alert_qty, im.reorder_qty::text AS reorder_qty, im.max_qty::text AS max_qty, im.default_price::text AS default_price,
  im.shelf_life_value, im.shelf_life_unit, im.active, im.created_at, im.updated_at`;
/** item_master im with its base unit and category. */
export const ITEM_FROM = 'item_master im JOIN uom_master um ON um.id = im.base_uom_id LEFT JOIN item_category cat ON cat.id = im.category_id';

function toItem(row: ItemRow): Item {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

function levelsOf(row: LevelsColumns): ItemLevels {
  return {
    store_stock: row.lv_store_stock, kitchen_stock: row.lv_kitchen_stock, in_transit: row.lv_in_transit, branch_stock: row.lv_branch_stock, status: row.lv_status as LevelStatus,
    suggested_qty: row.lv_suggested_qty, last_rate: row.lv_last_rate, min_rate: row.lv_min_rate, max_rate: row.lv_max_rate,
    last_purchase_date: row.lv_last_purchase_date, avg_cost: row.lv_avg_cost, unit_cost: row.lv_unit_cost,
    cost_source: row.lv_cost_source, stock_value: row.lv_stock_value,
  };
}

function withoutLevelColumns<T extends object>(row: T): Omit<T, keyof LevelsColumns> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('lv_'))) as Omit<T, keyof LevelsColumns>;
}

/** The list filters (branch, search, active, category) on item_master im; parameters $1..$4. */
export const ITEM_FILTER = `im.branch_id = $1
  AND ($2::text IS NULL OR im.item_name ILIKE $2 ESCAPE '\\' OR im.item_code ILIKE $2 ESCAPE '\\')
  AND ($3::boolean IS NULL OR im.active = $3)
  AND ($4::uuid IS NULL OR im.category_id = $4)`;

/** Item settings of Mahir 4.1 (category, levels, default price) after a create or a patch. */
interface ItemSettings { category_id: string | null; default_price: string | null; alert_qty: string | null; reorder_qty: string | null; max_qty: string | null }

/** 400 INVALID_ITEM_LEVELS (D-6) when max is below reorder or alert. */
function assertLevelsInOrder(settings: ItemSettings): void {
  if (!levelsInOrder(settings)) {
    throw new AppError(400, 'INVALID_ITEM_LEVELS', 'The max quantity must not be below the reorder or the alert quantity');
  }
}

/** The DB backstops of a 4.1 setting as the service's answers (a race or a direct check failure). */
function settingError(error: unknown): AppError | null {
  const constraint = fieldOf(error, 'constraint');
  if (fieldOf(error, 'code') === '23514') {
    const kitchen = kitchenLevelError(constraint);
    if (kitchen) return kitchen;
  }
  if (fieldOf(error, 'code') === '23514' && constraint === 'item_master_levels_order') {
    return new AppError(400, 'INVALID_ITEM_LEVELS', 'The max quantity must not be below the reorder or the alert quantity');
  }
  if (fieldOf(error, 'code') === '23503' && constraint === 'item_master_category_same_branch') {
    return new AppError(404, 'ITEM_CATEGORY_NOT_FOUND', 'Item category not found');
  }
  return null;
}

/**
 * A category newly set on an item (contract 4.2): one of the caller's branch (404 ITEM_CATEGORY_NOT_FOUND) and
 * switched on (409 ITEM_CATEGORY_INACTIVE). Read FOR SHARE: it cannot be switched off before this commits.
 */
async function assertCategoryUsable(client: PoolClient, categoryId: string, branchId: string): Promise<void> {
  const result = await client.query<{ active: boolean }>(
    'SELECT active FROM item_category WHERE id = $1 AND branch_id = $2 FOR SHARE', [categoryId, branchId],
  );
  const category = result.rows[0];
  if (!category) throw new AppError(404, 'ITEM_CATEGORY_NOT_FOUND', 'Item category not found');
  if (!category.active) throw new AppError(409, 'ITEM_CATEGORY_INACTIVE', 'This category is switched off; switch it on or choose another');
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
  /** Mahir 4.1 (contract 5.1): the branch's item categories, on the same pool. */
  readonly categories: ReturnType<typeof pgItemCategoryRepository>;

  constructor(private readonly pool: Pool, private readonly options: PgItemRepositoryOptions = {}) {
    this.categories = pgItemCategoryRepository(pool);
  }

  /** One item of the branch with its unit and category names (in the caller's transaction or on the pool). */
  private async selectItem(db: Pick<PoolClient, 'query'>, id: string, branchId: string): Promise<Item | null> {
    const result = await db.query<ItemRow>(`SELECT ${ITEM_SELECT_COLUMNS} FROM ${ITEM_FROM} WHERE im.id = $1 AND im.branch_id = $2`, [id, branchId]);
    return result.rows[0] ? toItem(result.rows[0]) : null;
  }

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
    const settings: ItemSettings = {
      category_id: input.category_id ?? null, default_price: input.default_price ?? null,
      alert_qty: input.alert_qty ?? null, reorder_qty: input.reorder_qty ?? null, max_qty: input.max_qty ?? null,
    };
    assertLevelsInOrder(settings);
    try {
      return await withTransaction(this.pool, async (client) => {
        const uom = await this.resolveActiveUom(client, input.base_uom);
        if (settings.category_id !== null) await assertCategoryUsable(client, settings.category_id, auth.branchId);
        const id = randomUUID();
        await client.query(
          `INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand, needs_kitchen_approval, name_ur,
             category_id, default_price, alert_qty, reorder_qty, max_qty, shelf_life_value, shelf_life_unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [id, auth.branchId, input.item_name, input.primary_item_type, uom.id, input.brand, input.needs_kitchen_approval ?? false,
            input.name_ur ?? null, settings.category_id, settings.default_price, settings.alert_qty, settings.reorder_qty, settings.max_qty,
            input.shelf_life_value ?? null, input.shelf_life_unit ?? null],
        );
        const item = await this.selectItem(client, id, auth.branchId);
        if (!item) throw new Error('Item insert did not return a record');
        await appendItemAudit(client, auth, 'CREATE', null, item);
        // D-11: a level set with the item updates the stock-low state silently.
        if (settings.alert_qty !== null) await syncStockAlertState(client, id, auth.branchId);
        return item;
      });
    } catch (error) {
      throw settingError(error) ?? error;
    }
  }

  /**
   * A change of "Needs approval" (ADR-0019 OQ-2) changes which lines of open
   * demands wait, so its notification events belong to those demands and need
   * their locks (P1 notifications design 6.2, lock order 1.6: demands first,
   * in id order, then the item). Retried when a demand of the item committed
   * between reading the set and locking the item; after three tries 409 ITEM_BUSY.
   */
  async update(id: string, input: ItemPatch, auth: AuthContext): Promise<Item | null> {
    try {
      return await this.updateItem(id, input, auth);
    } catch (error) {
      // RCP-1 (rcp-1-prd-0-contract.md 3.13, review M-2): the trigger item_master_recipe_in_force.
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P0001' && 'message' in error
        && String(error.message).startsWith('ITEM_IN_ACTIVE_RECIPE')) {
        throw new AppError(409, 'ITEM_IN_ACTIVE_RECIPE',
          'This item is used by a recipe in force or waiting for approval; change those recipes first (its base unit and active status cannot change)');
      }
      throw settingError(error) ?? error;
    }
  }

  private async updateItem(id: string, input: ItemPatch, auth: AuthContext): Promise<Item | null> {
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
    client: PoolClient, id: string, input: ItemPatch, auth: AuthContext,
    demands: { setting: boolean; demandIds: string[]; before?: RequisitionSnapshot[] } | null,
  ): Promise<Item | null> {
    const existing = await client.query<ItemRow>(
      `SELECT ${ITEM_SELECT_COLUMNS} FROM ${ITEM_FROM} WHERE im.id = $1 AND im.branch_id = $2 FOR UPDATE OF im`,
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
    // Mahir 4.1: the settings after this patch (undefined keeps, null removes).
    const settings: ItemSettings = {
      category_id: input.category_id === undefined ? before.category_id : input.category_id,
      default_price: input.default_price === undefined ? before.default_price ?? null : input.default_price,
      alert_qty: input.alert_qty === undefined ? before.alert_qty : input.alert_qty,
      reorder_qty: input.reorder_qty === undefined ? before.reorder_qty : input.reorder_qty,
      max_qty: input.max_qty === undefined ? before.max_qty : input.max_qty,
    };
    assertLevelsInOrder(settings);
    // A switched-off category keeps its items but cannot be newly set (contract 4.2).
    if (settings.category_id !== null && settings.category_id !== before.category_id) {
      await assertCategoryUsable(client, settings.category_id, auth.branchId);
    }
    const newUom = input.base_uom === undefined ? null : await this.resolveActiveUom(client, input.base_uom);
    const result = await client.query(
      `UPDATE item_master SET item_name = $3, primary_item_type = $4,
        base_uom_id = COALESCE($5, base_uom_id), brand = $6, needs_kitchen_approval = $7, name_ur = $8,
        category_id = $9, default_price = $10, alert_qty = $11, reorder_qty = $12, max_qty = $13,
        shelf_life_value = $14, shelf_life_unit = $15, updated_at = clock_timestamp()
       WHERE id = $1 AND branch_id = $2`,
      [id, auth.branchId, input.item_name ?? before.item_name,
        input.primary_item_type ?? before.primary_item_type, newUom?.id ?? null,
        input.brand ?? before.brand, input.needs_kitchen_approval ?? before.needs_kitchen_approval,
        input.name_ur === undefined ? before.name_ur : input.name_ur,
        settings.category_id, settings.default_price, settings.alert_qty, settings.reorder_qty, settings.max_qty,
        // Mahir 5.6: undefined keeps, null removes (both keys together, the schema).
        input.shelf_life_value === undefined ? before.shelf_life_value : input.shelf_life_value,
        input.shelf_life_unit === undefined ? before.shelf_life_unit : input.shelf_life_unit],
    );
    if (result.rowCount !== 1) throw new Error('Locked item update did not change a record');
    const after = await this.selectItem(client, id, auth.branchId);
    if (!after) throw new Error('Locked item update did not return a record');
    // Mahir 6.9: the levels per kitchen, under the item lock, in the same audit row.
    const kitchens = input.kitchen_levels === undefined ? undefined : await writeKitchenLevels(client, auth, id, input.kitchen_levels);
    await appendItemAudit(client, auth, 'UPDATE', before, after, kitchens);
    // D-11: setting or changing a level updates the stock-low state silently (no notification).
    if (input.alert_qty !== undefined) await syncStockAlertState(client, id, auth.branchId);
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
    if (kitchens) after.kitchen_levels = await readKitchenLevels(client, id, auth);
    return after;
  }

  /**
   * Branch-scoped; fetches one row beyond the limit to tell whether the list was cut off. With `levels`
   * (Mahir 4.1, 5.2) each item carries its full levels; the service removes what the caller may not see.
   */
  async list(query: ItemListQuery, auth: AuthContext): Promise<ItemListResult> {
    const pattern = query.search === undefined ? null : `%${escapeLikePattern(query.search)}%`;
    const params = [auth.branchId, pattern, query.active ?? null, query.category_id ?? null, query.limit + 1];
    if (!query.levels) {
      const result = await readerFor(this.pool).query<ItemRow>(
        `SELECT ${ITEM_SELECT_COLUMNS} FROM ${ITEM_FROM} WHERE ${ITEM_FILTER} ORDER BY im.item_name, im.item_code LIMIT $5`, params,
      );
      const truncated = result.rows.length > query.limit;
      return { items: result.rows.slice(0, query.limit).map(toItem), truncated };
    }
    const result = await readerFor(this.pool).query<ItemRow & LevelsColumns>(
      `WITH page AS (
         SELECT ${ITEM_SELECT_COLUMNS} FROM ${ITEM_FROM} WHERE ${ITEM_FILTER} ORDER BY im.item_name, im.item_code LIMIT $5
       ), base AS (
         SELECT p.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM page p JOIN item_master im ON im.id = p.id
       ), ${itemLevelsCtes('$1')}
       SELECT p.*, ${LEVELS_COLUMNS} FROM page p JOIN levels lv ON lv.item_id = p.id ORDER BY p.item_name, p.item_code`,
      params,
    );
    const truncated = result.rows.length > query.limit;
    return {
      items: result.rows.slice(0, query.limit).map(row => ({ ...toItem(withoutLevelColumns(row) as ItemRow), levels: levelsOf(row) })),
      truncated,
    };
  }

  /**
   * D-13 `X-Item-Value-Summary` over every item matching the list filters (no limit). `items_without_price` counts the active ones
   * only, as the list shows them; the inactive ones with the filter active=false.
   */
  async valueSummary(query: ItemListQuery, auth: AuthContext): Promise<ItemValueSummary> {
    const pattern = query.search === undefined ? null : `%${escapeLikePattern(query.search)}%`;
    const result = await readerFor(this.pool).query<{ total: string; without_price: number }>(
      `WITH base AS (
         SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im WHERE ${ITEM_FILTER}
       ), ${itemLevelsCtes('$1')}
       SELECT COALESCE(sum(lv.stock_value), 0)::numeric(20,2)::text AS total,
              count(*) FILTER (WHERE lv.unit_cost IS NULL AND im.active = COALESCE($3::boolean, true))::int AS without_price
       FROM levels lv JOIN item_master im ON im.id = lv.item_id`,
      [auth.branchId, pattern, query.active ?? null, query.category_id ?? null],
    );
    const row = result.rows[0]!;
    return { total_stock_value: row.total, items_without_price: row.without_price };
  }

  async get(id: string, auth: AuthContext, view?: ItemView): Promise<Item | null> {
    const item = await this.getItem(id, auth, view);
    if (item && view?.kitchen_levels) item.kitchen_levels = await readKitchenLevels(readerFor(this.pool), id, auth);
    return item;
  }

  private async getItem(id: string, auth: AuthContext, view?: ItemView): Promise<Item | null> {
    if (!view?.levels) return this.selectItem(readerFor(this.pool), id, auth.branchId);
    const result = await readerFor(this.pool).query<ItemRow & LevelsColumns>(
      `WITH base AS (SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im
         WHERE im.id = $2 AND im.branch_id = $1), ${itemLevelsCtes('$1')}
       SELECT ${ITEM_SELECT_COLUMNS}, ${LEVELS_COLUMNS} FROM ${ITEM_FROM} JOIN levels lv ON lv.item_id = im.id`,
      [auth.branchId, id],
    );
    const row = result.rows[0];
    return row ? { ...toItem(withoutLevelColumns(row) as ItemRow), levels: levelsOf(row) } : null;
  }

  /** Contract 5.3: the item's average cost history, newest first; null when the item is not in the branch. */
  async costHistory(id: string, query: CostHistoryQuery & { limit: number }, auth: AuthContext): Promise<Page<CostHistoryRow> | null> {
    const db = readerFor(this.pool);
    const item = await db.query('SELECT 1 FROM item_master WHERE id = $1 AND branch_id = $2', [id, auth.branchId]);
    if (item.rowCount === 0) return null;
    const cursor = query.cursor ?? null;
    const result = await db.query<Omit<CostHistoryRow, 'created_at'> & { created_at: Date; created_at_text: string }>(
      `SELECT ${COST_HISTORY_COLUMNS}
       FROM ${COST_HISTORY_FROM}
       WHERE h.branch_id = $1 AND h.item_id = $2
         AND ($3::timestamptz IS NULL OR (h.created_at, h.id) < ($3::timestamptz, $4::uuid))
       ORDER BY h.created_at DESC, h.id DESC
       LIMIT $5`,
      [auth.branchId, id, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
    );
    return toPage(result.rows, query.limit, row => [row.created_at_text, row.id],
      row => ({
        ...withoutCursorText(row), created_at: row.created_at.toISOString(),
        // A return's receipt is the receiving it came from, not its own date.
        receipt_date: row.source === 'PURCHASE_RETURN' ? null : row.receipt_date,
        return_number: row.return_number === null ? null : formatReturnNumber(row.return_number),
      }));
  }

  /**
   * Contract 5.4 (D-7): every active item of the branch with status OUT, LOW or REORDER, with its last purchase
   * (supplier, brand, pack and the rate per pack of the latest purchase record). Bounded by the branch's items.
   */
  async reorderList(query: ReorderListQuery, auth: AuthContext): Promise<ReorderRow[]> {
    return (await this.reorderRows(query, auth, false)).map(entry => entry.row);
  }

  /**
   * Mahir 6.9 (D-4, D-8, D-9): the reorder list for the Purchase demand sheet, with what is on order (base unit) and,
   * for an active last pack, the suggested quantity rounded up to whole packs (the same as the client's packsNeeded).
   */
  async reorderSheet(query: ReorderListQuery, auth: AuthContext): Promise<ReorderSheetRow[]> {
    return (await this.reorderRows(query, auth, true)).map(entry => ({ ...entry.row, ...entry.sheet! }));
  }

  private async reorderRows(
    query: ReorderListQuery, auth: AuthContext, sheet: boolean,
  ): Promise<{ row: ReorderRow; sheet: Pick<ReorderSheetRow, 'on_order' | 'packs' | 'buy_quantity'> | null }[]> {
    const pattern = query.search === undefined ? null : `%${escapeLikePattern(query.search)}%`;
    const result = await readerFor(this.pool).query<Omit<ReorderRow, 'last_purchase'> & {
      lp_supplier_id: string | null; lp_supplier_name: string | null; lp_supplier_active: boolean | null; lp_brand_id: string | null;
      lp_brand_name: string | null; lp_pack_variant_id: string | null; lp_pack_uom_name: string | null; lp_conversion_factor: string | null;
      lp_pack_active: boolean | null; lp_rate: string | null; on_order?: string; packs?: string | null; buy_quantity?: string | null;
    }>(
      `WITH base AS (
         SELECT im.id, im.alert_qty, im.reorder_qty, im.max_qty, im.default_price FROM item_master im WHERE ${ITEM_FILTER}
       ), ${itemLevelsCtes('$1')}${sheet ? `, on_order AS (${onOrderSql('$1')})` : ''}
       SELECT im.id AS item_id, im.item_code, im.item_name, um.name AS base_uom, cat.name AS category_name,
              lv.store_stock::text AS store_stock, im.alert_qty::text AS alert_qty, im.reorder_qty::text AS reorder_qty,
              im.max_qty::text AS max_qty, lv.status, lv.suggested_qty::text AS suggested_qty,
              pr.supplier_id AS lp_supplier_id, sup.name AS lp_supplier_name, sup.active AS lp_supplier_active,
              pr.brand_id AS lp_brand_id, br.name AS lp_brand_name, pr.pack_variant_id AS lp_pack_variant_id,
              pu.name AS lp_pack_uom_name, pv.conversion_factor::text AS lp_conversion_factor, pv.active AS lp_pack_active,
              pr.rate::text AS lp_rate${sheet ? `, COALESCE(oo.quantity, 0)::numeric(18,6)::text AS on_order, need.packs::text AS packs,
              COALESCE(need.packs * pv.conversion_factor, lv.suggested_qty)::numeric(24,6)::text AS buy_quantity` : ''}
       FROM levels lv
       JOIN (${ITEM_FROM}) ON im.id = lv.item_id
       LEFT JOIN purchase_record pr ON pr.id = lv.last_purchase_record_id
       LEFT JOIN supplier_master sup ON sup.id = pr.supplier_id
       LEFT JOIN brand_master br ON br.id = pr.brand_id
       LEFT JOIN pack_variant pv ON pv.id = pr.pack_variant_id
       LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
       ${sheet ? `LEFT JOIN on_order oo ON oo.item_id = lv.item_id
       LEFT JOIN LATERAL (SELECT div(lv.suggested_qty, pv.conversion_factor) + (mod(lv.suggested_qty, pv.conversion_factor) > 0)::int AS packs
                          WHERE pv.active) need ON true` : ''}
       WHERE lv.status = ANY($5::text[])
       ORDER BY im.item_name, im.item_code`,
      [auth.branchId, pattern, true, query.category_id ?? null, REORDER_STATUSES],
    );
    return result.rows.map(row => ({ row: {
      item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom, category_name: row.category_name,
      store_stock: row.store_stock, alert_qty: row.alert_qty, reorder_qty: row.reorder_qty, max_qty: row.max_qty,
      status: row.status, suggested_qty: row.suggested_qty,
      last_purchase: row.lp_supplier_id === null ? null : {
        supplier_id: row.lp_supplier_id, supplier_name: row.lp_supplier_name!, supplier_active: row.lp_supplier_active!,
        brand_id: row.lp_brand_id!, brand_name: row.lp_brand_name!, pack_variant_id: row.lp_pack_variant_id!,
        pack_uom_name: row.lp_pack_uom_name!, conversion_factor: row.lp_conversion_factor!, pack_active: row.lp_pack_active!,
        rate: row.lp_rate!,
      },
    }, sheet: sheet ? { on_order: row.on_order!, packs: row.packs!, buy_quantity: row.buy_quantity! } : null }));
  }
}
