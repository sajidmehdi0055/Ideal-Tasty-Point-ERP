import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { money, signedPaisa, splitBalance } from '../domain/bill-math.js';
import type {
  CollectionInput, CustomerCreateInput, CustomerPatchInput, CustomersQuery, LedgerQuery,
} from '../domain/pay-schemas.js';
import type { Collection, CollectionReceipt, CreditRequest, CustomerRow, LedgerEntry } from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import { lockCustomer, lockOwnOpenShift, readBillContext } from './bill-write.js';
import { CREDIT_REQUEST_SELECT } from './credit-request-sql.js';
import { appendMoneyAudit, drawDocNumber } from './money-audit.js';
import { ts } from './sql-time.js';

/**
 * Customers, their credit ledger, opening balances and collections at the POS
 * (docs/engineering/pos-3-contract.md 6.8, 9.3 – 9.5; PKQ-08, PKQ-33, PKQ-34,
 * PKQ-38). The outstanding is never stored: it is the last balance_after.
 */
type Db = Pick<PoolClient, 'query'>;
const UNIQUE_VIOLATION = '23505';

export const customerNotFound = () => new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

const CUSTOMER_SELECT = `SELECT c.id, c.name, c.phone, c.credit_allowed, c.credit_limit::text AS credit_limit, c.active, c.note,
  GREATEST(b.balance, 0)::numeric(14,2)::text AS outstanding, GREATEST(-b.balance, 0)::numeric(14,2)::text AS advance,
  (CASE WHEN c.active AND c.credit_allowed THEN GREATEST(c.credit_limit - b.balance, 0) ELSE 0 END)::numeric(14,2)::text AS available_credit,
  EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.customer_id = c.id AND l.kind = 'OPENING') AS has_opening_balance,
  NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.customer_id = c.id) AS opening_balance_allowed
FROM pos_customer c
CROSS JOIN LATERAL (SELECT COALESCE((SELECT l.balance_after FROM pos_customer_ledger l WHERE l.customer_id = c.id
                                     ORDER BY l.entry_no DESC LIMIT 1), 0) AS balance) b`;

