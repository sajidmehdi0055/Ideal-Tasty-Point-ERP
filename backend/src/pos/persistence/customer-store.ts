import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { money, signedPaisa, splitBalance } from '../domain/bill-math.js';
import { withLabel } from '../domain/bill-tax.js';
import type { CustomerListLimits, CustomerListsOverview } from '../domain/customer-lists.js';
import type {
  BlacklistTarget, CollectionInput, CustomerCreateInput, CustomerPatchInput, CustomersFilter, CustomersQuery, LedgerQuery,
} from '../domain/pay-schemas.js';
import type {
  CustomerDays, Collection, CollectionReceipt, CreditRequest, CustomerDetail, CustomerExportRow, CustomerLevelHeld, CustomerListRow, CustomerRow, LedgerEntry,
} from '../domain/pay-types.js';
import { paisa } from '../domain/schemas.js';
import { lockCustomer, lockOwnOpenShift, readBillContext } from './bill-write.js';
import { CREDIT_REQUEST_SELECT } from './credit-request-sql.js';
import {
  listMembers, NOT_CANCELLED_WHOLE, readActiveLevels, readFigures, readHeldLevels, readLevelsOf, readListCounts, readOrderFigures, readTopSpend,
  SORT_VALUES, type ActiveLevel,
} from './customer-figures-sql.js';
import { readListLimits } from './customer-list-settings-store.js';
import { readContact, readCustomerFollowUps } from './follow-up-sql.js';
import { readCustomerDays } from './special-days-sql.js';
import { appendMoneyAudit, drawDocNumber } from './money-audit.js';
import { shareOpenDayIfAny } from './pos5-common.js';
import { ts } from './sql-time.js';

/**
 * Customers, their credit ledger, opening balances and collections at the POS
 * (docs/engineering/pos-3-contract.md 6.8, 9.3 – 9.5; PKQ-08, PKQ-33, PKQ-34,
 * PKQ-38). The outstanding is never stored: it is the last balance_after.
 */
type Db = Pick<PoolClient, 'query'>;
const UNIQUE_VIOLATION = '23505';

export const customerNotFound = () => new AppError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');

/** Mahir parity 1.2 (contract 2.1): the profile columns of a customer, shared by the Customers screen and the Counter reads. */
export const PROFILE_COLUMNS = `c.customer_type, c.alt_phone, c.landline, c.email, to_char(c.date_of_birth, 'YYYY-MM-DD') AS date_of_birth, c.city, c.ntn,
  c.blacklisted, c.blacklist_reason, (SELECT bu.display_name FROM app_user bu WHERE bu.id = c.blacklisted_by) AS blacklisted_by_name,
  ${ts('c.blacklisted_at')} AS blacklisted_at`;

/** Mahir 9.4 (G-2): the group of customer `c` as { id, name }; NULL without one or while it is switched off. */
export const ACTIVE_GROUP = `(SELECT jsonb_build_object('id', g.id, 'name', g.name) FROM pos_customer_group g WHERE g.id = c.group_id AND g.active)`;

const CUSTOMER_SELECT = `SELECT c.id, c.name, c.phone, c.credit_allowed, c.credit_limit::text AS credit_limit, c.active, c.note, c.allergy, c.preference, ${PROFILE_COLUMNS},
  c.blacklisted_by,
  GREATEST(b.balance, 0)::numeric(14,2)::text AS outstanding, GREATEST(-b.balance, 0)::numeric(14,2)::text AS advance,
  (CASE WHEN c.active AND c.credit_allowed THEN GREATEST(c.credit_limit - b.balance, 0) ELSE 0 END)::numeric(14,2)::text AS available_credit,
  EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.customer_id = c.id AND l.kind = 'OPENING') AS has_opening_balance,
  NOT EXISTS (SELECT 1 FROM pos_customer_ledger l WHERE l.customer_id = c.id) AS opening_balance_allowed,
  ${ACTIVE_GROUP} AS "group"
FROM pos_customer c
CROSS JOIN LATERAL (SELECT COALESCE((SELECT l.balance_after FROM pos_customer_ledger l WHERE l.customer_id = c.id
                                     ORDER BY l.entry_no DESC LIMIT 1), 0) AS balance) b`;

