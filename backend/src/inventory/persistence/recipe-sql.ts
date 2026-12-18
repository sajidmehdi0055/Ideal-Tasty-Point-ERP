import type { PoolClient } from 'pg';
import { likePattern, toPage, type Page } from '../domain/paging.js';
import {
  diffCounts, diffLines, saveModeFor, type LineCost, type Person, type RecipeChangeRow, type RecipeChangesQuery, type RecipeDetail,
  type RecipeLine, type RecipeListQuery, type RecipeListRow, type RecipeOrderType, type RecipeRate, type RecipeReview, type RecipeSummary, type RecipeTarget,
  type RecipeTargetKind, type RecipeVersion, type RecipeVersionStatus, type RecipeVersionSummary, type RecipeVersionsQuery, type StockItemType,
} from '../domain/recipe.js';
import type { ActorRow } from './actor-row.js';

/**
 * The read SQL of RCP-1 (docs/engineering/rcp-1-prd-0-contract.md 5, 8.3,
 * 8.4). Inventory reads the menu only through POS's read-contract view
 * pos_menu_recipe_target (MODULE-BOUNDARIES). Cost (5.5) only when the
 * caller may see purchase rates: the last purchase record of the item (any
 * supplier, brand or pack) ÷ its pack's factor; a WIP item has no price.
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
}

export function toTarget(row: TargetRow): RecipeTarget {
  return {
    kind: row.target_kind, id: row.target_id, item_id: row.menu_item_id, item_name: row.item_name, item_name_ur: row.item_name_ur,
    name: row.size_name, name_ur: row.size_name_ur, category_name: row.category_name, department_id: row.department_id,
    department_name: row.department_name, active: row.active,
  };
}

const TARGET_COLUMNS = `t.target_kind, t.target_id, t.branch_id, t.menu_item_id, t.item_code, t.item_name, t.item_name_ur, t.size_name,
  t.size_name_ur, t.category_name, t.department_id, t.department_name, t.active, t.item_sort, t.size_sort`;

export async function readTarget(db: Db, branchId: string, targetId: string): Promise<TargetRow | null> {
  const result = await db.query<TargetRow>(
    `SELECT ${TARGET_COLUMNS} FROM pos_menu_recipe_target t WHERE t.target_id = $1 AND t.branch_id = $2`, [targetId, branchId],
  );
  return result.rows[0] ?? null;
}

async function readTargets(db: Db, branchId: string, targetIds: string[]): Promise<Map<string, RecipeTarget>> {
  if (targetIds.length === 0) return new Map();
  const result = await db.query<TargetRow>(
    `SELECT ${TARGET_COLUMNS} FROM pos_menu_recipe_target t WHERE t.target_id = ANY($1::uuid[]) AND t.branch_id = $2`, [targetIds, branchId],
  );
  return new Map(result.rows.map(row => [row.target_id, toTarget(row)]));
}

/* ---------- versions with their lines ---------- */

interface VersionRow {
  id: string; recipe_id: string; version_no: number; status: RecipeVersionStatus; base_version_id: string | null; base_version_no: number | null;
  change_note: string | null; proposed_by: string; proposed_by_name: string; proposed_role: string; proposed_at: Date; needs_approval: boolean;
  decided_by: string | null; decided_by_name: string | null; decided_role: string | null; decided_at: Date | null; decision_note: string | null;
  effective_from: Date | null; effective_to: Date | null; line_count: number;
}

const VERSION_SELECT = `
  SELECT v.id, v.recipe_id, v.version_no, v.status, v.base_version_id, b.version_no AS base_version_no, v.change_note,
         v.proposed_by, pu.display_name AS proposed_by_name, v.proposed_role, v.proposed_at, v.needs_approval,
         v.decided_by, du.display_name AS decided_by_name, v.decided_role, v.decided_at, v.decision_note,
         v.effective_from, v.effective_to, v.line_count
  FROM menu_recipe_version v
  JOIN app_user pu ON pu.id = v.proposed_by
  LEFT JOIN app_user du ON du.id = v.decided_by
  LEFT JOIN menu_recipe_version b ON b.id = v.base_version_id`;

interface LineRow {
  version_id: string; line_no: number; item_id: string; item_code: string; item_name: string; item_type: StockItemType; base_uom: string;
  pack_variant_id: string | null; pack_label: string | null; quantity: string; conversion_factor: string; quantity_base: string;
  order_types: RecipeOrderType[] | null;
  rate_per_base?: string | null; rate_date?: string | null; line_cost?: string | null;
}

