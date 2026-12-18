import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import type { RetryIdentity } from '../application/recipe-repository.js';
import type { WastageRepository } from '../application/wastage-repository.js';
import { clip, trimQuantity } from '../domain/events.js';
import { toPage, type Page } from '../domain/paging.js';
import { fromMicro, recipeTotals, toMicro } from '../domain/recipe-totals.js';
import type { Person, RecipeOrderType } from '../domain/recipe.js';
import {
  centsText, DEFAULT_FOOD_ORDER_TYPE, isWastageDecider, lineCostCents, selfApproves,
  type WastageAccess, type WastageCreate, type WastageDecision, type WastageDetail, type WastageDetailLine, type WastageFilters, type WastageItemRef,
  type WastageKind, type WastageListQuery, type WastagePreview, type WastagePreviewQuery, type WastageReason, type WastageRow, type WastageStatus,
  type WastageSummary,
} from '../domain/wastage.js';
import { WASTAGE_APPROVAL_NEEDED, WASTAGE_APPROVAL_RESOLVED, wastageNeededFacts, wastageResolvedFacts } from '../domain/wastage-events.js';
import { readActor, withActorRole, type ActorRow } from './actor-row.js';
import { allowedLocationIds } from './kitchen-scope.js';
import { writeLiveChanges } from './live-changes.js';
import { checkOutflowStock } from './outflow-stock.js';
import { lockStockPairs } from './pair-lock.js';
import { sessionIdOf } from './recipe-audit.js';
import { readLineRates, type LineRate } from './recipe-sql.js';
import { appendMovement } from './stock-audit.js';
import { readerFor, withRetriedTransaction } from './transaction.js';

type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';

const locationNotFound = () => new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
const itemNotFound = () => new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
const sizeNotFound = () => new AppError(404, 'WASTAGE_SIZE_NOT_FOUND', 'Menu item size not found');
const noRecipe = () => new AppError(409, 'WASTAGE_NO_RECIPE', 'This menu item size has no recipe in force for this order type; nothing would go down');
const itemKind = () => new AppError(409, 'WASTAGE_ITEM_KIND', 'Tayyar cheez is a WIP (prepared) item; Kacha maal is any other stock item');
const packInvalid = () => new AppError(409, 'BATCH_PACK_INVALID', 'The pack is not an active pack of this item');
const notManager = () => new AppError(403, 'WASTAGE_DECIDER_NOT_MANAGER', 'Only an Owner or Manager approves or rejects wastage');

/** The kitchen set of a Kitchen login (its kitchen and that kitchen's freezers, from its user row); null for every other role. */
function scopeOf(db: Db, auth: AuthContext, actor: ActorRow): Promise<string[] | null> {
  return allowedLocationIds(db as Pool, { ...auth, role: actor.role, kitchenLocationId: actor.kitchen_location_id });
}

/* ---------- reads ---------- */

