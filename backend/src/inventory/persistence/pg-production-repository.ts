import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { ZodError } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import type { ProductionAccess, ProductionRepository, WriteResult } from '../application/production-repository.js';
import type { RetryIdentity } from '../application/recipe-repository.js';
import { toPage, type Page } from '../domain/paging.js';
import {
  canReverseProduction, isOwnerOrManager, modeIssues, normaliseDraft, plannedMicro, scaleMicro, shareHundredths, splitOutputCosts,
  type ProductionCreateInput, type ProductionDetail, type ProductionDetailLine, type ProductionDetailOutput,
  type ProductionDraft, type ProductionEditInput, type ProductionItem, type ProductionItemRef, type ProductionItemsQuery, type ProductionListQuery,
  type ProductionMode, type ProductionOutputRow, type ProductionPack, type ProductionPlan, type ProductionPlanQuery, type ProductionRow,
  type ProductionStatus,
} from '../domain/production.js';
import { fromMicro, toMicro } from '../domain/recipe-totals.js';
import type { StoredRateSource } from '../domain/recipe.js';
import { APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE } from '../domain/stock.js';
import { centsText, lineCostCents } from '../domain/wastage.js';
import { useBeforeSql, type ShelfLifeUnit } from '../domain/shelf-life.js';
import { trimQuantity } from '../domain/events.js';
import { readActor, withActorRole, type ActorRow } from './actor-row.js';
import { checkOutflowStock } from './outflow-stock.js';
import { lockStockPairs } from './pair-lock.js';
import { sessionIdOf } from './recipe-audit.js';
import { readLineRates, type LineRate } from './recipe-sql.js';
import { appendMovement } from './stock-audit.js';
import { readerFor, withTransaction } from './transaction.js';

type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';

const locationNotFound = () => new AppError(404, 'LOCATION_NOT_FOUND', 'Location not found');
const batchNotFound = () => new AppError(404, 'BATCH_NOT_FOUND', 'Production not found');
const itemNotFound = () => new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found');
const notDraft = () => new AppError(409, 'PRODUCTION_NOT_DRAFT', 'This production is no longer a draft');
const packInvalid = () => new AppError(409, 'BATCH_PACK_INVALID', 'The pack is not an active pack of this item');
const approvalOnly = () => new AppError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY', APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE);

/** The only location a Kitchen login works at here: its main kitchen (review m-1); null = any of the branch. */
const kitchenOf = (actor: ActorRow): string | null | 'NONE' => (actor.role === 'KITCHEN' ? actor.kitchen_location_id ?? 'NONE' : null);

/* ---------- reads ---------- */

type HeaderDbRow = {
  id: string; branch_id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL'; mode: ProductionMode | null; status: ProductionStatus; revision: number;
  location_id: string; location_name: string; location_type: string; location_active: boolean;
  item_id: string; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string; needs_kitchen_approval: boolean;
  pack_variant_id: string | null; pack_label: string | null; quantity: string | null; quantity_base: string | null; share_pct: string | null;
  make_quantity_base: string | null; scale: string | null; recipe_version_id: string | null; recipe_version_no: number | null; recipe_output: string | null;
  note: string | null; reason: string | null; reversal_of: string | null; reversal_of_number: string | null;
  reversed_id: string | null; reversed_number: string | null; reversed_at: Date | null; reversed_by_name: string | null;
  recorded_by: string; recorded_by_name: string; recorded_role: string;
  finalized_by: string | null; finalized_by_name: string | null; finalized_role: string | null; finalized_at: Date | null;
  created_at: Date; created_at_text: string; business_date: string; today: boolean;
  extra_cost: string | null; input_cost: string | null; unpriced_lines: number | null; total_cost: string | null; unit_cost: string | null;
  output_cost: string | null; approval_output: boolean;
} & ShelfLifeColumns & { made_at: Date };

/** Mahir 5.6 (contract 4): the output item's shelf life now and the use-before time (a FINALIZED BATCH only). */
interface ShelfLifeColumns { shelf_life_value: number | null; shelf_life_unit: ShelfLifeUnit | null; use_before: Date | null }
/** Made at = finalized_at, else created_at (PRD-0 rows); use before = made at + the item's shelf life, of a FINALIZED BATCH only. */
const MADE_AT = 'COALESCE(b.finalized_at, b.created_at)';
const shelfLifeSelect = (item: string) => `${item}.shelf_life_value, ${item}.shelf_life_unit,
  CASE WHEN b.kind = 'BATCH' AND b.status = 'FINALIZED' THEN ${useBeforeSql(MADE_AT, `${item}.shelf_life_value`, `${item}.shelf_life_unit`)} END AS use_before`;
const labelFields = (row: ShelfLifeColumns) => ({
  shelf_life: row.shelf_life_value === null || row.shelf_life_unit === null ? null : { value: row.shelf_life_value, unit: row.shelf_life_unit },
  use_before: row.use_before === null ? null : row.use_before.toISOString(),
});

const PACK_LABEL = (pack: string, factor: string, uom: string) =>
  `CASE WHEN ${pack} IS NULL THEN NULL ELSE pu.name || ' of ' || trim_scale(${factor})::text || ' ' || ${uom}.name END`;

const HEADER_SELECT = `
  SELECT b.id, b.branch_id, b.batch_number, b.kind, b.mode, b.status, b.revision,
         b.location_id, sl.name AS location_name, sl.location_type, sl.active AS location_active,
         b.item_id, im.item_code, im.item_name, im.name_ur AS item_name_ur, bu.name AS base_uom, im.needs_kitchen_approval,
         b.pack_variant_id, ${PACK_LABEL('b.pack_variant_id', 'b.conversion_factor', 'bu')} AS pack_label,
         trim_scale(b.quantity)::text AS quantity, trim_scale(b.quantity_base)::text AS quantity_base, trim_scale(b.share_pct)::text AS share_pct,
         trim_scale(b.make_quantity_base)::text AS make_quantity_base, trim_scale(b.scale)::text AS scale,
         b.recipe_version_id, mv.version_no AS recipe_version_no, trim_scale(mv.output_quantity)::text AS recipe_output,
         b.note, b.reason, b.reversal_of, ob.batch_number AS reversal_of_number,
         rv.id AS reversed_id, rv.batch_number AS reversed_number, rv.created_at AS reversed_at, ru.display_name AS reversed_by_name,
         b.recorded_by, u.display_name AS recorded_by_name, b.recorded_role,
         b.finalized_by, fu.display_name AS finalized_by_name, b.finalized_role, b.finalized_at,
         b.created_at, b.created_at::text AS created_at_text,
         b.business_date::text AS business_date, b.business_date = (now() AT TIME ZONE 'Asia/Karachi')::date AS today,
         b.extra_cost::text AS extra_cost, b.input_cost::text AS input_cost, b.unpriced_lines, b.total_cost::text AS total_cost,
         trim_scale(b.unit_cost)::text AS unit_cost, b.output_cost::text AS output_cost,
         ${MADE_AT} AS made_at, ${shelfLifeSelect('im')},
         EXISTS (SELECT 1 FROM production_batch_output po JOIN item_master oi ON oi.id = po.item_id
                 WHERE po.batch_id = b.id AND po.revision = b.revision AND oi.needs_kitchen_approval) AS approval_output
  FROM production_batch b
  JOIN stock_location sl ON sl.id = b.location_id
  JOIN item_master im ON im.id = b.item_id
  JOIN uom_master bu ON bu.id = b.base_uom_id
  JOIN app_user u ON u.id = b.recorded_by
  LEFT JOIN app_user fu ON fu.id = b.finalized_by
  LEFT JOIN pack_variant pv ON pv.id = b.pack_variant_id
  LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
  LEFT JOIN menu_recipe_version mv ON mv.id = b.recipe_version_id
  LEFT JOIN production_batch ob ON ob.id = b.reversal_of
  LEFT JOIN production_batch rv ON rv.reversal_of = b.id
  LEFT JOIN app_user ru ON ru.id = rv.recorded_by`;

type OutputDbRow = {
  id: string; batch_id: string; output_no: number; item_id: string; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string;
  needs_kitchen_approval: boolean; active: boolean; pack_variant_id: string | null; pack_label: string | null; quantity: string | null;
  quantity_base: string | null; share_pct: string | null; cost: string | null; unit_cost: string | null; stock_movement_id: string | null;
} & ShelfLifeColumns;

