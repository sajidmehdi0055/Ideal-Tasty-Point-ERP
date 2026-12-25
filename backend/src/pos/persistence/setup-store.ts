import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import { readLocationForDepartmentLink } from '../../inventory/application/location-read-contract.js';
import type { SellTiming } from '../domain/timing.js';
import type { SetupResult } from '../application/pos-repository.js';
import type {
  CategoryCreate, CategoryOrder, CategoryPatch, SetupCreate, SetupKind, SetupListQuery, SetupPatch, TableBulkAdd, TableBulkPatch,
} from '../domain/schemas.js';
import type {
  CategoryOrderResult, CategoryRow, CustomerGroupRow, DepartmentRow, HallRow, LinkSizesResult, ReadyNoteRow, SetupRow, TableRow, VariantRow, Versioned, WaiterRow,
} from '../domain/types.js';
import { mapRaisedPrefix } from '../../platform/pg-errors.js';
import { BOOKING_LAPSED, TABLE_HALL_JOIN, TABLE_HALL_KEYS, TABLE_ORDER } from './floor-sql.js';
import { appendMenuAudit } from './menu-audit.js';
import { menuWrite, setupWrite, Unchanged } from './menu-write.js';
import { timingJson, timingValues, toTiming } from './menu-timing.js';
import { ts } from './sql-time.js';

type Db = Pick<PoolClient, 'query'>;

const TABLE: Record<SetupKind, string> = {
  DEPARTMENT: 'pos_department', COUNTER: 'pos_counter', TABLE: 'pos_table', WAITER: 'pos_waiter', READY_NOTE: 'pos_ready_note',
  VARIANT: 'menu_variant', HALL: 'pos_hall', CUSTOMER_GROUP: 'pos_customer_group',
};
/** Mahir parity 1.5 (contract 3, 5.1) and 3.1 (D-1): the kinds with an Urdu text (`name_ur`). */
const withUrdu = (kind: SetupKind) => kind === 'READY_NOTE' || kind === 'VARIANT';
/** The kinds that are part of the menu: their writes raise the menu version (Mahir 3.1 D-2: variants too). */
const isMenuKind = (kind: SetupKind) => kind === 'DEPARTMENT' || kind === 'VARIANT';

/** Mahir parity 1.4 (contract 5.1, 5.2): an unknown or another branch's waiter (setup and order). */
export const waiterNotFound = () => new AppError(404, 'POS_WAITER_NOT_FOUND', 'Waiter not found');

const notFound: Record<SetupKind, () => AppError> = {
  DEPARTMENT: () => new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found'),
  COUNTER: () => new AppError(404, 'POS_COUNTER_NOT_FOUND', 'POS counter not found'),
  TABLE: () => new AppError(404, 'POS_TABLE_NOT_FOUND', 'Table not found'),
  WAITER: () => waiterNotFound(),
  READY_NOTE: () => new AppError(404, 'POS_READY_NOTE_NOT_FOUND', 'Ready note not found'),
  VARIANT: () => variantNotFound(),
  HALL: () => new AppError(404, 'POS_HALL_NOT_FOUND', 'Hall not found'),
  CUSTOMER_GROUP: () => new AppError(404, 'CUSTOMER_GROUP_NOT_FOUND', 'Customer group not found'),
};
const duplicate: Record<SetupKind, (existingId: string) => AppError> = {
  DEPARTMENT: existing_id => new AppError(409, 'DUPLICATE_DEPARTMENT_NAME', 'A department with this name already exists', { existing_id }),
  COUNTER: existing_id => new AppError(409, 'DUPLICATE_COUNTER_NAME', 'A POS counter with this name already exists', { existing_id }),
  TABLE: existing_id => new AppError(409, 'DUPLICATE_TABLE_NAME', 'A table with this name already exists', { existing_id }),
  WAITER: existing_id => new AppError(409, 'DUPLICATE_WAITER_NAME', 'A waiter with this name already exists', { existing_id }),
  READY_NOTE: existing_id => new AppError(409, 'DUPLICATE_READY_NOTE_NAME', 'A ready note with this text already exists', { existing_id }),
  VARIANT: existing_id => new AppError(409, 'DUPLICATE_VARIANT_NAME', 'A variant with this name already exists', { existing_id }),
  HALL: existing_id => new AppError(409, 'DUPLICATE_HALL_NAME', 'A hall with this name already exists', { existing_id }),
  CUSTOMER_GROUP: existing_id => new AppError(409, 'DUPLICATE_CUSTOMER_GROUP_NAME', 'A customer group with this name already exists', { existing_id }),
};
/** Mahir 3.1 (D-1): an unknown or another branch's variant (setup and size link). */
const variantNotFound = () => new AppError(404, 'MENU_VARIANT_NOT_FOUND', 'Variant not found');
const duplicateLetter = (existing_id: string) =>
  new AppError(409, 'DUPLICATE_VARIANT_LETTER', 'Another variant already has this letter', { existing_id });
/**
 * POS-2 (pos-2-contract.md 5.4): a department an active department screen
 * (STATION user) is linked to cannot be switched off: 409
 * DEPARTMENT_HAS_STATION_USERS with their ids. The trigger
 * pos_department_station_users is the backstop.
 */