export async function readCustomerRow(db: Db, branchId: string, id: string): Promise<CustomerRow | null> {
  return (await db.query<CustomerRow>({
    name: 'pos3-customer-row', text: `${CUSTOMER_SELECT} WHERE c.id = $1 AND c.branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

/**
 * The one customer search (Customers screen list and Counter lookup, mahir-1.2 contract 3 A1): digits match the start
 * or end of the phone or the alternate phone (+92 / 0092 / 92 written as 0, like pos_phone_key); other text matches
 * the name. `at` is the number of the first of its four parameters ($at search, digits, name pattern, phone start).
 */
export function customerSearch(search: string | null, at: number): { where: string; values: (string | null)[] } {
  const digits = search !== null && /^[+0-9 -]+$/.test(search) ? search.replace(/[^0-9]/g, '') : '';
  // The start of a phone typed with its country code: +92 / 0092 / 92 are written as 0, like pos_phone_key.
  const start = digits.startsWith('0092') ? `0${digits.slice(4)}` : digits.startsWith('92') ? `0${digits.slice(2)}` : digits;
  const [q, d, name, first] = [at, at + 1, at + 2, at + 3].map(n => `$${n}`);
  const phone = (column: string) => `${column} LIKE ${first}::text || '%' OR ${column} LIKE ${d} || '%' OR ${column} LIKE '%' || ${d}`;
  return {
    where: `(${q}::text IS NULL OR (${d}::text <> '' AND (${phone('c.phone_key')} OR ${phone('c.alt_phone_key')}))
             OR (${d}::text = '' AND c.name ILIKE ${name}))`,
    values: [search, digits, search === null ? null : likePattern(search), start],
  };
}

/** L-1, G-2: `group` and `level` of the filter must be an active one of the branch. */
const groupInvalid = () => new AppError(400, 'CUSTOMER_GROUP_INVALID', 'This customer group is unknown or switched off');
const levelInvalid = () => new AppError(400, 'CUSTOMER_LEVEL_INVALID', 'This customer level is unknown or switched off');

/** Mahir 9.4 (G-2): an active group of the branch, else 400; with `share` it stays active until the caller's transaction ends. */
export async function activeGroup(db: Db, branchId: string, id: string, share = false): Promise<{ id: string; name: string }> {
  const row = (await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM pos_customer_group WHERE id = $1 AND branch_id = $2 AND active${share ? ' FOR SHARE' : ''}`, [id, branchId])).rows[0];
  if (!row) throw groupInvalid();
  return row;
}

const LAST_30_DAYS = `now() - interval '720 hours'`;
/** Contract 9.4 section 6: has ordered, but not in the last 30 days; or added in this calendar month in Karachi. */
const WHO = {
  NOT_SEEN_30: `EXISTS (SELECT 1 FROM pos_order o WHERE o.customer_id = c.id AND ${NOT_CANCELLED_WHOLE})
             AND NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.customer_id = c.id AND o.created_at >= ${LAST_30_DAYS} AND ${NOT_CANCELLED_WHOLE})`,
  NEW_THIS_MONTH: `c.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'`,
} as const;

/** The filters of the list as SQL ($1 = the branch) and their values; `name` tells one text from another (prepared statements). */
function listWhere(branchId: string, query: CustomersFilter): { name: string; where: string; values: unknown[] } {
  const search = customerSearch(query.search ?? null, 2);
  const values: unknown[] = [branchId, ...search.values, query.credit_allowed ?? null, query.active ?? null];
  const names: string[] = [];
  let where = `c.branch_id = $1 AND ${search.where} AND ($6::boolean IS NULL OR c.credit_allowed = $6) AND ($7::boolean IS NULL OR c.active = $7)`;
  const add = (name: string, sql: string) => { names.push(name); where += `\n             AND ${sql}`; };
  // Mahir 1.11 (B1, 7): the blacklist filter as a literal condition, so the list uses pos_customer_blacklisted_idx.
  if (query.blacklisted !== undefined) add(query.blacklisted ? 'blacklisted' : 'not-blacklisted', query.blacklisted ? 'c.blacklisted' : 'NOT c.blacklisted');
  if (query.group === 'none') {
    add('no-group', 'NOT EXISTS (SELECT 1 FROM pos_customer_group g WHERE g.id = c.group_id AND g.active)');
  } else if (query.group !== undefined) {
    values.push(query.group);
    add('group', `c.group_id = $${values.length}`);
  }
  if (query.who) add(query.who === 'NOT_SEEN_30' ? 'not-seen' : 'new', WHO[query.who]);
  return { name: names.join('-'), where, values };
}

/**
 * The customers of the list in its order with their sort value: by name, or by spend / orders, the largest first, then
 * id. The caller checked `group`. A level is compared by who holds it (`held`), worked out before. `after` = the cursor.
 */
async function findCustomers(db: Db, branchId: string, query: CustomersFilter, held: Map<string, CustomerLevelHeld>, after: CustomersQuery['cursor'],
  limits: CustomerListLimits | null, limit: number | null): Promise<{ id: string; sort_value: string }[]> {
  const { where: filters, values } = listWhere(branchId, query);
  const param = (value: unknown, type: string) => `$${values.push(value)}::${type}`;
  const byLevel = query.level === undefined ? '' : query.level === 'none' ? `AND c.id <> ALL(${param([...held.keys()], 'uuid[]')})`
    : `AND c.id = ANY(${param([...held].filter(([, level]) => level.id === query.level).map(([id]) => id), 'uuid[]')})`;
  // CRM-2: one automatic list. By its own spend the members carry the sort value themselves.
  const members = query.list !== undefined && limits !== null ? listMembers(query.list, limits, param) : null;
  const where = members === null ? filters
    : `${filters} AND ${query.sort === 'list_spend' ? 's.customer_id IS NOT NULL' : `c.id IN (SELECT y.customer_id FROM (${members}) y)`}`;
  if (query.sort === 'name') {
    const next = after ? `AND (lower(c.name), c.id) > (${param(after[0], 'text')}, ${param(after[1], 'uuid')})` : '';
    return (await db.query<{ id: string; sort_value: string }>(
      `SELECT c.id, lower(c.name) AS sort_value FROM pos_customer c WHERE ${where} ${byLevel} ${next}
       ORDER BY lower(c.name), c.id LIMIT ${param(limit, 'bigint')}`, values)).rows;
  }
  let next = '';
  if (after) {
    const value = param(after[1], 'numeric');
    next = `AND (COALESCE(s.v, 0) < ${value} OR (COALESCE(s.v, 0) = ${value} AND c.id > ${param(after[2], 'uuid')}))`;
  }
  return (await db.query<{ id: string; sort_value: string }>(
    `SELECT c.id, COALESCE(s.v, 0)::text AS sort_value FROM pos_customer c LEFT JOIN (${query.sort === 'list_spend' ? members! : SORT_VALUES[query.sort]}) s ON s.customer_id = c.id
     WHERE ${where} ${byLevel} ${next} ORDER BY COALESCE(s.v, 0) DESC, c.id LIMIT ${param(limit, 'bigint')}`, values)).rows;
}

/** Checks the group and level of the filter (400), then the levels: of everybody when the list is filtered by level. */
async function checkLabels(db: Db, branchId: string, query: CustomersFilter): Promise<ActiveLevel[]> {
  if (query.group !== undefined && query.group !== 'none') await activeGroup(db, branchId, query.group);
  const levels = await readActiveLevels(db, branchId);
  if (query.level !== undefined && query.level !== 'none' && !levels.some(level => level.id === query.level)) throw levelInvalid();
  return levels;
}

/**
 * The Customers screen list. By name without figures (the Pay dialog's way) it is one statement, as before Mahir 9.4;
 * else one snapshot: who is on the page first, then the rows, levels and figures of those only. `withSpend` = the
 * caller may see what a customer spent (customer.credit.manage); `withCalls` = he manages the follow-up calls (CRM-3).
 */
export async function listCustomers(pool: Pool, branchId: string, query: CustomersQuery, withSpend: boolean, withCalls: boolean): Promise<Page<CustomerListRow>> {
  if (query.sort === 'name' && query.level === undefined && query.list === undefined && !query.figures) {
    const db = readerFor(pool);
    if (query.group !== undefined && query.group !== 'none') await activeGroup(db, branchId, query.group);
    const { name, where, values } = listWhere(branchId, query);
    const at = values.length;
    const rows = (await db.query<CustomerRow & { sort_name: string }>({
      name: `mahir94-customers-${name}`,
      text: `${CUSTOMER_SELECT.replace('SELECT c.id,', 'SELECT lower(c.name) AS sort_name, c.id,')}
           WHERE ${where} AND ($${at + 1}::text IS NULL OR (lower(c.name), c.id) > ($${at + 1}::text, $${at + 2}::uuid))
           ORDER BY lower(c.name), c.id LIMIT $${at + 3}`,
      values: [...values, query.cursor?.[0] ?? null, query.cursor?.[1] ?? null, query.limit + 1],
    })).rows;
    return toPage(rows, query.limit, row => [row.sort_name, row.id], ({ sort_name: _s, ...row }) => { void _s; return row; });
  }
  return readFigures(pool, async db => {
    const levels = await checkLabels(db, branchId, query);
    const everybody = query.level === undefined ? null : await readHeldLevels(db, branchId, levels, null);
    const limits = query.list === undefined ? null : await readListLimits(db, branchId);
    const found = await findCustomers(db, branchId, query, everybody ?? new Map(), query.cursor, limits, query.limit + 1);
    const page = toPage(found, query.limit, row => (query.sort === 'name' ? [row.sort_value, row.id] : [query.sort, row.sort_value, row.id]), row => row.id);
    const rows = new Map((await db.query<CustomerRow>({
      name: 'mahir94-customer-rows', text: `${CUSTOMER_SELECT} WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])`, values: [branchId, page.rows],
    })).rows.map(row => [row.id, row]));
    if (!query.figures) return { ...page, rows: page.rows.map(id => rows.get(id)!) };
    const held = everybody ?? await readHeldLevels(db, branchId, levels, page.rows);
    const figures = await readOrderFigures(db, branchId, page.rows, withSpend);
    const listSpend = query.list === 'TOP' && withSpend ? await readTopSpend(db, branchId, limits!, page.rows) : null;
    const calls = query.list !== undefined && withCalls ? await readCustomerFollowUps(db, branchId, page.rows) : null;
    return {
      ...page,
      rows: page.rows.map(id => {
        const level = held.get(id);
        return {
          ...rows.get(id)!, level: level ? { id: level.id, name: level.name, colour: level.colour } : null,
          figures: { ...figures(id), ...(listSpend ? { list_spend: listSpend(id) } : {}) },
          ...(calls ? { follow_up: calls.get(id)! } : {}),
        };
      }),
    };
  });
}

/** CRM-2: the limits and how many customers are on each list, on one snapshot. */
export async function customerListsOverview(pool: Pool, branchId: string, withComplaints: boolean): Promise<CustomerListsOverview> {
  return readFigures(pool, async db => {
    const limits = await readListLimits(db, branchId);
    return { limits, counts: await readListCounts(db, branchId, limits, withComplaints) };
  });
}

/** Mahir 9.4: the rows of the CSV: the list with the same filters and sort, all of it, on one snapshot. */
export async function exportCustomers(pool: Pool, branchId: string, query: CustomersFilter): Promise<CustomerExportRow[]> {
  return readFigures(pool, async db => {
    const levels = await checkLabels(db, branchId, query);
    const held = await readHeldLevels(db, branchId, levels, null);
    const limits = query.list === undefined ? null : await readListLimits(db, branchId);
    const found = await findCustomers(db, branchId, query, held, undefined, limits, null);
    const figures = await readOrderFigures(db, branchId, null, true);
    const listSpend = query.list === 'TOP' ? await readTopSpend(db, branchId, limits!, found.map(row => row.id)) : null;
    const rows = new Map((await db.query<Pick<CustomerExportRow, 'name' | 'phone' | 'customer_type' | 'group_name' | 'created_at' | 'active'> & { id: string }>(
      `SELECT c.id, c.name, c.phone, c.customer_type, g.name AS group_name, ${ts('c.created_at')} AS created_at, c.active
       FROM pos_customer c LEFT JOIN pos_customer_group g ON g.id = c.group_id AND g.active WHERE c.branch_id = $1`, [branchId])).rows.map(row => [row.id, row]));
    return found.map(({ id }) => {
      const { order_count, last_order_at, spend } = figures(id);
      return { ...rows.get(id)!, level_name: held.get(id)?.name ?? null, order_count, last_order_at, spend: spend ?? null,
        ...(listSpend ? { spend_in_period: listSpend(id) } : {}) };
    });
  });
}

type LedgerDb = Omit<LedgerEntry, 'bill_label'> & { bill_mark: string | null };
const LEDGER_SELECT = `SELECT l.entry_no, l.kind, l.amount::text AS amount, l.balance_after::text AS balance_after,
  b.bill_number::int AS bill_number, b.bill_mark, o.order_number::int AS order_number, k.collection_number::int AS collection_number,
  r.request_number::int AS credit_request_number, l.note, u.display_name AS created_by_name, ${ts('l.created_at')} AS created_at
FROM pos_customer_ledger l
JOIN app_user u ON u.id = l.created_by
LEFT JOIN pos_payment p ON p.id = l.payment_id
LEFT JOIN pos_bill b ON b.id = p.bill_id
LEFT JOIN pos_order o ON o.id = b.order_id
LEFT JOIN pos_credit_collection k ON k.id = l.collection_id
LEFT JOIN pos_credit_request r ON r.id = l.credit_request_id`;

export async function readLedger(db: Db, customerId: string, limit: number, beforeEntry: number | null): Promise<LedgerEntry[]> {
  return (await db.query<LedgerDb>({
    name: 'pos3-ledger',
    text: `${LEDGER_SELECT} WHERE l.customer_id = $1 AND ($2::int IS NULL OR l.entry_no < $2) ORDER BY l.entry_no DESC LIMIT $3`,
    values: [customerId, beforeEntry, limit],
  })).rows.map(withLabel);
}

export async function customerLedger(pool: Pool, branchId: string, id: string, query: LedgerQuery): Promise<Page<LedgerEntry>> {
  const db = readerFor(pool);
  if (!(await readCustomerRow(db, branchId, id))) throw customerNotFound();
  const rows = await readLedger(db, id, query.limit + 1, query.cursor?.[0] ?? null);
  return toPage(rows, query.limit, row => [row.entry_no], row => row);
}

export async function customerDetail(pool: Pool, branchId: string, id: string, withSpend: boolean, withCalls: boolean): Promise<CustomerDetail> {
  const db = readerFor(pool);
  const row = await readCustomerRow(db, branchId, id);
  if (!row) throw customerNotFound();
  const ledger = await readLedger(db, id, 20, null);
  const pending = (await db.query<CreditRequest>({
    name: 'pos3-customer-pending-requests',
    text: `${CREDIT_REQUEST_SELECT} WHERE r.customer_id = $1 AND r.status = 'PENDING' ORDER BY r.created_at, r.id`, values: [id],
  })).rows;
  const labels = await readFigures(pool, async read => ({
    level: (await readLevelsOf(read, branchId, [id])).get(id) ?? null, figures: (await readOrderFigures(read, branchId, [id], withSpend))(id),
  }));
  const { no_contact, open_call } = await readContact(db, branchId, id);
  const { birthday, special_days } = await readCustomerDays(db, id);
  return { ...row, ledger, pending_credit_requests: pending, ...labels, no_contact, birthday, ...(withCalls ? { open_call, special_days } : {}) };
}

/** Reads the existing customer a 409 DUPLICATE_CUSTOMER_PHONE carries (the Counter routes pass their own, credit-free reader). */
export type CustomerReader = (db: Db, branchId: string, id: string) => Promise<unknown>;

export const duplicatePhone = async (db: Db, branchId: string, existingId: string, reader: CustomerReader = readCustomerRow) =>
  new AppError(409, 'DUPLICATE_CUSTOMER_PHONE', 'A customer with this phone number already exists', { customer: await reader(db, branchId, existingId) });

export async function phoneOwner(db: Db, branchId: string, phone: string, exceptId: string | null): Promise<string | null> {
  return (await db.query<{ id: string }>({
    name: 'pos3-customer-phone-owner',
    text: 'SELECT id FROM pos_customer WHERE branch_id = $1 AND phone_key = pos_phone_key($2) AND ($3::uuid IS NULL OR id <> $3)',
    values: [branchId, phone, exceptId],
  })).rows[0]?.id ?? null;
}

/** A lost race on the phone index (2.2 notes) -> 409 DUPLICATE_CUSTOMER_PHONE with the existing customer. */
export async function mapPhoneRace<T>(pool: Pool, branchId: string, phone: string | undefined, work: () => Promise<T>,
  reader: CustomerReader = readCustomerRow): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (phone !== undefined && typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION
      && 'constraint' in error && error.constraint === 'pos_customer_phone_unique') {
      const owner = await phoneOwner(pool, branchId, phone, null);
      throw owner ? await duplicatePhone(pool, branchId, owner, reader) : new AppError(409, 'DUPLICATE_CUSTOMER_PHONE', 'A customer with this phone number already exists');
    }
    throw error;
  }
}

