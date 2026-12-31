import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import type { BillSettingsInput, ExpenseHeadCreateInput, ExpenseHeadPatchInput, MethodCreateInput, MethodPatchInput } from '../domain/pay-schemas.js';
import type { BillSettings, ExpenseHead, PaymentMethod } from '../domain/pay-types.js';
import { expenseHeadNotFound } from './shift-sql.js';
import { ts } from './sql-time.js';
import { validationError } from './pos-errors.js';
import { readBillContext } from './bill-write.js';
import { appendMoneyAudit } from './money-audit.js';
import { appendOrderAudit } from './order-write.js';

/**
 * Bill settings (tax off by default, receipt texts) and payment methods
 * (docs/engineering/pos-3-contract.md 6.9; PKQ-07, R-40, R-41).
 */
type Db = Pick<PoolClient, 'query'>;
const UNIQUE_VIOLATION = '23505';

/** Mahir 1.9 (D-7): the setup routes answer the full account_no; the service strips it for a caller without pos.bill.setup. */
const METHOD_COLUMNS = 'id, name, kind, reference_required, sort_order, active, account_last4, account_no';
const methodNotFound = () => new AppError(404, 'PAYMENT_METHOD_NOT_FOUND', 'Payment method not found');
const duplicateName = () => new AppError(409, 'DUPLICATE_PAYMENT_METHOD_NAME', 'A payment method with this name already exists');

/**
 * The starting methods of a branch (6.9 [technical]): the migration seeds every
 * branch that has users; day start seeds a branch that has no method yet
 * (ON CONFLICT DO NOTHING against a concurrent day start). A branch that
 * already has methods keeps the Owner's choices (renamed Card, ...).
 * POS-4 review fix (pos-4-contract.md 22, QA note): the system methods Cash
 * and Credit always exist — each is added whenever its kind is missing (day
 * start and before a new method is added), whatever other methods exist; Card
 * only with the very first methods of the branch (`withCard`).
 */
export async function seedPaymentMethods(client: Db, branchId: string, withCard = true): Promise<void> {
  await client.query({
    name: 'pos3-seed-methods',
    text: `INSERT INTO pos_payment_method (id, branch_id, name, kind, sort_order)
           SELECT m.id, $1, m.name, m.kind, m.sort_order
           FROM (VALUES ($2::uuid, 'Cash', 'CASH', 1), ($3::uuid, 'Card', 'CARD', 2), ($4::uuid, 'Credit (udhaar)', 'CREDIT', 9)) AS m(id, name, kind, sort_order)
           WHERE CASE m.kind WHEN 'CARD' THEN $5 AND NOT EXISTS (SELECT 1 FROM pos_payment_method x WHERE x.branch_id = $1)
                             ELSE NOT EXISTS (SELECT 1 FROM pos_payment_method x WHERE x.branch_id = $1 AND x.kind = m.kind) END
           ON CONFLICT DO NOTHING`,
    values: [branchId, randomUUID(), randomUUID(), randomUUID(), withCard],
  });
}

export async function readBillSettings(db: Db, branchId: string): Promise<BillSettings> {
  return (await readBillContext(db, branchId)).settings;
}

/** PUT (whole): audit pos_order_audit SETTING / UPDATE with before / after (6.9, 12); same values -> nothing written. */
export async function putBillSettings(pool: Pool, auth: AuthContext, input: BillSettingsInput): Promise<BillSettings> {
  return withRetriedTransaction(pool, async client => {
    await client.query({ name: 'pos3-setting-row', text: 'INSERT INTO pos_setting (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING', values: [auth.branchId] });
    await client.query({ name: 'pos3-lock-setting', text: 'SELECT 1 FROM pos_setting WHERE branch_id = $1 FOR UPDATE', values: [auth.branchId] });
    const before = await readBillSettings(client, auth.branchId);
    const after: BillSettings = { tax: input.tax, receipt_header: input.receipt_header, receipt_footer: input.receipt_footer };
    if (JSON.stringify(before) === JSON.stringify(after)) return before;
    // POS-4 (6.9, O-16): the tax does not change while unpaid bills are out with riders (their slips show the total of that moment).
    if (JSON.stringify(before.tax) !== JSON.stringify(after.tax)) {
      const out = (await client.query<{ n: number }>({
        name: 'pos4-tax-lock-count',
        text: `SELECT count(*)::int AS n FROM pos_rider_handover WHERE branch_id = $1 AND status = 'OUT' AND NOT paid_before`, values: [auth.branchId],
      })).rows[0]!.n;
      if (out > 0) {
        throw new AppError(409, 'TAX_LOCKED_RIDERS_OUT', `The tax setting cannot change while ${out} unpaid order(s) are out with riders; receive the riders' money first`, {
          count: out,
        });
      }
      const due = (await client.query<{ n: number }>({
        name: 'uic7-tax-lock-due',
        text: 'SELECT count(*)::int AS n FROM pos_order_due WHERE branch_id = $1 AND removed_at IS NULL AND pos_order_is_due(order_id)', values: [auth.branchId],
      })).rows[0]!.n;
      if (due > 0) {
        throw new AppError(409, 'TAX_LOCKED_DUE_ORDERS', `The tax setting cannot change while ${due} order(s) wait in Due orders; their amount is fixed`, { count: due });
      }
    }
    await client.query({
      name: 'pos3-update-bill-settings',
      text: `UPDATE pos_setting SET tax_mode = $2, tax_rate = $3, tax_label = $4, receipt_header = $5, receipt_footer = $6, updated_by = $7 WHERE branch_id = $1`,
      values: [auth.branchId, input.tax?.mode ?? null, input.tax?.rate ?? null, input.tax?.label ?? null, input.receipt_header, input.receipt_footer, auth.userId],
    });
    await appendOrderAudit(client, auth, { entityType: 'SETTING', entityId: null, action: 'UPDATE', before, after });
    return readBillSettings(client, auth.branchId);
  });
}

