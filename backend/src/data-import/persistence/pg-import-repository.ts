import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { runInSharedTransaction } from '../../inventory/persistence/transaction.js';
import { MENU_IMPORT_SNAPSHOT_SQL } from '../../pos/persistence/menu-export-store.js';
import type { ImportBatch, ImportBatchInput, ImportRepository, ImportTransaction } from '../application/import-repository.js';
import { SNAPSHOT_PARTS, type ImportKind, type ImportSnapshot } from '../domain/kinds.js';

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/**
 * One import commit at a time (any kind, any branch). A second commit does not
 * wait for the lock (waiting would hold a pool connection and could starve the
 * API): it is refused at once with 409 IMPORT_BUSY.
 */
const IMPORT_LOCK_SQL = "SELECT pg_try_advisory_xact_lock(hashtextextended('itp:data-import', 0)) AS locked";

/** Every part ordered by id so the checksum does not depend on row order. */
const PART_QUERIES: Record<keyof ImportSnapshot, string> = {
  units: 'SELECT id, name, unit_type, active FROM uom_master ORDER BY id',
  brands: 'SELECT id, name, active FROM brand_master ORDER BY id',
  suppliers: 'SELECT id, name, active FROM supplier_master ORDER BY id',
  locations: 'SELECT id, name, location_type, parent_id, active FROM stock_location WHERE branch_id = $1 ORDER BY id',
  items: 'SELECT id, item_code, item_name, active FROM item_master WHERE branch_id = $1 ORDER BY id',
  packVariants: `SELECT pv.id, pv.item_id, pv.brand_id, pv.pack_uom_id, pv.conversion_factor::text AS conversion_factor
    FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id WHERE im.branch_id = $1 ORDER BY pv.id`,
  stockPairs: `SELECT m.item_id, m.location_id, bool_or(m.movement_type = 'OPENING') AS has_opening
    FROM stock_movement m JOIN stock_location l ON l.id = m.location_id
    WHERE l.branch_id = $1 GROUP BY m.item_id, m.location_id ORDER BY m.item_id, m.location_id`,
  // Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 3.3): what a recipe import reads.
  recipeTargets: `SELECT target_kind, target_id, menu_item_id, item_code, item_name, size_name, active
    FROM pos_menu_recipe_target WHERE branch_id = $1 ORDER BY target_id`,
  recipeItems: `SELECT im.id, im.item_code, im.item_name, im.primary_item_type, u.name AS base_uom, im.active
    FROM item_master im JOIN uom_master u ON u.id = im.base_uom_id WHERE im.branch_id = $1 ORDER BY im.id`,
  recipePacks: `SELECT pv.id, pv.item_id, u.name AS pack_unit, pv.conversion_factor::text AS conversion_factor, pv.active
    FROM pack_variant pv JOIN item_master im ON im.id = pv.item_id JOIN uom_master u ON u.id = pv.pack_uom_id
    WHERE im.branch_id = $1 ORDER BY pv.id`,
  recipeHeads: `SELECT COALESCE(r.target_id, r.wip_item_id) AS target_id, a.version_no AS active_no, p.version_no AS pending_no
    FROM menu_recipe r
    LEFT JOIN menu_recipe_version a ON a.recipe_id = r.id AND a.status = 'ACTIVE'
    LEFT JOIN menu_recipe_version p ON p.recipe_id = r.id AND p.status = 'PENDING'
    WHERE r.branch_id = $1 AND (a.id IS NOT NULL OR p.id IS NOT NULL) ORDER BY 1`,
  recipeGroups: 'SELECT id, name, active FROM recipe_group WHERE branch_id = $1 ORDER BY id',
  // Mahir 3.7 (mahir-3.7-menu-export-import-contract.md I-1): what a menu import reads, POS's own statements.
  ...MENU_IMPORT_SNAPSHOT_SQL,
};
const BRANCH_SCOPED: ReadonlySet<keyof ImportSnapshot> = new Set(['locations', 'items', 'packVariants', 'stockPairs',
  'recipeTargets', 'recipeItems', 'recipePacks', 'recipeHeads', 'recipeGroups', 'menuSizes', 'menuAddons', 'menuVariants']);

async function loadSnapshot(db: Queryable, kind: ImportKind, auth: AuthContext): Promise<ImportSnapshot> {
  const snapshot: Record<string, unknown> = {};
  for (const part of SNAPSHOT_PARTS[kind]) {
    const result = await db.query(PART_QUERIES[part], BRANCH_SCOPED.has(part) ? [auth.branchId] : []);
    snapshot[part] = result.rows;
  }
  return snapshot as ImportSnapshot;
}

type BatchRow = Omit<ImportBatch, 'created_at'> & { created_at: Date };

export class PgImportRepository implements ImportRepository {
  /** `pool` must be the pool the Inventory repositories use, so their writes join the import transaction. */
  constructor(private readonly pool: Pool) {}

  loadSnapshot(kind: ImportKind, auth: AuthContext): Promise<ImportSnapshot> {
    return loadSnapshot(this.pool, kind, auth);
  }

  inImportTransaction<T>(work: (tx: ImportTransaction) => Promise<T>): Promise<T> {
    return runInSharedTransaction(this.pool, async (client) => {
      const lock = await client.query<{ locked: boolean }>(IMPORT_LOCK_SQL);
      if (lock.rows[0]?.locked !== true) {
        throw new AppError(409, 'IMPORT_BUSY', 'Another import is running; try again in a moment');
      }
      return work({
        loadSnapshot: (kind, auth) => loadSnapshot(client, kind, auth),
        insertBatch: (batch, auth, id) => insertBatch(client, batch, auth, id),
      });
    });
  }
}

async function insertBatch(client: PoolClient, batch: ImportBatchInput, auth: AuthContext, id: string = randomUUID()): Promise<ImportBatch> {
  const result = await client.query<BatchRow>(
    `INSERT INTO import_batch (id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, actor_role)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, branch_id, kind, file_name, file_sha256, rows_total, rows_new, rows_skipped, actor_user_id, created_at`,
    [id, auth.branchId, batch.kind, batch.file_name, batch.file_sha256, batch.rows_total, batch.rows_new,
      batch.rows_skipped, auth.userId, auth.role],
  );
  const row = result.rows[0];
  if (!row) throw new Error('import_batch insert did not return a record');
  return { ...row, created_at: row.created_at.toISOString() };
}