const auditFields = (row: CustomerRow) => ({
  name: row.name, phone: row.phone, credit_allowed: row.credit_allowed, credit_limit: row.credit_limit, note: row.note, active: row.active,
  customer_type: row.customer_type, alt_phone: row.alt_phone, landline: row.landline, email: row.email, date_of_birth: row.date_of_birth,
  city: row.city, ntn: row.ntn, blacklisted: row.blacklisted, allergy: row.allergy, preference: row.preference,
});

/** CRM-4: the four columns of the named days, in the order of the statements below. */
function dayColumns([first, second]: CustomerDays['special_days']) {
  return [first?.day ?? null, first?.name ?? null, second?.day ?? null, second?.name ?? null] as const;
}

/** Mahir 1.11 (5 B2): the 409 of a blacklisted customer; the details carry no credit field. */
export const customerBlacklisted = (customer: { id: string; name: string; blacklist_reason: string | null },
  rule: 'NO_CREDIT' | 'NO_MARKET_DELIVERY' | 'PAY_FIRST') => new AppError(409, 'CUSTOMER_BLACKLISTED', {
  NO_CREDIT: `${customer.name} is blacklisted: no credit`,
  NO_MARKET_DELIVERY: `${customer.name} is blacklisted: no Market Delivery`,
  PAY_FIRST: `${customer.name} is blacklisted: a delivery is sent paid (Pay & Send)`,
}[rule], { rule, customer_id: customer.id, blacklist_reason: customer.blacklist_reason });

