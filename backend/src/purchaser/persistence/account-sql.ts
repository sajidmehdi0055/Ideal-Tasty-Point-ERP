import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { purchaseOrderLabels } from '../../inventory/contracts/purchaser-reads.js';
import { markRecordLocked, queuePurchaserChange } from '../../platform/outbox/record-locks.js';
import type { DrawerCashOutContract } from '../../pos/contracts/drawer-cash-out.js';
import { paisaText, toPaisa } from '../domain/decimal.js';
import { clip } from '../domain/events.js';
import { accountLiveFields } from '../domain/live-rows.js';
import type { EntriesQuery } from '../domain/money-schemas.js';
import type { CashEntry, CashEntryKind, GivenAdvance, Settlement } from '../domain/money-types.js';

/**
 * The purchaser cash account (pur-2-contract.md 2, 6.1): append-only signed
 * entries, balance = SUM, never stored. Purchaser-owned SQL; Inventory labels
 * come through inventory/contracts/purchaser-reads.ts, POS drawer labels
 * through the POS drawer contract (B-1).
 */
type Db = Pick<PoolClient, 'query'>;

/**
 * 2.4 point 4: the account row (created on first use for a PURCHASER user of
 * the branch) locked FOR UPDATE and marked for the live writer. Null when the
 * user is not a Purchaser of the branch and has no account.
 */
export async function lockAccount(client: PoolClient, branchId: string, purchaserId: string): Promise<{ branch_id: string } | null> {
  await client.query({
    name: 'pur2-account-ensure',
    text: `INSERT INTO purchaser_account (purchaser_id, branch_id)
           SELECT u.id, u.branch_id FROM app_user u WHERE u.id = $1 AND u.branch_id = $2 AND u.role = 'PURCHASER'
           ON CONFLICT (purchaser_id) DO NOTHING`,
    values: [purchaserId, branchId],
  });
  const row = (await client.query<{ branch_id: string }>({
    name: 'pur2-account-lock', text: 'SELECT branch_id FROM purchaser_account WHERE purchaser_id = $1 AND branch_id = $2 FOR UPDATE',
    values: [purchaserId, branchId],
  })).rows[0] ?? null;
  if (row) markRecordLocked(client, 'PURCHASER_ACCOUNT', purchaserId);
  return row;
}

/** Balance = SUM(amount) (R-95), read after the account lock. */
export async function balanceOf(client: Db, purchaserId: string): Promise<bigint> {
  const row = (await client.query<{ n: string }>({
    name: 'pur2-account-balance', text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM purchaser_cash_entry WHERE purchaser_id = $1',
    values: [purchaserId],
  })).rows[0]!;
  return toPaisa(row.n);
}

export interface NewEntry {
  purchaserId: string; kind: CashEntryKind; amount: bigint; entryDate: string;
  source?: 'HAND' | 'POS_DRAWER' | null; posCashEntryId?: string | null; purchaseId?: string | null; settlementId?: string | null;
  poLineId?: string | null; reason?: string | null;
}

/** Inserts one entry (the guard stamps the role, the time and the date of most kinds). `id` defaults to a new uuid. */
export async function insertEntry(client: PoolClient, auth: AuthContext, entry: NewEntry, id: string = randomUUID()): Promise<string> {
  await client.query({
    name: 'pur2-insert-entry',
    text: `INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, source, pos_cash_entry_id, purchase_id,
             settlement_id, purchase_order_line_id, reason, recorded_by, session_id)
           VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, $13, $14)`,
    values: [id, auth.branchId, entry.purchaserId, entry.kind, paisaText(entry.amount), entry.entryDate, entry.source ?? null,
      entry.posCashEntryId ?? null, entry.purchaseId ?? null, entry.settlementId ?? null, entry.poLineId ?? null, entry.reason ?? null,
      auth.userId, auth.sessionId ?? null],
  });
  return id;
}

/** Queues the PURCHASER_ACCOUNT live row (10.1) after this transaction's entries; the account must be locked. */
export async function queueAccountRow(client: PoolClient, branchId: string, purchaserId: string): Promise<void> {
  const row = (await client.query<{ name: string; n: number; last: Date | null }>({
    name: 'pur2-account-live',
    text: `SELECT u.display_name AS name, (SELECT count(*)::int FROM purchaser_cash_entry e WHERE e.purchaser_id = u.id) AS n,
                  (SELECT max(e.created_at) FROM purchaser_cash_entry e WHERE e.purchaser_id = u.id) AS last
           FROM app_user u WHERE u.id = $1`,
    values: [purchaserId],
  })).rows[0]!;
  queuePurchaserChange(client, branchId, {
    kind: 'account', purchaserId,
    fields: accountLiveFields.parse({
      purchaser_id: purchaserId, purchaser_name: clip(row.name, 120), entry_count: row.n, last_entry_at: row.last ? row.last.toISOString() : null,
    }),
  });
}