/** Outputs 2 … of these rows' own revisions, in output order. */
async function readOutputs(db: Db, batchIds: readonly string[]): Promise<Map<string, OutputDbRow[]>> {
  const map = new Map<string, OutputDbRow[]>();
  if (batchIds.length === 0) return map;
  const result = await db.query<OutputDbRow>(
    `SELECT po.id, po.batch_id, po.output_no, po.item_id, im.item_code, im.item_name, im.name_ur AS item_name_ur, bu.name AS base_uom,
            im.needs_kitchen_approval, im.active, po.pack_variant_id, ${PACK_LABEL('po.pack_variant_id', 'po.conversion_factor', 'bu')} AS pack_label,
            trim_scale(po.quantity)::text AS quantity, trim_scale(po.quantity_base)::text AS quantity_base, trim_scale(po.share_pct)::text AS share_pct,
            po.cost::text AS cost, trim_scale(po.unit_cost)::text AS unit_cost, po.stock_movement_id, ${shelfLifeSelect('im')}
     FROM production_batch_output po
     JOIN production_batch b ON b.id = po.batch_id AND po.revision = b.revision
     JOIN item_master im ON im.id = po.item_id
     JOIN uom_master bu ON bu.id = po.base_uom_id
     LEFT JOIN pack_variant pv ON pv.id = po.pack_variant_id
     LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
     WHERE po.batch_id = ANY($1::uuid[])
     ORDER BY po.batch_id, po.output_no`,
    [[...batchIds]],
  );
  for (const row of result.rows) map.set(row.batch_id, [...(map.get(row.batch_id) ?? []), row]);
  return map;
}

interface LineDbRow {
  id: string; line_no: number; item_id: string; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string; is_wip: boolean;
  recipe_line_no: number | null; recipe_line_id: string | null; planned_quantity_base: string | null; pack_variant_id: string | null;
  pack_label: string | null; quantity: string; quantity_base: string; rate: string | null; rate_source: StoredRateSource | null;
  cost: string | null; stock_movement_id: string | null;
}

/** The lines of a row's own revision, in line order. */
async function readLines(db: Db, batchId: string): Promise<LineDbRow[]> {
  return (await db.query<LineDbRow>(
    `SELECT l.id, l.line_no, l.item_id, im.item_code, im.item_name, im.name_ur AS item_name_ur, bu.name AS base_uom,
            im.primary_item_type = 'WIP_SEMI_FINISHED' AS is_wip, rl.line_no AS recipe_line_no, l.recipe_line_id,
            trim_scale(l.planned_quantity_base)::text AS planned_quantity_base, l.pack_variant_id,
            ${PACK_LABEL('l.pack_variant_id', 'l.conversion_factor', 'bu')} AS pack_label,
            trim_scale(l.quantity)::text AS quantity, trim_scale(l.quantity_base)::text AS quantity_base,
            trim_scale(l.rate)::text AS rate, l.rate_source, l.cost::text AS cost, l.stock_movement_id
     FROM production_batch_line l
     JOIN production_batch b ON b.id = l.batch_id AND l.revision = b.revision
     JOIN item_master im ON im.id = l.item_id
     JOIN uom_master bu ON bu.id = l.base_uom_id
     LEFT JOIN menu_recipe_line rl ON rl.id = l.recipe_line_id
     LEFT JOIN pack_variant pv ON pv.id = l.pack_variant_id
     LEFT JOIN uom_master pu ON pu.id = pv.pack_uom_id
     WHERE l.batch_id = $1
     ORDER BY l.line_no`,
    [batchId],
  )).rows;
}