/**
 * Mahir 1.11 (D-2, D-3): the one check before credit is given to a customer (Pay & Send, pay later, a credit request,
 * its approval, a Market Delivery order), on the customer locked FOR UPDATE: a blacklisted customer -> 409
 * CUSTOMER_BLACKLISTED (`rule`, NO_CREDIT unless the caller names NO_MARKET_DELIVERY), before CREDIT_NOT_ALLOWED.
 */
export async function assertCustomerMayTakeCredit(db: Db, branchId: string,
  customer: { id: string; name: string; active: boolean; credit_allowed: boolean; blacklisted: boolean; blacklist_reason: string | null },
  message: string, rule: 'NO_CREDIT' | 'NO_MARKET_DELIVERY' = 'NO_CREDIT'): Promise<void> {
  if (customer.blacklisted) throw customerBlacklisted(customer, rule);
  if (!customer.active || !customer.credit_allowed) {
    throw new AppError(409, 'CREDIT_NOT_ALLOWED', message, { customer: await readCustomerRow(db, branchId, customer.id) });
  }
}

export type { BlacklistTarget };

/**
 * Mahir 1.11 Amendment 1 (contract 13.1 E-3, E-8): a Cashier's blacklist approved by a holder of customer.credit.manage —
 * at the counter with his password (`request` null) or through the queue (the APPROVED request). `by` is the Cashier.
 */