async function checkNoStationUsers(db: Db, departmentId: string): Promise<void> {
  const users = await db.query<{ id: string }>(
    'SELECT id FROM app_user WHERE pos_department_id = $1 AND active ORDER BY id', [departmentId],
  );
  if (users.rows.length > 0) {
    throw new AppError(409, 'DEPARTMENT_HAS_STATION_USERS', 'Department screens are linked to this department; move or switch them off first',
      { user_ids: users.rows.map(row => row.id) });
  }
}

/* ---------- Mahir 9.2: halls (mahir-9.2-halls-bookings-contract.md 2, 7) ---------- */

const hallInvalid = () => new AppError(400, 'HALL_INVALID', 'This hall was not found or is switched off; choose another hall');
const hallHasTables = (tables: string[]) =>
  new AppError(409, 'HALL_HAS_TABLES', 'This hall still has active tables; move or switch them off first', { tables });
const tableHasBookings = (bookings: { id: string; starts_at: string }[]) =>
  new AppError(409, 'TABLE_HAS_BOOKINGS', 'A booking holds this table; change the booking first', { bookings });
/** The guards of migration 202612310610, when a race passed the checks below. */
const PLACE_RAISED = { HALL_INVALID: hallInvalid, HALL_HAS_TABLES: () => hallHasTables([]), TABLE_HAS_BOOKINGS: () => tableHasBookings([]) };

/** The halls exist in the branch and are active; FOR SHARE, so none is switched off before this save ends. */
async function checkHalls(db: Db, branchId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const found = await db.query('SELECT 1 FROM pos_hall WHERE branch_id = $1 AND id = ANY($2::uuid[]) AND active ORDER BY id FOR SHARE', [branchId, ids]);
  if (found.rowCount !== ids.length) throw hallInvalid();
}

/** H-2: a hall with active tables and a table held by a booking stay on (the caller holds the row's lock). */
async function checkSwitchOff(db: Db, kind: SetupKind, id: string): Promise<void> {
  if (kind === 'HALL') {
    const tables = (await db.query<{ name: string }>('SELECT name FROM pos_table WHERE hall_id = $1 AND active ORDER BY sort_order, lower(name), id', [id])).rows;
    if (tables.length > 0) throw hallHasTables(tables.map(row => row.name));
  } else if (kind === 'TABLE') {
    const bookings = (await db.query<{ id: string; starts_at: string }>(
      `SELECT b.id, ${ts('b.starts_at')} AS starts_at FROM pos_booking_table bt JOIN pos_booking b ON b.id = bt.booking_id
       WHERE bt.pos_table_id = $1 AND bt.held AND bt.hold_until > clock_timestamp() AND NOT ${BOOKING_LAPSED('clock_timestamp()')} ORDER BY b.starts_at, b.id`, [id])).rows;
    if (bookings.length > 0) throw tableHasBookings(bookings);
  }
}

/** H-5: makes `ids` the waiter's halls (links are switched, never deleted). */
async function writeWaiterHalls(client: PoolClient, branchId: string, waiterId: string, ids: readonly string[]): Promise<void> {
  await client.query('UPDATE pos_waiter_hall SET active = (hall_id = ANY($2::uuid[])) WHERE waiter_id = $1 AND active <> (hall_id = ANY($2::uuid[]))', [waiterId, ids]);
  await client.query(`INSERT INTO pos_waiter_hall (id, branch_id, waiter_id, hall_id)
    SELECT gen_random_uuid(), $1, $2, h.id FROM unnest($3::uuid[]) AS h(id) ON CONFLICT (waiter_id, hall_id) DO NOTHING`, [branchId, waiterId, ids]);
}

export const categoryNotFound = () => new AppError(404, 'MENU_CATEGORY_NOT_FOUND', 'Menu category not found');

interface SetupDbRow {
  id: string; name: string; sort_order: number; active: boolean; created_at: Date; updated_at: Date; sort_name: string;
  active_item_count?: number; name_ur?: string | null; stock_location_id?: string | null;
  letter?: string | null; items_using?: number; color?: CategoryRow['color']; customer_count?: number; timing?: SellTiming | null;
  hall_sort?: number; hall_key?: string; active_table_count?: number; hall_id?: string | null; hall_name?: string | null; seats?: number | null; halls?: WaiterRow['halls'];
}

const setupColumns = (kind: SetupKind) => `t.id, t.name, t.sort_order, t.active, t.created_at, t.updated_at, lower(t.name) AS sort_name${
  kind === 'DEPARTMENT' ? ', (SELECT count(*)::int FROM menu_item i WHERE i.department_id = t.id AND i.active) AS active_item_count, t.stock_location_id' : ''}${
  withUrdu(kind) ? ', t.name_ur' : ''}${
  // Mahir 3.1 (D-5): items using = active items (never deals) with an active size linked to the variant.
  kind === 'VARIANT' ? `, t.letter, (SELECT count(DISTINCT s.menu_item_id)::int FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id
    WHERE s.variant_id = t.id AND s.active AND i.active AND i.kind = 'ITEM') AS items_using` : ''}${
  // Mahir 9.2 (contract 7).
  kind === 'HALL' ? ', (SELECT count(*)::int FROM pos_table x WHERE x.hall_id = t.id AND x.active) AS active_table_count' : ''}${
  kind === 'TABLE' ? ', t.hall_id, (SELECT h.name FROM pos_hall h WHERE h.id = t.hall_id) AS hall_name, t.seats::int AS seats' : ''}${
  kind === 'WAITER' ? `, COALESCE((SELECT jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name) ORDER BY h.sort_order, lower(h.name), h.id)
    FROM pos_waiter_hall wh JOIN pos_hall h ON h.id = wh.hall_id WHERE wh.waiter_id = t.id AND wh.active AND h.active), '[]'::jsonb) AS halls` : ''}${
  // Mahir 9.4 (G-2): how many customers have the group, said before it is switched off.
  kind === 'CUSTOMER_GROUP' ? ', (SELECT count(*)::int FROM pos_customer c WHERE c.branch_id = t.branch_id AND c.group_id = t.id) AS customer_count' : ''}`;
