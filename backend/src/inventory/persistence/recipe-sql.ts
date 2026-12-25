import type { PoolClient } from 'pg';
import { likePattern, toPage, type Page } from '../domain/paging.js';
import {
  batchCostCents, batchHeaderChanged, batchLineRate, batchUnitCosts, diffCounts, diffLines, refOfKind, saveModeFor, type BatchCostSource, type BatchHeader, type LineCost, type Person, type RecipeChangeRow, type RecipeChangesQuery, type RecipeDetail,
  type RecipeLine, type RecipeListQuery, type RecipeListRow, type RecipeOrderType, type RecipeRate, type RecipeReview, type RecipeSummary, type RecipeTarget,
  type RecipeTargetKind, type RecipeTargetRef, type RecipeVersion, type RecipeVersionStatus, type RecipeVersionSummary, type RecipeVersionsQuery, type StockItemType,
} from '../domain/recipe.js';
import type { RecipeGroupRef } from '../domain/recipe-group.js';
import { money, signedPaisa } from '../../platform/text/money.js';
import type { ActorRow } from './actor-row.js';
import { NEWEST_PURCHASE_FIRST, PURCHASE_RATE_JOINS, PURCHASE_UNIT_RATE } from './item-cost.js';

/**
 * The read SQL of RCP-1 (docs/engineering/rcp-1-prd-0-contract.md 5, 8.3,
 * 8.4). Inventory reads the menu only through POS's read-contract view
 * pos_menu_recipe_target (MODULE-BOUNDARIES). Cost (5.5) only when the
 * caller may see purchase rates: the last purchase record of the item (any
 * supplier, brand or pack) ÷ its pack's factor; a WIP item has no price.
 *
 * Mahir 5.3 (docs/engineering/mahir-5.3-batch-recipe-contract.md 3): a batch
 * recipe's target is a WIP item of item_master, read in the same TargetRow
 * shape (kind BATCH, size_name = the item's base unit); its head is found
 * by menu_recipe.wip_item_id (target_id is NULL). In a batch version a WIP
 * line is priced from that item's batch recipe in force (batchUnitCosts).
 */
export type Db = Pick<PoolClient, 'query'>;

/** What the caller may see and do (from his permissions and his user row). */
export interface RecipeViewer {
  actor: ActorRow;
  withCost: boolean;
  canManage: boolean;
  canApprove: boolean;
}

export interface TargetRow {
  target_kind: RecipeTargetKind; target_id: string; branch_id: string; menu_item_id: string | null; item_code: string | null;
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; category_name: string | null;
  department_id: string | null; department_name: string | null; active: boolean; item_sort: number; size_sort: number;
  /** 5.3: the stock item's type of a BATCH target; null for a menu target. */
  stock_item_type: string | null;
}

export function toTarget(row: TargetRow): RecipeTarget {
  return {
    kind: row.target_kind, id: row.target_id, item_id: row.menu_item_id, item_name: row.item_name, item_name_ur: row.item_name_ur,
    name: row.size_name, name_ur: row.size_name_ur, category_name: row.category_name, department_id: row.department_id,
    department_name: row.department_name, active: row.active,
  };
}

const TARGET_COLUMNS = `t.target_kind, t.target_id, t.branch_id, t.menu_item_id, t.item_code, t.item_name, t.item_name_ur, t.size_name,
  t.size_name_ur, t.category_name, t.department_id, t.department_name, t.active, t.item_sort, t.size_sort, t.stock_item_type`;

/** Menu targets: POS's read contract. */
const MENU_TARGETS = '(SELECT m.*, NULL::text AS stock_item_type FROM pos_menu_recipe_target m) t';
/** 5.3 batch targets: stock items in the same shape (only WIP items get a batch recipe; the caller checks the type). */
const BATCH_TARGETS = `(SELECT 'BATCH'::text AS target_kind, im.id AS target_id, im.branch_id, NULL::uuid AS menu_item_id, im.item_code,
    im.item_name, im.name_ur AS item_name_ur, bu.name AS size_name, NULL::text AS size_name_ur, NULL::text AS category_name,
    NULL::uuid AS department_id, NULL::text AS department_name, im.active, 0 AS item_sort, 0 AS size_sort, im.primary_item_type AS stock_item_type
  FROM item_master im JOIN uom_master bu ON bu.id = im.base_uom_id) t`;
const targetsOf = (kind: RecipeTargetRef['kind']) => (kind === 'BATCH' ? BATCH_TARGETS : MENU_TARGETS);
/** The head column a target id is found in: target_id (size / add-on) or wip_item_id (5.3). */
const headColumn = (kind: RecipeTargetRef['kind']) => (kind === 'BATCH' ? 'r.wip_item_id' : 'r.target_id');
/** The target id of a stored head (alias r). */
export const HEAD_TARGET = 'r.target_kind, COALESCE(r.target_id, r.wip_item_id) AS target_id';
export const refOfTarget = (row: Pick<TargetRow, 'target_kind' | 'target_id'>) => refOfKind(row.target_kind, row.target_id);