export interface BlacklistApproval { by: string; approvedBy: string; request: { id: string; number: number } | null }

/** The waiting BLACKLIST request of a customer (locked by the caller), or null. */
export async function pendingBlacklistRequest(db: Db, customerId: string): Promise<{ id: string; requested_by: string; reason: string } | null> {
  return (await db.query<{ id: string; requested_by: string; reason: string }>({
    name: 'mahir111-pending-blacklist-request',
    text: `SELECT id, requested_by, reason FROM pos_approval_request WHERE customer_id = $1 AND kind = 'BLACKLIST' AND status = 'PENDING'`,
    values: [customerId],
  })).rows[0] ?? null;
}

/** E-6: 409 APPROVAL_PENDING with the waiting request's reference (no reason: it is for the approver and the requester). */
export async function blacklistApprovalPending(db: Db, requestId: string): Promise<AppError> {
  const ref = (await db.query({
    name: 'mahir111-blacklist-request-ref',
    text: `SELECT r.id, r.request_number::int AS request_number, r.kind, r.status, u.display_name AS requested_by_name, ${ts('r.created_at')} AS created_at
           FROM pos_approval_request r JOIN app_user u ON u.id = r.requested_by WHERE r.id = $1`,
    values: [requestId],
  })).rows[0] ?? null;
  return new AppError(409, 'APPROVAL_PENDING', 'A blacklist request of this customer is waiting for approval: a Manager or Owner decides it, or its cashier withdraws it',
    { approval_request: ref });
}