const CATEGORY_COLUMNS = `t.id, t.name, t.name_ur, t.sort_order, t.active, t.color, ${timingJson('t')} AS timing, t.created_at, t.updated_at,
  lower(t.name) AS sort_name, (SELECT count(*)::int FROM menu_item i WHERE i.category_id = t.id AND i.active) AS active_item_count`;

function toSetupRow(row: SetupDbRow): SetupRow | DepartmentRow | ReadyNoteRow | VariantRow | HallRow | TableRow | WaiterRow | CustomerGroupRow {
  // Mahir 3.1 (D-1, D-5): a variant carries its Urdu name, letter and items-using count.
  if (row.letter !== undefined) {
    return {
      id: row.id, name: row.name, name_ur: row.name_ur ?? null, letter: row.letter, sort_order: row.sort_order, active: row.active,
      items_using: row.items_using ?? 0, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
    };
  }
  // Mahir 1.5 (5.1): a ready note carries its Urdu text after the name.
  if (row.name_ur !== undefined) {
    return {
      id: row.id, name: row.name, name_ur: row.name_ur, sort_order: row.sort_order, active: row.active,
      created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
    };
  }
  const base: SetupRow = {
    id: row.id, name: row.name, sort_order: row.sort_order, active: row.active,
    created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
  };
  if (row.active_table_count !== undefined) return { ...base, active_table_count: row.active_table_count };
  if (row.seats !== undefined) return { ...base, hall_id: row.hall_id ?? null, hall_name: row.hall_name ?? null, seats: row.seats };
  if (row.halls !== undefined) return { ...base, halls: row.halls };
  if (row.customer_count !== undefined) return { ...base, customer_count: row.customer_count };
  return row.active_item_count === undefined ? base
    : { ...base, active_item_count: row.active_item_count, stock_location_id: row.stock_location_id ?? null };
}

const locationNotFound = () => new AppError(404, 'LOCATION_NOT_FOUND', 'Stock location not found');
const locationInactive = () => new AppError(409, 'LOCATION_INACTIVE', 'The linked stock location is switched off; unlink it or pick another');

/**
 * RCP-1 (rcp-1-prd-0-contract.md 2.4 "Link a department", 6.2, 8.6, review
 * m-6): an existing link is not changed or cleared while a business day of
 * the branch is open (a first link may be set any time); the location is a
 * KITCHEN location of the branch, serves no other department, and is active
 * while the department is active (checked whether the department is active
 * or not, build review MINOR-1).
 * The location is read through Inventory's location read contract (FOR
 * SHARE): POS never reads a balance. Switching a linked department back on
 * needs its location active. The trigger pos_department_stock_location_check
 * is the backstop.
 */
async function checkStockLocation(db: Db, branchId: string, departmentId: string, before: DepartmentRow, next: { active: boolean; stock_location_id: string | null }) {
  const changed = next.stock_location_id !== before.stock_location_id;
  if (changed && before.stock_location_id !== null) {
    const open = await db.query("SELECT 1 FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR SHARE", [branchId]);
    if (open.rowCount) {
      throw new AppError(409, 'DEPARTMENT_LOCATION_DAY_OPEN', "A department's stock location is changed only while no business day is open; close the day first");
    }
  }
  // Build review MINOR-1: a new or changed link is checked (found, KITCHEN, free) whether the
  // department is active or not; the location must be active only for an active department
  // (a new link, or switching a linked department back on).
  if (next.stock_location_id === null) return;
  const reactivated = next.active && !before.active;
  if (!changed && !reactivated) return;
  const location = await readLocationForDepartmentLink(db, next.stock_location_id, branchId);
  if (!location) throw locationNotFound();
  if (location.location_type !== 'KITCHEN') throw new AppError(409, 'DEPARTMENT_LOCATION_NOT_KITCHEN', 'A department is linked to a KITCHEN location');
  if (next.active && !location.active) throw locationInactive();
  if (changed) {
    const taken = await db.query<{ name: string }>('SELECT name FROM pos_department WHERE stock_location_id = $1 AND id <> $2', [location.id, departmentId]);
    if (taken.rows[0]) {
      throw new AppError(409, 'DEPARTMENT_LOCATION_TAKEN', `This location already serves the department ${taken.rows[0].name}`,
        { department_name: taken.rows[0].name });
    }
  }
}