/** The (at, id) sort key of a row: UTC text with microseconds, fixed width (orders as text; the cursor shape). */
const AT_KEY = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`;

interface EntryDbRow {
  id: string; branch_id: string; wastage_number: string; kind: WastageKind; status: WastageStatus; created_at: Date; at_key: string; business_date: string;
  location_id: string; location_name: string; item_id: string | null; item_code: string | null; item_name: string | null; item_name_ur: string | null;
  base_uom: string | null; menu_item_size_id: string | null; size_item_name: string | null; size_name: string | null; order_type: RecipeOrderType | null;
  quantity: string; pack_label: string | null; quantity_base: string | null; reason: WastageReason; note: string | null;
  recorded_by: string; recorded_by_name: string; recorded_role: string; decided_by: string | null; decided_by_name: string | null;
  decided_role: string | null; decided_at: Date | null; decision_note: string | null; recipe_version_id: string | null; recipe_version_no: number | null;
  total_cost: string | null; unpriced_lines: number | null; live_version: string;
}

const ENTRY_SELECT = `
  SELECT e.id, e.branch_id, e.wastage_number, e.kind, e.status, e.created_at, ${AT_KEY('e.created_at')} AS at_key, e.business_date::text AS business_date,
         e.location_id, sl.name AS location_name, e.item_id, im.item_code, im.item_name, im.name_ur AS item_name_ur, bu.name AS base_uom,
         e.menu_item_size_id, t.item_name AS size_item_name, t.size_name, e.order_type, trim_scale(e.quantity)::text AS quantity,
         CASE WHEN e.pack_variant_id IS NULL THEN NULL ELSE pu.name || ' of ' || trim_scale(e.conversion_factor)::text || ' ' || bu.name END AS pack_label,
         trim_scale(e.quantity_base)::text AS quantity_base, e.reason, e.note,
         e.recorded_by, ru.display_name AS recorded_by_name, e.recorded_role, e.decided_by, du.display_name AS decided_by_name, e.decided_role,
         e.decided_at, e.decision_note, e.recipe_version_id, rv.version_no AS recipe_version_no, e.total_cost::text AS total_cost, e.unpriced_lines,
         e.live_version::text AS live_version
  FROM wastage_entry e
  JOIN stock_location sl ON sl.id = e.location_id
  JOIN app_user ru ON ru.id = e.recorded_by
  LEFT JOIN app_user du ON du.id = e.decided_by
  LEFT JOIN item_master im ON im.id = e.item_id
  LEFT JOIN uom_master bu ON bu.id = e.base_uom_id
  LEFT JOIN pack_variant pv ON pv.id = e.pack_variant_id
  LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
  LEFT JOIN pos_menu_recipe_target t ON t.target_kind = 'SIZE' AND t.target_id = e.menu_item_size_id
  LEFT JOIN menu_recipe_version rv ON rv.id = e.recipe_version_id`;

interface SpareDbRow {
  id: string; wasted_at: Date; at_key: string; business_date: string; location_id: string | null; location_name: string | null; department_name: string;
  menu_item_size_id: string; size_item_name: string | null; size_name: string | null; wasted_quantity: number; close_reason: string | null;
  order_number: string; closed_by: string; closed_by_name: string | null; closed_by_role: string | null;
}

/** POS's read contract pos_spare_wastage_read (MODULE-BOUNDARIES): POS-5 spares a Manager closed as Wasted; names through pos_menu_recipe_target. */
const SPARE_SELECT = `
  SELECT s.id, s.wasted_at, ${AT_KEY('s.wasted_at')} AS at_key, (s.wasted_at AT TIME ZONE 'Asia/Karachi')::date::text AS business_date,
         s.location_id, sl.name AS location_name, s.department_name, s.menu_item_size_id, t.item_name AS size_item_name, t.size_name,
         s.wasted_quantity, s.close_reason, s.order_number, s.closed_by, cu.display_name AS closed_by_name, cu.role AS closed_by_role
  FROM pos_spare_wastage_read s
  LEFT JOIN stock_location sl ON sl.id = s.location_id
  LEFT JOIN pos_menu_recipe_target t ON t.target_kind = 'SIZE' AND t.target_id = s.menu_item_size_id
  LEFT JOIN app_user cu ON cu.id = s.closed_by`;

const person = (id: string | null, name: string | null, role: string | null): Person | null =>
  (id === null ? null : { id, name: name ?? '', role: role ?? '' });

/** What one pending entry would take now (contract 1.3): its own item, or its size's recipe in force for the order type × plates. */
interface Planned { itemId: string; quantityBase: string }

interface Pricing { value: string | null; unpriced: number; lines: { itemId: string; rate: LineRate; cents: bigint | null }[] }

function price(lines: readonly Planned[], rates: Map<string, LineRate>): Pricing {
  const priced = lines.map(line => {
    const rate = rates.get(line.itemId) ?? null;
    return { itemId: line.itemId, rate, cents: rate === null ? null : lineCostCents(line.quantityBase, rate.rate) };
  });
  const unpriced = priced.filter(line => line.cents === null).length;
  const total = priced.reduce((sum, line) => sum + (line.cents ?? 0n), 0n);
  return { value: unpriced === 0 && priced.length > 0 ? centsText(total) : null, unpriced, lines: priced };
}

/** A stored or shown rate as money (2 decimals, half away from zero). */
const moneyOfRate = (rate: string) => centsText((toMicro(rate.includes('.') ? rate.slice(0, rate.indexOf('.') + 7) : rate) + 5_000n) / 10_000n);

interface RecipeInForce { versionId: string; versionNo: number; lines: { itemId: string; quantityBase: string; orderTypes: string[] | null }[] }

/** The recipes in force of these sizes, with their lines (line order). */
async function recipesInForce(db: Db, sizeIds: readonly string[]): Promise<Map<string, RecipeInForce>> {
  const recipes = new Map<string, RecipeInForce>();
  if (sizeIds.length === 0) return recipes;
  const result = await db.query<{ target_id: string; version_id: string; version_no: number; item_id: string | null; quantity_base: string | null;
    order_types: string[] | null }>(
    `SELECT r.target_id, v.id AS version_id, v.version_no, l.item_id, l.quantity_base::text AS quantity_base, l.order_types
     FROM menu_recipe r
     JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
     LEFT JOIN menu_recipe_line l ON l.version_id = v.id
     WHERE r.target_id = ANY($1::uuid[])
     ORDER BY r.target_id, l.line_no`,
    [[...new Set(sizeIds)]],
  );
  for (const row of result.rows) {
    const recipe = recipes.get(row.target_id) ?? { versionId: row.version_id, versionNo: row.version_no, lines: [] };
    if (row.item_id !== null) recipe.lines.push({ itemId: row.item_id, quantityBase: row.quantity_base!, orderTypes: row.order_types });
    recipes.set(row.target_id, recipe);
  }
  return recipes;
}

/** FOOD lines (contract 1.3, D-1): the recipe lines that fit the order type × plates, summed per item, in recipe line order. */
function foodLines(recipe: RecipeInForce, orderType: string, plates: string): Planned[] {
  const totals = recipeTotals([{ lines: recipe.lines, multiplier: Number(plates) }], orderType);
  return [...totals.entries()].map(([itemId, micro]) => ({ itemId, quantityBase: fromMicro(micro) }));
}

async function itemRefs(db: Db, ids: readonly string[]): Promise<Map<string, WastageItemRef>> {
  if (ids.length === 0) return new Map();
  const result = await db.query<WastageItemRef>(
    `SELECT im.id, im.item_code AS code, im.item_name AS name, im.name_ur, bu.name AS base_uom
     FROM item_master im JOIN uom_master bu ON bu.id = im.base_uom_id WHERE im.id = ANY($1::uuid[])`,
    [[...new Set(ids)]],
  );
  return new Map(result.rows.map(row => [row.id, row]));
}

async function balances(db: Db, locationId: string, itemIds: readonly string[]): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();
  const result = await db.query<{ item_id: string; balance: string }>(
    `SELECT i.item_id::text AS item_id, trim_scale(COALESCE(sum(sm.quantity_delta), 0))::text AS balance
     FROM unnest($2::uuid[]) AS i(item_id) LEFT JOIN stock_movement sm ON sm.item_id = i.item_id AND sm.location_id = $1
     GROUP BY i.item_id`,
    [locationId, [...new Set(itemIds)]],
  );
  return new Map(result.rows.map(row => [row.item_id, row.balance]));
}

/**
 * Count interplay (PKQ-21 / PKQ-23, D-7): per item, the first count line of this location in a FINALISED count that
 * was counted after the entry was written — the loss is already in that count's difference. A finalised count is
 * frozen, so the cover never changes afterwards. `open` lists the items (without such a cover) that a count still
 * open (COUNTING or SUBMITTED) counted after the entry was written: the approval waits for that count (409
 * WASTAGE_COUNT_OPEN). The database trigger repeats exactly these queries (WASTAGE_COUNT_COVER / WASTAGE_COUNT_OPEN).
 */
async function coveringCountLines(db: Db, entryId: string, locationId: string, itemIds: readonly string[]):
Promise<{ covers: Map<string, { lineId: string; countNumber: string }>; open: Set<string> }> {
  if (itemIds.length === 0) return { covers: new Map(), open: new Set() };
  const result = await db.query<{ item_id: string; line_id: string; count_number: string; status: string }>(
    `SELECT DISTINCT ON (l.item_id) l.item_id, l.id AS line_id, c.count_number, c.status
     FROM stock_count_line l JOIN stock_count c ON c.id = l.stock_count_id
     WHERE c.location_id = $2 AND l.item_id = ANY($3::uuid[]) AND c.status IN ('FINALISED', 'COUNTING', 'SUBMITTED')
       AND l.counted_at > (SELECT created_at FROM wastage_entry WHERE id = $1)
     ORDER BY l.item_id, c.status = 'FINALISED' DESC, l.counted_at, l.id`,
    [entryId, locationId, [...new Set(itemIds)]],
  );
  const covers = new Map<string, { lineId: string; countNumber: string }>();
  const open = new Set<string>();
  for (const row of result.rows) {
    if (row.status === 'FINALISED') covers.set(row.item_id, { lineId: row.line_id, countNumber: row.count_number });
    else open.add(row.item_id);
  }
  return { covers, open };
}

function countOpen(): AppError {
  return new AppError(409, 'WASTAGE_COUNT_OPEN',
    'A stock count of this item at this place is still open; approve this wastage after the count is finalised or cancelled');
}

/** The planned lines of pending entries (RAW / WIP: the entry's own item; FOOD: the recipe in force now; none without one). */
async function plannedOf(db: Db, entries: readonly EntryDbRow[]): Promise<{ lines: Map<string, Planned[]>; recipes: Map<string, RecipeInForce> }> {
  const recipes = await recipesInForce(db, entries.filter(e => e.kind === 'FOOD').map(e => e.menu_item_size_id!));
  const lines = new Map<string, Planned[]>();
  for (const entry of entries) {
    if (entry.kind !== 'FOOD') {
      lines.set(entry.id, [{ itemId: entry.item_id!, quantityBase: entry.quantity_base! }]);
      continue;
    }
    const recipe = recipes.get(entry.menu_item_size_id!);
    lines.set(entry.id, recipe ? foodLines(recipe, entry.order_type!, entry.quantity) : []);
  }
  return { lines, recipes };
}

function rowOf(entry: EntryDbRow, actor: ActorRow, access: WastageAccess, value: { value: string | null; estimate: boolean } | undefined): WastageRow {
  const row: WastageRow = {
    source: 'ENTRY', id: entry.id, wastage_number: entry.wastage_number, kind: entry.kind, status: entry.status, at: entry.created_at.toISOString(),
    business_date: entry.business_date, location: { id: entry.location_id, name: entry.location_name }, department_name: null,
    item: entry.item_id === null ? null
      : { id: entry.item_id, code: entry.item_code!, name: entry.item_name!, name_ur: entry.item_name_ur, base_uom: entry.base_uom! },
    size: entry.menu_item_size_id === null ? null
      : { id: entry.menu_item_size_id, item_name: entry.size_item_name ?? '', size_name: entry.size_name ?? '' },
    order_type: entry.order_type, quantity: entry.quantity, pack_label: entry.pack_label, quantity_base: entry.quantity_base,
    reason: entry.reason, note: entry.note, spare_reason: null, order_number: null,
    recorded_by: person(entry.recorded_by, entry.recorded_by_name, entry.recorded_role),
    decided_by: person(entry.decided_by, entry.decided_by_name, entry.decided_role),
    decided_at: entry.decided_at === null ? null : entry.decided_at.toISOString(), decision_note: entry.decision_note,
    can_decide: entry.status === 'PENDING' && access.canApprove && isWastageDecider(actor.role),
  };
  if (access.canSeeCost && value) {
    row.value = value.value;
    row.value_is_estimate = value.estimate;
  }
  return row;
}

function spareRowOf(spare: SpareDbRow): WastageRow {
  return {
    source: 'SPARE', id: spare.id, wastage_number: null, kind: null, status: 'SPARE', at: spare.wasted_at.toISOString(), business_date: spare.business_date,
    location: spare.location_id === null ? null : { id: spare.location_id, name: spare.location_name ?? '' }, department_name: spare.department_name,
    item: null, size: { id: spare.menu_item_size_id, item_name: spare.size_item_name ?? '', size_name: spare.size_name ?? '' }, order_type: null,
    quantity: String(spare.wasted_quantity), pack_label: null, quantity_base: null, reason: null, note: null, spare_reason: spare.close_reason,
    order_number: Number(spare.order_number), recorded_by: person(spare.closed_by, spare.closed_by_name, spare.closed_by_role), decided_by: null,
    decided_at: null, decision_note: null, can_decide: false,
  };
}

/** List / export rows of entries with their value (purchase.view): APPROVED stored, PENDING estimated at today's rates. */
async function entryRows(db: Db, branchId: string, entries: EntryDbRow[], actor: ActorRow, access: WastageAccess): Promise<WastageRow[]> {
  if (!access.canSeeCost) return entries.map(entry => rowOf(entry, actor, access, undefined));
  const pending = entries.filter(entry => entry.status === 'PENDING');
  const { lines } = await plannedOf(db, pending);
  const rates = await readLineRates(db, branchId, [...lines.values()].flat().map(line => line.itemId));
  return entries.map(entry => rowOf(entry, actor, access, entry.status === 'APPROVED' ? { value: entry.total_cost, estimate: false }
    : entry.status === 'PENDING' ? { value: price(lines.get(entry.id) ?? [], rates).value, estimate: true } : { value: null, estimate: false }));
}

async function readEntry(db: Db, id: string): Promise<EntryDbRow | null> {
  return (await db.query<EntryDbRow>(`${ENTRY_SELECT} WHERE e.id = $1`, [id])).rows[0] ?? null;
}

/** The detail (contract 4 WastageDetail) of an entry read in the caller's view. */
async function detailOf(db: Db, branchId: string, entry: EntryDbRow, actor: ActorRow, access: WastageAccess): Promise<WastageDetail> {
  let lines: WastageDetailLine[] = [];
  let recipe: WastageDetail['recipe'] = null;
  let unpriced = 0;
  let value: { value: string | null; estimate: boolean } = { value: null, estimate: false };
  if (entry.status === 'APPROVED') {
    const stored = (await db.query<{ line_no: number; item_id: string; quantity_base: string; rate: string | null; rate_source: 'PURCHASE' | 'BATCH_RECIPE' | null;
      cost: string | null; count_number: string | null }>(
      `SELECT l.line_no, l.item_id, trim_scale(l.quantity_base)::text AS quantity_base, l.rate::text AS rate, l.rate_source, l.cost::text AS cost,
              c.count_number
       FROM wastage_line l
       LEFT JOIN stock_count_line cl ON cl.id = l.covered_by_count_line_id
       LEFT JOIN stock_count c ON c.id = cl.stock_count_id
       WHERE l.wastage_id = $1 ORDER BY l.line_no`, [entry.id],
    )).rows;
    const items = await itemRefs(db, stored.map(line => line.item_id));
    lines = stored.map(line => ({
      line_no: line.line_no, item: items.get(line.item_id)!, quantity_base: line.quantity_base,
      ...(access.canSeeCost ? { rate: line.rate === null ? null : moneyOfRate(line.rate), rate_source: line.rate_source, cost: line.cost } : {}),
      covered_by_count: line.count_number === null ? null : { count_number: line.count_number },
    }));
    recipe = entry.recipe_version_id === null ? null : { version_id: entry.recipe_version_id, version_no: entry.recipe_version_no! };
    unpriced = entry.unpriced_lines ?? 0;
    value = { value: entry.total_cost, estimate: false };
  } else if (entry.status === 'PENDING') {
    const planned = await plannedOf(db, [entry]);
    const plannedLines = planned.lines.get(entry.id) ?? [];
    const found = entry.kind === 'FOOD' ? planned.recipes.get(entry.menu_item_size_id!) : undefined;
    recipe = found ? { version_id: found.versionId, version_no: found.versionNo } : null;
    const ids = plannedLines.map(line => line.itemId);
    // One after another: inside a write the reader is the transaction's single client.
    const items = await itemRefs(db, ids);
    const { covers } = await coveringCountLines(db, entry.id, entry.location_id, ids);
    const stock = access.canSeeStock ? await balances(db, entry.location_id, ids) : new Map<string, string>();
    const rates = access.canSeeCost ? await readLineRates(db, branchId, ids) : new Map<string, LineRate>();
    const priced = price(plannedLines, rates);
    lines = plannedLines.map((line, index) => {
      const rate = priced.lines[index]!;
      return {
        line_no: index + 1, item: items.get(line.itemId)!, quantity_base: trimQuantity(line.quantityBase),
        ...(access.canSeeStock ? { stock_now: stock.get(line.itemId) ?? '0' } : {}),
        ...(access.canSeeCost ? {
          rate: rate.rate === null ? null : moneyOfRate(rate.rate.rate), rate_source: rate.rate?.source ?? null,
          cost: rate.cents === null ? null : centsText(rate.cents),
        } : {}),
        covered_by_count: covers.has(line.itemId) ? { count_number: covers.get(line.itemId)!.countNumber } : null,
      };
    });
    unpriced = priced.unpriced;
    value = { value: priced.value, estimate: true };
  }
  const row = rowOf(entry, actor, access, value);
  return { ...row, recipe, ...(access.canSeeCost ? { unpriced_lines: unpriced } : {}), lines };
}

/* ---------- writes ---------- */

async function appendAudit(client: Db, auth: AuthContext, wastageId: string, action: 'RECORD' | 'APPROVE' | 'REJECT', after: Record<string, unknown>) {
  // actor_role stamped by the database from the user row.
  await client.query(
    `INSERT INTO wastage_audit (id, branch_id, wastage_id, action, actor_id, session_id, after_data) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [randomUUID(), auth.branchId, wastageId, action, auth.userId, sessionIdOf(auth), JSON.stringify(after)],
  );
}