/** The last purchase rate per base unit of `l.item_id` (5.5); none for a WIP item (made, never bought). */
const RATE_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT pr.rate / rpv.conversion_factor AS rate, pr.purchase_date
    FROM purchase_record pr JOIN pack_variant rpv ON rpv.id = pr.pack_variant_id
    WHERE pr.item_id = im.id AND im.primary_item_type <> 'WIP_SEMI_FINISHED'
    ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC LIMIT 1) r ON true`;

const ISO = (value: Date) => value.toISOString();
const isoOrNull = (value: Date | null) => (value === null ? null : value.toISOString());
const cents = (money: string) => Math.round(Number(money) * 100);
const money = (value: number) => (value / 100).toFixed(2);

function person(id: string, name: string, role: string): Person {
  return { id, name, role };
}

async function readLines(db: Db, versionIds: string[], withCost: boolean): Promise<Map<string, RecipeLine[]>> {
  const result = await db.query<LineRow>(
    `SELECT l.version_id, l.line_no, l.item_id, im.item_code, im.item_name, im.primary_item_type AS item_type, bu.name AS base_uom,
            l.pack_variant_id,
            CASE WHEN l.pack_variant_id IS NULL THEN NULL ELSE pu.name || ' of ' || trim_scale(l.conversion_factor)::text || ' ' || bu.name END AS pack_label,
            trim_scale(l.quantity)::text AS quantity, trim_scale(l.conversion_factor)::text AS conversion_factor,
            trim_scale(l.quantity_base)::text AS quantity_base, l.order_types
            ${withCost ? `, round(r.rate, 2)::text AS rate_per_base, r.purchase_date::text AS rate_date,
              round(l.quantity_base * r.rate, 2)::text AS line_cost` : ''}
     FROM menu_recipe_line l
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master bu ON bu.id = l.base_uom_id
     LEFT JOIN pack_variant pv ON pv.id = l.pack_variant_id
     LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
     ${withCost ? RATE_LATERAL : ''}
     WHERE l.version_id = ANY($1::uuid[])
     ORDER BY l.version_id, l.line_no`,
    [versionIds],
  );
  const lines = new Map<string, RecipeLine[]>();
  for (const row of result.rows) {
    const line: RecipeLine = {
      line_no: row.line_no, item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, item_type: row.item_type,
      base_uom: row.base_uom, pack_variant_id: row.pack_variant_id, pack_label: row.pack_label, quantity: row.quantity,
      conversion_factor: row.conversion_factor, quantity_base: row.quantity_base, order_types: row.order_types,
    };
    if (withCost) {
      const cost: LineCost = { rate_per_base: row.rate_per_base ?? null, rate_date: row.rate_date ?? null, line_cost: row.line_cost ?? null };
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
    uses_no_stock: row.line_count === 0, lines,
  };
  if (withCost) {
    const priced = lines.filter(line => line.cost?.line_cost !== null && line.cost?.line_cost !== undefined);
    version.cost_total = {
      known: money(priced.reduce((sum, line) => sum + cents(line.cost!.line_cost!), 0)),
      lines_without_price: lines.length - priced.length,
    };
  }
  return version;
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

export async function readRecipeState(db: Db, targetId: string): Promise<RecipeState> {
  const result = await db.query<{ recipe_id: string; active_id: string | null; pending_id: string | null; last_id: string | null }>(
    `SELECT r.id AS recipe_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND status = 'ACTIVE') AS active_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND status = 'PENDING') AS pending_id,
            (SELECT id FROM menu_recipe_version WHERE recipe_id = r.id AND effective_from IS NOT NULL
              ORDER BY effective_from DESC, version_no DESC LIMIT 1) AS last_id
     FROM menu_recipe r WHERE r.target_id = $1`,
    [targetId],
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

export async function readDetail(db: Db, target: TargetRow, viewer: RecipeViewer): Promise<RecipeDetail> {
  const state = await readRecipeState(db, target.target_id);
  const versions = await readVersions(db, [state.activeId, state.pendingId], viewer.withCost);
  const active = state.activeId ? versions.get(state.activeId) ?? null : null;
  const waiting = state.pendingId ? versions.get(state.pendingId) ?? null : null;
  return {
    target: toTarget(target), recipe_id: state.recipeId, active, waiting, save_mode: saveModeOf(viewer, state),
    can_decide: mayDecide(viewer, waiting), can_withdraw: mayWithdraw(viewer, waiting), server_time: new Date().toISOString(),
  };
}

/** The review of one version (8.4): fresh lines, costs at today's rates, the diff against its base. Null outside the branch. */
export async function readReview(db: Db, branchId: string, versionId: string, viewer: RecipeViewer): Promise<RecipeReview | null> {
  const head = (await db.query<{ id: string; recipe_id: string; target_id: string; base_version_id: string | null; active_id: string | null }>(
    `SELECT v.id, v.recipe_id, r.target_id, v.base_version_id,
            (SELECT a.id FROM menu_recipe_version a WHERE a.recipe_id = v.recipe_id AND a.status = 'ACTIVE') AS active_id
     FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE v.id = $1 AND v.branch_id = $2`,
    [versionId, branchId],
  )).rows[0];
  if (!head) return null;
  const target = await readTarget(db, branchId, head.target_id);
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
  a_id: string | null; a_no: number | null; a_lines: number | null; a_from: Date | null;
  p_id: string | null; p_no: number | null; p_by: string | null; p_at: Date | null;
}

export async function listRecipes(db: Db, branchId: string, query: RecipeListQuery): Promise<Page<RecipeListRow>> {
  const cursor = query.cursor ?? null;
  const state = query.state ?? null;
  const result = await db.query<ListDbRow>(
    `SELECT ${TARGET_COLUMNS}, lower(t.item_name) AS sort_name, r.id AS recipe_id,
            a.id AS a_id, a.version_no AS a_no, a.line_count AS a_lines, a.effective_from AS a_from,
            p.id AS p_id, p.version_no AS p_no, pu.display_name AS p_by, p.proposed_at AS p_at
     FROM pos_menu_recipe_target t
     LEFT JOIN menu_recipe r ON r.target_id = t.target_id
     LEFT JOIN menu_recipe_version a ON a.recipe_id = r.id AND a.status = 'ACTIVE'
     LEFT JOIN menu_recipe_version p ON p.recipe_id = r.id AND p.status = 'PENDING'
     LEFT JOIN app_user pu ON pu.id = p.proposed_by
     WHERE t.branch_id = $1 AND t.target_kind = $2 AND t.active = $3
       AND ($4::uuid IS NULL OR t.department_id = $4)
       AND ($5::text IS NULL OR t.item_name ILIKE $5 OR t.size_name ILIKE $5 OR t.item_code ILIKE $5)
       AND ($6::text IS NULL OR ($6 = 'MISSING' AND a.id IS NULL) OR ($6 = 'DONE' AND a.id IS NOT NULL) OR ($6 = 'WAITING' AND p.id IS NOT NULL))
       AND ($7::text IS NULL OR (lower(t.item_name), t.size_sort, t.target_id) > ($7::text, $8::int, $9::uuid))
     ORDER BY lower(t.item_name), t.size_sort, t.target_id
     LIMIT $10`,
    [branchId, query.kind, query.active, query.department_id ?? null, query.search ? likePattern(query.search) : null, state,
      cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1],
  );
  return toPage(result.rows, query.limit, row => [row.sort_name, row.size_sort, row.target_id], (row): RecipeListRow => ({
    target: toTarget(row),
    recipe_id: row.recipe_id,
    active_version: row.a_id === null ? null : {
      id: row.a_id, version_no: row.a_no!, line_count: row.a_lines!, effective_from: ISO(row.a_from!), uses_no_stock: row.a_lines === 0,
    },
    waiting_change: row.p_id === null ? null : { id: row.p_id, version_no: row.p_no!, proposed_by_name: row.p_by ?? '', proposed_at: ISO(row.p_at!) },
    has_inactive_item: false,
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
  return {
    sizes: { total_active: sizes?.total_active ?? 0, missing: sizes?.missing ?? 0, waiting: sizes?.waiting ?? 0 },
    addons: { total_active: addons?.total_active ?? 0, with_recipe: addons?.with_recipe ?? 0, waiting: addons?.waiting ?? 0 },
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
  const result = await db.query<VersionRow & { target_id: string; sort_at: string }>(
    `SELECT v.id, v.recipe_id, v.version_no, v.status, v.base_version_id, b.version_no AS base_version_no, v.change_note,
            v.proposed_by, pu.display_name AS proposed_by_name, v.proposed_role, v.proposed_at, v.needs_approval,
            v.decided_by, du.display_name AS decided_by_name, v.decided_role, v.decided_at, v.decision_note,
            v.effective_from, v.effective_to, v.line_count, r.target_id, ${sortAt}::text AS sort_at
     FROM menu_recipe_version v
     JOIN menu_recipe r ON r.id = v.recipe_id
     JOIN app_user pu ON pu.id = v.proposed_by
     LEFT JOIN app_user du ON du.id = v.decided_by
     LEFT JOIN menu_recipe_version b ON b.id = v.base_version_id
     WHERE v.branch_id = $1 AND v.needs_approval AND ${pending ? "v.status = 'PENDING'" : "v.status <> 'PENDING'"}
       AND ($2::uuid IS NULL OR v.proposed_by = $2)
       AND ($3::text IS NULL OR (${sortAt}, v.id) ${pending ? '>' : '<'} ($3::timestamptz, $4::uuid))
     ORDER BY ${sortAt} ${pending ? 'ASC' : 'DESC'}, v.id ${pending ? 'ASC' : 'DESC'}
     LIMIT $5`,
    [branchId, onlyOf, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
  );
  const kept = result.rows.slice(0, query.limit);
  const targets = await readTargets(db, branchId, [...new Set(kept.map(row => row.target_id))]);
  const versions = await readVersions(db, kept.flatMap(row => [row.id, row.base_version_id]), false);
  return toPage(result.rows, query.limit, row => [row.sort_at, row.id], (row): RecipeChangeRow => {
    const version = versions.get(row.id);
    const base = row.base_version_id ? versions.get(row.base_version_id) : undefined;
    const counts = diffCounts(diffLines(version?.lines ?? [], base?.lines ?? []));
    return {
      version_id: row.id, target: targets.get(row.target_id)!, version_no: row.version_no, base_version_no: row.base_version_no,
      change_note: row.change_note, proposed_by_name: row.proposed_by_name, proposed_role: row.proposed_role, proposed_at: ISO(row.proposed_at),
      ...counts, status: row.status,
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