/** The link trigger's refusals reaching here (a race the checks could not see) -> the clean 409. */
export function mapLinkRace(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('code' in error)) return error;
  const message = 'message' in error ? String(error.message) : '';
  if (error.code === '23505' && 'constraint' in error && error.constraint === 'pos_department_stock_location_unique') {
    return new AppError(409, 'DEPARTMENT_LOCATION_TAKEN', 'This location already serves another department');
  }
  // The (location, branch) foreign key: a location of no branch of ours -> the same 404 as the check.
  if (error.code === '23503' && 'constraint' in error && error.constraint === 'pos_department_stock_location') return locationNotFound();
  if (error.code !== 'P0001') return error;
  if (message.startsWith('DEPARTMENT_LOCATION_DAY_OPEN')) {
    return new AppError(409, 'DEPARTMENT_LOCATION_DAY_OPEN', "A department's stock location is changed only while no business day is open; close the day first");
  }
  if (message.startsWith('DEPARTMENT_LOCATION_NOT_KITCHEN')) return new AppError(409, 'DEPARTMENT_LOCATION_NOT_KITCHEN', 'A department is linked to a KITCHEN location');
  if (message.startsWith('DEPARTMENT_LOCATION_INACTIVE')) return locationInactive();
  return error;
}

function toCategoryRow(row: SetupDbRow): CategoryRow {
  return {
    id: row.id, name: row.name, name_ur: row.name_ur ?? null, sort_order: row.sort_order, active: row.active, color: row.color ?? null,
    timing: toTiming(row.timing), active_item_count: row.active_item_count ?? 0, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString(),
  };
}

/**
 * Keyset page in (sort_order, lower(name), id) order; search on name (and name_ur when given). Tables: in TABLE_ORDER, hall by
 * hall, whose two hall keys lead the cursor.
 */
async function listOrdered(
  db: Db, table: string, columns: string, branchId: string, query: SetupListQuery, searchUrdu: boolean,
): Promise<SetupDbRow[]> {
  const tables = table === TABLE.TABLE;
  const order = tables ? TABLE_ORDER : 't.sort_order, lower(t.name), t.id';
  const values: unknown[] = [branchId, query.active ?? null, query.search ? likePattern(query.search) : null, query.limit + 1];
  const p = (value: unknown, type: string) => { values.push(value); return `$${values.length}::${type}`; };
  // Mahir 9.2: the tables of one hall, or without a hall.
  const hall = query.hall_id === undefined ? '' : query.hall_id === 'none' ? ' AND t.hall_id IS NULL' : ` AND t.hall_id = ${p(query.hall_id, 'uuid')}`;
  const types = [...(tables ? ['int', 'text'] : []), 'int', 'text', 'uuid'];
  const after = query.cursor ? ` AND (${order}) > (${query.cursor.map((value, index) => p(value, types[index]!)).join(', ')})` : '';
  const result = await db.query<SetupDbRow>(
    `SELECT ${columns}${tables ? `, ${TABLE_HALL_KEYS[0]} AS hall_sort, ${TABLE_HALL_KEYS[1]} AS hall_key` : ''}
     FROM ${table} t ${tables ? TABLE_HALL_JOIN : ''}
     WHERE t.branch_id = $1 AND ($2::boolean IS NULL OR t.active = $2)${hall}
       AND ($3::text IS NULL OR t.name ILIKE $3${searchUrdu ? ' OR t.name_ur ILIKE $3' : ''})${after}
     ORDER BY ${order}
     LIMIT $4`, values,
  );
  return result.rows;
}

const pageOf = <T>(rows: SetupDbRow[], limit: number, map: (row: SetupDbRow) => T): Page<T> =>
  toPage(rows, limit, row => [...(row.hall_sort === undefined ? [] : [row.hall_sort, row.hall_key!]), row.sort_order, row.sort_name, row.id], map);

async function readOne(db: Db, table: string, columns: string, branchId: string, id: string, lock: boolean): Promise<SetupDbRow | undefined> {
  const result = await db.query<SetupDbRow>(
    `SELECT ${columns} FROM ${table} t WHERE t.id = $1 AND t.branch_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, branchId],
  );
  return result.rows[0];
}

/** Mahir 3.1 (D-1): another variant of the branch with this letter (ignoring letter case). */
async function sameLetter(db: Db, branchId: string, letter: string, exceptId: string | null): Promise<string | null> {
  const result = await db.query<{ id: string }>(
    'SELECT id FROM menu_variant WHERE branch_id = $1 AND lower(letter) = lower($2) AND ($3::uuid IS NULL OR id <> $3)', [branchId, letter, exceptId],
  );
  return result.rows[0]?.id ?? null;
}

/**
 * Mahir 3.1 (D-4): the branch's unlinked sizes of items whose name key equals an active variant's name key, each
 * with that variant (names are unique per branch by key, so at most one). Locked when `lock` (the apply).
 */
async function sizesToLink(db: Db, branchId: string, lock: boolean): Promise<{ size_id: string; variant_id: string }[]> {
  return (await db.query<{ size_id: string; variant_id: string }>(
    `SELECT s.id AS size_id, v.id AS variant_id
     FROM menu_item_size s JOIN menu_variant v ON v.branch_id = s.branch_id AND v.active AND pos_name_key(v.name) = pos_name_key(s.name)
     WHERE s.branch_id = $1 AND s.item_kind = 'ITEM' AND s.variant_id IS NULL
     ORDER BY s.id${lock ? ' FOR UPDATE OF s' : ''}`, [branchId],
  )).rows;
}

/** Mahir 9.2: tables of the branch in the order of `ids`; locked (in id order) when `lock`. */
async function readTables(db: Db, branchId: string, ids: readonly string[], lock: boolean): Promise<TableRow[]> {
  const rows = (await db.query<SetupDbRow>(
    `SELECT ${setupColumns('TABLE')} FROM pos_table t WHERE t.branch_id = $1 AND t.id = ANY($2::uuid[]) ORDER BY t.id${lock ? ' FOR UPDATE' : ''}`, [branchId, ids])).rows;
  const byId = new Map(rows.map(row => [row.id, toSetupRow(row) as TableRow]));
  return ids.flatMap(id => byId.get(id) ?? []);
}

export async function sameName(db: Db, table: string, branchId: string, name: string, exceptId: string | null): Promise<string | null> {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM ${table} WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)`, [branchId, name, exceptId],
  );
  return result.rows[0]?.id ?? null;
}