/**
 * Mahir 1.11 (D-5 – D-7, contract 5 B2): the one write of a customer's blacklist, on the caller's transaction (B2, the
 * Counter and Customers-screen add, the Customers-screen edit). Locks the customer (the lock of the order path and
 * settle, so a blacklist and an order of the same customer serialise). Set: 409 ALREADY_BLACKLISTED when he already is
 * (the reason is not edited in place); the trigger stamps the time. Remove when not blacklisted: nothing written.
 * Audit CUSTOMER / UPDATE with before / after of blacklisted, blacklist_reason, blacklisted_by. Returns whether it wrote.
 * Who may set or remove is the service's (permissions stay in the API).
 */
export async function setBlacklist(client: Db, auth: AuthContext, id: string, target: BlacklistTarget,
  reader: CustomerReader = readCustomerRow, approval: BlacklistApproval | null = null): Promise<boolean> {
  const locked = await lockCustomer(client, auth.branchId, id);
  if (!locked) throw customerNotFound();
  const before = (await client.query<{ blacklisted: boolean; blacklist_reason: string | null; blacklisted_by: string | null }>({
    name: 'mahir111-customer-blacklist', text: 'SELECT blacklisted, blacklist_reason, blacklisted_by FROM pos_customer WHERE id = $1', values: [id],
  })).rows[0]!;
  if (target.blacklisted && before.blacklisted) {
    throw new AppError(409, 'ALREADY_BLACKLISTED', `${locked.name} is already blacklisted`, { customer: await reader(client, auth.branchId, id) });
  }
  if (!target.blacklisted && !before.blacklisted) return false;
  if (target.blacklisted) {
    // Amendment 1 (E-6): while a BLACKLIST request of this customer waits, it is decided or withdrawn instead.
    const pending = await pendingBlacklistRequest(client, id);
    if (pending) throw await blacklistApprovalPending(client, pending.id);
  }
  const set = target.blacklisted;
  const after = (await client.query<{ blacklisted: boolean; blacklist_reason: string | null; blacklisted_by: string | null }>({
    name: 'mahir111-set-blacklist',
    text: `UPDATE pos_customer SET blacklisted = $2, blacklist_reason = $3, blacklisted_by = $4, updated_by = $5, blacklist_approved_by = $6,
             blacklist_request_id = $7 WHERE id = $1
           RETURNING blacklisted, blacklist_reason, blacklisted_by`,
    values: [id, set, set ? target.reason : null, set ? approval?.by ?? auth.userId : null, auth.userId, set ? approval?.approvedBy ?? null : null,
      set ? approval?.request?.id ?? null : null],
  })).rows[0]!;
  await appendMoneyAudit(client, auth, {
    entityType: 'CUSTOMER', entityId: id, action: 'UPDATE', before,
    after: approval ? { ...after, blacklist_approved_by: approval.approvedBy, approval_request_number: approval.request?.number ?? null } : after,
  });
  return true;
}