export async function readCustomerRow(db: Db, branchId: string, id: string): Promise<CustomerRow | null> {
  return (await db.query<CustomerRow>({
    name: 'pos3-customer-row', text: `${CUSTOMER_SELECT} WHERE c.id = $1 AND c.branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

export async function listCustomers(pool: Pool, branchId: string, query: CustomersQuery): Promise<Page<CustomerRow>> {
  const search = query.search ?? null;
  const digits = search !== null && /^[+0-9 -]+$/.test(search) ? search.replace(/[^0-9]/g, '') : '';
  // The start of a phone typed with its country code: +92 / 0092 / 92 are written as 0, like pos_phone_key.
  const start = digits.startsWith('0092') ? `0${digits.slice(4)}` : digits.startsWith('92') ? `0${digits.slice(2)}` : digits;
  const cursor = query.cursor ?? null;
  const rows = (await readerFor(pool).query<CustomerRow & { sort_name: string }>({
    name: 'pos3-customers',
    text: `${CUSTOMER_SELECT.replace('SELECT c.id,', 'SELECT lower(c.name) AS sort_name, c.id,')}
           WHERE c.branch_id = $1
             AND ($2::text IS NULL OR ($3::text <> '' AND (c.phone_key LIKE $10::text || '%' OR c.phone_key LIKE $3 || '%' OR c.phone_key LIKE '%' || $3))
                  OR ($3::text = '' AND c.name ILIKE $4))
             AND ($5::boolean IS NULL OR c.credit_allowed = $5) AND ($6::boolean IS NULL OR c.active = $6)
             AND ($7::text IS NULL OR (lower(c.name), c.id) > ($7::text, $8::uuid))
           ORDER BY lower(c.name), c.id LIMIT $9`,
    values: [branchId, search, digits, search === null ? null : likePattern(search), query.credit_allowed ?? null, query.active ?? null,
      cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1, start],
  })).rows;
  return toPage(rows, query.limit, row => [row.sort_name, row.id], ({ sort_name: _s, ...row }) => { void _s; return row; });
}

const LEDGER_SELECT = `SELECT l.entry_no, l.kind, l.amount::text AS amount, l.balance_after::text AS balance_after,
  b.bill_number::int AS bill_number, o.order_number::int AS order_number, k.collection_number::int AS collection_number,
  r.request_number::int AS credit_request_number, l.note, u.display_name AS created_by_name, ${ts('l.created_at')} AS created_at
FROM pos_customer_ledger l
JOIN app_user u ON u.id = l.created_by
LEFT JOIN pos_payment p ON p.id = l.payment_id
LEFT JOIN pos_bill b ON b.id = p.bill_id
LEFT JOIN pos_order o ON o.id = b.order_id
LEFT JOIN pos_credit_collection k ON k.id = l.collection_id
LEFT JOIN pos_credit_request r ON r.id = l.credit_request_id`;

export async function readLedger(db: Db, customerId: string, limit: number, beforeEntry: number | null): Promise<LedgerEntry[]> {
  return (await db.query<LedgerEntry>({
    name: 'pos3-ledger',
    text: `${LEDGER_SELECT} WHERE l.customer_id = $1 AND ($2::int IS NULL OR l.entry_no < $2) ORDER BY l.entry_no DESC LIMIT $3`,
    values: [customerId, beforeEntry, limit],
  })).rows;
}

export async function customerLedger(pool: Pool, branchId: string, id: string, query: LedgerQuery): Promise<Page<LedgerEntry>> {
  const db = readerFor(pool);
  if (!(await readCustomerRow(db, branchId, id))) throw customerNotFound();
  const rows = await readLedger(db, id, query.limit + 1, query.cursor?.[0] ?? null);
  return toPage(rows, query.limit, row => [row.entry_no], row => row);
}

export async function customerDetail(pool: Pool, branchId: string, id: string): Promise<CustomerRow & { ledger: LedgerEntry[]; pending_credit_requests: CreditRequest[] }> {
  const db = readerFor(pool);
  const row = await readCustomerRow(db, branchId, id);
  if (!row) throw customerNotFound();
  const ledger = await readLedger(db, id, 20, null);
  const pending = (await db.query<CreditRequest>({
    name: 'pos3-customer-pending-requests',
    text: `${CREDIT_REQUEST_SELECT} WHERE r.customer_id = $1 AND r.status = 'PENDING' ORDER BY r.created_at, r.id`, values: [id],
  })).rows;
  return { ...row, ledger, pending_credit_requests: pending };
}

const duplicatePhone = async (db: Db, branchId: string, existingId: string) =>
  new AppError(409, 'DUPLICATE_CUSTOMER_PHONE', 'A customer with this phone number already exists', { customer: await readCustomerRow(db, branchId, existingId) });

async function phoneOwner(db: Db, branchId: string, phone: string, exceptId: string | null): Promise<string | null> {
  return (await db.query<{ id: string }>({
    name: 'pos3-customer-phone-owner',
    text: 'SELECT id FROM pos_customer WHERE branch_id = $1 AND phone_key = pos_phone_key($2) AND ($3::uuid IS NULL OR id <> $3)',
    values: [branchId, phone, exceptId],
  })).rows[0]?.id ?? null;
}

/** A lost race on the phone index (2.2 notes) -> 409 DUPLICATE_CUSTOMER_PHONE with the existing customer. */
async function mapPhoneRace<T>(pool: Pool, branchId: string, phone: string | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (phone !== undefined && typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION
      && 'constraint' in error && error.constraint === 'pos_customer_phone_unique') {
      const owner = await phoneOwner(pool, branchId, phone, null);
      throw owner ? await duplicatePhone(pool, branchId, owner) : new AppError(409, 'DUPLICATE_CUSTOMER_PHONE', 'A customer with this phone number already exists');
    }
    throw error;
  }
}

const auditFields = (row: CustomerRow) => ({
  name: row.name, phone: row.phone, credit_allowed: row.credit_allowed, credit_limit: row.credit_limit, note: row.note, active: row.active,
});

export async function createCustomer(pool: Pool, auth: AuthContext, input: CustomerCreateInput): Promise<CustomerRow> {
  return mapPhoneRace(pool, auth.branchId, input.phone, () => withRetriedTransaction(pool, async client => {
    const owner = await phoneOwner(client, auth.branchId, input.phone, null);
    if (owner) throw await duplicatePhone(client, auth.branchId, owner);
    const id = randomUUID();
    await client.query({
      name: 'pos3-insert-customer',
      text: `INSERT INTO pos_customer (id, branch_id, name, phone, credit_allowed, credit_limit, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      values: [id, auth.branchId, input.name, input.phone, input.credit_allowed, input.credit_limit, input.note ?? null, auth.userId],
    });
    const row = (await readCustomerRow(client, auth.branchId, id))!;
    await appendMoneyAudit(client, auth, { entityType: 'CUSTOMER', entityId: id, action: 'CREATE', before: null, after: auditFields(row) });
    return row;
  }));
}