/**
 * The one writer of a department, counter, table, waiter, ready note or variant edit (PATCH /api/pos/<kind>/:id and,
 * Mahir 3.5 D-5, an undo with `undoOf`): locks the row, checks its rules, writes it and its audit row. `menuVersion`
 * is null for the kinds outside the menu. Unchanged when equal.
 */
export async function writeSetupUpdate(client: PoolClient, auth: AuthContext, menuVersion: string | null, kind: SetupKind, id: string,
  patch: SetupPatch, undoOf: string | null = null): Promise<SetupRow | Unchanged<SetupRow>> {
  const table = TABLE[kind];
  const current = await readOne(client, table, setupColumns(kind), auth.branchId, id, true);
  if (!current) throw notFound[kind]();
  const before = toSetupRow(current);
  const beforeLocation = 'stock_location_id' in before ? before.stock_location_id : null;
  const beforeUrdu = 'name_ur' in before ? before.name_ur : null;
  const beforeLetter = 'letter' in before ? before.letter : null;
  const beforePlace = 'seats' in before ? before : { hall_id: null, seats: null };
  const beforeHalls = 'halls' in before ? before.halls.map(hall => hall.id) : [];
  const next = {
    name: patch.name ?? before.name, sort_order: patch.sort_order ?? before.sort_order, active: patch.active ?? before.active,
    stock_location_id: patch.stock_location_id === undefined ? beforeLocation : patch.stock_location_id,
    name_ur: patch.name_ur === undefined ? beforeUrdu : patch.name_ur,
    letter: patch.letter === undefined ? beforeLetter : patch.letter,
    hall_id: patch.hall_id === undefined ? beforePlace.hall_id : patch.hall_id,
    seats: patch.seats === undefined ? beforePlace.seats : patch.seats,
    hall_ids: patch.hall_ids ?? beforeHalls,
  };
  const hallsChange = next.hall_ids.length !== beforeHalls.length || next.hall_ids.some(hall => !beforeHalls.includes(hall));
  if (next.name === before.name && next.sort_order === before.sort_order && next.active === before.active
    && next.stock_location_id === beforeLocation && next.name_ur === beforeUrdu && next.letter === beforeLetter
    && next.hall_id === beforePlace.hall_id && next.seats === beforePlace.seats && !hallsChange) return new Unchanged(before);
  if (next.name !== before.name) {
    const existing = await sameName(client, table, auth.branchId, next.name, id);
    if (existing) throw duplicate[kind](existing);
  }
  if (next.letter !== null && next.letter.toLowerCase() !== beforeLetter?.toLowerCase()) {
    const taken = await sameLetter(client, auth.branchId, next.letter, id);
    if (taken) throw duplicateLetter(taken);
  }
  if (kind === 'DEPARTMENT' && before.active && !next.active) await checkNoStationUsers(client, id);
  if (before.active && !next.active) await checkSwitchOff(client, kind, id);
  if (next.hall_id !== null && (next.hall_id !== beforePlace.hall_id || (next.active && !before.active))) await checkHalls(client, auth.branchId, [next.hall_id]);
  if (kind === 'DEPARTMENT') {
    await checkStockLocation(client, auth.branchId, id, before as DepartmentRow, next);
    await client.query('UPDATE pos_department SET name = $2, sort_order = $3, active = $4, stock_location_id = $5 WHERE id = $1',
      [id, next.name, next.sort_order, next.active, next.stock_location_id]);
  } else if (kind === 'VARIANT') {
    await client.query('UPDATE menu_variant SET name = $2, name_ur = $3, letter = $4, sort_order = $5, active = $6 WHERE id = $1',
      [id, next.name, next.name_ur, next.letter, next.sort_order, next.active]);
  } else if (withUrdu(kind)) {
    await client.query(`UPDATE ${table} SET name = $2, name_ur = $3, sort_order = $4, active = $5 WHERE id = $1`,
      [id, next.name, next.name_ur, next.sort_order, next.active]);
  } else if (kind === 'TABLE') {
    await client.query('UPDATE pos_table SET name = $2, sort_order = $3, active = $4, hall_id = $5, seats = $6 WHERE id = $1',
      [id, next.name, next.sort_order, next.active, next.hall_id, next.seats]);
  } else {
    await client.query(`UPDATE ${table} SET name = $2, sort_order = $3, active = $4 WHERE id = $1`, [id, next.name, next.sort_order, next.active]);
  }
  if (hallsChange) {
    await checkHalls(client, auth.branchId, next.hall_ids);
    await writeWaiterHalls(client, auth.branchId, id, next.hall_ids);
  }
  const after = toSetupRow((await readOne(client, table, setupColumns(kind), auth.branchId, id, false))!);
  await appendMenuAudit(client, auth, { entityType: kind, entityId: id, action: 'UPDATE', menuVersion, before, after, undoOf });
  return after;
}