/**
 * The insert of a new customer with its CREATE audit row, on the caller's transaction (Customers screen and Counter,
 * mahir-1.2 contract 3 A2 / A8). 409 DUPLICATE_CUSTOMER_PHONE carries the existing customer read by `reader`.
 */
export async function insertCustomer(client: Db, auth: AuthContext, input: CustomerCreateInput, reader: CustomerReader = readCustomerRow): Promise<string> {
  const owner = await phoneOwner(client, auth.branchId, input.phone, null);
  if (owner) throw await duplicatePhone(client, auth.branchId, owner, reader);
  const id = randomUUID();
  await client.query({
    name: 'mahir12-insert-customer',
    text: `INSERT INTO pos_customer (id, branch_id, name, phone, credit_allowed, credit_limit, note, created_by, customer_type, alt_phone, landline,
             email, date_of_birth, city, ntn, blacklisted, allergy, preference,
             birthday, special_day_1, special_day_1_name, special_day_2, special_day_2_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
    values: [id, auth.branchId, input.name, input.phone, input.credit_allowed, input.credit_limit, input.note ?? null, auth.userId,
      input.customer_type ?? 'INDIVIDUAL', input.alt_phone ?? null, input.landline ?? null, input.email ?? null, input.date_of_birth ?? null,
      input.city ?? null, input.ntn ?? null, false, input.allergy ?? null, input.preference ?? null, input.birthday ?? null, ...dayColumns(input.special_days ?? [])],
  });
  const row = (await readCustomerRow(client, auth.branchId, id))!;
  // As stored, like the other fields.
  const { birthday, special_days } = await readCustomerDays(client, id);
  await appendMoneyAudit(client, auth, { entityType: 'CUSTOMER', entityId: id, action: 'CREATE', before: null, after: {
    ...auditFields(row), ...(birthday ? { birthday } : {}), ...(special_days.length > 0 ? { special_days } : {}),
  } });
  // Mahir 1.11 (A2 / A8): a customer added blacklisted goes through the one blacklist write (reason, by, its own audit row).
  if (input.blacklisted === true) await setBlacklist(client, auth, id, { blacklisted: true, reason: input.blacklist_reason! }, reader);
  return id;
}

export async function createCustomer(pool: Pool, auth: AuthContext, input: CustomerCreateInput): Promise<CustomerRow> {
  return mapPhoneRace(pool, auth.branchId, input.phone, () => withRetriedTransaction(pool, async client =>
    (await readCustomerRow(client, auth.branchId, await insertCustomer(client, auth, input)))!));
}

/**
 * PATCH (PKQ-33: every change recorded with before / after). Same values ->
 * nothing written. Lowering the limit below the balance or switching credit
 * off is allowed [DEFAULT 6.8]. Re-review N-2: when credit is switched off or
 * the customer deactivated while he holds an advance, the audit row carries
 * the advance of that moment; the answer (CustomerRow.advance) shows it so
 * the screen can warn that it cannot be used while credit is off (O-25).
 * CRM-6 (R-7): `activeOnly` is the refusal of a switched-off customer (the Counter's 409 CUSTOMER_INACTIVE); without it
 * a switched-off customer is edited as before.
 */
export async function updateCustomer(pool: Pool, auth: AuthContext, id: string, patch: CustomerPatchInput,
  options: { activeOnly?: (customer: { name: string }) => AppError } = {}): Promise<CustomerRow> {
  return mapPhoneRace(pool, auth.branchId, patch.phone, () => withRetriedTransaction(pool, async client => {
    const locked = await lockCustomer(client, auth.branchId, id);
    if (!locked) throw customerNotFound();
    if (options.activeOnly && !locked.active) throw options.activeOnly(locked);
    const before = (await readCustomerRow(client, auth.branchId, id))!;
    const next = {
      name: patch.name ?? before.name, phone: patch.phone ?? before.phone, credit_allowed: patch.credit_allowed ?? before.credit_allowed,
      credit_limit: patch.credit_limit ?? before.credit_limit, note: patch.note === undefined ? before.note : patch.note,
      active: patch.active ?? before.active,
      customer_type: patch.customer_type ?? before.customer_type,
      alt_phone: patch.alt_phone === undefined ? before.alt_phone : patch.alt_phone,
      landline: patch.landline === undefined ? before.landline : patch.landline,
      email: patch.email === undefined ? before.email : patch.email,
      // CRM-4 (R-3): of the two ways to write a birthday the last one written stays.
      date_of_birth: patch.date_of_birth !== undefined ? patch.date_of_birth : patch.birthday ? null : before.date_of_birth,
      city: patch.city === undefined ? before.city : patch.city,
      ntn: patch.ntn === undefined ? before.ntn : patch.ntn,
      allergy: patch.allergy === undefined ? before.allergy : patch.allergy,
      preference: patch.preference === undefined ? before.preference : patch.preference,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key =>
      key === 'credit_limit' ? paisa(next.credit_limit) !== paisa(before.credit_limit) : next[key] !== before[key]);
    const daysBefore = await readCustomerDays(client, id);
    const days = {
      birthday: patch.birthday !== undefined ? patch.birthday : patch.date_of_birth ? null : daysBefore.birthday,
      special_days: patch.special_days ?? daysBefore.special_days,
    };
    const [d1, n1, d2, n2] = dayColumns(days.special_days);
    const old = dayColumns(daysBefore.special_days);
    const changedDays = [...(days.birthday !== daysBefore.birthday ? ['birthday' as const] : []),
      ...([d1, n1, d2, n2].some((value, index) => value !== old[index]) ? ['special_days' as const] : [])];
    // Mahir 1.11 (A7): the blacklist through the one blacklist write (set with a reason, remove; its own audit row).
    const blacklistWritten = patch.blacklisted === undefined ? false : await setBlacklist(client, auth, id,
      patch.blacklisted ? { blacklisted: true, reason: patch.blacklist_reason! } : { blacklisted: false });
    if (changed.length === 0 && changedDays.length === 0) return blacklistWritten ? (await readCustomerRow(client, auth.branchId, id))! : before;
    if (changed.includes('phone')) {
      const owner = await phoneOwner(client, auth.branchId, next.phone, id);
      if (owner) throw await duplicatePhone(client, auth.branchId, owner);
    }
    await client.query({
      name: 'mahir12-update-customer',
      text: `UPDATE pos_customer SET name = $2, phone = $3, credit_allowed = $4, credit_limit = $5, note = $6, active = $7, updated_by = $8,
               customer_type = $9, alt_phone = $10, landline = $11, email = $12, date_of_birth = $13, city = $14, ntn = $15, allergy = $16, preference = $17,
               birthday = $18, special_day_1 = $19, special_day_1_name = $20, special_day_2 = $21, special_day_2_name = $22
             WHERE id = $1`,
      values: [id, next.name, next.phone, next.credit_allowed, next.credit_limit, next.note, next.active, auth.userId, next.customer_type,
        next.alt_phone, next.landline, next.email, next.date_of_birth, next.city, next.ntn, next.allergy, next.preference, days.birthday, d1, n1, d2, n2],
    });
    const after = (await readCustomerRow(client, auth.branchId, id))!;
    const daysAfter = await readCustomerDays(client, id);
    const creditStopped = (before.credit_allowed && !after.credit_allowed) || (before.active && !after.active);
    await appendMoneyAudit(client, auth, {
      entityType: 'CUSTOMER', entityId: id, action: 'UPDATE',
      before: { ...Object.fromEntries(changed.map(key => [key, auditFields(before)[key]])), ...Object.fromEntries(changedDays.map(key => [key, daysBefore[key]])) },
      after: {
        ...Object.fromEntries(changed.map(key => [key, auditFields(after)[key]])),
        ...Object.fromEntries(changedDays.map(key => [key, daysAfter[key]])),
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
    // The OPEN day before the customer and the entry's time stamp (POS-5 2.4, PKQ-359): the day close counts it, or it is after closed_at.
    await shareOpenDayIfAny(client, auth.branchId);
    const locked = await lockCustomer(client, auth.branchId, id);
    if (!locked) throw customerNotFound();
    const first = (await client.query<LedgerDb>({
      name: 'pos3-ledger-first', text: `${LEDGER_SELECT} WHERE l.customer_id = $1 AND l.entry_no = 1`, values: [id],
    })).rows.map(withLabel)[0];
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
      assertSameRequest(stored.request_hash, retry.hash);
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
      if (method.kind === 'CREDIT') issues.push(issue(['method_id'], 'a collection is paid by cash, card, an online method or a bank'));
      if (method.kind === 'CASH') {
        if (input.tendered === undefined) issues.push(issue(['tendered'], 'a cash collection needs the amount given (tendered)'));
        else if (paisa(input.tendered) < paisa(input.amount)) issues.push(issue(['tendered'], 'tendered must be at least the amount'));
        else if (paisa(input.tendered) > paisa(input.amount) + 10_000_000n) issues.push(issue(['tendered'], 'tendered is more than the amount + 100000'));
        if ((input.reference ?? null) !== null) issues.push(issue(['reference'], 'only a card, online or bank payment has a reference'));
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