/**
 * PATCH (PKQ-33: every change recorded with before / after). Same values ->
 * nothing written. Lowering the limit below the balance or switching credit
 * off is allowed [DEFAULT 6.8]. Re-review N-2: when credit is switched off or
 * the customer deactivated while he holds an advance, the audit row carries
 * the advance of that moment; the answer (CustomerRow.advance) shows it so
 * the screen can warn that it cannot be used while credit is off (O-25).
 */
export async function updateCustomer(pool: Pool, auth: AuthContext, id: string, patch: CustomerPatchInput): Promise<CustomerRow> {
  return mapPhoneRace(pool, auth.branchId, patch.phone, () => withRetriedTransaction(pool, async client => {
    const locked = await lockCustomer(client, auth.branchId, id);
    if (!locked) throw customerNotFound();
    const before = (await readCustomerRow(client, auth.branchId, id))!;
    const next = {
      name: patch.name ?? before.name, phone: patch.phone ?? before.phone, credit_allowed: patch.credit_allowed ?? before.credit_allowed,
      credit_limit: patch.credit_limit ?? before.credit_limit, note: patch.note === undefined ? before.note : patch.note,
      active: patch.active ?? before.active,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key =>
      key === 'credit_limit' ? paisa(next.credit_limit) !== paisa(before.credit_limit) : next[key] !== before[key]);
    if (changed.length === 0) return before;
    if (changed.includes('phone')) {
      const owner = await phoneOwner(client, auth.branchId, next.phone, id);
      if (owner) throw await duplicatePhone(client, auth.branchId, owner);
    }
    await client.query({
      name: 'pos3-update-customer',
      text: `UPDATE pos_customer SET name = $2, phone = $3, credit_allowed = $4, credit_limit = $5, note = $6, active = $7, updated_by = $8 WHERE id = $1`,
      values: [id, next.name, next.phone, next.credit_allowed, next.credit_limit, next.note, next.active, auth.userId],
    });
    const after = (await readCustomerRow(client, auth.branchId, id))!;
    const creditStopped = (before.credit_allowed && !after.credit_allowed) || (before.active && !after.active);
    await appendMoneyAudit(client, auth, {
      entityType: 'CUSTOMER', entityId: id, action: 'UPDATE',
      before: Object.fromEntries(changed.map(key => [key, auditFields(before)[key]])),
      after: {
        ...Object.fromEntries(changed.map(key => [key, auditFields(after)[key]])),
        balance: locked.balance,
        ...(creditStopped && before.advance !== '0.00' ? { advance_at_change: before.advance } : {}),
      },
    });
    return after;
  }));
}