/** The one writer of a category edit (PATCH /menu/categories/:id; Mahir 3.5 undo with `undoOf`). Unchanged when equal. */
export async function writeCategoryUpdate(client: PoolClient, auth: AuthContext, menuVersion: string, id: string, patch: CategoryPatch,
  undoOf: string | null = null): Promise<CategoryRow | Unchanged<CategoryRow>> {
  const current = await readOne(client, 'menu_category', CATEGORY_COLUMNS, auth.branchId, id, true);
  if (!current) throw categoryNotFound();
  const before = toCategoryRow(current);
  const next = {
    name: patch.name ?? before.name, name_ur: patch.name_ur === undefined ? before.name_ur : patch.name_ur,
    sort_order: patch.sort_order ?? before.sort_order, active: patch.active ?? before.active,
    color: patch.color === undefined ? before.color : patch.color,
    timing: patch.timing === undefined ? before.timing : patch.timing,
  };
  if (next.name === before.name && next.name_ur === before.name_ur && next.sort_order === before.sort_order && next.active === before.active
    && next.color === before.color && JSON.stringify(next.timing) === JSON.stringify(before.timing)) {
    return new Unchanged(before);
  }
  if (next.name !== before.name) {
    const existing = await sameName(client, 'menu_category', auth.branchId, next.name, id);
    if (existing) throw new AppError(409, 'DUPLICATE_MENU_CATEGORY_NAME', 'A menu category with this name already exists', { existing_id: existing });
  }
  await client.query(`UPDATE menu_category SET name = $2, name_ur = $3, sort_order = $4, active = $5, color = $6,
    sell_days = $7, sell_from = $8, sell_to = $9 WHERE id = $1`,
    [id, next.name, next.name_ur, next.sort_order, next.active, next.color, ...timingValues(next.timing)]);
  const after = toCategoryRow((await readOne(client, 'menu_category', CATEGORY_COLUMNS, auth.branchId, id, false))!);
  await appendMenuAudit(client, auth, { entityType: 'CATEGORY', entityId: id, action: 'UPDATE', menuVersion, before, after, undoOf });
  return after;
}

/**
 * Departments, POS counters, tables (contract 5.4), waiters (Mahir 1.4), ready
 * notes (Mahir 1.5) and menu categories. Department and category writes raise
 * the menu version (they are part of the selling menu); counter, table, waiter
 * and ready-note writes do not.
 */
export class SetupStore {
  constructor(private readonly pool: Pool) {}

  async list(kind: SetupKind, query: SetupListQuery, auth: AuthContext): Promise<Page<SetupRow | DepartmentRow | VariantRow>> {
    const rows = await listOrdered(readerFor(this.pool), TABLE[kind], setupColumns(kind), auth.branchId, query, withUrdu(kind));
    return pageOf(rows, query.limit, toSetupRow);
  }

  async create(kind: SetupKind, input: SetupCreate, auth: AuthContext): Promise<SetupResult> {
    const table = TABLE[kind];
    const write = async (client: PoolClient, menuVersion: string | null) => {
      const existing = await sameName(client, table, auth.branchId, input.name, null);
      if (existing) throw duplicate[kind](existing);
      const id = randomUUID();
      if (kind === 'VARIANT') {
        if (input.letter) {
          const taken = await sameLetter(client, auth.branchId, input.letter, null);
          if (taken) throw duplicateLetter(taken);
        }
        await client.query('INSERT INTO menu_variant (id, branch_id, name, name_ur, letter, sort_order) VALUES ($1, $2, $3, $4, $5, $6)',
          [id, auth.branchId, input.name, input.name_ur ?? null, input.letter ?? null, input.sort_order ?? 0]);
      } else if (withUrdu(kind)) {
        await client.query(`INSERT INTO ${table} (id, branch_id, name, name_ur, sort_order) VALUES ($1, $2, $3, $4, $5)`,
          [id, auth.branchId, input.name, input.name_ur ?? null, input.sort_order ?? 0]);
      } else if (kind === 'TABLE') {
        if (input.hall_id) await checkHalls(client, auth.branchId, [input.hall_id]);
        await client.query('INSERT INTO pos_table (id, branch_id, name, sort_order, hall_id, seats) VALUES ($1, $2, $3, $4, $5, $6)',
          [id, auth.branchId, input.name, input.sort_order ?? 0, input.hall_id ?? null, input.seats ?? null]);
      } else {
        await client.query(`INSERT INTO ${table} (id, branch_id, name, sort_order) VALUES ($1, $2, $3, $4)`,
          [id, auth.branchId, input.name, input.sort_order ?? 0]);
      }
      const row = toSetupRow((await readOne(client, table, setupColumns(kind), auth.branchId, id, false))!);
      await appendMenuAudit(client, auth, { entityType: kind, entityId: id, action: 'CREATE', menuVersion, before: null, after: row });
      return row;
    };
    if (isMenuKind(kind)) return menuWrite(this.pool, auth, write);
    return this.setupWrite(kind, input.name, auth, client => write(client, null));
  }

