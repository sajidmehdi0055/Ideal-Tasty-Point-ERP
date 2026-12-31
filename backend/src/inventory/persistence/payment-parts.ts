import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { mapRaisedPrefix } from '../../platform/pg-errors.js';
import type { ChequeMark, MoneyAccount, PaymentPart, PaymentPartInput, RefusePart } from '../domain/payment-parts.js';

/**
 * Mahir parity slice 10.4a (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2): the parts of a supplier
 * payment or of the money given at receiving. The accounts come from POS's read view pos_money_account_read, a part's
 * state only from supplier_payment_part_state. The parts are written in the transaction of their payment or bill; the
 * database guards repeat every check, and the sum once more at commit.
 */
type Db = Pick<PoolClient, 'query'>;

/** The active banks and wallets of the branch, in the order of the Settings. */
export async function moneyAccounts(db: Db, branchId: string): Promise<MoneyAccount[]> {
  return (await db.query<MoneyAccount>(
    `SELECT id, name, kind, account_last4 FROM pos_money_account_read WHERE branch_id = $1 AND active
     ORDER BY sort_order, lower(name), id`, [branchId])).rows;
}

/** The parts add up to `amount` (compared as NUMERIC), and every account is an active one of the branch: a wallet only for BANK. */
export async function checkPartsInDatabase(db: Db, branchId: string, amount: string, parts: readonly PaymentPartInput[], refuse: RefusePart): Promise<void> {
  const row = (await db.query<{ equal: boolean; bad_part: number | null }>(
    `SELECT COALESCE(sum(t.amount::numeric), 0) = $2::numeric AS equal,
            min(t.part_no) FILTER (WHERE t.account_id IS NOT NULL AND (a.id IS NULL OR (a.kind = 'ONLINE' AND t.method <> 'BANK')))::int AS bad_part
     FROM unnest($3::text[], $4::text[], $5::uuid[]) WITH ORDINALITY AS t(amount, method, account_id, part_no)
     LEFT JOIN pos_money_account_read a ON a.id = t.account_id AND a.branch_id = $1 AND a.active`,
    [branchId, amount, parts.map(p => p.amount), parts.map(p => p.method), parts.map(p => p.account_id ?? null)],
  )).rows[0]!;
  if (!row.equal) throw refuse('PARTS_NOT_EQUAL');
  if (row.bad_part !== null) throw refuse('ACCOUNT_INVALID', { part_no: row.bad_part });
}

/** A part as stored, for the audit snapshot of a receipt (a payment's parts are audited by the database). */
export interface StoredPart {
  id: string; part_no: number; amount: string; method: string; cash_from: string | null; account_method_id: string | null; account_name: string | null;
  reference: string | null;
}

/** Writes the parts, numbered from 1 in the order given. An account switched off a moment ago is refused like in the check above. */
export async function insertParts(
  client: Db, branchId: string, subject: { payment_id: string } | { purchase_bill_id: string }, parts: readonly PaymentPartInput[], refuse: RefusePart,
): Promise<StoredPart[]> {
  if (parts.length === 0) return [];
  try {
    const result = await client.query<StoredPart>(
      `INSERT INTO supplier_payment_part (id, branch_id, payment_id, purchase_bill_id, part_no, amount, method, cash_from, account_method_id, reference)
       SELECT t.id, $1, $2, $3, t.part_no, t.amount, t.method, t.cash_from, t.account_id, t.reference
       FROM unnest($4::uuid[], $5::numeric[], $6::text[], $7::text[], $8::uuid[], $9::text[])
         WITH ORDINALITY AS t(id, amount, method, cash_from, account_id, reference, part_no) ORDER BY t.part_no
       RETURNING id, part_no, amount::text AS amount, method, cash_from, account_method_id, account_name, reference`,
      [branchId, 'payment_id' in subject ? subject.payment_id : null, 'purchase_bill_id' in subject ? subject.purchase_bill_id : null,
        parts.map(() => randomUUID()), parts.map(p => p.amount), parts.map(p => p.method), parts.map(p => p.cash_from ?? null),
        parts.map(p => p.account_id ?? null), parts.map(p => p.reference ?? null)],
    );
    return result.rows;
  } catch (error) {
    throw mapRaisedPrefix(error, { ACCOUNT_INVALID: () => refuse('ACCOUNT_INVALID') });
  }
}

/** `json_agg`, as PaymentPart but with the database's text of the cheque's moment (partsOf), of the parts `t` (rows of supplier_payment_part_state, with `LEFT JOIN app_user cu ON cu.id = t.cheque_by`). */
export const PARTS_JSON = `json_agg(json_build_object(
    'id', t.part_id, 'part_no', t.part_no, 'amount', t.amount::text, 'method', t.method, 'cash_from', t.cash_from, 'account_name', t.account_name,
    'reference', t.reference, 'state', t.state, 'counted_on', to_char(t.entry_date, 'YYYY-MM-DD'),
    'cheque', CASE WHEN t.cheque_outcome IS NOT NULL
      THEN json_build_object('outcome', t.cheque_outcome, 'reason', t.cheque_reason, 'by', cu.display_name, 'at', t.cheque_at) END) ORDER BY t.part_no)`;

const chequeOf = (cheque: ChequeMark | null): ChequeMark | null => cheque && { ...cheque, at: new Date(cheque.at).toISOString() };
export const partsOf = (json: readonly PaymentPart[] | null): PaymentPart[] => (json ?? []).map(part => ({ ...part, cheque: chequeOf(part.cheque) }));

/** The parts of the money given at receiving, cheques and all others (none: nothing was given). */
export async function billParts(db: Db, billId: string, branchId: string): Promise<PaymentPart[]> {
  const row = (await db.query<{ parts: PaymentPart[] | null }>(
    `SELECT ${PARTS_JSON} AS parts FROM supplier_payment_part_state t LEFT JOIN app_user cu ON cu.id = t.cheque_by
     WHERE t.source = 'RECEIVING' AND t.id = $1 AND t.branch_id = $2`, [billId, branchId])).rows[0];
  return partsOf(row?.parts ?? null);
}