async function readHeader(db: Db, id: string): Promise<HeaderDbRow | null> {
  return (await db.query<HeaderDbRow>(`${HEADER_SELECT} WHERE b.id = $1`, [id])).rows[0] ?? null;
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

/** A rate per base unit as shown: 6 decimals, trailing zeros dropped (the stored numeric(18,6)). */
const rateText = (rate: string) => trimQuantity(Number(rate).toFixed(6));

const itemRef = (row: { item_id: string; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string }): ProductionItemRef =>
  ({ id: row.item_id, code: row.item_code, name: row.item_name, name_ur: row.item_name_ur, base_uom: row.base_uom });

/** Output 1 (the header) and outputs 2 … as answer rows. */
function outputRows(header: HeaderDbRow, others: readonly OutputDbRow[]): ProductionOutputRow[] {
  return [
    { output_no: 1, item: itemRef(header), quantity: header.quantity, quantity_base: header.quantity_base, pack_label: header.pack_label, share_pct: header.share_pct },
    ...others.map(o => ({ output_no: o.output_no, item: itemRef(o), quantity: o.quantity, quantity_base: o.quantity_base, pack_label: o.pack_label, share_pct: o.share_pct })),
  ];
}

function toRow(header: HeaderDbRow, others: readonly OutputDbRow[], actor: ActorRow, access: ProductionAccess): ProductionRow {
  const draft = header.kind === 'BATCH' && header.mode !== null && header.status === 'DRAFT' && access.canRecord;
  const row: ProductionRow = {
    id: header.id, batch_number: header.batch_number, kind: header.kind, mode: header.mode, status: header.status,
    location: { id: header.location_id, name: header.location_name }, item: itemRef(header),
    make_quantity_base: header.make_quantity_base, quantity: header.quantity, quantity_base: header.quantity_base,
    pack_variant_id: header.pack_variant_id, pack_label: header.pack_label, outputs: outputRows(header, others),
    revision: header.revision, note: header.note, reason: header.reason,
    reversal_of: header.reversal_of === null ? null : { id: header.reversal_of, batch_number: header.reversal_of_number! },
    reversed_by: header.reversed_id === null ? null : {
      id: header.reversed_id, batch_number: header.reversed_number!, at: header.reversed_at!.toISOString(), by_name: header.reversed_by_name ?? '',
    },
    recorded_by: { id: header.recorded_by, name: header.recorded_by_name, role: header.recorded_role },
    finalized_by: header.finalized_by === null ? null : { id: header.finalized_by, name: header.finalized_by_name ?? '', role: header.finalized_role ?? '' },
    created_at: header.created_at.toISOString(), finalized_at: header.finalized_at === null ? null : header.finalized_at.toISOString(),
    business_date: header.business_date,
    can_edit: draft, can_finalize: draft,
    can_reverse: canReverseProduction({
      kind: header.kind, status: header.status, reversed: header.reversed_id !== null, today: header.today,
      byRole: header.finalized_role ?? header.recorded_role, approvalOutput: header.needs_kitchen_approval || header.approval_output,
    }, actor.role, access.canRecord),
  };
  if (access.canSeeCost) row.total_cost = header.total_cost;
  return row;
}

/** The detail (contract 4 ProductionDetail) in the caller's view; drafts carry "Stock abhi" (stock.view) and today's rates (purchase.view). */
async function detailOf(db: Db, branchId: string, header: HeaderDbRow, actor: ActorRow, access: ProductionAccess): Promise<ProductionDetail> {
  const others = (await readOutputs(db, [header.id])).get(header.id) ?? [];
  const lines = header.mode === null ? [] : await readLines(db, header.id);
  const isDraft = header.status === 'DRAFT';
  const stock = isDraft && access.canSeeStock
    ? await balances(db, header.location_id, [header.item_id, ...others.map(o => o.item_id), ...lines.map(l => l.item_id)]) : new Map<string, string>();
  const rates = isDraft && access.canSeeCost ? await readLineRates(db, branchId, lines.map(l => l.item_id)) : new Map<string, LineRate>();
  const { outputs: _rowOutputs, ...row } = toRow(header, others, actor, access);
  void _rowOutputs;
  const stockOf = (itemId: string) => (isDraft && access.canSeeStock ? { stock_now: stock.get(itemId) ?? '0' } : {});
  const outputs: ProductionDetailOutput[] = [
    {
      output_no: 1, item: itemRef(header), quantity: header.quantity, quantity_base: header.quantity_base, pack_label: header.pack_label,
      share_pct: header.share_pct, pack_variant_id: header.pack_variant_id, ...stockOf(header.item_id),
      ...(access.canSeeCost ? { cost: header.output_cost, unit_cost: header.output_cost === null ? null : header.unit_cost } : {}),
      ...labelFields(header),
    },
    ...others.map(o => ({
      output_no: o.output_no, item: itemRef(o), quantity: o.quantity, quantity_base: o.quantity_base, pack_label: o.pack_label, share_pct: o.share_pct,
      pack_variant_id: o.pack_variant_id, ...stockOf(o.item_id), ...(access.canSeeCost ? { cost: o.cost, unit_cost: o.unit_cost } : {}),
      ...labelFields(o),
    })),
  ];
  const detailLines: ProductionDetailLine[] = lines.map(line => {
    let cost: Record<string, unknown> = {};
    if (access.canSeeCost) {
      if (isDraft) {
        const rate = rates.get(line.item_id) ?? null;
        cost = { rate: rate === null ? null : rateText(rate.rate), rate_source: rate?.source ?? null,
          cost: rate === null ? null : centsText(lineCostCents(line.quantity_base, rate.rate)) };
      } else {
        cost = { rate: line.rate, rate_source: line.rate_source, cost: line.cost };
      }
    }
    return {
      line_no: line.line_no, item: { ...itemRef(line), is_wip: line.is_wip }, recipe_line_no: line.recipe_line_no,
      planned_quantity_base: line.planned_quantity_base, pack_variant_id: line.pack_variant_id, pack_label: line.pack_label,
      quantity: line.quantity, quantity_base: line.quantity_base, ...stockOf(line.item_id), ...cost,
    };
  });
  const detail: ProductionDetail = {
    ...row, made_at: header.made_at.toISOString(),
    recipe: header.recipe_version_id === null ? null : {
      version_id: header.recipe_version_id, version_no: header.recipe_version_no!, output_quantity: header.recipe_output!, scale: header.scale!,
    },
    outputs, lines: detailLines,
  };
  if (access.canSeeCost) {
    detail.costs = header.mode !== null && header.status === 'FINALIZED'
      ? { input_cost: header.input_cost!, extra_cost: header.extra_cost!, total_cost: header.total_cost, unpriced_lines: header.unpriced_lines! } : null;
  }
  return detail;
}

/** Everything an audit row keeps (contract 4 "Audit after_data"): header, outputs with shares, lines, rates, costs. */
async function auditSnapshot(db: Db, id: string): Promise<Record<string, unknown>> {
  const header = (await readHeader(db, id))!;
  const others = (await readOutputs(db, [id])).get(id) ?? [];
  const lines = header.mode === null ? [] : await readLines(db, id);
  return {
    batch_number: header.batch_number, kind: header.kind, mode: header.mode, status: header.status, revision: header.revision,
    location_id: header.location_id, recipe_version_id: header.recipe_version_id, make_quantity_base: header.make_quantity_base, scale: header.scale,
    note: header.note, reason: header.reason, reversal_of: header.reversal_of,
    outputs: [
      { output_no: 1, item_id: header.item_id, pack_variant_id: header.pack_variant_id, quantity: header.quantity, quantity_base: header.quantity_base,
        share_pct: header.share_pct, cost: header.output_cost, unit_cost: header.unit_cost },
      ...others.map(o => ({ output_no: o.output_no, item_id: o.item_id, pack_variant_id: o.pack_variant_id, quantity: o.quantity,
        quantity_base: o.quantity_base, share_pct: o.share_pct, cost: o.cost, unit_cost: o.unit_cost })),
    ],
    lines: lines.map(l => ({ line_no: l.line_no, item_id: l.item_id, recipe_line_no: l.recipe_line_no, planned_quantity_base: l.planned_quantity_base,
      pack_variant_id: l.pack_variant_id, quantity: l.quantity, quantity_base: l.quantity_base, rate: l.rate, rate_source: l.rate_source, cost: l.cost })),
    costs: { input_cost: header.input_cost, extra_cost: header.extra_cost, total_cost: header.total_cost, unpriced_lines: header.unpriced_lines },
  };
}

type AuditAction = 'RECORD' | 'EDIT' | 'FINALIZE' | 'CANCEL' | 'REVERSE';

async function appendProductionAudit(client: Db, auth: AuthContext, batchId: string, action: AuditAction) {
  // actor_id = the session user (the row's recorder or last updater, checked by the database); actor_role stamped there (MINOR-2).
  await client.query(
    `INSERT INTO production_audit (id, branch_id, batch_id, action, actor_id, session_id, after_data) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [randomUUID(), auth.branchId, batchId, action, auth.userId, sessionIdOf(auth), JSON.stringify(await auditSnapshot(client, batchId))],
  );
}

/* ---------- write checks (contract 2, 3.3 lock order) ---------- */

interface LocationRow { id: string; branch_id: string; location_type: string; active: boolean }
interface RecipeVersionRow { id: string; status: string; wip_item_id: string | null; branch_id: string;
  lines: { id: string; line_no: number; item_id: string }[] }
interface ItemRow { id: string; branch_id: string; active: boolean; primary_item_type: string; needs_kitchen_approval: boolean }

/** The location of a new production (Kitchen login: its main kitchen; others: any active Store / Kitchen of the branch), FOR SHARE. */
async function lockedLocation(client: Db, actor: ActorRow, auth: AuthContext, requested: string | undefined): Promise<LocationRow> {
  const own = kitchenOf(actor);
  const locationId = requested ?? (own !== null && own !== 'NONE' ? own : null);
  if (locationId === null) {
    if (own === 'NONE') throw locationNotFound();
    throw new AppError(400, 'LOCATION_REQUIRED', 'Choose the store or kitchen where the production is made');
  }
  if (own !== null && locationId !== own) throw locationNotFound();
  const location = (await client.query<LocationRow>(
    'SELECT id, branch_id, location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [locationId],
  )).rows[0];
  if (!location || location.branch_id !== auth.branchId) throw locationNotFound();
  if (location.location_type !== 'STORE' && location.location_type !== 'KITCHEN') {
    throw new AppError(409, 'PRODUCTION_LOCATION_INVALID', 'Production is recorded at a store or a kitchen (not a freezer)');
  }
  if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
  return location;
}

async function lockedVersion(client: Db, versionId: string): Promise<RecipeVersionRow | null> {
  const version = (await client.query<Omit<RecipeVersionRow, 'lines'>>(
    `SELECT v.id, v.status, h.wip_item_id, h.branch_id FROM menu_recipe_version v JOIN menu_recipe h ON h.id = v.recipe_id WHERE v.id = $1 FOR SHARE OF v`,
    [versionId],
  )).rows[0];
  if (!version) return null;
  const lines = (await client.query<{ id: string; line_no: number; item_id: string }>(
    'SELECT id, line_no, item_id FROM menu_recipe_line WHERE version_id = $1 ORDER BY line_no', [versionId],
  )).rows;
  return { ...version, lines };
}

/** All output and input items FOR SHARE in id order (one statement); then their packs (id order). */
async function lockedItems(client: Db, itemIds: readonly string[]): Promise<Map<string, ItemRow>> {
  const rows = (await client.query<ItemRow>(
    `SELECT id, branch_id, active, primary_item_type, needs_kitchen_approval FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`,
    [[...new Set(itemIds)]],
  )).rows;
  return new Map(rows.map(row => [row.id, row]));
}

/** The packs used, FOR SHARE in id order; `check`: each an active pack of its item (a draft write), else only locked (Finalize). */
async function lockedPacks(client: Db, uses: readonly { item_id: string; pack_variant_id: string | null }[], check = true): Promise<Map<string, string>> {
  const ids = [...new Set(uses.map(use => use.pack_variant_id).filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();
  const packs = (await client.query<{ id: string; item_id: string; active: boolean; conversion_factor: string }>(
    'SELECT id, item_id, active, conversion_factor::text AS conversion_factor FROM pack_variant WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [ids],
  )).rows;
  const byId = new Map(packs.map(pack => [pack.id, pack]));
  for (const use of check ? uses : []) {
    if (use.pack_variant_id === null) continue;
    const pack = byId.get(use.pack_variant_id);
    if (!pack || pack.item_id !== use.item_id || !pack.active) throw packInvalid();
  }
  return new Map(packs.map(pack => [pack.id, pack.conversion_factor]));
}

/** round(quantity × factor, 6) in millionths (the database's base quantity). */
const baseMicro = (quantity: string, factor: string) => (toMicro(quantity) * toMicro(factor) + 500_000n) / 1_000_000n;

/**
 * The rules of a draft as written (create and edit; the database repeats them): items of the branch (404), active
 * (409), output type by mode, RECIPE: the version's lines each exactly once (400 PRODUCTION_RECIPE_LINES_MISMATCH),
 * packs active packs of their items, an output's base quantity not below 0.000001.
 */
async function checkDraft(client: Db, auth: AuthContext, mode: ProductionMode, version: RecipeVersionRow | null, draft: ProductionDraft):
Promise<Map<string, string>> {
  const items = await lockedItems(client, [...draft.outputs.map(o => o.item_id), ...draft.lines.map(l => l.item_id)]);
  for (const use of [...draft.outputs, ...draft.lines]) {
    const item = items.get(use.item_id);
    if (!item || item.branch_id !== auth.branchId) throw itemNotFound();
  }
  for (const use of [...draft.outputs, ...draft.lines]) {
    if (!items.get(use.item_id)!.active) throw new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
  }
  for (const output of draft.outputs) {
    const type = items.get(output.item_id)!.primary_item_type;
    if (mode === 'RECIPE' && type !== 'WIP_SEMI_FINISHED') {
      throw new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Recipe production is for a prepared (WIP / semi-finished) item');
    }
    if (mode === 'MANUAL' && type !== 'RAW_MATERIAL' && type !== 'WIP_SEMI_FINISHED') {
      throw new AppError(409, 'PRODUCTION_OUTPUT_TYPE_INVALID', 'Manual production makes a raw or a prepared (WIP) item');
    }
  }
  if (mode === 'RECIPE') {
    const recipeLines = version!.lines;
    const named = draft.lines.filter(line => line.recipe_line_no !== null);
    const byNo = new Map(recipeLines.map(line => [line.line_no, line]));
    const seen = new Set(named.map(line => line.recipe_line_no));
    if (named.length !== recipeLines.length || seen.size !== named.length
      || named.some(line => byNo.get(line.recipe_line_no!)?.item_id !== line.item_id)) {
      throw new AppError(400, 'PRODUCTION_RECIPE_LINES_MISMATCH', 'Every line of the recipe is listed once, with its own item (0 = not used)');
    }
  }
  const factors = await lockedPacks(client, [...draft.outputs, ...draft.lines]);
  for (const output of draft.outputs) {
    if (output.quantity !== null && baseMicro(output.quantity, output.pack_variant_id === null ? '1' : factors.get(output.pack_variant_id)!) <= 0n) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The quantity is below 0.000001 of the base unit');
    }
  }
  return factors;
}

/** Outputs 2 … and the lines of a revision (after the header INSERT or UPDATE). */
async function writeRevision(client: Db, auth: AuthContext, batchId: string, revision: number, version: RecipeVersionRow | null, draft: ProductionDraft) {
  for (const [index, output] of draft.outputs.slice(1).entries()) {
    await client.query(
      `INSERT INTO production_batch_output (id, branch_id, batch_id, revision, output_no, item_id, pack_variant_id, quantity, share_pct)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), auth.branchId, batchId, revision, index + 2, output.item_id, output.pack_variant_id, output.quantity, output.share_pct],
    );
  }
  const recipeLineIds = new Map((version?.lines ?? []).map(line => [line.line_no, line.id]));
  for (const [index, line] of draft.lines.entries()) {
    await client.query(
      `INSERT INTO production_batch_line (id, branch_id, batch_id, revision, line_no, item_id, recipe_line_id, pack_variant_id, quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), auth.branchId, batchId, revision, index + 1, line.item_id,
        line.recipe_line_no === null ? null : recipeLineIds.get(line.recipe_line_no)!, line.pack_variant_id, line.quantity],
    );
  }
}

/** The stored draft of the current revision in the body's terms (the "no change" comparison of an edit). */
function sameDraft(header: HeaderDbRow, others: readonly OutputDbRow[], lines: readonly LineDbRow[], draft: ProductionDraft,
  note: string | null, makeQuantity: string | null): boolean {
  const q = (value: string | null) => (value === null ? null : toMicro(value).toString());
  const s = (value: string | null) => (value === null ? null : shareHundredths(value).toString());
  const stored = JSON.stringify({
    note: header.note, make: q(header.make_quantity_base),
    outputs: [{ item: header.item_id, pack: header.pack_variant_id, q: q(header.quantity), s: header.mode === 'RECIPE' ? null : s(header.share_pct) },
      ...others.map(o => ({ item: o.item_id, pack: o.pack_variant_id, q: q(o.quantity), s: s(o.share_pct) }))],
    lines: lines.map(l => ({ item: l.item_id, pack: l.pack_variant_id, q: q(l.quantity), r: l.recipe_line_no })),
  });
  const sent = JSON.stringify({
    note, make: q(makeQuantity),
    outputs: draft.outputs.map(o => ({ item: o.item_id, pack: o.pack_variant_id, q: q(o.quantity), s: header.mode === 'RECIPE' ? null : s(o.share_pct) })),
    lines: draft.lines.map(l => ({ item: l.item_id, pack: l.pack_variant_id, q: q(l.quantity), r: l.recipe_line_no })),
  });
  return stored === sent;
}

/* ---------- the repository ---------- */

/**
 * Production on PostgreSQL (contract 3.3 lock order, one order everywhere): retry identity (advisory
 * `production:<branch>:<user>:<key>`; edit and cancel use `revision`) -> the caller's row FOR SHARE -> the draft
 * FOR UPDATE -> location FOR SHARE -> recipe version FOR SHARE (RECIPE) -> all output and input items FOR SHARE
 * (item-id order, one statement) -> their packs (id order). Finalize then: rates -> pair locks of every output and
 * input (item order, one statement) -> movements (item order) -> line UPDATEs -> output 2 … UPDATEs -> header
 * UPDATE -> audit. The triggers repeat every rule from the user rows (2).
 */
export class PgProductionRepository implements ProductionRepository {
  constructor(private readonly pool: Pool) {}

  private async run<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withTransaction(this.pool, work);
      } catch (error) {
        const constraint = fieldOf(error, 'constraint') ?? '';
        if (attempt === 0 && fieldOf(error, 'code') === UNIQUE_VIOLATION
          && ['production_batch_request_unique', 'production_batch_finalize_unique'].includes(constraint)) continue;
        throw mapRace(error);
      }
    }
  }

  private async retryLock(client: PoolClient, auth: AuthContext, key: string) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`production:${auth.branchId}:${auth.userId}:${key}`]);
  }

  /** A row written by this user with this key (create / reverse): same body -> the stored row as it is now; another body -> 409. */
  private async prior(client: PoolClient, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess): Promise<WriteResult | null> {
    await this.retryLock(client, auth, retry.key);
    const prior = (await client.query<{ id: string; request_hash: string }>(
      'SELECT id, request_hash FROM production_batch WHERE branch_id = $1 AND recorded_by = $2 AND request_key = $3',
      [auth.branchId, auth.userId, retry.key],
    )).rows[0];
    if (!prior) return null;
    assertSameRequest(prior.request_hash, retry.hash, 'This Idempotency-Key was already used with a different production entry');
    const actor = await readActor(client, auth, { lock: false });
    return { row: await detailOf(client, auth.branchId, (await readHeader(client, prior.id))!, actor, access), replay: true };
  }

  /** The row FOR UPDATE, in the caller's branch and (Kitchen login) own kitchen, else 404. */
  private async lockedRow(client: PoolClient, id: string, auth: AuthContext, actor: ActorRow): Promise<HeaderDbRow> {
    const row = (await client.query<{ branch_id: string; location_id: string }>(
      'SELECT branch_id, location_id FROM production_batch WHERE id = $1 FOR UPDATE', [id],
    )).rows[0];
    const own = kitchenOf(actor);
    if (!row || row.branch_id !== auth.branchId || own === 'NONE' || (own !== null && row.location_id !== own)) throw batchNotFound();
    return (await readHeader(client, id))!;
  }

  private async changed(client: Db, auth: AuthContext, header: HeaderDbRow, actor: ActorRow, access: ProductionAccess): Promise<AppError> {
    return new AppError(409, 'PRODUCTION_CHANGED', 'Someone changed this draft first; it was loaded again',
      { current: await detailOf(client, auth.branchId, header, actor, access) });
  }

  create(input: ProductionCreateInput, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess) {
    return this.run(async client => {
      const replay = await this.prior(client, retry, auth, access);
      if (replay) return replay;
      const actor = await readActor(client, auth, { lock: true });
      const location = await lockedLocation(client, actor, auth, input.location_id);
      const draft = normaliseDraft(input.mode, input, input.finalize === true);
      let version: RecipeVersionRow | null = null;
      if (input.mode === 'RECIPE') {
        version = await lockedVersion(client, input.recipe_version_id!);
        if (!version || version.branch_id !== auth.branchId || version.status !== 'ACTIVE' || version.wip_item_id !== draft.outputs[0]!.item_id) {
          // An unknown output item answers 404, a raw one BATCH_ITEM_NOT_WIP, before the version.
          const item = (await client.query<{ branch_id: string; primary_item_type: string }>(
            'SELECT branch_id, primary_item_type FROM item_master WHERE id = $1', [draft.outputs[0]!.item_id],
          )).rows[0];
          if (!item || item.branch_id !== auth.branchId) throw itemNotFound();
          if (item.primary_item_type !== 'WIP_SEMI_FINISHED') {
            throw new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Recipe production is for a prepared (WIP / semi-finished) item');
          }
          throw new AppError(409, 'PRODUCTION_RECIPE_NOT_IN_FORCE', 'This batch recipe version is not the one in force for this item; load the plan again');
        }
      }
      await checkDraft(client, auth, input.mode, version, draft);
      const first = draft.outputs[0]!;
      const id = randomUUID();
      await client.query(
        `INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason, stock_movement_id,
                                       request_key, request_hash, recorded_by, session_id, mode, recipe_version_id, make_quantity_base, share_pct)
         VALUES ($1, $2, 'BATCH', $3, $4, $5, $6, $7, NULL, NULL, NULL, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, auth.branchId, location.id, first.item_id, first.pack_variant_id, first.quantity, input.note ?? null, retry.key, retry.hash, actor.id,
          sessionIdOf(auth), input.mode, version?.id ?? null, input.make_quantity ?? null, input.mode === 'RECIPE' ? null : first.share_pct],
      );
      await writeRevision(client, auth, id, 0, version, draft);
      await appendProductionAudit(client, auth, id, 'RECORD');
      if (input.finalize === true) await this.finalizeLocked(client, auth, actor, (await readHeader(client, id))!, null);
      return { row: await detailOf(client, auth.branchId, (await readHeader(client, id))!, actor, access), replay: false };
    });
  }

  edit(id: string, input: ProductionEditInput, auth: AuthContext, access: ProductionAccess) {
    return this.run(async client => {
      const actor = await readActor(client, auth, { lock: true });
      const header = await this.lockedRow(client, id, auth, actor);
      if (header.kind !== 'BATCH' || header.mode === null || header.status !== 'DRAFT') throw notDraft();
      if (input.revision !== header.revision) throw await this.changed(client, auth, header, actor, access);
      const issues = modeIssues(header.mode, input, false);
      if (issues.length > 0) throw new ZodError(issues.map(issue => ({ code: 'custom' as const, path: issue.path, message: issue.message, input: undefined })));
      if (input.outputs[0]!.item_id !== header.item_id) {
        throw new AppError(400, 'PRODUCTION_OUTPUT_FIXED', 'The first item made of a draft does not change; cancel the draft and start a new one');
      }
      const draft = normaliseDraft(header.mode, input, false);
      const note = input.note ?? null;
      const makeQuantity = header.mode === 'RECIPE' ? input.make_quantity ?? header.make_quantity_base : null;
      const others = (await readOutputs(client, [id])).get(id) ?? [];
      if (sameDraft(header, others, await readLines(client, id), draft, note, makeQuantity)) {
        return detailOf(client, auth.branchId, header, actor, access);
      }
      await client.query('SELECT 1 FROM stock_location WHERE id = $1 FOR SHARE', [header.location_id]);
      const version = header.recipe_version_id === null ? null : await lockedVersion(client, header.recipe_version_id);
      await checkDraft(client, auth, header.mode, version, draft);
      const first = draft.outputs[0]!;
      const revision = header.revision + 1;
      await client.query(
        `UPDATE production_batch SET revision = $2, pack_variant_id = $3, quantity = $4, note = $5, make_quantity_base = $6, share_pct = $7, updated_by = $8
         WHERE id = $1`,
        [id, revision, first.pack_variant_id, first.quantity, note, makeQuantity, header.mode === 'RECIPE' ? 100 : first.share_pct, actor.id],
      );
      await writeRevision(client, auth, id, revision, version, draft);
      await appendProductionAudit(client, auth, id, 'EDIT');
      return detailOf(client, auth.branchId, (await readHeader(client, id))!, actor, access);
    });
  }

  finalize(id: string, revision: number, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess) {
    return this.run(async client => {
      await this.retryLock(client, auth, retry.key);
      const prior = (await client.query<{ id: string; finalize_hash: string }>(
        'SELECT id, finalize_hash FROM production_batch WHERE branch_id = $1 AND finalized_by = $2 AND finalize_key = $3',
        [auth.branchId, auth.userId, retry.key],
      )).rows[0];
      if (prior) {
        assertSameRequest(prior.finalize_hash, retry.hash, 'This Idempotency-Key was already used with a different finalize');
        const viewer = await readActor(client, auth, { lock: false });
        return { row: await detailOf(client, auth.branchId, (await readHeader(client, prior.id))!, viewer, access), replay: true };
      }
      const actor = await readActor(client, auth, { lock: true });
      const header = await this.lockedRow(client, id, auth, actor);
      if (header.kind !== 'BATCH' || header.mode === null || header.status !== 'DRAFT') throw notDraft();
      if (revision !== header.revision) throw await this.changed(client, auth, header, actor, access);
      await this.finalizeLocked(client, auth, actor, header, retry);
      return { row: await detailOf(client, auth.branchId, (await readHeader(client, id))!, actor, access), replay: false };
    });
  }

  /**
   * Finalize of the locked draft (contract 1.4, 1.5, 3.3) in the caller's transaction: every output has a quantity
   * and (MANUAL) the shares total 100.00; at least one used input; location active; output items active; an
   * output needing kitchen approval at a kitchen only by an Owner / Manager (Q-046); then pair locks, rates,
   * movements, line / output / header UPDATEs (the database stamps costs) and the FINALIZE audit.
   */
  private async finalizeLocked(client: PoolClient, auth: AuthContext, actor: ActorRow, header: HeaderDbRow, retry: RetryIdentity | null) {
    const others = (await readOutputs(client, [header.id])).get(header.id) ?? [];
    const lines = await readLines(client, header.id);
    const outputs = [{ item_id: header.item_id, quantity_base: header.quantity_base, share_pct: header.share_pct }, ...others];
    if (outputs.some(output => output.quantity_base === null)) {
      throw new AppError(409, 'PRODUCTION_OUTPUT_REQUIRED', 'Write how much of each item was actually made');
    }
    if (header.mode === 'MANUAL' && (outputs.some(output => output.share_pct === null)
      || outputs.reduce((sum, output) => sum + shareHundredths(output.share_pct!), 0n) !== 10_000n)) {
      throw new AppError(409, 'PRODUCTION_SHARES_NOT_100', 'The cost shares of the items made must total exactly 100%');
    }
    const used = lines.filter(line => toMicro(line.quantity_base) > 0n);
    if (used.length === 0) throw new AppError(409, 'PRODUCTION_INPUT_REQUIRED', 'A production uses at least one input (actual above 0)');
    const location = (await client.query<{ location_type: string; active: boolean }>(
      'SELECT location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [header.location_id],
    )).rows[0]!;
    if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
    if (header.recipe_version_id !== null) await client.query('SELECT 1 FROM menu_recipe_version WHERE id = $1 FOR SHARE', [header.recipe_version_id]);
    const items = await lockedItems(client, [...outputs.map(o => o.item_id), ...lines.map(l => l.item_id)]);
    if (outputs.some(output => !items.get(output.item_id)!.active)) throw new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
    if (location.location_type === 'KITCHEN' && !isOwnerOrManager(actor.role) && outputs.some(output => items.get(output.item_id)!.needs_kitchen_approval)) {
      throw approvalOnly();
    }
    await lockedPacks(client, [{ item_id: header.item_id, pack_variant_id: header.pack_variant_id }, ...others, ...lines], false);
    const moves = [
      ...outputs.map(output => ({ itemId: output.item_id, type: 'PRODUCTION_OUTPUT' as const, delta: output.quantity_base! })),
      ...used.map(line => ({ itemId: line.item_id, type: 'PRODUCTION_INPUT' as const, delta: `-${line.quantity_base}` })),
    ].sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
    await lockStockPairs(client, moves.map(move => ({ itemId: move.itemId, locationId: header.location_id })));
    // Under the pair locks, as the wastage approval: a receipt of these goods at this place is either in the average or comes after.
    const rates = await readLineRates(client, auth.branchId, used.map(line => line.item_id));
    // PKQ-122: inputs may go below zero (the one switch shared with wastage); a no-op while it allows it.
    await checkOutflowStock(client, header.location_id, used.map(line => ({ itemId: line.item_id, quantityBase: line.quantity_base })),
      short => new AppError(409, 'PRODUCTION_STOCK_SHORT', 'Not enough stock at this location for this production', { lines: short }));
    const mover = withActorRole(auth, actor);
    const movements = new Map<string, string>();
    for (const move of moves) {
      movements.set(move.itemId, (await appendMovement(client, mover, move.itemId, header.location_id, move.type, move.delta)).id);
    }
    for (const line of used) {
      const rate = rates.get(line.item_id) ?? null;
      await client.query('UPDATE production_batch_line SET stock_movement_id = $2, rate = $3, rate_source = $4 WHERE id = $1',
        [line.id, movements.get(line.item_id)!, rate?.rate ?? null, rate?.source ?? null]);
    }
    if (others.length > 0) {
      // Guard: output 1 takes the rounding remainder; refuse rather than store a negative cost (the database CHECK repeats it).
      const totals = (await client.query<{ input_cost: string; unpriced: number }>(
        `SELECT COALESCE(sum(cost), 0)::text AS input_cost, count(*) FILTER (WHERE quantity_base > 0 AND rate IS NULL)::int AS unpriced
         FROM production_batch_line WHERE batch_id = $1 AND revision = $2`, [header.id, header.revision],
      )).rows[0]!;
      if (totals.unpriced === 0) {
        const split = splitOutputCosts(toMicro(totals.input_cost) / 10_000n, others.map(o => o.share_pct!));
        if (split.first < 0n) {
          throw new AppError(409, 'PRODUCTION_OUTPUT_COST_NEGATIVE',
            'The cost is too small to split by these shares (the first item would cost below 0); give the first item a larger share');
        }
      }
    }
    for (const output of others) {
      await client.query('UPDATE production_batch_output SET stock_movement_id = $2 WHERE id = $1', [output.id, movements.get(output.item_id)!]);
    }
    await client.query(
      `UPDATE production_batch SET status = 'FINALIZED', stock_movement_id = $2, updated_by = $3, finalized_by = $3, finalize_key = $4, finalize_hash = $5
       WHERE id = $1`,
      [header.id, movements.get(header.item_id)!, actor.id, retry?.key ?? null, retry?.hash ?? null],
    );
    await appendProductionAudit(client, auth, header.id, 'FINALIZE');
  }

  cancel(id: string, revision: number, auth: AuthContext, access: ProductionAccess) {
    return this.run(async client => {
      const actor = await readActor(client, auth, { lock: true });
      const header = await this.lockedRow(client, id, auth, actor);
      if (header.kind === 'BATCH' && header.mode !== null && header.status === 'CANCELLED') return detailOf(client, auth.branchId, header, actor, access);
      if (header.kind !== 'BATCH' || header.mode === null || header.status !== 'DRAFT') throw notDraft();
      if (revision !== header.revision) throw await this.changed(client, auth, header, actor, access);
      await client.query(`UPDATE production_batch SET status = 'CANCELLED', updated_by = $2 WHERE id = $1`, [id, actor.id]);
      await appendProductionAudit(client, auth, id, 'CANCEL');
      return detailOf(client, auth.branchId, (await readHeader(client, id))!, actor, access);
    });
  }

  /**
   * One REVERSAL row taking back every output and every used input (contract 1.6; PRD-0 rows: their one output, by
   * the PRD-0 trigger). Rules exactly PRD-0 / PKQ-76 with the finalizer's role for new rows: a Kitchen user only on
   * the business day; one an Owner / Manager finalized, or with any output needing kitchen approval, only by them;
   * no output below zero (REVERSAL_WOULD_GO_NEGATIVE, the first short one in item order); a reversal is not reversed.
   */
  reverse(id: string, reason: string, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess) {
    return this.run(async client => {
      const replay = await this.prior(client, retry, auth, access);
      if (replay) return replay;
      const actor = await readActor(client, auth, { lock: true });
      const original = await this.lockedRow(client, id, auth, actor);
      if (original.kind === 'REVERSAL') throw new AppError(409, 'BATCH_IS_REVERSAL', 'A reversal cannot be reversed; record a new production instead');
      if (original.status !== 'FINALIZED') throw new AppError(409, 'PRODUCTION_NOT_FINALIZED', 'Only a finalized production is taken back');
      if (original.reversed_id !== null) {
        throw new AppError(409, 'BATCH_ALREADY_REVERSED', 'This production was already taken back',
          { reversal: await detailOf(client, auth.branchId, (await readHeader(client, original.reversed_id))!, actor, access) });
      }
      if (!isOwnerOrManager(actor.role) && !original.today) {
        throw new AppError(403, 'BATCH_REVERSAL_DAY_PASSED', 'Only the Owner or Manager can take back a production of an earlier day.');
      }
      // Location and items FOR SHARE, no active / pack / factor check: the reversal copies what the production stored (m-2).
      await client.query('SELECT 1 FROM stock_location WHERE id = $1 FOR SHARE', [original.location_id]);
      const others = (await readOutputs(client, [id])).get(id) ?? [];
      const used = original.mode === null ? [] : (await readLines(client, id)).filter(line => line.stock_movement_id !== null);
      const outputs = [{ item_id: original.item_id, quantity_base: original.quantity_base! }, ...others.map(o => ({ item_id: o.item_id, quantity_base: o.quantity_base! }))];
      const items = await lockedItems(client, [...outputs.map(o => o.item_id), ...used.map(l => l.item_id)]);
      const approval = outputs.some(output => items.get(output.item_id)!.needs_kitchen_approval);
      if (!isOwnerOrManager(actor.role) && (isOwnerOrManager(original.finalized_role ?? original.recorded_role) || approval)) {
        throw new AppError(403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY', 'Only the Owner or Manager can take this production back.');
      }
      const moves = [
        ...outputs.map(output => ({ itemId: output.item_id, type: 'PRODUCTION_REVERSAL' as const, delta: `-${output.quantity_base}` })),
        ...used.map(line => ({ itemId: line.item_id, type: 'PRODUCTION_INPUT_REVERSAL' as const, delta: line.quantity_base })),
      ].sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
      await lockStockPairs(client, moves.map(move => ({ itemId: move.itemId, locationId: original.location_id })));
      const stock = await balances(client, original.location_id, outputs.map(o => o.item_id));
      const short = [...outputs].sort((a, b) => (a.item_id < b.item_id ? -1 : 1))
        .find(output => toMicro(stock.get(output.item_id) ?? '0') < toMicro(output.quantity_base));
      if (short) {
        const balance = stock.get(short.item_id) ?? '0';
        throw new AppError(409, 'REVERSAL_WOULD_GO_NEGATIVE',
          `Not enough left at ${original.location_name} to take this production back. Record the correct production first, then reverse this one.`,
          { item_id: short.item_id, ...(access.canSeeStock ? { available: balance, balance, quantity_base: short.quantity_base } : {}) });
      }
      const mover = withActorRole(auth, actor);
      const movements = new Map<string, string>();
      for (const move of moves) {
        movements.set(move.itemId, (await appendMovement(client, mover, move.itemId, original.location_id, move.type, move.delta)).id);
      }
      const reversalId = randomUUID();
      await client.query(
        `INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason,
                                       stock_movement_id, request_key, request_hash, recorded_by, session_id, mode)
         VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, NULL, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [reversalId, auth.branchId, original.location_id, original.item_id, original.pack_variant_id, original.quantity, id, reason,
          movements.get(original.item_id)!, retry.key, retry.hash, actor.id, sessionIdOf(auth), original.mode],
      );
      for (const output of others) {
        await client.query(
          `INSERT INTO production_batch_output (id, branch_id, batch_id, revision, output_no, item_id, stock_movement_id, reverses_output_id)
           VALUES ($1, $2, $3, 0, $4, $5, $6, $7)`,
          [randomUUID(), auth.branchId, reversalId, output.output_no, output.item_id, movements.get(output.item_id)!, output.id],
        );
      }
      for (const line of used) {
        await client.query(
          `INSERT INTO production_batch_line (id, branch_id, batch_id, revision, line_no, item_id, quantity, stock_movement_id, reverses_line_id)
           VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
          [randomUUID(), auth.branchId, reversalId, line.line_no, line.item_id, line.quantity, movements.get(line.item_id)!, line.id],
        );
      }
      await appendProductionAudit(client, auth, reversalId, 'REVERSE');
      return { row: await detailOf(client, auth.branchId, (await readHeader(client, reversalId))!, actor, access), replay: false };
    });
  }

  async list(query: ProductionListQuery, auth: AuthContext, access: ProductionAccess): Promise<Page<ProductionRow>> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    if (own === 'NONE' || (own !== null && query.location_id !== undefined && query.location_id !== own)) return { rows: [], next_cursor: null };
    const today = (await db.query<{ today: string }>("SELECT ((now() AT TIME ZONE 'Asia/Karachi')::date)::text AS today")).rows[0]!.today;
    // Default today; drafts ignore dates (contract 4).
    const noDates = query.date_from === undefined && query.date_to === undefined && query.status !== 'DRAFT';
    const dates = query.status === 'DRAFT' ? { from: null, to: null } : { from: noDates ? today : query.date_from ?? null, to: noDates ? today : query.date_to ?? null };
    const cursor = query.cursor ?? null;
    const result = await db.query<HeaderDbRow>(
      `${HEADER_SELECT}
       WHERE b.branch_id = $1 AND b.kind = 'BATCH' AND ($2::uuid IS NULL OR b.location_id = $2)
         AND ($3::uuid IS NULL OR b.item_id = $3 OR EXISTS (SELECT 1 FROM production_batch_output po
              WHERE po.batch_id = b.id AND po.revision = b.revision AND po.item_id = $3))
         AND ($4::date IS NULL OR b.business_date >= $4) AND ($5::date IS NULL OR b.business_date <= $5)
         AND ($6::text IS NULL OR ($6 = 'REVERSED' AND rv.id IS NOT NULL) OR ($6 = 'FINALIZED' AND b.status = 'FINALIZED' AND rv.id IS NULL)
              OR ($6 IN ('DRAFT', 'CANCELLED') AND b.status = $6))
         AND ($7::date IS NULL OR (b.business_date, b.created_at, b.id) < ($7::date, $8::timestamptz, $9::uuid))
       ORDER BY b.business_date DESC, b.created_at DESC, b.id DESC
       LIMIT $10`,
      [auth.branchId, own ?? query.location_id ?? null, query.item_id ?? null, dates.from, dates.to, query.status ?? null,
        cursor?.[0] ?? null, cursor?.[1] ?? null, cursor?.[2] ?? null, query.limit + 1],
    );
    const others = await readOutputs(db, result.rows.map(row => row.id));
    return toPage(result.rows, query.limit, row => [row.business_date, row.created_at_text, row.id],
      row => toRow(row, others.get(row.id) ?? [], actor, access));
  }

  async get(id: string, auth: AuthContext, access: ProductionAccess): Promise<ProductionDetail | null> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    const header = (await db.query<HeaderDbRow>(`${HEADER_SELECT} WHERE b.id = $1 AND b.branch_id = $2`, [id, auth.branchId])).rows[0];
    if (!header || own === 'NONE' || (own !== null && header.location_id !== own)) return null;
    return detailOf(db, auth.branchId, header, actor, access);
  }

  /**
   * The form's item tiles (contract 4): RECIPE = active WIP items with a batch recipe in force; MANUAL = active raw
   * and WIP items; with their active packs and the last three amounts made here; those made here in 14 days first.
   */
  async items(query: ProductionItemsQuery, auth: AuthContext): Promise<ProductionItem[]> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    if (own === 'NONE' || (own !== null && query.location_id !== undefined && query.location_id !== own)) return [];
    const at = own ?? query.location_id ?? null;
    const result = await db.query<{ item_id: string; code: string; name: string; name_ur: string | null; base_uom: string; packs: ProductionPack[];
      version_id: string | null; output_quantity: string | null; recent_make: string[] | null }>(
      `SELECT im.id AS item_id, im.item_code AS code, im.item_name AS name, im.name_ur, bu.name AS base_uom,
              COALESCE((SELECT json_agg(json_build_object('id', pv.id, 'label', pu.name || ' of ' || trim_scale(pv.conversion_factor)::text || ' ' || bu.name,
                                                          'conversion_factor', trim_scale(pv.conversion_factor)::text) ORDER BY pv.conversion_factor, pv.id)
                        FROM pack_variant pv JOIN uom_master pu ON pu.id = pv.pack_uom_id
                        WHERE pv.item_id = im.id AND pv.active), '[]'::json) AS packs,
              rv.id AS version_id, trim_scale(rv.output_quantity)::text AS output_quantity,
              (SELECT array_agg(m.q ORDER BY m.at DESC) FROM (
                 SELECT trim_scale(COALESCE(b.make_quantity_base, b.quantity_base))::text AS q, max(b.created_at) AS at
                 FROM production_batch b
                 WHERE b.item_id = im.id AND b.location_id = $2 AND b.kind = 'BATCH' AND b.status = 'FINALIZED'
                 GROUP BY 1 ORDER BY 2 DESC LIMIT 3) m) AS recent_make,
              (SELECT max(b.created_at) FROM production_batch b
               WHERE b.item_id = im.id AND b.location_id = $2 AND b.kind = 'BATCH'
                 AND b.business_date >= (now() AT TIME ZONE 'Asia/Karachi')::date - 14) AS last_used_at
       FROM item_master im
       JOIN uom_master bu ON bu.id = im.base_uom_id
       LEFT JOIN LATERAL (SELECT v.id, v.output_quantity FROM menu_recipe h JOIN menu_recipe_version v ON v.recipe_id = h.id AND v.status = 'ACTIVE'
                          WHERE h.wip_item_id = im.id LIMIT 1) rv ON true
       WHERE im.branch_id = $1 AND im.active
         AND (CASE WHEN $3::text = 'RECIPE' THEN im.primary_item_type = 'WIP_SEMI_FINISHED' AND rv.id IS NOT NULL
                   ELSE im.primary_item_type IN ('RAW_MATERIAL', 'WIP_SEMI_FINISHED') END)
       ORDER BY last_used_at DESC NULLS LAST, lower(im.item_name), im.id`,
      [auth.branchId, at, query.mode],
    );
    return result.rows.map(row => ({
      item_id: row.item_id, code: row.code, name: row.name, name_ur: row.name_ur, base_uom: row.base_uom, packs: row.packs,
      recipe: row.version_id === null ? null : { version_id: row.version_id, output_quantity: row.output_quantity! },
      recent_make: row.recent_make ?? [],
    }));
  }

  /** "Kitna banana hai" -> the batch recipe in force scaled (contract 1.3): planned = line "stock se kam hoga" × scale. */
  async plan(query: ProductionPlanQuery, auth: AuthContext, access: ProductionAccess): Promise<ProductionPlan> {
    const db = readerFor(this.pool);
    const actor = await readActor(db, auth, { lock: false });
    const own = kitchenOf(actor);
    if (own === 'NONE' || (own !== null && query.location_id !== undefined && query.location_id !== own)) throw locationNotFound();
    const locationId = own ?? query.location_id ?? null;
    if (locationId !== null && own === null) {
      const location = (await db.query<{ branch_id: string }>('SELECT branch_id FROM stock_location WHERE id = $1', [locationId])).rows[0];
      if (!location || location.branch_id !== auth.branchId) throw locationNotFound();
    }
    const item = (await db.query<{ branch_id: string; primary_item_type: string }>(
      'SELECT branch_id, primary_item_type FROM item_master WHERE id = $1', [query.item_id],
    )).rows[0];
    if (!item || item.branch_id !== auth.branchId) throw itemNotFound();
    if (item.primary_item_type !== 'WIP_SEMI_FINISHED') {
      throw new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Recipe production is for a prepared (WIP / semi-finished) item');
    }
    const version = (await db.query<{ id: string; version_no: number; output_quantity: string; extra_cost: string }>(
      `SELECT v.id, v.version_no, trim_scale(v.output_quantity)::text AS output_quantity, v.extra_cost::text AS extra_cost
       FROM menu_recipe h JOIN menu_recipe_version v ON v.recipe_id = h.id AND v.status = 'ACTIVE' WHERE h.wip_item_id = $1`, [query.item_id],
    )).rows[0];
    if (!version) throw new AppError(409, 'PRODUCTION_NO_RECIPE', 'This item has no batch recipe in force; use manual production or make its recipe first');
    const lines = (await db.query<{ line_no: number; item_id: string; code: string; name: string; base_uom: string; is_wip: boolean;
      quantity_stock_base: string; packs: ProductionPack[] }>(
      `SELECT l.line_no, l.item_id, im.item_code AS code, im.item_name AS name, bu.name AS base_uom, im.primary_item_type = 'WIP_SEMI_FINISHED' AS is_wip,
              l.quantity_stock_base::text AS quantity_stock_base,
              COALESCE((SELECT json_agg(json_build_object('id', pv.id, 'label', pu.name || ' of ' || trim_scale(pv.conversion_factor)::text || ' ' || bu.name,
                                                          'conversion_factor', trim_scale(pv.conversion_factor)::text) ORDER BY pv.conversion_factor, pv.id)
                        FROM pack_variant pv JOIN uom_master pu ON pu.id = pv.pack_uom_id
                        WHERE pv.item_id = im.id AND pv.active), '[]'::json) AS packs
       FROM menu_recipe_line l JOIN item_master im ON im.id = l.item_id JOIN uom_master bu ON bu.id = im.base_uom_id
       WHERE l.version_id = $1 ORDER BY l.line_no`, [version.id],
    )).rows;
    const scale = scaleMicro(query.make_quantity, version.output_quantity);
    const ids = lines.map(line => line.item_id);
    const stock = access.canSeeStock && locationId !== null ? await balances(db, locationId, ids) : null;
    const rates = access.canSeeCost ? await readLineRates(db, auth.branchId, ids) : null;
    const plan: ProductionPlan = {
      version_id: version.id, version_no: version.version_no, output_quantity: version.output_quantity, scale: trimQuantity(fromMicro(scale)),
      lines: lines.map(line => {
        const planned = fromMicro(plannedMicro(line.quantity_stock_base, scale));
        const rate = rates?.get(line.item_id) ?? null;
        return {
          recipe_line_no: line.line_no, item: { id: line.item_id, code: line.code, name: line.name, base_uom: line.base_uom, is_wip: line.is_wip },
          planned_quantity_base: trimQuantity(planned), packs: line.packs,
          ...(stock ? { stock_now: stock.get(line.item_id) ?? '0' } : {}),
          ...(rates ? { rate: rate === null ? null : rateText(rate.rate), line_cost: rate === null ? null : centsText(lineCostCents(planned, rate.rate)) } : {}),
        };
      }),
    };
    // round(extra × scale, 2), half up, as the database stamps it at Finalize.
    if (access.canSeeCost) plan.extra_cost = centsText((toMicro(version.extra_cost) * scale + 5_000_000_000n) / 10_000_000_000n);
    return plan;
  }
}