  async update(kind: SetupKind, id: string, patch: SetupPatch, auth: AuthContext): Promise<SetupResult> {
    const write = (client: PoolClient, menuVersion: string | null) => writeSetupUpdate(client, auth, menuVersion, kind, id, patch);
    if (kind === 'VARIANT') return menuWrite(this.pool, auth, write);
    if (kind === 'DEPARTMENT') {
      try {
        return await menuWrite(this.pool, auth, write);
      } catch (error) {
        throw mapLinkRace(error);
      }
    }
    return this.setupWrite(kind, patch.name ?? null, auth, client => write(client, null));
  }

  /** Counter / table writes: a name race lost on the unique index answers DUPLICATE_* with the winner's id. */
  private async setupWrite(
    kind: SetupKind, name: string | null, auth: AuthContext, work: (client: PoolClient) => Promise<SetupRow | Unchanged<SetupRow>>,
  ): Promise<SetupResult> {
    try {
      return { value: await setupWrite(this.pool, work), menuVersion: null };
    } catch (error) {
      if (error instanceof AppError && error.status === 409 && error.details?.existing_id === undefined && name !== null) {
        const existing = await sameName(this.pool, TABLE[kind], auth.branchId, name, null);
        if (error.code.startsWith('DUPLICATE_') && existing) throw duplicate[kind](existing);
      }
      throw mapRaisedPrefix(error, PLACE_RAISED);
    }
  }

  /** Mahir 9.2 (H-3): "<prefix> <n>" for every number, after the hall's last table; all or nothing, taken names are listed. */
  async addTables(input: TableBulkAdd, auth: AuthContext): Promise<{ items: SetupRow[] }> {
    const names = Array.from({ length: input.to - input.from + 1 }, (_, index) => `${input.prefix} ${input.from + index}`);
    const takenNames = async (db: Db) => {
      const taken = (await db.query<{ name: string }>(
        `SELECT n.name FROM unnest($2::text[]) WITH ORDINALITY AS n(name, ord)
         WHERE EXISTS (SELECT 1 FROM pos_table t WHERE t.branch_id = $1 AND pos_name_key(t.name) = pos_name_key(n.name)) ORDER BY n.ord`, [auth.branchId, names])).rows;
      return taken.length === 0 ? null
        : new AppError(409, 'DUPLICATE_TABLE_NAME', 'Some of these tables already exist; nothing was saved', { names: taken.map(row => row.name) });
    };
    try {
      return await setupWrite(this.pool, async client => {
        const taken = await takenNames(client);
        if (taken) throw taken;
        const hallId = input.hall_id ?? null;
        if (hallId !== null) await checkHalls(client, auth.branchId, [hallId]);
        const ids = names.map(() => randomUUID());
        await client.query(
          `INSERT INTO pos_table (id, branch_id, name, sort_order, hall_id, seats)
           SELECT n.id, $1, n.name, LEAST(9999, n.ord + COALESCE((SELECT max(t.sort_order) FROM pos_table t WHERE t.branch_id = $1 AND t.hall_id IS NOT DISTINCT FROM $4::uuid), 0)), $4::uuid, $5::smallint
           FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS n(id, name, ord)`, [auth.branchId, ids, names, hallId, input.seats ?? null]);
        const rows = await readTables(client, auth.branchId, ids, false);
        for (const row of rows) {
          await appendMenuAudit(client, auth, { entityType: 'TABLE', entityId: row.id, action: 'CREATE', menuVersion: null, before: null, after: row });
        }
        return { items: rows };
      });
    } catch (error) {
      // A name taken at the same moment (the unique index): the list of names as in the check.
      if (error instanceof AppError && error.code === 'DUPLICATE_TABLE_NAME' && !error.details) throw await takenNames(this.pool) ?? error;
      throw mapRaisedPrefix(error, PLACE_RAISED);
    }
  }

  /** Mahir 9.2 (H-4): hall and / or seats of the chosen tables in one save, one audit row per changed table. */
  async changeTables(input: TableBulkPatch, auth: AuthContext): Promise<{ items: SetupRow[] }> {
    try {
      return await setupWrite(this.pool, async client => {
        const before = await readTables(client, auth.branchId, input.ids, true);
        const missing = input.ids.filter(id => !before.some(row => row.id === id));
        if (missing.length > 0) throw new AppError(400, 'BOOKING_TABLE_INVALID', 'A chosen table was not found; read the list again', { table_ids: missing });
        const changed = before.filter(row => (input.hall_id !== undefined && input.hall_id !== row.hall_id) || (input.seats !== undefined && input.seats !== row.seats));
        if (changed.length === 0) return new Unchanged({ items: before });
        if (input.hall_id) await checkHalls(client, auth.branchId, [input.hall_id]);
        await client.query(`UPDATE pos_table SET hall_id = CASE WHEN $2 THEN $3::uuid ELSE hall_id END, seats = CASE WHEN $4 THEN $5::smallint ELSE seats END
          WHERE id = ANY($1::uuid[])`,
          [changed.map(row => row.id), input.hall_id !== undefined, input.hall_id ?? null, input.seats !== undefined, input.seats ?? null]);
        const items = await readTables(client, auth.branchId, input.ids, false);
        for (const row of changed) {
          await appendMenuAudit(client, auth, { entityType: 'TABLE', entityId: row.id, action: 'UPDATE', menuVersion: null, before: row, after: items.find(item => item.id === row.id)! });
        }
        return { items };
      });
    } catch (error) {
      throw mapRaisedPrefix(error, PLACE_RAISED);
    }
  }

