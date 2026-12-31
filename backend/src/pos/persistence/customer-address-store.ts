import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import type {
  AddressCreateInput, AddressPatchInput, AllergyPreferenceInput, CounterCustomerInput, CustomerLookupQuery,
} from '../domain/pay-schemas.js';
import type { CounterCustomer, CustomerAddress, CustomerHistory, CustomerOrderStats, HistoryOrder } from '../domain/pay-types.js';
import type { ApprovalRequest, ApprovalRequestRef } from '../domain/approval-types.js';
import { insertApprovalRequest } from './approval-request-write.js';
import { lockCustomer } from './bill-write.js';
import { readLevelsOf, STATS_JSON } from './customer-figures-sql.js';
import {
  ACTIVE_GROUP, blacklistApprovalPending, customerNotFound, customerSearch, insertCustomer, mapPhoneRace, pendingBlacklistRequest, PROFILE_COLUMNS, setBlacklist,
  updateCustomer, type BlacklistTarget,
} from './customer-store.js';
import { shareOpenDay } from './pos5-common.js';
import { publicRequest, readApprovalRequests } from './pos5-sql.js';
import { appendMoneyAudit } from './money-audit.js';
import { ts } from './sql-time.js';

/**
 * The Counter's customer record and address book (Mahir parity slice 1.2,
 * docs/engineering/mahir-1.2-customer-address-contract.md 2 – 3; PKQ-44, PKQ-45).
 * Branch from auth.branchId (ADR-0026); another branch's id answers 404. The
 * Counter never sees or sets a credit field here. Addresses are never deleted:
 * removed by active = false.
 */
type Db = Pick<PoolClient, 'query'>;

/** A technical cap against a runaway list, not a business rule (contract 4). */
export const MAX_ACTIVE_ADDRESSES = 20;

const addressNotFound = () => new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found');
const customerInactive = (customer: { name: string }) => new AppError(409, 'CUSTOMER_INACTIVE', `${customer.name} is switched off`);
const duplicateAddress = () => new AppError(409, 'DUPLICATE_ADDRESS', 'This customer already has this address');

const ADDRESS_JSON = `jsonb_build_object('id', a.id, 'label', a.label, 'address_text', a.address_text, 'landmark', a.landmark,
  'delivery_area_id', a.delivery_area_id, 'delivery_area_name', d.name, 'delivery_area_active', d.active, 'active', a.active,
  'created_at', ${ts('a.created_at')})`;
const ADDRESS_SELECT = `SELECT ${ADDRESS_JSON} AS address FROM pos_customer_address a LEFT JOIN pos_delivery_area d ON d.id = a.delivery_area_id`;

const COUNTER_CUSTOMER_SELECT = `SELECT c.id, c.name, c.phone, c.note, c.active, c.allergy, c.preference, ${PROFILE_COLUMNS},
  COALESCE((SELECT jsonb_agg(${ADDRESS_JSON} ORDER BY a.created_at, a.id) FROM pos_customer_address a
            LEFT JOIN pos_delivery_area d ON d.id = a.delivery_area_id WHERE a.customer_id = c.id AND a.active), '[]'::jsonb) AS addresses,
  ${STATS_JSON} AS stats, ${ACTIVE_GROUP} ->> 'name' AS group_name
FROM pos_customer c`;

/** Mahir 9.4: the level each of these customers holds now (name and colour; the Counter needs no more). */
async function withLevels(db: Db, branchId: string, rows: Omit<CounterCustomer, 'level'>[]): Promise<CounterCustomer[]> {
  const levels = await readLevelsOf(db, branchId, rows.map(row => row.id));
  return rows.map(row => {
    const level = levels.get(row.id);
    return { ...row, level: level ? { name: level.name, colour: level.colour } : null };
  });
}

export async function readCounterCustomer(db: Db, branchId: string, id: string): Promise<CounterCustomer | null> {
  const rows = (await db.query<Omit<CounterCustomer, 'level'>>({
    name: 'mahir94-counter-customer', text: `${COUNTER_CUSTOMER_SELECT} WHERE c.id = $1 AND c.branch_id = $2`, values: [id, branchId],
  })).rows;
  return (await withLevels(db, branchId, rows))[0] ?? null;
}