/** The recipe lock of a size, shared (POS-6 17.3: a recipe save takes it exclusively), then its recipe in force. */
async function lockedRecipe(client: Db, sizeId: string): Promise<RecipeInForce | null> {
  await client.query(
    `SELECT pg_advisory_xact_lock_shared(hashtextextended('menu_recipe:' || r.id::text, 0)) FROM menu_recipe r WHERE r.target_id = $1`, [sizeId],
  );
  return (await recipesInForce(client, [sizeId])).get(sizeId) ?? null;
}

interface Decision { note: string | null; key: string | null; hash: string | null }

/**
 * Approval (contract 1.3, 3.3) on the locked pending entry, in the caller's transaction: location FOR SHARE ->
 * FOOD: recipe lock shared + version in force + its lines -> items FOR SHARE (id order) -> pair locks (item order,
 * one statement) -> the below-zero rule (Q-2, shared with 5.4) -> rates -> covering count lines (read under the
 * pair locks: a count entered meanwhile waits for them) -> WASTAGE movements + their audits (actor = decider) ->
 * lines -> header UPDATE -> audit APPROVE.
 */
async function approveLocked(client: PoolClient, auth: AuthContext, actor: ActorRow, entry: EntryDbRow, decision: Decision): Promise<void> {
  await client.query('SELECT 1 FROM stock_location WHERE id = $1 FOR SHARE', [entry.location_id]);
  let planned: Planned[];
  let recipe: RecipeInForce | null = null;
  if (entry.kind === 'FOOD') {
    recipe = await lockedRecipe(client, entry.menu_item_size_id!);
    planned = recipe ? foodLines(recipe, entry.order_type!, entry.quantity) : [];
    if (planned.length === 0) throw noRecipe();
  } else {
    planned = [{ itemId: entry.item_id!, quantityBase: entry.quantity_base! }];
  }
  const ids = planned.map(line => line.itemId);
  await client.query('SELECT id FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [ids]);
  await lockStockPairs(client, ids.map(itemId => ({ itemId, locationId: entry.location_id })));
  await checkOutflowStock(client, entry.location_id, planned, short => new AppError(409, 'WASTAGE_STOCK_SHORT',
    'Not enough stock at this location for this wastage', { lines: short }));
  const rates = await readLineRates(client, auth.branchId, ids);
  const { covers, open } = await coveringCountLines(client, entry.id, entry.location_id, ids);
  if (open.size > 0) throw countOpen();
  const decider = withActorRole(auth, actor);
  const movements = new Map<string, string>();
  for (const line of [...planned].sort((a, b) => (a.itemId < b.itemId ? -1 : 1))) {
    if (covers.has(line.itemId)) continue;
    movements.set(line.itemId, (await appendMovement(client, decider, line.itemId, entry.location_id, 'WASTAGE', `-${line.quantityBase}`)).id);
  }
  for (const [index, line] of planned.entries()) {
    const rate = rates.get(line.itemId) ?? null;
    await client.query(
      `INSERT INTO wastage_line (id, branch_id, wastage_id, line_no, item_id, quantity_base, rate, rate_source, stock_movement_id, covered_by_count_line_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [randomUUID(), auth.branchId, entry.id, index + 1, line.itemId, line.quantityBase, rate?.rate ?? null, rate?.source ?? null,
        movements.get(line.itemId) ?? null, covers.get(line.itemId)?.lineId ?? null],
    );
  }
  await client.query(
    `UPDATE wastage_entry SET status = 'APPROVED', decided_by = $2, decision_note = $3, decide_key = $4, decide_hash = $5, recipe_version_id = $6
     WHERE id = $1`,
    [entry.id, actor.id, decision.note, decision.key, decision.hash, recipe?.versionId ?? null],
  );
  const stored = (await client.query<{ line_no: number; item_id: string; quantity_base: string; rate: string | null; rate_source: string | null;
    cost: string | null; stock_movement_id: string | null; covered_by_count_line_id: string | null }>(
    `SELECT line_no, item_id, trim_scale(quantity_base)::text AS quantity_base, rate::text AS rate, rate_source, cost::text AS cost, stock_movement_id,
            covered_by_count_line_id FROM wastage_line WHERE wastage_id = $1 ORDER BY line_no`, [entry.id],
  )).rows;
  const header = (await client.query<{ total_cost: string | null; unpriced_lines: number }>(
    'SELECT total_cost::text AS total_cost, unpriced_lines FROM wastage_entry WHERE id = $1', [entry.id],
  )).rows[0]!;
  await appendAudit(client, auth, entry.id, 'APPROVE', {
    status: 'APPROVED', recipe_version_id: recipe?.versionId ?? null, decision_note: decision.note, lines: stored,
    total_cost: header.total_cost, unpriced_lines: header.unpriced_lines,
  });
}

/** Database refusals that slipped past the checks (races) -> the clean answers of contract 4; WASTAGE_FIXED and the like stay 500 (a bug). */
function mapRace(error: unknown): unknown {
  if (error instanceof AppError) return error;
  if (fieldOf(error, 'code') !== RAISED) return error;
  const message = fieldOf(error, 'message') ?? '';
  if (message.startsWith('ACTOR_INVALID')) return new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
  if (message.startsWith('WASTAGE_NOT_YOUR_KITCHEN')) return locationNotFound();
  if (message.startsWith('WASTAGE_LOCATION_INVALID')) return new AppError(409, 'WASTAGE_LOCATION_INVALID', 'Food wastage is written at a kitchen');
  if (message.startsWith('LOCATION_INACTIVE')) return new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
  if (message.startsWith('ITEM_INACTIVE')) return new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
  if (message.startsWith('WASTAGE_ITEM_KIND')) return itemKind();
  if (message.startsWith('BATCH_PACK_INVALID')) return packInvalid();
  if (message.startsWith('WASTAGE_NO_RECIPE')) return noRecipe();
  if (message.startsWith('WASTAGE_DECIDER_NOT_MANAGER')) return notManager();
  if (message.startsWith('WASTAGE_COUNT_OPEN')) return countOpen();
  if (message.startsWith('WASTAGE_NOT_PENDING')) return new AppError(409, 'WASTAGE_NOT_PENDING', 'This wastage was already decided');
  return error;
}

/** Retried once: the same Idempotency-Key raced (unique), or a count line was saved during the approval (WASTAGE_COUNT_COVER). */
function retryable(error: unknown): boolean {
  if (fieldOf(error, 'code') === UNIQUE_VIOLATION) return ['wastage_entry_request', 'wastage_entry_decide'].includes(fieldOf(error, 'constraint') ?? '');
  return fieldOf(error, 'code') === RAISED && (fieldOf(error, 'message') ?? '').startsWith('WASTAGE_COUNT_COVER');
}

/**
 * Wastage on PostgreSQL (contract 3.3 lock order). Create: retry identity -> the caller's row FOR SHARE -> location
 * FOR SHARE -> item + pack FOR SHARE (RAW / WIP) or the size's recipe lock shared (FOOD) -> INSERT -> audit RECORD
 * -> self-approval (D-3) or outbox NEED -> live row. Decide: retry identity -> caller FOR SHARE -> entry FOR UPDATE
 * -> approval (above) or rejection -> audit -> outbox resolve -> live rows.
 */
export class PgWastageRepository implements WastageRepository {
  constructor(private readonly pool: Pool) {}

  private async run<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withRetriedTransaction(this.pool, work);
      } catch (error) {
        if (attempt === 0 && retryable(error)) continue;
        throw mapRace(error);
      }
    }
  }

  private async live(client: PoolClient, auth: AuthContext, entryId: string): Promise<void> {
    const entry = (await readEntry(client, entryId))!;
    await writeLiveChanges(client, auth, { wastages: [{ id: entry.id, status: entry.status, location_id: entry.location_id, live_version: entry.live_version }] });
  }

  create(input: WastageCreate, retry: RetryIdentity, auth: AuthContext, access: WastageAccess) {
    return this.run(async client => {
      // (1) Retry identity: same key and body -> the stored entry as it is now; another body -> 409.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`wastage:${auth.branchId}:${auth.userId}:${retry.key}`]);
      const prior = (await client.query<{ id: string; request_hash: string }>(
        'SELECT id, request_hash FROM wastage_entry WHERE branch_id = $1 AND recorded_by = $2 AND request_key = $3', [auth.branchId, auth.userId, retry.key],
      )).rows[0];
      if (prior) {
        assertSameRequest(prior.request_hash, retry.hash, 'This Idempotency-Key was already used with a different wastage entry');
        const actor = await readActor(client, auth, { lock: false });
        return { row: await detailOf(client, auth.branchId, (await readEntry(client, prior.id))!, actor, access), replay: true };
      }
      // (2) The caller's row: role and main kitchen.
      const actor = await readActor(client, auth, { lock: true });
      const scope = await scopeOf(client, auth, actor);
      const locationId = input.location_id ?? (actor.role === 'KITCHEN' ? actor.kitchen_location_id : null);
      if (locationId === null) {
        if (actor.role === 'KITCHEN') throw locationNotFound();
        throw new AppError(400, 'LOCATION_REQUIRED', 'Choose where the wastage happened');
      }
      if (scope !== null && !scope.includes(locationId)) throw locationNotFound();
      // (3) Location FOR SHARE.
      const location = (await client.query<{ branch_id: string; location_type: string; active: boolean }>(
        'SELECT branch_id, location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [locationId],
      )).rows[0];
      if (!location || location.branch_id !== auth.branchId) throw locationNotFound();
      if (input.kind === 'FOOD' && location.location_type !== 'KITCHEN') {
        throw new AppError(409, 'WASTAGE_LOCATION_INVALID', 'Food wastage is written at a kitchen (not a store or a freezer)');
      }
      if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
      // (4) RAW / WIP: item and pack FOR SHARE; FOOD: the size of the branch, its recipe lock shared and a line for the order type.
      const orderType = input.kind === 'FOOD' ? input.order_type ?? DEFAULT_FOOD_ORDER_TYPE : null;
      if (input.kind === 'FOOD') {
        const size = (await client.query('SELECT 1 FROM pos_menu_recipe_target WHERE target_kind = $1 AND target_id = $2 AND branch_id = $3',
          ['SIZE', input.menu_item_size_id, auth.branchId])).rows[0];
        if (!size) throw sizeNotFound();
        const recipe = await lockedRecipe(client, input.menu_item_size_id!);
        if (!recipe || foodLines(recipe, orderType!, input.quantity).length === 0) throw noRecipe();
      } else {
        const item = (await client.query<{ branch_id: string; active: boolean; primary_item_type: string }>(
          'SELECT branch_id, active, primary_item_type FROM item_master WHERE id = $1 FOR SHARE', [input.item_id],
        )).rows[0];
        if (!item || item.branch_id !== auth.branchId) throw itemNotFound();
        if (!item.active) throw new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
        if ((input.kind === 'WIP') !== (item.primary_item_type === 'WIP_SEMI_FINISHED')) throw itemKind();
        let factor = '1';
        if (input.pack_variant_id) {
          const pack = (await client.query<{ item_id: string; active: boolean; conversion_factor: string }>(
            'SELECT item_id, active, conversion_factor::text AS conversion_factor FROM pack_variant WHERE id = $1 FOR SHARE', [input.pack_variant_id],
          )).rows[0];
          if (!pack || pack.item_id !== input.item_id || !pack.active) throw packInvalid();
          factor = pack.conversion_factor;
        }
        const base = (await client.query<{ base: string }>('SELECT round($1::numeric * $2::numeric, 6)::text AS base', [input.quantity, factor])).rows[0]!.base;
        if (Number(base) <= 0) throw new AppError(400, 'VALIDATION_ERROR', 'The quantity is below 0.000001 of the base unit');
      }
      // (5) The entry (number, role, quantities, dates stamped by the database) and its RECORD audit.
      const id = randomUUID();
      await client.query(
        `INSERT INTO wastage_entry (id, branch_id, kind, location_id, item_id, pack_variant_id, menu_item_size_id, order_type, quantity, reason, note,
                                    recorded_by, session_id, request_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, auth.branchId, input.kind, locationId, input.item_id ?? null, input.pack_variant_id ?? null, input.menu_item_size_id ?? null, orderType,
          input.quantity, input.reason, input.note, actor.id, sessionIdOf(auth), retry.key, retry.hash],
      );
      markRecordLocked(client, 'WASTAGE', id);
      const saved = (await readEntry(client, id))!;
      await appendAudit(client, auth, id, 'RECORD', {
        wastage_number: saved.wastage_number, kind: saved.kind, location_id: saved.location_id, item_id: saved.item_id,
        pack_variant_id: input.pack_variant_id ?? null, menu_item_size_id: saved.menu_item_size_id, order_type: saved.order_type,
        quantity: saved.quantity, quantity_base: saved.quantity_base, reason: saved.reason, note: saved.note,
      });
      // (6) D-3: an Owner / Manager holding wastage.approve approves in the same save (no notification); else the approvers are told.
      if (selfApproves(actor.role, access.canApprove)) {
        await approveLocked(client, auth, actor, saved, { note: null, key: null, hash: null });
      } else {
        const facts = wastageNeededFacts.parse({
          wastage_id: id, wastage_number: saved.wastage_number, kind: saved.kind,
          item_name: clip(saved.item_name ?? saved.size_item_name ?? '?'), size_name: saved.size_name === null ? null : clip(saved.size_name),
          quantity: saved.quantity, unit: clip(saved.pack_label ?? saved.base_uom ?? 'plate', 60), location_name: clip(saved.location_name),
          reason: saved.reason, recorded_by_name: clip(actor.display_name),
        });
        await appendOutboxEvent(client, {
          eventType: WASTAGE_APPROVAL_NEEDED, branchId: auth.branchId, entityType: 'WASTAGE', entityId: id, locationId: saved.location_id,
          facts, dedupeKey: `${WASTAGE_APPROVAL_NEEDED}:${id}`, actorId: actor.id,
        });
      }
      await this.live(client, auth, id);
      return { row: await detailOf(client, auth.branchId, (await readEntry(client, id))!, actor, access), replay: false };
    });
  }

  decide(id: string, input: WastageDecision, retry: RetryIdentity, auth: AuthContext, access: WastageAccess) {
    return this.run(async client => {
      // (1) Retry identity: this caller's decision under this key -> the stored result; another body or entry -> 409.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`wastage-decide:${id}:${retry.key}`]);
      const prior = (await client.query<{ id: string; decide_hash: string }>(
        'SELECT id, decide_hash FROM wastage_entry WHERE branch_id = $1 AND decided_by = $2 AND decide_key = $3', [auth.branchId, auth.userId, retry.key],
      )).rows[0];
      if (prior) {
        assertSameRequest(prior.decide_hash, retry.hash);
        const actor = await readActor(client, auth, { lock: false });
        return { row: await detailOf(client, auth.branchId, (await readEntry(client, prior.id))!, actor, access), replay: true };
      }
      // (2) The caller's row: only an Owner or Manager decides (PKQ-111), whatever permission he holds.
      const actor = await readActor(client, auth, { lock: true });
      if (!isWastageDecider(actor.role)) throw notManager();
      // (3) The entry FOR UPDATE.
      const locked = (await client.query<{ branch_id: string }>('SELECT branch_id FROM wastage_entry WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!locked || locked.branch_id !== auth.branchId) throw new AppError(404, 'WASTAGE_NOT_FOUND', 'Wastage entry not found');
      markRecordLocked(client, 'WASTAGE', id);
      const entry = (await readEntry(client, id))!;
      if (entry.status !== 'PENDING') {
        throw new AppError(409, 'WASTAGE_NOT_PENDING', 'This wastage was already decided', { current: await detailOf(client, auth.branchId, entry, actor, access) });
      }
      if (input.decision === 'APPROVE') {
        await approveLocked(client, auth, actor, entry, { note: input.note, key: retry.key, hash: retry.hash });
      } else {
        await client.query(
          `UPDATE wastage_entry SET status = 'REJECTED', decided_by = $2, decision_note = $3, decide_key = $4, decide_hash = $5 WHERE id = $1`,
          [id, actor.id, input.note, retry.key, retry.hash],
        );
        await appendAudit(client, auth, id, 'REJECT', { status: 'REJECTED', decision_note: input.note });
      }
      const decided = (await readEntry(client, id))!;
      const facts = wastageResolvedFacts.parse({
        wastage_id: id, outcome: decided.status, by_name: clip(actor.display_name), at: decided.decided_at!.toISOString(),
      });
      await appendOutboxEvent(client, {
        eventType: WASTAGE_APPROVAL_RESOLVED, branchId: auth.branchId, entityType: 'WASTAGE', entityId: id, locationId: decided.location_id,
        facts, dedupeKey: `${WASTAGE_APPROVAL_RESOLVED}:${id}`, actorId: actor.id,
      });
      await this.live(client, auth, id);
      return { row: await detailOf(client, auth.branchId, (await readEntry(client, id))!, actor, access), replay: false };
    });
  }

  /** Entries and (for "Sab" without kind / reason) spare rows, newest first by (at, id); at most `limit + 1`. */
  private async rows(db: Db, filters: WastageFilters, cursor: [string, string] | null, limit: number, auth: AuthContext, actor: ActorRow,
    access: WastageAccess): Promise<{ key: [string, string]; row: WastageRow }[]> {
    const scope = await scopeOf(db, auth, actor);
    if (scope !== null && (scope.length === 0 || (filters.location_id !== undefined && !scope.includes(filters.location_id)))) return [];
    const today = (await db.query<{ today: string }>("SELECT ((now() AT TIME ZONE 'Asia/Karachi')::date)::text AS today")).rows[0]!.today;
    const noDates = filters.date_from === undefined && filters.date_to === undefined;
    const pendingOnly = filters.status === 'PENDING';
    const from = pendingOnly ? null : noDates ? today : filters.date_from ?? null;
    const to = pendingOnly ? null : noDates ? today : filters.date_to ?? null;
    const common = [auth.branchId, filters.location_id ?? null, scope, from, to, cursor?.[0] ?? null, cursor?.[1] ?? null, limit + 1];
    const entries = (await db.query<EntryDbRow>(
      `${ENTRY_SELECT}
       WHERE e.branch_id = $1 AND ($2::uuid IS NULL OR e.location_id = $2) AND ($3::uuid[] IS NULL OR e.location_id = ANY($3::uuid[]))
         AND ($4::date IS NULL OR e.business_date >= $4) AND ($5::date IS NULL OR e.business_date <= $5)
         AND ($6::timestamptz IS NULL OR (e.created_at, e.id) < ($6::timestamptz, $7::uuid))
         AND ($9::text IS NULL OR e.status = $9) AND ($10::text IS NULL OR e.kind = $10) AND ($11::text IS NULL OR e.reason = $11)
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $8`,
      [...common, filters.status ?? null, filters.kind ?? null, filters.reason ?? null],
    )).rows;
    const withSpares = filters.status === undefined && filters.kind === undefined && filters.reason === undefined;
    const spares = withSpares ? (await db.query<SpareDbRow>(
      `${SPARE_SELECT}
       WHERE s.branch_id = $1 AND s.wasted_quantity > 0 AND ($2::uuid IS NULL OR s.location_id = $2) AND ($3::uuid[] IS NULL OR s.location_id = ANY($3::uuid[]))
         AND ($4::date IS NULL OR (s.wasted_at AT TIME ZONE 'Asia/Karachi')::date >= $4)
         AND ($5::date IS NULL OR (s.wasted_at AT TIME ZONE 'Asia/Karachi')::date <= $5)
         AND ($6::timestamptz IS NULL OR (s.wasted_at, s.id) < ($6::timestamptz, $7::uuid))
       ORDER BY s.wasted_at DESC, s.id DESC
       LIMIT $8`,
      common,
    )).rows : [];
    const rows = [
      ...(await entryRows(db, auth.branchId, entries, actor, access)).map((row, index) => ({ key: [entries[index]!.at_key, row.id] as [string, string], row })),
      ...spares.map(spare => ({ key: [spare.at_key, spare.id] as [string, string], row: spareRowOf(spare) })),
    ];
    rows.sort((a, b) => (a.key[0] === b.key[0] ? (a.key[1] < b.key[1] ? 1 : -1) : a.key[0] < b.key[0] ? 1 : -1));
    return rows.slice(0, limit + 1);
  }

  async list(query: WastageListQuery, auth: AuthContext, access: WastageAccess): Promise<Page<WastageRow>> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const rows = await this.rows(db, query, query.cursor ?? null, query.limit, auth, actor, access);
    return toPage(rows, query.limit, entry => entry.key, entry => entry.row);
  }

  async exportRows(filters: WastageFilters, max: number, auth: AuthContext, access: WastageAccess): Promise<WastageRow[]> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    return (await this.rows(db, filters, null, max, auth, actor, access)).map(entry => entry.row);
  }

  async summary(date: string | null, auth: AuthContext, access: WastageAccess): Promise<WastageSummary> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const scope = await scopeOf(db, auth, actor);
    const day = date ?? (await db.query<{ today: string }>("SELECT ((now() AT TIME ZONE 'Asia/Karachi')::date)::text AS today")).rows[0]!.today;
    if (scope !== null && scope.length === 0) {
      return { date: day, entries_today: 0, pending_count: 0, top_reason_week: null, ...(access.canSeeCost ? { value_today: '0.00' } : {}) };
    }
    const row = (await db.query<{ entries_today: number; pending_count: number; top_reason_week: WastageReason | null; value_today: string }>(
      `WITH scoped AS (SELECT * FROM wastage_entry e WHERE e.branch_id = $1 AND ($3::uuid[] IS NULL OR e.location_id = ANY($3::uuid[])))
       SELECT (SELECT count(*)::int FROM scoped WHERE business_date = $2 AND status <> 'REJECTED') AS entries_today,
              (SELECT count(*)::int FROM scoped WHERE status = 'PENDING') AS pending_count,
              (SELECT reason FROM scoped WHERE status <> 'REJECTED' AND business_date BETWEEN $2::date - 6 AND $2::date
               GROUP BY reason ORDER BY count(*) DESC, array_position(ARRAY['SPOILED', 'DROPPED', 'EXPIRED', 'BURNT', 'OTHER'], reason) LIMIT 1) AS top_reason_week,
              (SELECT COALESCE(sum(l.cost), 0)::numeric(14,2)::text FROM wastage_line l JOIN scoped s ON s.id = l.wastage_id
               WHERE s.status = 'APPROVED' AND s.business_date = $2) AS value_today`,
      [auth.branchId, day, scope],
    )).rows[0]!;
    return {
      date: day, entries_today: row.entries_today, pending_count: row.pending_count, top_reason_week: row.top_reason_week,
      ...(access.canSeeCost ? { value_today: row.value_today } : {}),
    };
  }

  async preview(query: WastagePreviewQuery, auth: AuthContext, access: WastageAccess): Promise<WastagePreview> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const scope = await scopeOf(db, auth, actor);
    const locationId = query.location_id ?? (actor.role === 'KITCHEN' ? actor.kitchen_location_id : null);
    if (locationId !== null) {
      const location = (await db.query<{ branch_id: string }>('SELECT branch_id FROM stock_location WHERE id = $1', [locationId])).rows[0];
      if (!location || location.branch_id !== auth.branchId || (scope !== null && !scope.includes(locationId))) throw locationNotFound();
    } else if (actor.role === 'KITCHEN') {
      throw locationNotFound();
    }
    let planned: Planned[];
    let recipe: WastagePreview['recipe'] = null;
    if (query.kind === 'FOOD') {
      const size = (await db.query('SELECT 1 FROM pos_menu_recipe_target WHERE target_kind = $1 AND target_id = $2 AND branch_id = $3',
        ['SIZE', query.menu_item_size_id, auth.branchId])).rows[0];
      if (!size) throw sizeNotFound();
      const found = (await recipesInForce(db, [query.menu_item_size_id!])).get(query.menu_item_size_id!);
      planned = found ? foodLines(found, query.order_type ?? DEFAULT_FOOD_ORDER_TYPE, query.quantity) : [];
      if (!found || planned.length === 0) throw noRecipe();
      recipe = { version_id: found.versionId, version_no: found.versionNo };
    } else {
      const item = (await db.query<{ branch_id: string; primary_item_type: string }>(
        'SELECT branch_id, primary_item_type FROM item_master WHERE id = $1', [query.item_id])).rows[0];
      if (!item || item.branch_id !== auth.branchId) throw itemNotFound();
      if ((query.kind === 'WIP') !== (item.primary_item_type === 'WIP_SEMI_FINISHED')) throw itemKind();
      let factor = '1';
      if (query.pack_variant_id) {
        const pack = (await db.query<{ item_id: string; active: boolean; conversion_factor: string }>(
          'SELECT item_id, active, conversion_factor::text AS conversion_factor FROM pack_variant WHERE id = $1', [query.pack_variant_id])).rows[0];
        if (!pack || pack.item_id !== query.item_id || !pack.active) throw packInvalid();
        factor = pack.conversion_factor;
      }
      const base = (await db.query<{ base: string }>('SELECT round($1::numeric * $2::numeric, 6)::text AS base', [query.quantity, factor])).rows[0]!.base;
      planned = [{ itemId: query.item_id!, quantityBase: base }];
    }
    const ids = planned.map(line => line.itemId);
    const items = await itemRefs(db, ids);
    const stock = access.canSeeStock && locationId !== null ? await balances(db, locationId, ids) : null;
    const rates = access.canSeeCost ? await readLineRates(db, auth.branchId, ids) : new Map<string, LineRate>();
    const priced = price(planned, rates);
    return {
      recipe,
      lines: planned.map((line, index) => ({
        item: items.get(line.itemId)!, quantity_base: trimQuantity(line.quantityBase),
        ...(stock !== null ? { stock_now: stock.get(line.itemId) ?? '0' } : {}),
        ...(access.canSeeCost ? {
          rate: priced.lines[index]!.rate === null ? null : moneyOfRate(priced.lines[index]!.rate!.rate),
          cost: priced.lines[index]!.cents === null ? null : centsText(priced.lines[index]!.cents!),
        } : {}),
      })),
      ...(access.canSeeCost ? { total: priced.value, unpriced_lines: priced.unpriced } : {}),
    };
  }

  async get(id: string, auth: AuthContext, access: WastageAccess): Promise<WastageDetail | null> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const entry = await readEntry(db, id);
    if (!entry || entry.branch_id !== auth.branchId) return null;
    const scope = await scopeOf(db, auth, actor);
    if (scope !== null && !scope.includes(entry.location_id)) return null;
    return detailOf(db, auth.branchId, entry, actor, access);
  }
}