  async listCategories(query: SetupListQuery, auth: AuthContext): Promise<Page<CategoryRow>> {
    const rows = await listOrdered(readerFor(this.pool), 'menu_category', CATEGORY_COLUMNS, auth.branchId, query, true);
    return pageOf(rows, query.limit, toCategoryRow);
  }

  async createCategory(input: CategoryCreate, auth: AuthContext): Promise<Versioned<CategoryRow>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const existing = await sameName(client, 'menu_category', auth.branchId, input.name, null);
      if (existing) throw new AppError(409, 'DUPLICATE_MENU_CATEGORY_NAME', 'A menu category with this name already exists', { existing_id: existing });
      const id = randomUUID();
      await client.query(`INSERT INTO menu_category (id, branch_id, name, name_ur, sort_order, color, sell_days, sell_from, sell_to)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, auth.branchId, input.name, input.name_ur ?? null, input.sort_order ?? 0, input.color ?? null, ...timingValues(input.timing ?? null)]);
      const row = toCategoryRow((await readOne(client, 'menu_category', CATEGORY_COLUMNS, auth.branchId, id, false))!);
      await appendMenuAudit(client, auth, { entityType: 'CATEGORY', entityId: id, action: 'CREATE', menuVersion, before: null, after: row });
      return row;
    });
  }

  async updateCategory(id: string, patch: CategoryPatch, auth: AuthContext): Promise<Versioned<CategoryRow>> {
    return menuWrite(this.pool, auth, (client, menuVersion) => writeCategoryUpdate(client, auth, menuVersion, id, patch));
  }

  /**
   * Mahir 3.1 (D-7): the drag order of the Categories list. Every id must be a category of the branch (404 with
   * `ids`); the rows whose sort_order changes are written in one menu write (one version raise, one CATEGORY_ORDER
   * audit row with the old and new order of those rows). Nothing changed: nothing written, current version.
   */
  async reorderCategories(input: CategoryOrder, auth: AuthContext): Promise<Versioned<CategoryOrderResult>> {
    const ids = input.categories.map(row => row.id);
    const read = async (db: Db) => (await db.query<SetupDbRow>(
      `SELECT ${CATEGORY_COLUMNS} FROM menu_category t WHERE t.branch_id = $1 AND t.id = ANY($2::uuid[]) ORDER BY t.id FOR UPDATE`, [auth.branchId, ids],
    )).rows.map(toCategoryRow);
    const inGivenOrder = (rows: CategoryRow[]) => {
      const byId = new Map(rows.map(row => [row.id, row]));
      return { rows: ids.map(id => byId.get(id)!) };
    };
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const current = await read(client);
      const found = new Map(current.map(row => [row.id, row]));
      const missing = ids.filter(id => !found.has(id));
      if (missing.length > 0) throw new AppError(404, 'MENU_CATEGORY_NOT_FOUND', 'Menu category not found', { ids: missing });
      const moved = input.categories.filter(row => found.get(row.id)!.sort_order !== row.sort_order);
      if (moved.length === 0) return new Unchanged(inGivenOrder(current));
      await client.query(
        `UPDATE menu_category c SET sort_order = u.sort_order FROM unnest($1::uuid[], $2::int[]) AS u(id, sort_order) WHERE c.id = u.id`,
        [moved.map(row => row.id), moved.map(row => row.sort_order)],
      );
      await appendMenuAudit(client, auth, { entityType: 'CATEGORY_ORDER', entityId: null, action: 'UPDATE', menuVersion,
        before: moved.map(row => ({ id: row.id, sort_order: found.get(row.id)!.sort_order })), after: moved });
      return inGivenOrder(await read(client));
    });
  }

  /** Mahir 3.1 (D-4): how many unlinked item sizes "Link sizes by name" would link now. */
  async previewLinkSizes(auth: AuthContext): Promise<LinkSizesResult> {
    return { count: (await sizesToLink(readerFor(this.pool), auth.branchId, false)).length };
  }

  /**
   * Mahir 3.1 (D-4): links every unlinked item size of the branch whose name matches an active variant's name (by
   * name key) to that variant, in one menu write with one SIZE_LINK audit row. Names never change. Nothing to link:
   * nothing written, current version.
   */
  async linkSizes(auth: AuthContext): Promise<Versioned<LinkSizesResult>> {
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const links = await sizesToLink(client, auth.branchId, true);
      if (links.length === 0) return new Unchanged({ count: 0 });
      await client.query(
        `UPDATE menu_item_size s SET variant_id = l.variant_id FROM unnest($1::uuid[], $2::uuid[]) AS l(size_id, variant_id)
         WHERE s.id = l.size_id AND s.variant_id IS NULL`,
        [links.map(link => link.size_id), links.map(link => link.variant_id)],
      );
      await appendMenuAudit(client, auth, { entityType: 'SIZE_LINK', entityId: null, action: 'UPDATE', menuVersion,
        before: links.map(link => ({ size_id: link.size_id, variant_id: null })), after: links });
      return { count: links.length };
    });
  }
}