const LOOKUP_SEARCH = customerSearch(null, 2).where;

/** A1: active customers by phone / alternate phone or name; an exact phone match first, then by name. */
export async function lookupCustomers(pool: Pool, branchId: string, query: CustomerLookupQuery): Promise<{ items: CounterCustomer[] }> {
  const search = customerSearch(query.q, 2);
  // Three small reads (no transaction, far below the cost where JIT starts): the search box waits for this answer.
  const db = readerFor(pool);
  const items = await withLevels(db, branchId, (await db.query<Omit<CounterCustomer, 'level'>>({
    name: 'mahir94-customer-lookup',
    text: `${COUNTER_CUSTOMER_SELECT}
           WHERE c.branch_id = $1 AND c.active AND ${LOOKUP_SEARCH}
           ORDER BY ($3::text <> '' AND (c.phone_key = pos_phone_key($2) OR c.alt_phone_key = pos_phone_key($2))) DESC, lower(c.name), c.id
           LIMIT $6`,
    values: [branchId, ...search.values, query.limit],
  })).rows);
  return { items };
}

/** The customer row of this branch, locked against a concurrent address change of the same customer. */
async function lockCustomerForAddress(client: Db, branchId: string, customerId: string): Promise<{ name: string; active: boolean }> {
  const row = (await client.query<{ name: string; active: boolean }>({
    name: 'mahir12-lock-customer-address',
    text: 'SELECT name, active FROM pos_customer WHERE id = $1 AND branch_id = $2 FOR NO KEY UPDATE', values: [customerId, branchId],
  })).rows[0];
  if (!row) throw customerNotFound();
  return row;
}

/** The area of an address: of this branch (404) and active (409) when it is set or changed. */
async function checkArea(client: Db, branchId: string, areaId: string): Promise<void> {
  const area = (await client.query<{ id: string; name: string; active: boolean }>({
    name: 'mahir12-address-area', text: 'SELECT id, name, active FROM pos_delivery_area WHERE id = $1 AND branch_id = $2', values: [areaId, branchId],
  })).rows[0];
  if (!area) throw new AppError(404, 'DELIVERY_AREA_NOT_FOUND', 'Delivery area not found');
  if (!area.active) throw new AppError(409, 'DELIVERY_AREA_INACTIVE', `${area.name} is switched off; choose another area`, { delivery_area: area });
}

/** The same active address text (case-insensitive) and the cap, before the write; the unique index stays the last guard. */
async function checkRoom(client: Db, customerId: string, addressText: string, exceptId: string | null): Promise<void> {
  const found = (await client.query<{ same: boolean; active_count: number }>({
    name: 'mahir12-address-room',
    text: `SELECT bool_or(lower(address_text) = lower($2)) AS same, count(*)::int AS active_count FROM pos_customer_address
           WHERE customer_id = $1 AND active AND ($3::uuid IS NULL OR id <> $3)`,
    values: [customerId, addressText, exceptId],
  })).rows[0]!;
  if (found.same) throw duplicateAddress();
  if (found.active_count >= MAX_ACTIVE_ADDRESSES) {
    throw new AppError(409, 'ADDRESS_LIMIT', `A customer keeps at most ${MAX_ACTIVE_ADDRESSES} active addresses`, { max: MAX_ACTIVE_ADDRESSES });
  }
}

async function readAddress(db: Db, id: string): Promise<CustomerAddress> {
  return (await db.query<{ address: CustomerAddress }>({ name: 'mahir12-address', text: `${ADDRESS_SELECT} WHERE a.id = $1`, values: [id] })).rows[0]!.address;
}

const addressAudit = (customerId: string, address: CustomerAddress) => ({
  customer_id: customerId, label: address.label, address_text: address.address_text, landmark: address.landmark,
  delivery_area_id: address.delivery_area_id, active: address.active,
});