export async function readTarget(db: Db, branchId: string, ref: RecipeTargetRef): Promise<TargetRow | null> {
  const result = await db.query<TargetRow>(
    `SELECT ${TARGET_COLUMNS} FROM ${targetsOf(ref.kind)} WHERE t.target_id = $1 AND t.branch_id = $2`, [ref.id, branchId],
  );
  return result.rows[0] ?? null;
}

async function readTargets(db: Db, branchId: string, refs: RecipeTargetRef[]): Promise<Map<string, RecipeTarget>> {
  const targets = new Map<string, RecipeTarget>();
  for (const kind of ['MENU', 'BATCH'] as const) {
    const ids = [...new Set(refs.filter(ref => ref.kind === kind).map(ref => ref.id))];
    if (ids.length === 0) continue;
    const result = await db.query<TargetRow>(
      `SELECT ${TARGET_COLUMNS} FROM ${targetsOf(kind)} WHERE t.target_id = ANY($1::uuid[]) AND t.branch_id = $2`, [ids, branchId],
    );
    for (const row of result.rows) targets.set(row.target_id, toTarget(row));
  }
  return targets;
}

/* ---------- versions with their lines ---------- */

interface VersionRow {
  id: string; recipe_id: string; version_no: number; status: RecipeVersionStatus; base_version_id: string | null; base_version_no: number | null;
  change_note: string | null; proposed_by: string; proposed_by_name: string; proposed_role: string; proposed_at: Date; needs_approval: boolean;
  decided_by: string | null; decided_by_name: string | null; decided_role: string | null; decided_at: Date | null; decision_note: string | null;
  effective_from: Date | null; effective_to: Date | null; line_count: number;
  output_quantity: string | null; output_uom: string | null; extra_cost: string | null; instructions: string | null;
}

/** 5.3: the batch header of a version (alias v; the output unit joined as ou). */
const BATCH_HEADER_COLUMNS = `trim_scale(v.output_quantity)::text AS output_quantity, ou.name AS output_uom, v.extra_cost::text AS extra_cost,
  v.instructions`;

const VERSION_SELECT = `
  SELECT v.id, v.recipe_id, v.version_no, v.status, v.base_version_id, b.version_no AS base_version_no, v.change_note,
         v.proposed_by, pu.display_name AS proposed_by_name, v.proposed_role, v.proposed_at, v.needs_approval,
         v.decided_by, du.display_name AS decided_by_name, v.decided_role, v.decided_at, v.decision_note,
         v.effective_from, v.effective_to, v.line_count, ${BATCH_HEADER_COLUMNS}
  FROM menu_recipe_version v
  JOIN app_user pu ON pu.id = v.proposed_by
  LEFT JOIN app_user du ON du.id = v.decided_by
  LEFT JOIN menu_recipe_version b ON b.id = v.base_version_id
  LEFT JOIN uom_master ou ON ou.id = v.output_uom_id`;

interface LineRow {
  version_id: string; line_no: number; item_id: string; item_code: string; item_name: string; item_type: StockItemType; base_uom: string;
  pack_variant_id: string | null; pack_label: string | null; quantity: string; conversion_factor: string; quantity_base: string;
  order_types: RecipeOrderType[] | null; waste_pct: string | null; quantity_stock_base: string; in_batch: boolean;
  rate_per_base?: string | null; rate_date?: string | null; line_cost?: string | null;
}