/**
 * 6.1: a CASH purchase with a total writes PURCHASE (−total) when it becomes
 * SUBMITTED, PURCHASE_CANCELLED (+total) when it is cancelled after submit.
 * Credit purchases and drafts write nothing (R-100). Called after the purchase
 * row lock (2.4 point 2 before point 4).
 */
export async function writePurchaseEntry(client: PoolClient, auth: AuthContext, purchaseId: string, kind: 'PURCHASE' | 'PURCHASE_CANCELLED'): Promise<void> {
  const p = (await client.query<{ purchaser_id: string; branch_id: string; payment: string; total: string; purchased_on: string }>({
    name: 'pur2-purchase-money',
    text: `SELECT purchaser_id, branch_id, payment, total::text AS total, to_char(purchased_on, 'YYYY-MM-DD') AS purchased_on
           FROM purchaser_purchase WHERE id = $1`,
    values: [purchaseId],
  })).rows[0];
  if (!p) throw new Error('Purchaser purchase disappeared inside its transaction');
  const total = toPaisa(p.total);
  if (p.payment !== 'CASH' || total <= 0n) return;
  if (!await lockAccount(client, p.branch_id, p.purchaser_id)) throw new Error('A purchaser purchase has no purchaser account in its branch');
  const today = (await client.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  await insertEntry(client, auth, {
    purchaserId: p.purchaser_id, kind, amount: kind === 'PURCHASE' ? -total : total, entryDate: kind === 'PURCHASE' ? p.purchased_on : today,
    purchaseId,
  });
  await queueAccountRow(client, p.branch_id, p.purchaser_id);
}

/* ---------- reads (8.2 CashEntry, Settlement) ---------- */

interface RawEntry {
  id: string; purchaser_id: string; kind: CashEntryKind; amount: string; balance_after: string; entry_date: string; created_at: Date;
  created_text: string; source: 'HAND' | 'POS_DRAWER' | null; pos_cash_entry_id: string | null; purchase_id: string | null;
  purchase_number: string | null; purchase_order_id: string | null; settlement_number: string | null; purchase_order_line_id: string | null;
  reason: string | null; recorded_by_name: string; origin: 'APP' | 'MIGRATION';
}

/**
 * Entries of one account, newest first, each with its running balance over
 * the WHOLE account (a window over the account, then the filters; 2.5).
 */
const ENTRY_SQL = `WITH acct AS (
  SELECT e.*, sum(e.amount) OVER (ORDER BY e.created_at, e.id) AS running
  FROM purchaser_cash_entry e WHERE e.purchaser_id = $1 AND e.branch_id = $2
)
SELECT a.id, a.purchaser_id, a.kind, a.amount::text AS amount, a.running::numeric(14,2)::text AS balance_after,
       to_char(a.entry_date, 'YYYY-MM-DD') AS entry_date, a.created_at, a.created_at::text AS created_text, a.source, a.pos_cash_entry_id,
       a.purchase_id, p.purchase_number, p.purchase_order_id, s.settlement_number, a.purchase_order_line_id, a.reason,
       u.display_name AS recorded_by_name, a.origin
FROM acct a
JOIN app_user u ON u.id = a.recorded_by
LEFT JOIN purchaser_purchase p ON p.id = a.purchase_id
LEFT JOIN purchaser_settlement s ON s.id = a.settlement_id`;

async function toEntries(client: Db, branchId: string, rows: RawEntry[], drawer: DrawerCashOutContract | null): Promise<CashEntry[]> {
  const orders = await purchaseOrderLabels(client, branchId, rows.flatMap(r => (r.purchase_order_id ? [r.purchase_order_id] : [])));
  const posIds = rows.flatMap(r => (r.pos_cash_entry_id ? [r.pos_cash_entry_id] : []));
  const parts = drawer && posIds.length > 0 ? await drawer.drawerParts(client, branchId, posIds) : new Map<string, { counterName: string }>();
  return rows.map(r => ({
    id: r.id, kind: r.kind, amount: paisaText(toPaisa(r.amount)), balance_after: paisaText(toPaisa(r.balance_after)), entry_date: r.entry_date,
    created_at: r.created_at.toISOString(), source: r.source,
    pos_counter_name: r.pos_cash_entry_id ? (parts.get(r.pos_cash_entry_id)?.counterName ?? null) : null,
    purchase: r.purchase_id && r.purchase_number
      ? { id: r.purchase_id, purchase_number: r.purchase_number, po_number: orders.get(r.purchase_order_id ?? '')?.po_number ?? '' } : null,
    settlement_number: r.settlement_number, purchase_order_line_id: r.purchase_order_line_id, reason: r.reason,
    recorded_by_name: r.recorded_by_name, origin: r.origin,
  }));
}

/** One page of entries (8.4, 8.5) and the cursor of the next page. */
export async function entryPage(client: Db, branchId: string, purchaserId: string, query: EntriesQuery, drawer: DrawerCashOutContract | null):
  Promise<{ entries: CashEntry[]; next_cursor: string | null }> {
  const rows = (await client.query<RawEntry>({
    name: 'pur2-entry-page',
    text: `${ENTRY_SQL}
           WHERE ($3::text[] IS NULL OR a.kind = ANY($3::text[])) AND ($4::date IS NULL OR a.entry_date >= $4::date)
             AND ($5::date IS NULL OR a.entry_date <= $5::date)
             AND ($6::timestamptz IS NULL OR (a.created_at, a.id) < ($6::timestamptz, $7::uuid))
           ORDER BY a.created_at DESC, a.id DESC LIMIT $8`,
    values: [purchaserId, branchId, query.kind ?? null, query.date_from ?? null, query.date_to ?? null, query.cursor?.[0] ?? null,
      query.cursor?.[1] ?? null, query.limit + 1],
  })).rows;
  const more = rows.length > query.limit;
  const kept = more ? rows.slice(0, query.limit) : rows;
  const last = kept.at(-1);
  const next = more && last ? Buffer.from(JSON.stringify([last.created_text, last.id]), 'utf8').toString('base64url') : null;
  return { entries: await toEntries(client, branchId, kept, drawer), next_cursor: next };
}

/** One entry with its running balance (a money POST's answer). */
export async function entryById(client: Db, branchId: string, entryId: string, drawer: DrawerCashOutContract | null): Promise<CashEntry & { purchaser_id: string }> {
  const owner = (await client.query<{ purchaser_id: string }>({
    name: 'pur2-entry-owner', text: 'SELECT purchaser_id FROM purchaser_cash_entry WHERE id = $1 AND branch_id = $2', values: [entryId, branchId],
  })).rows[0];
  if (!owner) throw new Error('Purchaser cash entry disappeared');
  const rows = (await client.query<RawEntry>({
    name: 'pur2-entry-one', text: `${ENTRY_SQL} WHERE a.id = $3`, values: [owner.purchaser_id, branchId, entryId],
  })).rows;
  const [entry] = await toEntries(client, branchId, rows, drawer);
  return { ...entry!, purchaser_id: owner.purchaser_id };
}

/** 8.2 GivenAdvance: the reduced entry without any balance-like key (rev 3). */
export function givenAdvance(entry: CashEntry): GivenAdvance {
  return {
    id: entry.id, kind: 'ADVANCE', amount: entry.amount, entry_date: entry.entry_date, created_at: entry.created_at,
    source: entry.source ?? 'HAND', pos_counter_name: entry.pos_counter_name, reason: entry.reason, recorded_by_name: entry.recorded_by_name,
  };
}

const SETTLEMENT_SQL = `SELECT s.id, s.settlement_number, s.purchaser_id, s.balance_before::text AS balance_before, s.returned_amount::text AS returned_amount,
       s.paid_amount::text AS paid_amount, s.balance_after::text AS balance_after, s.note, u.display_name AS settled_by_name, s.created_at
FROM purchaser_settlement s JOIN app_user u ON u.id = s.settled_by`;

type RawSettlement = Omit<Settlement, 'created_at'> & { created_at: Date };
const toSettlement = (r: RawSettlement): Settlement => ({
  ...r, balance_before: paisaText(toPaisa(r.balance_before)), returned_amount: paisaText(toPaisa(r.returned_amount)),
  paid_amount: paisaText(toPaisa(r.paid_amount)), balance_after: paisaText(toPaisa(r.balance_after)), created_at: r.created_at.toISOString(),
});

export async function settlementById(client: Db, branchId: string, id: string): Promise<Settlement> {
  const row = (await client.query<RawSettlement>({
    name: 'pur2-settlement-one', text: `${SETTLEMENT_SQL} WHERE s.id = $1 AND s.branch_id = $2`, values: [id, branchId],
  })).rows[0];
  if (!row) throw new Error('Purchaser settlement disappeared');
  return toSettlement(row);
}

/** 8.5: the last 20 settlements of an account, newest first. */
export async function recentSettlements(client: Db, branchId: string, purchaserId: string): Promise<Settlement[]> {
  return (await client.query<RawSettlement>({
    name: 'pur2-settlements-recent',
    text: `${SETTLEMENT_SQL} WHERE s.purchaser_id = $1 AND s.branch_id = $2 ORDER BY s.created_at DESC, s.id DESC LIMIT 20`,
    values: [purchaserId, branchId],
  })).rows.map(toSettlement);
}

/** The settlement id an entry belongs to (a settlement replay answers through its entry). */
export async function entryOfSettlement(client: Db, settlementId: string): Promise<string> {
  const row = (await client.query<{ id: string }>({
    name: 'pur2-settlement-entry', text: 'SELECT id FROM purchaser_cash_entry WHERE settlement_id = $1', values: [settlementId],
  })).rows[0];
  if (!row) throw new Error('A settlement has no cash entry');
  return row.id;
}