export async function listMethods(pool: Pool, branchId: string, active: boolean | undefined): Promise<PaymentMethod[]> {
  return (await readerFor(pool).query<PaymentMethod>({
    name: 'pos3-methods',
    text: `SELECT ${METHOD_COLUMNS} FROM pos_payment_method WHERE branch_id = $1 AND ($2::boolean IS NULL OR active = $2)
           ORDER BY sort_order, lower(name), id`,
    values: [branchId, active ?? null],
  })).rows;
}

async function nameTaken(db: Db, branchId: string, name: string, exceptId: string | null): Promise<boolean> {
  return ((await db.query({
    name: 'pos3-method-name-taken',
    text: 'SELECT 1 FROM pos_payment_method WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)',
    values: [branchId, name, exceptId],
  })).rowCount ?? 0) > 0;
}

async function mapDuplicateName<T>(work: () => Promise<T>, constraint = 'pos_payment_method_name_key_unique', duplicate = duplicateName): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION && 'constraint' in error
      && error.constraint === constraint) throw duplicate();
    throw error;
  }
}

export async function createMethod(pool: Pool, auth: AuthContext, input: MethodCreateInput): Promise<PaymentMethod> {
  return mapDuplicateName(() => withRetriedTransaction(pool, async client => {
    // POS-4 review fix (22): Cash and Credit first, if missing (an Owner adding JazzCash before the first day start).
    await seedPaymentMethods(client, auth.branchId, false);
    if (await nameTaken(client, auth.branchId, input.name, null)) throw duplicateName();
    const row = (await client.query<PaymentMethod>({
      name: 'pos3-insert-method',
      text: `INSERT INTO pos_payment_method (id, branch_id, name, kind, reference_required, sort_order, created_by, account_no)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${METHOD_COLUMNS}`,
      values: [randomUUID(), auth.branchId, input.name, input.kind, input.reference_required, input.sort_order ?? 0, auth.userId, input.account_no ?? null],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, { entityType: 'PAYMENT_METHOD', entityId: row.id, action: 'CREATE', before: null, after: row });
    return row;
  }));
}

export async function patchMethod(pool: Pool, auth: AuthContext, id: string, patch: MethodPatchInput): Promise<PaymentMethod> {
  return mapDuplicateName(() => withRetriedTransaction(pool, async client => {
    const before = (await client.query<PaymentMethod>({
      name: 'pos3-lock-method', text: `SELECT ${METHOD_COLUMNS} FROM pos_payment_method WHERE id = $1 AND branch_id = $2 FOR UPDATE`, values: [id, auth.branchId],
    })).rows[0];
    if (!before) throw methodNotFound();
    if (patch.reference_required === true && (before.kind === 'CASH' || before.kind === 'CREDIT')) {
      throw validationError(['reference_required'], 'only a card, online or bank method can require a reference');
    }
    // Mahir 1.9 (D-7, K-10): only a bank has an account number; its kind never changes.
    if (patch.account_no !== undefined && before.kind !== 'BANK') throw validationError(['account_no'], 'Only a bank has an account number');
    if (patch.active === false && before.kind === 'CASH') throw new AppError(409, 'CASH_METHOD_REQUIRED', 'Cash cannot be switched off: every POS takes cash');
    const next = {
      name: patch.name ?? before.name, account_no: patch.account_no ?? before.account_no ?? null, reference_required: patch.reference_required ?? before.reference_required,
      sort_order: patch.sort_order ?? before.sort_order, active: patch.active ?? before.active,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== before[key]);
    if (changed.length === 0) return before;
    if (changed.includes('name') && await nameTaken(client, auth.branchId, next.name, id)) throw duplicateName();
    const row = (await client.query<PaymentMethod>({
      name: 'pos3-update-method',
      text: `UPDATE pos_payment_method SET name = $2, reference_required = $3, sort_order = $4, active = $5, updated_by = $6, account_no = $7
             WHERE id = $1 RETURNING ${METHOD_COLUMNS}`,
      values: [id, next.name, next.reference_required, next.sort_order, next.active, auth.userId, next.account_no],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, {
      entityType: 'PAYMENT_METHOD', entityId: id, action: 'UPDATE',
      before: Object.fromEntries(changed.map(key => [key, before[key]])), after: Object.fromEntries(changed.map(key => [key, row[key]])),
    });
    return row;
  }));
}

/* ---------- Mahir 1.10 expense heads (mahir-1.10-top-bar-contract.md 6.1, D-3): the payment-methods pattern ---------- */

const HEAD_COLUMNS = `id, name, sort_order, active, ${ts('created_at')} AS created_at, ${ts('updated_at')} AS updated_at`;
const duplicateHeadName = () => new AppError(409, 'DUPLICATE_EXPENSE_HEAD_NAME', 'An expense head with this name already exists');
const HEAD_NAME_UNIQUE = 'pos_expense_head_name_key_unique';

/** Active heads (the Counter), or every head (`all`, the setup screen); order sort_order, name. */
export async function listExpenseHeads(pool: Pool, branchId: string, all: boolean): Promise<ExpenseHead[]> {
  return (await readerFor(pool).query<ExpenseHead>({
    name: 'mahir110-expense-heads',
    text: `SELECT ${HEAD_COLUMNS} FROM pos_expense_head WHERE branch_id = $1 AND ($2 OR active) ORDER BY sort_order, lower(name), id`,
    values: [branchId, all],
  })).rows;
}

async function headNameTaken(db: Db, branchId: string, name: string, exceptId: string | null): Promise<boolean> {
  return ((await db.query({
    name: 'mahir110-head-name-taken',
    text: 'SELECT 1 FROM pos_expense_head WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)',
    values: [branchId, name, exceptId],
  })).rowCount ?? 0) > 0;
}

/** POST: audit EXPENSE_HEAD / CREATE; the same name in the branch (pos_name_key) -> 409. */
export async function createExpenseHead(pool: Pool, auth: AuthContext, input: ExpenseHeadCreateInput): Promise<ExpenseHead> {
  return mapDuplicateName(() => withRetriedTransaction(pool, async client => {
    if (await headNameTaken(client, auth.branchId, input.name, null)) throw duplicateHeadName();
    const row = (await client.query<ExpenseHead>({
      name: 'mahir110-insert-head',
      text: `INSERT INTO pos_expense_head (id, branch_id, name, sort_order, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING ${HEAD_COLUMNS}`,
      values: [randomUUID(), auth.branchId, input.name, input.sort_order ?? 0, auth.userId],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, { entityType: 'EXPENSE_HEAD', entityId: row.id, action: 'CREATE', before: null, after: row });
    return row;
  }), HEAD_NAME_UNIQUE, duplicateHeadName);
}

/** PATCH: rename, reorder, switch off / on (never deleted); audit EXPENSE_HEAD / UPDATE with the changed fields; no change -> nothing written. */
export async function patchExpenseHead(pool: Pool, auth: AuthContext, id: string, patch: ExpenseHeadPatchInput): Promise<ExpenseHead> {
  return mapDuplicateName(() => withRetriedTransaction(pool, async client => {
    const before = (await client.query<ExpenseHead>({
      name: 'mahir110-lock-head', text: `SELECT ${HEAD_COLUMNS} FROM pos_expense_head WHERE id = $1 AND branch_id = $2 FOR UPDATE`, values: [id, auth.branchId],
    })).rows[0];
    if (!before) throw expenseHeadNotFound();
    const next = { name: patch.name ?? before.name, sort_order: patch.sort_order ?? before.sort_order, active: patch.active ?? before.active };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== before[key]);
    if (changed.length === 0) return before;
    if (changed.includes('name') && await headNameTaken(client, auth.branchId, next.name, id)) throw duplicateHeadName();
    const row = (await client.query<ExpenseHead>({
      name: 'mahir110-update-head',
      text: `UPDATE pos_expense_head SET name = $2, sort_order = $3, active = $4, updated_by = $5 WHERE id = $1 RETURNING ${HEAD_COLUMNS}`,
      values: [id, next.name, next.sort_order, next.active, auth.userId],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, {
      entityType: 'EXPENSE_HEAD', entityId: id, action: 'UPDATE',
      before: Object.fromEntries(changed.map(key => [key, before[key]])), after: Object.fromEntries(changed.map(key => [key, row[key]])),
    });
    return row;
  }), HEAD_NAME_UNIQUE, duplicateHeadName);
}