/** Inserts one address of an active customer (the row is locked by the caller) with its audit row. */
async function insertAddress(client: Db, auth: AuthContext, customerId: string, input: AddressCreateInput): Promise<CustomerAddress> {
  if (input.delivery_area_id) await checkArea(client, auth.branchId, input.delivery_area_id);
  await checkRoom(client, customerId, input.address_text, null);
  const id = randomUUID();
  await client.query({
    name: 'mahir12-insert-address',
    text: `INSERT INTO pos_customer_address (id, branch_id, customer_id, label, address_text, landmark, delivery_area_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    values: [id, auth.branchId, customerId, input.label, input.address_text, input.landmark ?? null, input.delivery_area_id ?? null, auth.userId],
  });
  const address = await readAddress(client, id);
  await appendMoneyAudit(client, auth, { entityType: 'CUSTOMER_ADDRESS', entityId: id, action: 'CREATE', before: null, after: addressAudit(customerId, address) });
  return address;
}

/** A lost race on pos_customer_address_same_unique -> 409 DUPLICATE_ADDRESS. */
async function mapAddressRace<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error) && fieldOf(error, 'constraint') === 'pos_customer_address_same_unique') throw duplicateAddress();
    throw error;
  }
}

/** Mahir 1.11 Amendment 1 (contract 13.4 A2): the reference of the BLACKLIST request raised with a Counter add. */
const requestRef = (request: ApprovalRequest): ApprovalRequestRef => ({
  id: request.id, request_number: request.request_number, kind: request.kind, status: request.status, requested_by_name: request.requested_by_name,
  created_at: request.created_at,
});

/**
 * A2: a new customer from the Counter (never credit), with an optional first address, in one transaction. Mahir 1.11
 * Amendment 1 (E-5): with the Blacklist tick, `blacklist` DIRECT (a holder of customer.credit.manage) sets it at once;
 * REQUEST (a Cashier) creates him not blacklisted and raises a BLACKLIST request in the same transaction.
 */
export async function createCounterCustomer(pool: Pool, auth: AuthContext, input: CounterCustomerInput, blacklist: 'DIRECT' | 'REQUEST'):
  Promise<CounterCustomer & { blacklist_request: ApprovalRequestRef | null }> {
  const { address, ...profile } = input;
  const asks = blacklist === 'REQUEST' && profile.blacklisted === true;
  return mapPhoneRace(pool, auth.branchId, input.phone, () => mapAddressRace(() => withRetriedTransaction(pool, async client => {
    const id = await insertCustomer(client, auth, {
      ...profile, credit_allowed: false, credit_limit: '0.00', ...(asks ? { blacklisted: false, blacklist_reason: null } : {}),
    }, readCounterCustomer);
    if (address) await insertAddress(client, auth, id, address);
    const request = asks ? await raiseBlacklistRequest(client, auth, id, profile.blacklist_reason!) : null;
    return { ...(await readCounterCustomer(client, auth.branchId, id))!, blacklist_request: request ? requestRef(request) : null };
  })), readCounterCustomer);
}

/**
 * Mahir 1.11 (B2, D-5 – D-7): set (with a reason) or remove one customer's blacklist through the one write
 * (setBlacklist); the answer and a 409 ALREADY_BLACKLISTED carry the Counter's credit-free customer. Amendment 1: a
 * Cashier's set approved at the counter carries `approvedBy` (the approver checked by Identity).
 */
export async function setCustomerBlacklist(pool: Pool, auth: AuthContext, customerId: string, target: BlacklistTarget,
  approvedBy: string | null = null): Promise<CounterCustomer> {
  return withRetriedTransaction(pool, async client => {
    await setBlacklist(client, auth, customerId, target, readCounterCustomer, approvedBy ? { by: auth.userId, approvedBy, request: null } : null);
    return (await readCounterCustomer(client, auth.branchId, customerId))!;
  });
}

/**
 * CRM-6 (crm-6-counter-kitchen-contract.md 4, R-7): a Cashier's write of the allergy and the preference of an active
 * customer, through the one customer update (its lock, statement and audit with the changed keys; same values write
 * nothing). The answer is the Counter's credit-free customer. No order changes (R-3).
 */
export async function setAllergyPreference(pool: Pool, auth: AuthContext, customerId: string, input: AllergyPreferenceInput): Promise<CounterCustomer> {
  await updateCustomer(pool, auth, customerId, input, { activeOnly: customerInactive });
  return (await readCounterCustomer(readerFor(pool), auth.branchId, customerId))!;
}

/**
 * The BLACKLIST request of a customer (the caller's transaction): the OPEN day FOR SHARE (409 NO_OPEN_DAY), the customer
 * locked (404), not blacklisted (409 ALREADY_BLACKLISTED), no request of his waiting (409 APPROVAL_PENDING), then the one
 * request write (number, row, audit REQUEST, NEED event). Contract 13.1 E-1, E-6. With `retry`, the same requester's
 * waiting request with the same reason comes back instead (B2 retry; nothing written).
 */
async function raiseBlacklistRequest(client: PoolClient, auth: AuthContext, customerId: string, reason: string, retry = false): Promise<ApprovalRequest> {
  await shareOpenDay(client, auth.branchId);
  const locked = await lockCustomer(client, auth.branchId, customerId);
  if (!locked) throw customerNotFound();
  if (locked.blacklisted) {
    throw new AppError(409, 'ALREADY_BLACKLISTED', `${locked.name} is already blacklisted`, { customer: await readCounterCustomer(client, auth.branchId, customerId) });
  }
  const pending = await pendingBlacklistRequest(client, customerId);
  if (pending && retry && pending.requested_by === auth.userId && pending.reason === reason) {
    return publicRequest((await readApprovalRequests(client, [pending.id]))[0]!);
  }
  if (pending) throw await blacklistApprovalPending(client, pending.id);
  return insertApprovalRequest(client, auth, { kind: 'BLACKLIST', customer: { id: customerId, name: locked.name }, reason });
}

/**
 * Mahir 1.11 Amendment 1 (contract 13.4 B2, E-1): a Cashier's blacklist without an approver waits for a Manager / Owner:
 * the customer is unchanged. The same requester with the same reason and his request still waiting gets that request
 * back (a retry; nothing written). A lost race on the one-waiting-per-customer index -> 409 APPROVAL_PENDING.
 */
export async function requestCustomerBlacklist(pool: Pool, auth: AuthContext, customerId: string, reason: string):
  Promise<{ approval_request: ApprovalRequest; customer: CounterCustomer }> {
  try {
    return await withRetriedTransaction(pool, async client => {
      const request = await raiseBlacklistRequest(client, auth, customerId, reason, true);
      return { approval_request: request, customer: (await readCounterCustomer(client, auth.branchId, customerId))! };
    });
  } catch (error) {
    if (isUniqueViolation(error) && fieldOf(error, 'constraint') === 'pos_approval_request_one_pending_customer') {
      const pending = await pendingBlacklistRequest(readerFor(pool), customerId);
      if (pending) throw await blacklistApprovalPending(readerFor(pool), pending.id);
    }
    throw error;
  }
}

/** A3: the active addresses of a customer of this branch, first address first. */
export async function listAddresses(pool: Pool, branchId: string, customerId: string): Promise<{ items: CustomerAddress[] }> {
  const db = readerFor(pool);
  const customer = await readCounterCustomer(db, branchId, customerId);
  if (!customer) throw customerNotFound();
  return { items: customer.addresses };
}

/** A4: one more address of an active customer. */
export async function addAddress(pool: Pool, auth: AuthContext, customerId: string, input: AddressCreateInput): Promise<CustomerAddress> {
  return mapAddressRace(() => withRetriedTransaction(pool, async client => {
    const customer = await lockCustomerForAddress(client, auth.branchId, customerId);
    if (!customer.active) throw customerInactive(customer);
    return insertAddress(client, auth, customerId, input);
  }));
}

/** A5: edit or deactivate an address (Customers screen). Same values -> nothing written. */
export async function updateAddress(pool: Pool, auth: AuthContext, customerId: string, addressId: string, patch: AddressPatchInput): Promise<CustomerAddress> {
  return mapAddressRace(() => withRetriedTransaction(pool, async client => {
    await lockCustomerForAddress(client, auth.branchId, customerId);
    const found = (await client.query<{ address: CustomerAddress }>({
      name: 'mahir12-address-of-customer', text: `${ADDRESS_SELECT} WHERE a.id = $1 AND a.customer_id = $2 AND a.branch_id = $3`,
      values: [addressId, customerId, auth.branchId],
    })).rows[0];
    if (!found) throw addressNotFound();
    const before = found.address;
    const next = {
      label: patch.label ?? before.label, address_text: patch.address_text ?? before.address_text,
      landmark: patch.landmark === undefined ? before.landmark : patch.landmark,
      delivery_area_id: patch.delivery_area_id === undefined ? before.delivery_area_id : patch.delivery_area_id,
      active: patch.active ?? before.active,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== before[key]);
    if (changed.length === 0) return before;
    if (changed.includes('delivery_area_id') && next.delivery_area_id !== null) await checkArea(client, auth.branchId, next.delivery_area_id);
    if (next.active && (changed.includes('active') || changed.includes('address_text'))) {
      if (changed.includes('active')) await checkRoom(client, customerId, next.address_text, addressId);
      else {
        const same = (await client.query<{ n: number }>({
          name: 'mahir12-address-same',
          text: `SELECT count(*)::int AS n FROM pos_customer_address WHERE customer_id = $1 AND active AND id <> $2 AND lower(address_text) = lower($3)`,
          values: [customerId, addressId, next.address_text],
        })).rows[0]!.n;
        if (same > 0) throw duplicateAddress();
      }
    }
    await client.query({
      name: 'mahir12-update-address',
      text: `UPDATE pos_customer_address SET label = $2, address_text = $3, landmark = $4, delivery_area_id = $5, active = $6, updated_by = $7
             WHERE id = $1`,
      values: [addressId, next.label, next.address_text, next.landmark, next.delivery_area_id, next.active, auth.userId],
    });
    const after = await readAddress(client, addressId);
    await appendMoneyAudit(client, auth, {
      entityType: 'CUSTOMER_ADDRESS', entityId: addressId, action: 'UPDATE',
      before: Object.fromEntries(changed.map(key => [key, before[key]])),
      after: { customer_id: customerId, ...Object.fromEntries(changed.map(key => [key, after[key]])) },
    });
    return after;
  }));
}

/** A6: stats and the last 3 orders of a customer of this branch, with their lines for "Dobara order". */
export async function customerHistory(pool: Pool, branchId: string, customerId: string): Promise<CustomerHistory> {
  const db = readerFor(pool);
  const head = (await db.query<{ stats: CustomerOrderStats }>({
    name: 'mahir12-history-stats', text: `SELECT ${STATS_JSON} AS stats FROM pos_customer c WHERE c.id = $1 AND c.branch_id = $2`,
    values: [customerId, branchId],
  })).rows[0];
  if (!head) throw customerNotFound();
  const lastOrders = (await db.query<HistoryOrder>({
    name: 'mahir13-history-orders',
    text: `SELECT o.id AS order_id, o.order_number::int AS order_number, ${ts('o.created_at')} AS created_at, o.order_type, o.order_reference,
             o.items_total::text AS items_total, o.kitchen_remark,
             EXISTS (SELECT 1 FROM pos_cancellation x WHERE x.order_id = o.id AND x.scope = 'ORDER') AS cancelled_whole,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('line_id', l.id, 'line_kind', l.line_kind, 'menu_item_id', l.menu_item_id,
                         'menu_item_size_id', l.menu_item_size_id, 'deal_part_id', l.deal_part_id, 'parent_line_id', l.parent_line_id,
                         'item_name', l.item_name, 'size_name', l.size_name, 'quantity', l.quantity, 'unit_price', l.unit_price::text,
                         'addons', COALESCE((SELECT jsonb_agg(jsonb_build_object('addon_id', ad.addon_id, 'name', ad.name, 'unit_price', ad.unit_price::text)
                                             ORDER BY ad.sort_order, ad.id) FROM pos_order_line_addon ad WHERE ad.line_id = l.id), '[]'::jsonb),
                         'instruction', l.instruction) ORDER BY l.batch_no, l.line_no)
                       FROM pos_order_line l WHERE l.order_id = o.id), '[]'::jsonb) AS lines
           FROM pos_order o WHERE o.customer_id = $1 AND o.branch_id = $2
           ORDER BY o.created_at DESC, o.id DESC LIMIT 3`,
    values: [customerId, branchId],
  })).rows;
  return { stats: head.stats, last_orders: lastOrders };
}