/** The last purchase rate per base unit of `l.item_id` (5.5); none for a WIP item (made, never bought). */
const RATE_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT pr.rate / rpv.conversion_factor AS rate, pr.purchase_date
    FROM purchase_record pr JOIN pack_variant rpv ON rpv.id = pr.pack_variant_id
    WHERE pr.item_id = im.id AND im.primary_item_type <> 'WIP_SEMI_FINISHED'
    ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC LIMIT 1) r ON true`;

/**
 * Which rate per base unit an ingredient has: PURCHASE = its last purchase (RATE_LATERAL; recipe screens, production, wastage);
 * AVERAGE = today's weighted average, else the default price; NEWEST = the newest purchase as "Last price" on the Item page, else the
 * AVERAGE one (both Mahir 6.5, docs/engineering/mahir-6.5-food-cost-contract.md F-4..F-6). In the last two the row of a WIP item
 * holds its own average / default price: the fallback when its batch recipe gives no figure (F-5).
 */
export type RateSetting = 'PURCHASE' | 'AVERAGE' | 'NEWEST';

/**
 * Joins the rate of item `im` as `r` (rate, source; no row or a null rate = none). OFFSET 0 keeps PostgreSQL on the item's own purchases:
 * without it, it walks the whole list by date for an item that was never purchased.
 */
function rateJoin(setting: RateSetting): string {
  if (setting === 'PURCHASE') return RATE_LATERAL;
  const newest = setting === 'NEWEST';
  return `
  LEFT JOIN item_cost ric ON ric.item_id = im.id
  ${newest ? `LEFT JOIN LATERAL (
    SELECT ${PURCHASE_UNIT_RATE} AS unit_rate
    FROM (SELECT * FROM (SELECT * FROM purchase_record WHERE item_id = im.id AND im.primary_item_type <> 'WIP_SEMI_FINISHED' OFFSET 0) bought
          ORDER BY ${NEWEST_PURCHASE_FIRST} LIMIT 1) pr ${PURCHASE_RATE_JOINS}) rlb ON true` : ''}
  CROSS JOIN LATERAL (
    SELECT COALESCE(${newest ? 'rlb.unit_rate, ' : ''}ric.avg_cost, im.default_price) AS rate,
           CASE ${newest ? "WHEN rlb.unit_rate IS NOT NULL THEN 'PURCHASE' " : ''}WHEN ric.avg_cost IS NOT NULL THEN 'AVERAGE'
                WHEN im.default_price IS NOT NULL THEN 'DEFAULT' END AS source) r`;
}

const ISO = (value: Date) => value.toISOString();
const isoOrNull = (value: Date | null) => (value === null ? null : value.toISOString());
/** Rs text of the database (two decimals) as exact cents, and back (platform/text/money: no floating point). */
const cents = signedPaisa;

function person(id: string, name: string, role: string): Person {
  return { id, name, role };
}

/**
 * 5.3: the batch versions in force of these WIP items, with their lines and
 * rates of the setting (the loader of batchUnitCosts).
 */
async function loadBatchCostSources(db: Db, itemIds: string[], setting: RateSetting = 'PURCHASE'): Promise<Map<string, BatchCostSource>> {
  const result = await db.query<{ wip_item_id: string; output_quantity: string; extra_cost: string; item_id: string; quantity_stock_base: string;
    is_wip: boolean; rate: string | null }>(
    `SELECT h.wip_item_id, v.output_quantity::text AS output_quantity, v.extra_cost::text AS extra_cost, l.item_id,
            l.quantity_stock_base::text AS quantity_stock_base, im.primary_item_type = 'WIP_SEMI_FINISHED' AS is_wip, r.rate::text AS rate
     FROM menu_recipe h
     JOIN menu_recipe_version v ON v.recipe_id = h.id AND v.status = 'ACTIVE'
     JOIN menu_recipe_line l ON l.version_id = v.id
     JOIN item_master im ON im.id = l.item_id
     ${rateJoin(setting)}
     WHERE h.wip_item_id = ANY($1::uuid[])`,
    [itemIds],
  );
  const sources = new Map<string, BatchCostSource>();
  for (const row of result.rows) {
    const source = sources.get(row.wip_item_id) ?? { output_quantity: Number(row.output_quantity), extra_cost: Number(row.extra_cost), lines: [] };
    const rate = row.rate === null ? null : Number(row.rate);
    source.lines.push({ item_id: row.item_id, quantity_stock_base: Number(row.quantity_stock_base), is_wip: row.is_wip,
      purchase_rate: rate, ...(setting === 'PURCHASE' || !row.is_wip ? {} : { wip_fallback: rate }) });
    sources.set(row.wip_item_id, source);
  }
  return sources;
}

/** A stock line's rate per base unit (5.3 rule): its value as text (unrounded) and where it comes from; null = no rate. */
export type LineRate = { rate: string; source: 'PURCHASE' | 'BATCH_RECIPE' } | null;
/** The rate of the settings AVERAGE and NEWEST (6 decimals); a WIP item with the source AVERAGE / DEFAULT has no usable batch recipe. */
export type ItemRate = { rate: string; source: 'PURCHASE' | 'BATCH_RECIPE' | 'AVERAGE' | 'DEFAULT' } | null;

/**
 * Mahir 5.4 / 5.5 (mahir-5.4-production-contract.md 4, mahir-5.5-wastage-contract.md 1.6): the rate per base unit
 * of each stock item of the branch, for costs stored at Finalize / approval. One rule with the recipe screens
 * (batchLineRate): a non-WIP item costs its last purchase rate (RATE_LATERAL, unrounded); a WIP item the unit cost
 * of its batch recipe in force (batchUnitCosts, nested); else no rate. Mahir 6.5 asks for another setting (RateSetting).
 */
export async function readLineRates(db: Db, branchId: string, itemIds: readonly string[]): Promise<Map<string, LineRate>>;
export async function readLineRates(db: Db, branchId: string, itemIds: readonly string[], setting: 'AVERAGE' | 'NEWEST'): Promise<Map<string, ItemRate>>;
export async function readLineRates(db: Db, branchId: string, itemIds: readonly string[], setting: RateSetting = 'PURCHASE'): Promise<Map<string, ItemRate>> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return new Map();
  const result = await db.query<{ id: string; is_wip: boolean; rate: string | null; source: 'PURCHASE' | 'AVERAGE' | 'DEFAULT' | null }>(
    `SELECT im.id, im.primary_item_type = 'WIP_SEMI_FINISHED' AS is_wip, r.rate::text AS rate, ${setting === 'PURCHASE' ? "'PURCHASE'" : 'r.source'} AS source
     FROM item_master im ${rateJoin(setting)}
     WHERE im.id = ANY($1::uuid[]) AND im.branch_id = $2`,
    [ids, branchId],
  );
  const nested = await batchUnitCosts(result.rows.filter(row => row.is_wip).map(row => row.id), wip => loadBatchCostSources(db, wip, setting));
  const rates = new Map<string, ItemRate>();
  for (const row of result.rows) {
    const own = row.rate === null ? null : Number(row.rate);
    const rate = batchLineRate(row.is_wip, own, () => nested.get(row.id) ?? null, setting === 'PURCHASE' ? null : own);
    rates.set(row.id, rate === null ? null
      : rate.source === 'BATCH_RECIPE' ? { rate: rate.rate.toFixed(6), source: 'BATCH_RECIPE' } : { rate: row.rate!, source: row.source! });
  }
  return rates;
}

async function readLines(db: Db, versionIds: string[], withCost: boolean): Promise<Map<string, RecipeLine[]>> {
  const result = await db.query<LineRow>(
    `SELECT l.version_id, l.line_no, l.item_id, im.item_code, im.item_name, im.primary_item_type AS item_type, bu.name AS base_uom,
            l.pack_variant_id,
            CASE WHEN l.pack_variant_id IS NULL THEN NULL ELSE pu.name || ' of ' || trim_scale(l.conversion_factor)::text || ' ' || bu.name END AS pack_label,
            trim_scale(l.quantity)::text AS quantity, trim_scale(l.conversion_factor)::text AS conversion_factor,
            trim_scale(l.quantity_base)::text AS quantity_base, l.order_types,
            trim_scale(l.waste_pct)::text AS waste_pct, trim_scale(l.quantity_stock_base)::text AS quantity_stock_base,
            h.target_kind = 'BATCH' AS in_batch
            ${withCost ? `, round(r.rate, 2)::text AS rate_per_base, r.purchase_date::text AS rate_date,
              round(l.quantity_stock_base * r.rate, 2)::text AS line_cost` : ''}
     FROM menu_recipe_line l
     JOIN menu_recipe_version lv ON lv.id = l.version_id
     JOIN menu_recipe h ON h.id = lv.recipe_id
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master bu ON bu.id = l.base_uom_id
     LEFT JOIN pack_variant pv ON pv.id = l.pack_variant_id
     LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
     ${withCost ? RATE_LATERAL : ''}
     WHERE l.version_id = ANY($1::uuid[])
     ORDER BY l.version_id, l.line_no`,
    [versionIds],
  );
  // 5.3: a WIP line of a batch version costs the unit cost of that item's batch recipe in force (menu WIP lines: no price, RCP-1 5.5).
  const nested = withCost
    ? await batchUnitCosts(result.rows.filter(row => row.in_batch && row.item_type === 'WIP_SEMI_FINISHED').map(row => row.item_id),
      ids => loadBatchCostSources(db, ids))
    : new Map<string, number | null>();
  const lines = new Map<string, RecipeLine[]>();
  for (const row of result.rows) {
    const line: RecipeLine = {
      line_no: row.line_no, item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, item_type: row.item_type,
      base_uom: row.base_uom, pack_variant_id: row.pack_variant_id, pack_label: row.pack_label, quantity: row.quantity,
      conversion_factor: row.conversion_factor, quantity_base: row.quantity_base, order_types: row.order_types,
      waste_pct: row.waste_pct, quantity_stock_base: row.quantity_stock_base,
    };
    if (withCost) {
      // One rule with the nested cost (batchLineRate); a WIP line of a menu version has no batch unit here (no price, RCP-1 5.5).
      const purchase = row.rate_per_base === null || row.rate_per_base === undefined ? null : Number(row.rate_per_base);
      const rate = batchLineRate(row.item_type === 'WIP_SEMI_FINISHED', purchase, () => (row.in_batch ? nested.get(row.item_id) ?? null : null));
      const cost: LineCost = rate === null
        ? { rate_per_base: null, rate_date: null, line_cost: null, rate_source: null }
        : rate.source === 'PURCHASE'
          // The purchase figures as the SQL rounded them (line cost from the unrounded rate, RCP-1 5.5).
          ? { rate_per_base: row.rate_per_base!, rate_date: row.rate_date ?? null, line_cost: row.line_cost ?? null, rate_source: 'PURCHASE' }
          : { rate_per_base: rate.rate.toFixed(2), rate_date: null,
            line_cost: (Math.round(Number(row.quantity_stock_base) * rate.rate * 100) / 100).toFixed(2), rate_source: 'BATCH_RECIPE' };
      line.cost = cost;
    }
    const list = lines.get(row.version_id) ?? [];
    list.push(line);
    lines.set(row.version_id, list);
  }
  return lines;
}

function toVersion(row: VersionRow, lines: RecipeLine[], withCost: boolean): RecipeVersion {
  const version: RecipeVersion = {
    id: row.id, recipe_id: row.recipe_id, version_no: row.version_no, status: row.status,
    base_version_id: row.base_version_id, base_version_no: row.base_version_no, change_note: row.change_note,
    proposed_by: person(row.proposed_by, row.proposed_by_name, row.proposed_role), proposed_at: ISO(row.proposed_at),
    needs_approval: row.needs_approval,
    decided_by: row.decided_by === null ? null : person(row.decided_by, row.decided_by_name ?? '', row.decided_role ?? ''),
    decided_at: isoOrNull(row.decided_at), decision_note: row.decision_note,
    effective_from: isoOrNull(row.effective_from), effective_to: isoOrNull(row.effective_to),
    uses_no_stock: row.line_count === 0, lines, batch: batchHeaderOf(row),
  };
  if (withCost) {
    const priced = lines.filter(line => line.cost?.line_cost !== null && line.cost?.line_cost !== undefined);
    version.cost_total = {
      known: money(priced.reduce((sum, line) => sum + cents(line.cost!.line_cost!), 0n)),
      lines_without_price: lines.length - priced.length,
    };
    if (version.batch) {
      // Total = the shown line costs + extra cost; unit cost = total ÷ output (5.5 of the contract, decision 4).
      const cost = batchCostCents(lines.map(line => (line.cost?.line_cost ? cents(line.cost.line_cost) : null)), cents(version.batch.extra_cost),
        version.batch.output_quantity);
      version.batch_cost = cost ? { total: money(cost.total), unit_cost: money(cost.unit) } : { total: null, unit_cost: null };
    }
  }
  return version;
}

function batchHeaderOf(row: VersionRow): BatchHeader | null {
  return row.output_quantity === null
    ? null
    : { output_quantity: row.output_quantity, output_uom: row.output_uom ?? '', extra_cost: row.extra_cost ?? '0.00', instructions: row.instructions };
}

/** Full versions (lines, names, base number; cost with `withCost`) by id. */
export async function readVersions(db: Db, ids: (string | null)[], withCost: boolean): Promise<Map<string, RecipeVersion>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.query<VersionRow>(`${VERSION_SELECT} WHERE v.id = ANY($1::uuid[])`, [wanted]);
  const lines = await readLines(db, wanted, withCost);
  return new Map(rows.rows.map(row => [row.id, toVersion(row, lines.get(row.id) ?? [], withCost)]));
}

export function toSummary(row: VersionRow): RecipeVersionSummary {
  return {
    id: row.id, version_no: row.version_no, status: row.status, line_count: row.line_count, change_note: row.change_note,
    proposed_by_name: row.proposed_by_name, proposed_role: row.proposed_role, proposed_at: ISO(row.proposed_at),
    decided_by_name: row.decided_by_name, decided_at: isoOrNull(row.decided_at),
    effective_from: isoOrNull(row.effective_from), effective_to: isoOrNull(row.effective_to),
  };
}

export async function readVersionSummary(db: Db, id: string): Promise<RecipeVersionSummary | null> {
  const row = (await db.query<VersionRow>(`${VERSION_SELECT} WHERE v.id = $1`, [id])).rows[0];
  return row ? toSummary(row) : null;
}

/* ---------- the recipe of a target ---------- */

export interface RecipeState {
  recipeId: string | null;
  activeId: string | null;
  pendingId: string | null;
  /** The version in force last (ACTIVE or the newest REPLACED); null when never in force. */
  lastInForceId: string | null;
}

export async function readRecipeState(db: Db, ref: RecipeTargetRef): Promise<RecipeState> {
  const result = await db.query<{ recipe_id: string; active_id: string | null; pending_id: string | null; last_id: string | null }>(
    `SELECT r.id AS recipe_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND status = 'ACTIVE') AS active_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND status = 'PENDING') AS pending_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND effective_from IS NOT NULL
              ORDER BY effective_from DESC, version_no DESC LIMIT 1) AS last_id
     FROM menu_recipe r WHERE ${headColumn(ref.kind)} = $1`,
    [ref.id],
  );
  const row = result.rows[0];
  return row
    ? { recipeId: row.recipe_id, activeId: row.active_id, pendingId: row.pending_id, lastInForceId: row.last_id }
    : { recipeId: null, activeId: null, pendingId: null, lastInForceId: null };
}

/** What a save by this caller would do now (8.2 `save_mode`): null without recipe.manage or while a change waits (3.9). */
function saveModeOf(viewer: RecipeViewer, state: RecipeState) {
  if (!viewer.canManage || state.pendingId !== null) return null;
  return saveModeFor(viewer.actor.role, state.lastInForceId !== null);
}

const mayDecide = (viewer: RecipeViewer, version: RecipeVersion | null) =>
  version !== null && version.status === 'PENDING' && viewer.canApprove && viewer.actor.role === 'OWNER' && version.proposed_by.id !== viewer.actor.id;
const mayWithdraw = (viewer: RecipeViewer, version: RecipeVersion | null) =>
  version !== null && version.status === 'PENDING' && viewer.canManage && version.proposed_by.id === viewer.actor.id;

/**
 * 5.2: the current group of a recipe head (alias r) — the newest assignment row (highest id); its group, or none.
 * Joined as g (g_id, g_name, g_active null when the recipe has no group).
 */
const CURRENT_GROUP_JOIN = `
  LEFT JOIN LATERAL (SELECT ga.group_id FROM menu_recipe_group_assignment ga WHERE ga.recipe_id = r.id ORDER BY ga.id DESC LIMIT 1) cg ON true
  LEFT JOIN recipe_group g ON g.id = cg.group_id`;
const groupOf = (row: { g_id: string | null; g_name: string | null; g_active: boolean | null }): RecipeGroupRef | null =>
  (row.g_id === null ? null : { id: row.g_id, name: row.g_name!, active: row.g_active! });

/** 5.2: the current group of this recipe head (null: none, or no head). */
export async function readCurrentGroup(db: Db, recipeId: string | null): Promise<RecipeGroupRef | null> {
  if (recipeId === null) return null;
  const row = (await db.query<{ g_id: string | null; g_name: string | null; g_active: boolean | null }>(
    `SELECT g.id AS g_id, g.name AS g_name, g.active AS g_active FROM menu_recipe r ${CURRENT_GROUP_JOIN} WHERE r.id = $1`, [recipeId],
  )).rows[0];
  return row ? groupOf(row) : null;
}

export async function readDetail(db: Db, target: TargetRow, viewer: RecipeViewer): Promise<RecipeDetail> {
  const state = await readRecipeState(db, refOfTarget(target));
  const versions = await readVersions(db, [state.activeId, state.pendingId], viewer.withCost);
  const active = state.activeId ? versions.get(state.activeId) ?? null : null;
  const waiting = state.pendingId ? versions.get(state.pendingId) ?? null : null;
  return {
    target: toTarget(target), recipe_id: state.recipeId, active, waiting, save_mode: saveModeOf(viewer, state),
    can_decide: mayDecide(viewer, waiting), can_withdraw: mayWithdraw(viewer, waiting), server_time: new Date().toISOString(),
    group: await readCurrentGroup(db, state.recipeId),
  };
}

/** The review of one version (8.4): fresh lines, costs at today's rates, the diff against its base. Null outside the branch. */
export async function readReview(db: Db, branchId: string, versionId: string, viewer: RecipeViewer): Promise<RecipeReview | null> {
  const head = (await db.query<{ id: string; recipe_id: string; target_kind: RecipeTargetKind; target_id: string; base_version_id: string | null;
    active_id: string | null }>(
    `SELECT v.id, v.recipe_id, ${HEAD_TARGET}, v.base_version_id,
            (SELECT a.id FROM menu_recipe_version a WHERE a.recipe_id = v.recipe_id AND a.status = 'ACTIVE') AS active_id
     FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE v.id = $1 AND v.branch_id = $2`,
    [versionId, branchId],
  )).rows[0];
  if (!head) return null;
  const target = await readTarget(db, branchId, refOfTarget(head));
  if (!target) return null;
  const versions = await readVersions(db, [head.id, head.base_version_id, head.active_id], viewer.withCost);
  const version = versions.get(head.id)!;
  const base = head.base_version_id ? versions.get(head.base_version_id) ?? null : null;
  return {
    target: toTarget(target), version, base, in_force: head.active_id ? versions.get(head.active_id) ?? null : null,
    diff: diffLines(version.lines, base?.lines ?? []),
    can_decide: mayDecide(viewer, version), can_withdraw: mayWithdraw(viewer, version), server_time: new Date().toISOString(),
  };
}

/* ---------- lists ---------- */

interface ListDbRow extends TargetRow {
  sort_name: string; recipe_id: string | null;
  a_id: string | null; a_no: number | null; a_lines: number | null; a_from: Date | null; a_output: string | null;
  p_id: string | null; p_no: number | null; p_by: string | null; p_at: Date | null;
  g_id: string | null; g_name: string | null; g_active: boolean | null;
}

/** 5.3: a list of kind BATCH has the branch's WIP items as rows (searched by name / code, no department). */
export async function listRecipes(db: Db, branchId: string, query: RecipeListQuery): Promise<Page<RecipeListRow>> {
  const cursor = query.cursor ?? null;
  const state = query.state ?? null;
  const kind = query.kind === 'BATCH' ? 'BATCH' : 'MENU';
  const result = await db.query<ListDbRow>(
    `SELECT ${TARGET_COLUMNS}, lower(t.item_name) AS sort_name, r.id AS recipe_id,
            a.id AS a_id, a.version_no AS a_no, a.line_count AS a_lines, a.effective_from AS a_from,
            trim_scale(a.output_quantity)::text AS a_output,
            p.id AS p_id, p.version_no AS p_no, pu.display_name AS p_by, p.proposed_at AS p_at,
            g.id AS g_id, g.name AS g_name, g.active AS g_active
     FROM ${targetsOf(kind)}
     LEFT JOIN menu_recipe r ON ${headColumn(kind)} = t.target_id ${CURRENT_GROUP_JOIN}
     LEFT JOIN menu_recipe_version a ON a.recipe_id = r.id AND a.status = 'ACTIVE'
     LEFT JOIN menu_recipe_version p ON p.recipe_id = r.id AND p.status = 'PENDING'
     LEFT JOIN app_user pu ON pu.id = p.proposed_by
     WHERE t.branch_id = $1 AND t.target_kind = $2 AND t.active = $3
       ${kind === 'BATCH' ? "AND t.stock_item_type = 'WIP_SEMI_FINISHED'" : ''}
       AND ($4::uuid IS NULL OR t.department_id = $4)
       AND ($5::text IS NULL OR t.item_name ILIKE $5 ${kind === 'BATCH' ? '' : 'OR t.size_name ILIKE $5'} OR t.item_code ILIKE $5)
       AND ($6::text IS NULL OR ($6 = 'MISSING' AND a.id IS NULL) OR ($6 = 'DONE' AND a.id IS NOT NULL) OR ($6 = 'WAITING' AND p.id IS NOT NULL))
       AND ($7::text IS NULL OR (lower(t.item_name), t.size_sort, t.target_id) > ($7::text, $8::int, $9::uuid))
       AND (NOT $11::boolean OR g.id IS NULL) AND ($12::uuid IS NULL OR g.id = $12)
     ORDER BY lower(t.item_name), t.size_sort, t.target_id
     LIMIT $10`,
    [branchId, query.kind, query.active, query.department_id ?? null, query.search ? likePattern(query.search) : null, state,
      cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1,
      query.group_id === 'none', query.group_id === undefined || query.group_id === 'none' ? null : query.group_id],
  );
  return toPage(result.rows, query.limit, row => [row.sort_name, row.size_sort, row.target_id], (row): RecipeListRow => ({
    target: toTarget(row),
    recipe_id: row.recipe_id,
    active_version: row.a_id === null ? null : {
      id: row.a_id, version_no: row.a_no!, line_count: row.a_lines!, effective_from: ISO(row.a_from!), uses_no_stock: row.a_lines === 0,
      output_quantity: row.a_output,
    },
    waiting_change: row.p_id === null ? null : { id: row.p_id, version_no: row.p_no!, proposed_by_name: row.p_by ?? '', proposed_at: ISO(row.p_at!) },
    has_inactive_item: false,
    group: groupOf(row),
  }));
}

export async function recipeSummary(db: Db, branchId: string): Promise<RecipeSummary> {
  const result = await db.query<{ target_kind: RecipeTargetKind; total_active: number; missing: number; with_recipe: number; waiting: number }>(
    `SELECT t.target_kind,
            (count(*) FILTER (WHERE t.active))::int AS total_active,
            (count(*) FILTER (WHERE t.active AND a.id IS NULL))::int AS missing,
            (count(*) FILTER (WHERE t.active AND a.id IS NOT NULL))::int AS with_recipe,
            count(p.id)::int AS waiting
     FROM pos_menu_recipe_target t
     LEFT JOIN menu_recipe r ON r.target_id = t.target_id
     LEFT JOIN menu_recipe_version a ON a.recipe_id = r.id AND a.status = 'ACTIVE'
     LEFT JOIN menu_recipe_version p ON p.recipe_id = r.id AND p.status = 'PENDING'
     WHERE t.branch_id = $1
     GROUP BY t.target_kind`,
    [branchId],
  );
  const of = (kind: RecipeTargetKind) => result.rows.find(row => row.target_kind === kind);
  const sizes = of('SIZE');
  const addons = of('ADDON');
  // 5.3: the branch's WIP items and their batch recipes.
  const batches = (await db.query<{ total_active: number; with_recipe: number; waiting: number }>(
    `SELECT (count(*) FILTER (WHERE im.active))::int AS total_active,
            (count(*) FILTER (WHERE im.active AND a.id IS NOT NULL))::int AS with_recipe,
            count(p.id)::int AS waiting
     FROM item_master im
     LEFT JOIN menu_recipe r ON r.wip_item_id = im.id
     LEFT JOIN menu_recipe_version a ON a.recipe_id = r.id AND a.status = 'ACTIVE'
     LEFT JOIN menu_recipe_version p ON p.recipe_id = r.id AND p.status = 'PENDING'
     WHERE im.branch_id = $1 AND im.primary_item_type = 'WIP_SEMI_FINISHED'`,
    [branchId],
  )).rows[0];
  return {
    sizes: { total_active: sizes?.total_active ?? 0, missing: sizes?.missing ?? 0, waiting: sizes?.waiting ?? 0 },
    addons: { total_active: addons?.total_active ?? 0, with_recipe: addons?.with_recipe ?? 0, waiting: addons?.waiting ?? 0 },
    batches: { total_active: batches?.total_active ?? 0, with_recipe: batches?.with_recipe ?? 0, waiting: batches?.waiting ?? 0 },
  };
}

export async function listVersions(db: Db, recipeId: string, query: RecipeVersionsQuery): Promise<Page<RecipeVersionSummary>> {
  const result = await db.query<VersionRow>(
    `${VERSION_SELECT} WHERE v.recipe_id = $1 AND ($2::int IS NULL OR v.version_no < $2) ORDER BY v.version_no DESC LIMIT $3`,
    [recipeId, query.cursor?.[0] ?? null, query.limit + 1],
  );
  return toPage(result.rows, query.limit, row => [row.version_no], toSummary);
}

/** The approval queue (8.4): PENDING oldest first; decided (approved, rejected, withdrawn) newest decided first. */
export async function listChanges(db: Db, branchId: string, query: RecipeChangesQuery, onlyOf: string | null): Promise<Page<RecipeChangeRow>> {
  const pending = query.status === 'PENDING';
  const cursor = query.cursor ?? null;
  const sortAt = pending ? 'v.proposed_at' : 'v.decided_at';
  const result = await db.query<VersionRow & { target_kind: RecipeTargetKind; target_id: string; sort_at: string }>(
    `SELECT v.id, v.recipe_id, v.version_no, v.status, v.base_version_id, b.version_no AS base_version_no, v.change_note,
            v.proposed_by, pu.display_name AS proposed_by_name, v.proposed_role, v.proposed_at, v.needs_approval,
            v.decided_by, du.display_name AS decided_by_name, v.decided_role, v.decided_at, v.decision_note,
            v.effective_from, v.effective_to, v.line_count, ${BATCH_HEADER_COLUMNS}, ${HEAD_TARGET}, ${sortAt}::text AS sort_at
     FROM menu_recipe_version v
     JOIN menu_recipe r ON r.id = v.recipe_id
     JOIN app_user pu ON pu.id = v.proposed_by
     LEFT JOIN app_user du ON du.id = v.decided_by
     LEFT JOIN menu_recipe_version b ON b.id = v.base_version_id
     LEFT JOIN uom_master ou ON ou.id = v.output_uom_id
     WHERE v.branch_id = $1 AND v.needs_approval AND ${pending ? "v.status = 'PENDING'" : "v.status <> 'PENDING'"}
       AND ($2::uuid IS NULL OR v.proposed_by = $2)
       AND ($3::text IS NULL OR (${sortAt}, v.id) ${pending ? '>' : '<'} ($3::timestamptz, $4::uuid))
     ORDER BY ${sortAt} ${pending ? 'ASC' : 'DESC'}, v.id ${pending ? 'ASC' : 'DESC'}
     LIMIT $5`,
    [branchId, onlyOf, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  );
  const kept = result.rows.slice(0, query.limit);
  const targets = await readTargets(db, branchId, kept.map(refOfTarget));
  const versions = await readVersions(db, kept.flatMap(row => [row.id, row.base_version_id]), false);
  return toPage(result.rows, query.limit, row => [row.sort_at, row.id], (row): RecipeChangeRow => {
    const version = versions.get(row.id);
    const base = row.base_version_id ? versions.get(row.base_version_id) : undefined;
    const counts = diffCounts(diffLines(version?.lines ?? [], base?.lines ?? []));
    return {
      version_id: row.id, target: targets.get(row.target_id)!, version_no: row.version_no, base_version_no: row.base_version_no,
      change_note: row.change_note, proposed_by_name: row.proposed_by_name, proposed_role: row.proposed_role, proposed_at: ISO(row.proposed_at),
      ...counts, status: row.status, header_changed: batchHeaderChanged(version?.batch ?? null, base?.batch ?? null),
      // Filled only for APPROVED (ACTIVE / REPLACED with a decision) and REJECTED; a withdrawal is decided by the proposer himself.
      ...(row.status === 'PENDING' || row.status === 'WITHDRAWN'
        ? { decided_by_name: null, decision_note: null }
        : { decided_by_name: row.decided_by_name, decision_note: row.decision_note }),
    };
  });
}

/** Rates per base unit of the given stock items of the branch (8.3 recipe-rates); items of another branch are left out. */
export async function readRates(db: Db, branchId: string, itemIds: string[]): Promise<RecipeRate[]> {
  const result = await db.query<RecipeRate>(
    `SELECT im.id AS item_id, round(r.rate, 2)::text AS rate_per_base, r.purchase_date::text AS rate_date
     FROM item_master im ${RATE_LATERAL}
     WHERE im.id = ANY($1::uuid[]) AND im.branch_id = $2
     ORDER BY im.id`,
    [itemIds, branchId],
  );
  return result.rows;
}

/* ---------- Mahir 6.4: where an item is used ---------- */

export interface RecipeUsingItemRow extends TargetRow {
  version_no: number; quantity_base: string; quantity_stock_base: string; order_types: RecipeOrderType[] | null;
  output_quantity: string | null; output_uom: string | null;
}

/**
 * Mahir 6.4 U-8 (docs/engineering/mahir-6.4-ingredient-usage-contract.md): every recipe in force (ACTIVE version) of the
 * branch with a line of this stock item — sizes and add-ons (POS's read contract), and batch recipes unless a department is
 * chosen (a batch has none). Order: size, add-on, batch; item name; size order.
 */
export async function recipesUsingItem(db: Db, branchId: string, itemId: string, departmentId: string | null): Promise<RecipeUsingItemRow[]> {
  const rows: RecipeUsingItemRow[] = [];
  for (const kind of departmentId === null ? (['MENU', 'BATCH'] as const) : (['MENU'] as const)) {
    const result = await db.query<RecipeUsingItemRow>(
      `SELECT ${TARGET_COLUMNS}, v.version_no, trim_scale(l.quantity_base)::text AS quantity_base,
              trim_scale(l.quantity_stock_base)::text AS quantity_stock_base, l.order_types, ${BATCH_HEADER_COLUMNS}
       FROM ${targetsOf(kind)}
       JOIN menu_recipe r ON ${headColumn(kind)} = t.target_id
       JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
       JOIN menu_recipe_line l ON l.version_id = v.id AND l.item_id = $2
       LEFT JOIN uom_master ou ON ou.id = v.output_uom_id
       WHERE t.branch_id = $1 AND ($3::uuid IS NULL OR t.department_id = $3)
       ORDER BY CASE t.target_kind WHEN 'SIZE' THEN 0 WHEN 'ADDON' THEN 1 ELSE 2 END, lower(t.item_name), t.item_sort, t.size_sort, t.target_id`,
      [branchId, itemId, departmentId],
    );
    rows.push(...result.rows);
  }
  return rows;
}