/** Database refusals that slipped past the checks (races) -> the clean answers of contract 4; PRODUCTION_FIXED and the like stay 500 (a bug). */
function mapRace(error: unknown): unknown {
  if (error instanceof AppError || error instanceof ZodError) return error;
  const code = fieldOf(error, 'code');
  const message = fieldOf(error, 'message') ?? '';
  if (code === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === 'production_batch_reversal_of_key') {
    return new AppError(409, 'BATCH_ALREADY_REVERSED', 'This production was already taken back');
  }
  if (code !== RAISED) return error;
  const starts = (prefix: string) => message.startsWith(prefix);
  if (starts('ACTOR_INVALID')) return new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
  if (starts('BATCH_NOT_YOUR_KITCHEN')) return locationNotFound();
  if (starts('LOCATION_INACTIVE')) return new AppError(409, 'LOCATION_INACTIVE', 'This location is switched off');
  if (starts('ITEM_INACTIVE')) return new AppError(409, 'ITEM_INACTIVE', 'This stock item is switched off');
  if (starts('BATCH_ITEM_NOT_WIP')) return new AppError(409, 'BATCH_ITEM_NOT_WIP', 'Recipe production is for a prepared (WIP / semi-finished) item');
  if (/^BATCH_PACK_(INACTIVE|NOT_OF_ITEM|INVALID)/.test(message)) return packInvalid();
  if (starts('PRODUCTION_LOCATION_INVALID')) {
    return new AppError(409, 'PRODUCTION_LOCATION_INVALID', 'Production is recorded at a store or a kitchen (not a freezer)');
  }
  if (starts('PRODUCTION_OUTPUT_TYPE_INVALID')) return new AppError(409, 'PRODUCTION_OUTPUT_TYPE_INVALID', 'Manual production makes a raw or a prepared (WIP) item');
  if (starts('PRODUCTION_RECIPE_NOT_IN_FORCE')) {
    return new AppError(409, 'PRODUCTION_RECIPE_NOT_IN_FORCE', 'This batch recipe version is not the one in force for this item; load the plan again');
  }
  if (starts('PRODUCTION_RECIPE_LINE_INVALID')) {
    return new AppError(400, 'PRODUCTION_RECIPE_LINES_MISMATCH', 'Every line of the recipe is listed once, with its own item (0 = not used)');
  }
  if (starts('PRODUCTION_NOT_DRAFT')) return notDraft();
  if (starts('PRODUCTION_CHANGED')) return new AppError(409, 'PRODUCTION_CHANGED', 'Someone changed this draft first; load it again');
  if (starts('PRODUCTION_INPUT_IS_OUTPUT')) return new AppError(409, 'PRODUCTION_INPUT_IS_OUTPUT', 'An item made cannot also be used as an input');
  if (starts('DUPLICATE_PRODUCTION_ITEM')) {
    return new AppError(400, 'DUPLICATE_PRODUCTION_ITEM', 'Each item is written once among the items made and once among the inputs');
  }
  if (starts('PRODUCTION_OUTPUT_REQUIRED')) return new AppError(409, 'PRODUCTION_OUTPUT_REQUIRED', 'Write how much of each item was actually made');
  if (starts('PRODUCTION_SHARES_NOT_100')) return new AppError(409, 'PRODUCTION_SHARES_NOT_100', 'The cost shares of the items made must total exactly 100%');
  if (starts('PRODUCTION_INPUT_REQUIRED')) return new AppError(409, 'PRODUCTION_INPUT_REQUIRED', 'A production uses at least one input (actual above 0)');
  if (starts('PRODUCTION_NOT_FINALIZED')) return new AppError(409, 'PRODUCTION_NOT_FINALIZED', 'Only a finalized production is taken back');
  if (starts('APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY')) return approvalOnly();
  if (starts('BATCH_REVERSAL_DAY_PASSED')) {
    return new AppError(403, 'BATCH_REVERSAL_DAY_PASSED', 'Only the Owner or Manager can take back a production of an earlier day.');
  }
  if (starts('BATCH_REVERSAL_OWNER_MANAGER_ONLY')) {
    return new AppError(403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY', 'Only the Owner or Manager can take this production back.');
  }
  return error;
}