/** Opening balance (9.4): once, only as the customer's first ledger entry (review MINOR-1), with a note. */
export async function openingBalance(pool: Pool, auth: AuthContext, id: string, input: { amount: string; note: string }): Promise<CustomerRow> {
  return withRetriedTransaction(pool, async client => {
    const locked = await lockCustomer(client, auth.branchId, id);
    if (!locked) throw customerNotFound();
    const first = (await client.query<LedgerEntry>({
      name: 'pos3-ledger-first', text: `${LEDGER_SELECT} WHERE l.customer_id = $1 AND l.entry_no = 1`, values: [id],
    })).rows[0];
    if (first?.kind === 'OPENING') throw new AppError(409, 'OPENING_BALANCE_EXISTS', 'This customer already has an opening balance', { entry: first });
    if (first) {
      throw new AppError(409, 'CUSTOMER_LEDGER_STARTED', 'An opening balance can be entered only before any other entry of the customer', { first_entry: first });
    }
    const entry = (await client.query<{ entry_no: number }>({
      name: 'pos3-insert-opening',
      text: `INSERT INTO pos_customer_ledger (id, branch_id, customer_id, kind, amount, note, created_by) VALUES ($1, $2, $3, 'OPENING', $4, $5, $6)
             RETURNING entry_no`,
      values: [randomUUID(), auth.branchId, id, input.amount, input.note, auth.userId],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, {
      entityType: 'CUSTOMER', entityId: id, action: 'OPENING_BALANCE', before: null,
      after: { amount: input.amount, note: input.note, entry_no: entry.entry_no },
    });
    return (await readCustomerRow(client, auth.branchId, id))!;
  });
}

/* ---------- collections (9.3, PKQ-34, PKQ-38) ---------- */

const COLLECTION_SELECT = `SELECT k.id, k.collection_number::int AS collection_number,
  jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) AS customer,
  k.method_name, k.method_kind, k.amount::text AS amount, k.reference, k.tendered::text AS tendered, k.change_due::text AS change_due, k.note,
  u.display_name AS received_by_name, sc.name AS counter_name,
  GREATEST(l.balance_after, 0)::numeric(14,2)::text AS outstanding_after, GREATEST(-l.balance_after, 0)::numeric(14,2)::text AS advance_after,
  ${ts('k.created_at')} AS created_at
FROM pos_credit_collection k
JOIN pos_customer c ON c.id = k.customer_id
JOIN app_user u ON u.id = k.received_by
JOIN pos_shift s ON s.id = k.shift_id
JOIN pos_counter sc ON sc.id = s.pos_counter_id
JOIN pos_customer_ledger l ON l.collection_id = k.id`;

async function readCollection(db: Db, id: string): Promise<Collection> {
  return (await db.query<Collection>({ name: 'pos3-collection', text: `${COLLECTION_SELECT} WHERE k.id = $1`, values: [id] })).rows[0]!;
}

async function collectionReceipt(db: Db, branchId: string, collection: Collection): Promise<CollectionReceipt> {
  const head = (await db.query<{ receipt_header: string | null; receipt_footer: string | null; printed_at: string }>({
    name: 'pos3-collection-receipt-head',
    text: `SELECT s.receipt_header, s.receipt_footer, ${ts('clock_timestamp()')} AS printed_at FROM (SELECT 1) one
           LEFT JOIN pos_setting s ON s.branch_id = $1`,
    values: [branchId],
  })).rows[0]!;
  return {
    kind: 'COLLECTION', printed_at: head.printed_at, header: head.receipt_header ?? null, footer: head.receipt_footer ?? null,
    collection_number: collection.collection_number, customer_name: collection.customer.name, customer_phone: collection.customer.phone,
    method_name: collection.method_name, method_kind: collection.method_kind, amount: collection.amount, reference: collection.reference,
    tendered: collection.tendered, change_due: collection.change_due, note: collection.note,
    outstanding_after: collection.outstanding_after, advance_after: collection.advance_after,
    cashier_name: collection.received_by_name, counter_name: collection.counter_name, created_at: collection.created_at,
  };
}

export interface CollectAnswer { collection: Collection; receipt: CollectionReceipt; customer: CustomerRow; replay: boolean }

const issue = (path: (string | number)[], message: string) => ({ code: 'custom' as const, path, message, input: undefined });

/** 2.4 "Collection": retry identity -> open shift -> customer -> number -> collection, cash entry, ledger, audit. */
export async function collect(pool: Pool, auth: AuthContext, customerId: string, input: CollectionInput, retry: { key: string; hash: string }): Promise<CollectAnswer> {
  return withRetriedTransaction(pool, async client => {
    await client.query({
      name: 'pos3-collection-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: [`pos-collection:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ id: string; request_hash: string; customer_id: string }>({
      name: 'pos3-collection-stored',
      text: 'SELECT id, request_hash, customer_id FROM pos_credit_collection WHERE branch_id = $1 AND received_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      if (stored.request_hash !== retry.hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for another request');
      const collection = await readCollection(client, stored.id);
      return {
        collection, receipt: await collectionReceipt(client, auth.branchId, collection),
        customer: (await readCustomerRow(client, auth.branchId, stored.customer_id))!, replay: true,
      };
    }
    const context = await readBillContext(client, auth.branchId);
    const method = context.methods.get(input.method_id);
    const issues: ReturnType<typeof issue>[] = [];
    if (!method) issues.push(issue(['method_id'], 'unknown payment method'));
    else {
      if (method.kind === 'CREDIT') issues.push(issue(['method_id'], 'a collection is paid by cash, card or an online method'));
      if (method.kind === 'CASH') {
        if (input.tendered === undefined) issues.push(issue(['tendered'], 'a cash collection needs the amount given (tendered)'));
        else if (paisa(input.tendered) < paisa(input.amount)) issues.push(issue(['tendered'], 'tendered must be at least the amount'));
        else if (paisa(input.tendered) > paisa(input.amount) + 10_000_000n) issues.push(issue(['tendered'], 'tendered is more than the amount + 100000'));
        if ((input.reference ?? null) !== null) issues.push(issue(['reference'], 'only a card or online payment has a reference'));
      } else if (input.tendered !== undefined) issues.push(issue(['tendered'], 'only a cash collection has tendered'));
    }
    if (issues.length > 0) throw new z.ZodError(issues);
    // Another branch's (or an unknown) customer is "not found" before any state answer (6.1); locked below, after the shift (2.4).
    if (!(await readCustomerRow(client, auth.branchId, customerId))) throw customerNotFound();
    const shift = await lockOwnOpenShift(client, auth);
    const customer = await lockCustomer(client, auth.branchId, customerId);
    if (!customer) throw customerNotFound();
    if (!method!.active) throw new AppError(409, 'PAYMENT_METHOD_INACTIVE', `${method!.name} is switched off`, { method_ids: [method!.id] });
    const reference = input.reference ?? null;
    if (method!.reference_required && reference === null) throw new AppError(409, 'REFERENCE_REQUIRED', `${method!.name} needs a reference`, { part_index: 0 });
    const balance = signedPaisa(customer.balance);
    const outstanding = balance > 0n ? balance : 0n;
    if (paisa(input.amount) > outstanding && !(customer.active && customer.credit_allowed)) {
      throw new AppError(409, 'ADVANCE_NOT_ALLOWED', 'More than the outstanding is kept as an advance only for an active customer allowed credit', {
        outstanding: money(outstanding),
      });
    }
    const number = await drawDocNumber(client, auth.branchId, 'COLLECTION');
    const id = randomUUID();
    const tendered = method!.kind === 'CASH' ? input.tendered! : null;
    await client.query({
      name: 'pos3-insert-collection',
      text: `INSERT INTO pos_credit_collection (id, branch_id, collection_number, customer_id, shift_id, received_by, method_id, method_kind, method_name,
               amount, reference, tendered, change_due, note, request_key, request_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      values: [id, auth.branchId, number, customerId, shift.id, auth.userId, method!.id, method!.kind, method!.name, input.amount, reference,
        tendered, tendered === null ? null : money(paisa(tendered) - paisa(input.amount)), input.note ?? null, retry.key, retry.hash],
    });
    if (method!.kind === 'CASH') {
      await client.query({
        name: 'pos3-insert-collection-entry',
        text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, collection_id, created_by) VALUES ($1, $2, $3, 'COLLECTION', $4, $5, $6)`,
        values: [randomUUID(), auth.branchId, shift.id, input.amount, id, auth.userId],
      });
    }
    const balanceAfter = (await client.query<{ balance_after: string }>({
      name: 'pos3-insert-collection-ledger',
      text: `INSERT INTO pos_customer_ledger (id, branch_id, customer_id, kind, amount, collection_id, created_by)
             VALUES ($1, $2, $3, 'COLLECTION', $4, $5, $6) RETURNING balance_after::text AS balance_after`,
      values: [randomUUID(), auth.branchId, customerId, `-${input.amount}`, id, auth.userId],
    })).rows[0]!.balance_after;
    const after = splitBalance(balanceAfter);
    await appendMoneyAudit(client, auth, {
      entityType: 'COLLECTION', entityId: id, action: 'COLLECT', before: null,
      after: {
        collection_number: number, customer_id: customerId, shift_id: shift.id, method_id: method!.id, method_kind: method!.kind,
        method_name: method!.name, amount: input.amount, reference, tendered, balance_before: customer.balance, balance_after: balanceAfter,
        outstanding_after: after.outstanding, advance_after: after.advance,
      },
    });
    const collection = await readCollection(client, id);
    return {
      collection, receipt: await collectionReceipt(client, auth.branchId, collection),
      customer: (await readCustomerRow(client, auth.branchId, customerId))!, replay: false,
    };
  });
}
