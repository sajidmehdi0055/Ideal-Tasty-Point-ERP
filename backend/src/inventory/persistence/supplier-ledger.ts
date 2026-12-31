import type { PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import { likePattern } from '../domain/paging.js';
import type { PaymentPart, ShownPaymentMethod } from '../domain/payment-parts.js';
import { formatGrNumber } from '../domain/purchase-bill.js';
import {
  formatPaymentNumber, ledgerNumberOf, MAX_STATEMENT_LINES, OPEN_STATES, STATEMENT_KINDS_OF, statementDetails, statementNumber,
  type CountAndAmount, type RejectedReversal, type StatementLine, type StatementLineFacts, type SupplierBalanceQuery, type SupplierBalanceRow,
  type SupplierBalances, type SupplierOpenings, type SupplierPaymentFilters, type SupplierPaymentRecord, type SupplierPaymentSummary,
  type SupplierStatementData, type SupplierStatementQuery,
} from '../domain/supplier-ledger.js';
import { PARTS_JSON, partsOf } from './payment-parts.js';

/**
 * Mahir parity slice 4.4, supplier ledger reads (docs/engineering/mahir-4.4-supplier-ledger-contract.md 3, 5). A payment's
 * state comes only from the view supplier_payment_state, a balance only from Σ supplier_ledger_line.balance_delta; every
 * sum is made by PostgreSQL. Queries take the branch as `$1`. Slice 10.4a: a sum over payments (tiles, last payment, "if all
 * count") is taken from supplier_payment_part_state, because only some parts of a payment may count yet.
 */
type Db = Pick<PoolClient, 'query'>;

const OPEN = OPEN_STATES.map(state => `'${state}'`).join(', ');
/** What waits for the Owner (a payment or a reversal) and what waits for the bank: one definition for every tile and row. */
const WAITING = "state IN ('WAITING_APPROVAL', 'REVERSAL_WAITING')";
const TO_CLEAR = "state = 'CHEQUE_TO_CLEAR'";
/**
 * Rows of supplier_payment_part_state: Σ of the parts and how many payments they are of (`what` 'id'), or how many parts
 * ('part_id', for the cheques: each is cleared on its own).
 */
const countAndAmount = (name: string, condition: string, what: 'id' | 'part_id' = 'id') =>
  `count(DISTINCT ${what}) FILTER (WHERE ${condition})::int AS ${name}_count, COALESCE(sum(amount) FILTER (WHERE ${condition}), 0.00)::text AS ${name}_amount`;
const WAITING_AND_CHEQUES = `${countAndAmount('waiting', WAITING)}, ${countAndAmount('cheques', TO_CLEAR, 'part_id')}`;
/** The parts a row of the payments list is made of: every part of a payment, of a bill only its cheques. */
const LISTED_PART = "(source = 'PAYMENT' OR method = 'CHEQUE')";
/**
 * The list's rows with a part of which `condition` holds (`g`: supplier_payment_leg). An array, looked up once: as a join the
 * planner took the state view into a nested loop and the filter ran for minutes over 20,000 payments.
 */
const withPart = (condition: string) =>
  `s.id = ANY (ARRAY(SELECT COALESCE(g.payment_id, g.purchase_bill_id) FROM supplier_payment_leg g WHERE (g.payment_id IS NOT NULL OR g.method = 'CHEQUE') AND ${condition}))`;
const ymd = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`;
const karachiDay = (column: string) => `(${column} AT TIME ZONE 'Asia/Karachi')::date`;

/** What we owe and are owed in the branch (the balances tiles; `we_owe` also on the purchase bills page). Figures unsigned. */
export const SUPPLIER_TOTALS_SQL = `
  SELECT COALESCE(sum(b.balance) FILTER (WHERE b.balance > 0), 0.00) AS we_owe, count(*) FILTER (WHERE b.balance > 0)::int AS we_owe_count,
         COALESCE(-sum(b.balance) FILTER (WHERE b.balance < 0), 0.00) AS they_owe, count(*) FILTER (WHERE b.balance < 0)::int AS they_owe_count
  FROM (SELECT sum(balance_delta) AS balance FROM supplier_ledger_line WHERE branch_id = $1 GROUP BY supplier_id) b`;

interface PaymentDbRow {
  source: 'PAYMENT' | 'RECEIVING'; id: string; doc_number: string; direction: SupplierPaymentRecord['direction']; supplier_id: string; supplier_name: string;
  amount: string; method: SupplierPaymentRecord['method']; bank_name: string | null; reference: string | null; note: string | null; date: string;
  created_by_name: string | null; created_role: string | null; created_at: Date; created_at_text: string; state: SupplierPaymentRecord['state'];
  counted_on: string | null; decision_reason: string | null; decided_by_name: string | null; decided_at: Date | null; decided_via_password: boolean;
  cheque_outcome: 'CLEARED' | 'BOUNCED' | null; cheque_reason: string | null; cheque_by_name: string | null; cheque_at: Date | null;
  reversal_id: string | null; reversal_reason: string | null; reversal_by_name: string | null; reversal_at: Date | null; reversed_at: Date | null;
  receipt_id: string | null; counted_amount: string; to_clear_amount: string; parts: PaymentPart[] | null;
}

const PAYMENT_SELECT = `SELECT s.source, s.id, s.doc_number::text AS doc_number, s.direction, s.supplier_id, sm.name AS supplier_name, s.amount::text AS amount,
    s.method, s.bank_name, s.reference, s.note, ${ymd('s.doc_date')} AS date, uc.display_name AS created_by_name, s.created_role, s.created_at,
    s.created_at::text AS created_at_text, s.state, ${ymd(karachiDay('s.counted_at'))} AS counted_on, s.decision_reason, ud.display_name AS decided_by_name,
    s.decided_at, s.decided_via_password, s.cheque_outcome, s.cheque_reason, uq.display_name AS cheque_by_name, s.cheque_at, s.reversal_id,
    s.reversal_reason, ur.display_name AS reversal_by_name, s.reversal_at, s.reversed_at, pb.goods_receipt_id AS receipt_id,
    s.counted_amount::text AS counted_amount, s.to_clear_amount::text AS to_clear_amount
  FROM supplier_payment_state s JOIN supplier_master sm ON sm.id = s.supplier_id
  LEFT JOIN purchase_bill pb ON s.source = 'RECEIVING' AND pb.id = s.id
  LEFT JOIN app_user uc ON uc.id::text = s.created_by LEFT JOIN app_user ud ON ud.id = s.decided_by
  LEFT JOIN app_user uq ON uq.id = s.cheque_by LEFT JOIN app_user ur ON ur.id = s.reversal_by`;

function toPayment(row: PaymentDbRow): SupplierPaymentRecord {
  return {
    source: row.source, id: row.id, number: row.source === 'PAYMENT' ? formatPaymentNumber(row.doc_number) : formatGrNumber(row.doc_number),
    direction: row.direction, supplier: { id: row.supplier_id, name: row.supplier_name }, amount: row.amount, method: row.method,
    parts: partsOf(row.parts), counted_amount: row.counted_amount, to_clear_amount: row.to_clear_amount,
    bank_name: row.bank_name, reference: row.reference, note: row.note, date: row.date, created_by_name: row.created_by_name,
    created_role: row.created_role, created_at: row.created_at.toISOString(), state: row.state, counted_on: row.counted_on,
    decision: row.decided_at ? {
      outcome: row.state === 'REJECTED' ? 'REJECTED' : 'APPROVED', reason: row.decision_reason, by: row.decided_by_name,
      at: row.decided_at.toISOString(), via_password: row.decided_via_password,
    } : null,
    cheque: row.cheque_outcome ? { outcome: row.cheque_outcome, reason: row.cheque_reason, by: row.cheque_by_name, at: row.cheque_at!.toISOString() } : null,
    reversal: row.reversal_id ? {
      id: row.reversal_id, reason: row.reversal_reason!, by: row.reversal_by_name, at: row.reversal_at!.toISOString(),
      reversed_at: row.reversed_at?.toISOString() ?? null,
    } : null,
    ...(row.receipt_id ? { receipt_id: row.receipt_id } : {}),
  };
}

export interface PaymentRowsQuery extends SupplierPaymentFilters {
  id?: string | undefined;
  /** Only supplier payments this user wrote. */
  ownerId?: string | undefined;
  /** Only supplier payments, no cheque given at receiving. */
  source?: 'PAYMENT' | undefined;
  cursor?: [string, string] | undefined;
  limit?: number | undefined;
  oldestFirst?: boolean;
}

/** Payments of the branch, newest first by (created_at, id); `key` = the cursor values of the row. */
export async function paymentRows(db: Db, branchId: string, query: PaymentRowsQuery): Promise<{ key: [string, string]; row: SupplierPaymentRecord }[]> {
  const params: unknown[] = [branchId];
  const at = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where = ['s.branch_id = $1'];
  if (query.id) where.push(`s.id = ${at(query.id)}::uuid`);
  if (query.source) where.push(`s.source = ${at(query.source)}`);
  if (query.ownerId) where.push(`s.source = 'PAYMENT' AND s.created_by = ${at(query.ownerId)}`);
  if (query.supplier_id) where.push(`s.supplier_id = ${at(query.supplier_id)}::uuid`);
  if (query.state === 'OPEN') where.push(`s.state IN (${OPEN})`);
  else if (query.state) where.push(`s.state = ${at(query.state)}`);
  if (query.method) where.push(withPart(`g.method = ${at(query.method)}`));
  if (query.date_from) where.push(`s.doc_date >= ${at(query.date_from)}::date`);
  if (query.date_to) where.push(`s.doc_date <= ${at(query.date_to)}::date`);
  if (query.search) {
    const pattern = at(likePattern(query.search));
    const number = ledgerNumberOf(query.search);
    const byNumber = number === null ? '' : ` OR (s.doc_number = ${at(number.number)}::bigint${number.source ? ` AND s.source = ${at(number.source)}` : ''})`;
    where.push(`(sm.name ILIKE ${pattern} OR ${withPart(`g.reference ILIKE ${pattern}`)}${byNumber})`);
  }
  if (query.cursor) where.push(`(s.created_at, s.id) < (${at(query.cursor[0])}::timestamptz, ${at(query.cursor[1])}::uuid)`);
  const order = query.oldestFirst ? 'ASC' : 'DESC';
  const result = await db.query<PaymentDbRow>(
    // One statement, so a payment and its parts are of one moment.
    `WITH page AS MATERIALIZED (
       ${PAYMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.created_at ${order}, s.id ${order}${query.limit === undefined ? '' : ` LIMIT ${at(query.limit)}`}
     ), part AS (
       SELECT t.id, ${PARTS_JSON} AS parts FROM supplier_payment_part_state t LEFT JOIN app_user cu ON cu.id = t.cheque_by
       WHERE t.branch_id = $1 AND t.id = ANY (ARRAY(SELECT id FROM page)) AND ${LISTED_PART} GROUP BY t.id
     )
     SELECT page.*, part.parts FROM page LEFT JOIN part ON part.id = page.id ORDER BY page.created_at ${order}, page.id ${order}`,
    params,
  );
  return result.rows.map(row => ({ key: [row.created_at_text, row.id], row: toPayment(row) }));
}

/** The reversals of a payment that the Owner rejected, oldest first (the payment still counts). */
export async function rejectedReversals(db: Db, paymentId: string): Promise<RejectedReversal[]> {
  const result = await db.query<Omit<RejectedReversal, 'at' | 'decided_at'> & { at: Date; decided_at: Date }>(
    `SELECT r.reason, u.display_name AS by, r.created_at AS at, d.reason AS decision_reason, du.display_name AS decided_by, d.created_at AS decided_at
     FROM supplier_payment_reversal r JOIN supplier_payment_decision d ON d.reversal_id = r.id AND d.decision = 'REJECTED'
     LEFT JOIN app_user u ON u.id = r.created_by LEFT JOIN app_user du ON du.id = d.created_by
     WHERE r.payment_id = $1 ORDER BY r.created_at, r.id`,
    [paymentId],
  );
  return result.rows.map(row => ({ ...row, at: row.at.toISOString(), decided_at: row.decided_at.toISOString() }));
}

type CountColumns<N extends string> = Record<`${N}_count`, number> & Record<`${N}_amount`, string>;
const pair = (count: number, amount: string): CountAndAmount => ({ count, amount });

/** `X-Supplier-Payment-Summary`: the whole branch, whatever the list's filters. */
export async function paymentSummary(db: Db, branchId: string): Promise<SupplierPaymentSummary> {
  const thisMonth = `date_trunc('month', s.counted_at AT TIME ZONE 'Asia/Karachi') = date_trunc('month', now() AT TIME ZONE 'Asia/Karachi')`;
  const row = (await db.query<CountColumns<'waiting'> & CountColumns<'cheques'> & CountColumns<'month'>>(
    `SELECT ${WAITING_AND_CHEQUES},
            ${countAndAmount('month', `s.direction = 'TO_SUPPLIER' AND s.state <> 'REVERSED' AND ${thisMonth}`)}
     FROM supplier_payment_part_state s WHERE s.branch_id = $1 AND ${LISTED_PART}`,
    [branchId],
  )).rows[0]!;
  return {
    waiting: pair(row.waiting_count, row.waiting_amount), cheques: pair(row.cheques_count, row.cheques_amount),
    month: pair(row.month_count, row.month_amount),
  };
}

/** The supplier's balance in the branch; null when the supplier does not exist. */
export async function supplierTotal(db: Db, supplierId: string, branchId: string): Promise<string | null> {
  const result = await db.query<{ balance: string }>(
    `SELECT COALESCE((SELECT sum(l.balance_delta) FROM supplier_ledger_line l WHERE l.branch_id = $1 AND l.supplier_id = sm.id), 0.00)::text AS balance
     FROM supplier_master sm WHERE sm.id = $2`,
    [branchId, supplierId],
  );
  return result.rows[0]?.balance ?? null;
}

/** GET /supplier-balances (one snapshot): the branch's totals, then the suppliers of the filter, biggest balance first. */
export async function supplierBalances(db: Db, query: SupplierBalanceQuery, branchId: string): Promise<SupplierBalances> {
  const totals = (await db.query<{ we_owe: string; we_owe_count: number; they_owe: string; they_owe_count: number }
    & CountColumns<'waiting'> & CountColumns<'cheques'>>(
    `SELECT t.we_owe::text AS we_owe, t.we_owe_count, t.they_owe::text AS they_owe, t.they_owe_count, o.*
     FROM (${SUPPLIER_TOTALS_SQL}) t
     CROSS JOIN (SELECT ${WAITING_AND_CHEQUES} FROM supplier_payment_part_state WHERE branch_id = $1) o`,
    [branchId],
  )).rows[0]!;
  const params: unknown[] = [branchId];
  const where: string[] = [];
  if (query.filter === 'WITH_BALANCE') where.push('bal.balance <> 0');
  if (query.filter === 'OWES_US') where.push('bal.balance < 0');
  if (query.type) where.push(`sm.type = $${params.push(query.type)}`);
  if (query.search) where.push(`sm.name ILIKE $${params.push(likePattern(query.search))}`);
  // "Last payment": the newest money to the supplier that counts (given at receiving included), a reversed one left out; the
  // parts of one payment that began to count on the same day are one.
  const rows = (await db.query<{
    id: string; name: string; type: SupplierBalanceRow['supplier']['type']; active: boolean; balance: string; rows_balance: string;
    bill_date: string | null; bill_amount: string | null; paid_date: string | null; paid_method: ShownPaymentMethod | null; paid_amount: string | null;
  } & CountColumns<'waiting'> & CountColumns<'cheques'>>(
    `WITH bal AS (
       SELECT supplier_id, sum(balance_delta) AS balance FROM supplier_ledger_line WHERE branch_id = $1 GROUP BY supplier_id
     ), pay AS MATERIALIZED (
       SELECT source, id, part_id, supplier_id, direction, amount, method, state, entry_date, counted_at FROM supplier_payment_part_state WHERE branch_id = $1
     ), open AS (
       SELECT supplier_id, ${WAITING_AND_CHEQUES} FROM pay GROUP BY supplier_id
     ), bill AS (
       SELECT DISTINCT ON (supplier_id) supplier_id, receipt_date, bill_total FROM purchase_bill WHERE branch_id = $1
       ORDER BY supplier_id, receipt_date DESC, created_at DESC, id DESC
     ), paid AS (
       SELECT DISTINCT ON (supplier_id) supplier_id, entry_date, sum(amount) AS amount, CASE count(*) WHEN 1 THEN min(method) ELSE 'PARTS' END AS method
       FROM pay WHERE direction = 'TO_SUPPLIER' AND counted_at IS NOT NULL AND state <> 'REVERSED'
       GROUP BY supplier_id, source, id, entry_date
       ORDER BY supplier_id, entry_date DESC, max(counted_at) DESC, id DESC
     )
     SELECT sm.id, sm.name, sm.type, sm.active, COALESCE(bal.balance, 0.00)::text AS balance, (sum(COALESCE(bal.balance, 0.00)) OVER ())::text AS rows_balance,
            ${ymd('bill.receipt_date')} AS bill_date, bill.bill_total::text AS bill_amount, ${ymd('paid.entry_date')} AS paid_date, paid.method AS paid_method,
            paid.amount::text AS paid_amount, COALESCE(open.waiting_count, 0) AS waiting_count, COALESCE(open.waiting_amount, '0.00') AS waiting_amount,
            COALESCE(open.cheques_count, 0) AS cheques_count, COALESCE(open.cheques_amount, '0.00') AS cheques_amount
     FROM supplier_master sm LEFT JOIN bal ON bal.supplier_id = sm.id LEFT JOIN open ON open.supplier_id = sm.id
     LEFT JOIN bill ON bill.supplier_id = sm.id LEFT JOIN paid ON paid.supplier_id = sm.id
     ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY COALESCE(bal.balance, 0.00) DESC, lower(sm.name), sm.id`,
    params,
  )).rows;
  return {
    totals: {
      we_owe: totals.we_owe, we_owe_count: totals.we_owe_count, they_owe: totals.they_owe, they_owe_count: totals.they_owe_count,
      waiting: pair(totals.waiting_count, totals.waiting_amount), cheques: pair(totals.cheques_count, totals.cheques_amount),
    },
    rows: rows.map(row => ({
      supplier: { id: row.id, name: row.name, type: row.type, active: row.active }, balance: row.balance,
      last_bill: row.bill_date ? { date: row.bill_date, amount: row.bill_amount! } : null,
      last_payment: row.paid_date ? { date: row.paid_date, method: row.paid_method!, amount: row.paid_amount! } : null,
      waiting: pair(row.waiting_count, row.waiting_amount), cheques: pair(row.cheques_count, row.cheques_amount),
    })),
    rows_balance: rows[0]?.rows_balance ?? '0.00',
  };
}

type StatementDbLine = Omit<StatementLineFacts, 'kind'> & {
  kind: StatementLineFacts['kind'] | null; date: string; receipt_id: string | null; up: string | null; down: string | null; balance: string;
};
interface StatementHead { brought: string; closing: string; current: string; total_up: string; total_down: string; if_all: string }

/**
 * GET …/statement (one snapshot). The balance runs over ALL lines of the supplier in the order of contract 3; the dates
 * cut a piece out of it, so brought forward + up − down = closing holds; `kind` hides lines and narrows the totals to them. The opening line
 * is always the first one: for the dates it stands on its own date or, if a bill was later saved for an older day, on that day.
 */
export async function supplierStatement(db: Db, supplierId: string, query: SupplierStatementQuery, branchId: string): Promise<SupplierStatementData | null> {
  const supplier = (await db.query<SupplierStatementData['supplier']>('SELECT id, name, type, active FROM supplier_master WHERE id = $1', [supplierId])).rows[0];
  if (!supplier) return null;
  const result = await db.query<StatementHead & StatementDbLine>(
    `WITH pay AS MATERIALIZED (
       SELECT * FROM supplier_payment_state WHERE branch_id = $1 AND supplier_id = $2
     ), part AS MATERIALIZED (
       SELECT * FROM supplier_payment_part_state WHERE branch_id = $1 AND supplier_id = $2
     ), line AS (
       SELECT l.*, row_number() OVER ordered AS n, sum(l.balance_delta) OVER ordered AS running,
              CASE WHEN l.kind_order = 0 THEN min(l.entry_date) OVER () ELSE l.entry_date END AS range_date
       FROM supplier_ledger_line l WHERE l.branch_id = $1 AND l.supplier_id = $2
       WINDOW ordered AS (ORDER BY (l.kind_order = 0) DESC, l.entry_date, l.happened_at, l.kind_order, l.source_id, l.part_no ROWS UNBOUNDED PRECEDING)
     ), ranged AS (
       SELECT *, ($3::date IS NOT NULL AND range_date < $3::date) AS before, ($4::date IS NOT NULL AND range_date > $4::date) AS after,
              ($5::text[] IS NULL OR kind = ANY ($5::text[])) AS in_kind FROM line
     ), marked AS (
       SELECT *, (NOT before AND NOT after AND in_kind) AS shown FROM ranged
     ), head AS (
       SELECT COALESCE(sum(balance_delta) FILTER (WHERE before), 0.00)::text AS brought, COALESCE(sum(balance_delta) FILTER (WHERE NOT after), 0.00)::text AS closing,
              COALESCE(sum(balance_delta), 0.00)::text AS current,
              COALESCE(sum(balance_delta) FILTER (WHERE shown AND balance_delta > 0), 0.00)::text AS total_up,
              COALESCE(-sum(balance_delta) FILTER (WHERE shown AND balance_delta < 0), 0.00)::text AS total_down,
              (COALESCE(sum(balance_delta), 0.00)
                + COALESCE((SELECT sum(CASE state WHEN 'REVERSAL_WAITING' THEN -balance_delta ELSE balance_delta END) FROM part WHERE state IN (${OPEN})), 0.00))::text AS if_all
       FROM marked
     ), shown AS (
       SELECT * FROM marked WHERE shown ORDER BY n LIMIT ${MAX_STATEMENT_LINES + 1}
     )
     SELECT head.*, l.kind, ${ymd('l.entry_date')} AS date, l.doc_number::text AS doc_number, l.running::text AS balance,
            CASE WHEN l.balance_delta >= 0 THEN l.balance_delta::text END AS up, CASE WHEN l.balance_delta < 0 THEN (-l.balance_delta)::text END AS down,
            COALESCE(pb.goods_receipt_id, r.goods_receipt_id) AS receipt_id, gr.supplier_bill_no, rb.bill_number::text AS of_bill_number,
            t.direction, t.method, t.cash_from, t.account_name AS bank_name, t.reference, COALESCE(p.note, o.note) AS note,
            v.reversal_reason AS reason, COALESCE(v.part_count, 1) > 1 AS in_parts, ou.display_name AS by,
            CASE WHEN p.doc_date <> l.entry_date
              THEN to_char(p.doc_date, CASE WHEN extract(year FROM p.doc_date) = extract(year FROM l.entry_date) THEN 'DD Mon' ELSE 'DD Mon YYYY' END) END AS written_on
     FROM head LEFT JOIN shown l ON true
     LEFT JOIN purchase_bill pb ON l.kind IN ('BILL', 'PAID_AT_RECEIVING') AND pb.id = l.source_id LEFT JOIN goods_receipt gr ON gr.id = pb.goods_receipt_id
     LEFT JOIN purchase_return r ON l.kind = 'RETURN' AND r.id = l.source_id LEFT JOIN purchase_bill rb ON rb.id = r.purchase_bill_id
     LEFT JOIN part t ON t.part_id = l.part_id
     LEFT JOIN pay p ON l.kind_order = 4 AND p.id = l.source_id LEFT JOIN pay v ON l.kind_order = 5 AND v.reversal_id = l.source_id
     LEFT JOIN supplier_opening_balance o ON l.kind = 'OPENING' AND o.id = l.source_id LEFT JOIN app_user ou ON ou.id = o.created_by
     ORDER BY l.n`,
    [branchId, supplierId, query.date_from ?? null, query.date_to ?? null, query.kind ? STATEMENT_KINDS_OF[query.kind] : null],
  );
  const head = result.rows[0]!;
  const lines = result.rows.filter((row): row is typeof row & { kind: StatementLine['kind'] } => row.kind !== null);
  if (lines.length > MAX_STATEMENT_LINES) {
    throw new AppError(400, 'STATEMENT_TOO_LARGE', `At most ${MAX_STATEMENT_LINES} lines in one statement; choose fewer days`, { max_lines: MAX_STATEMENT_LINES });
  }
  const open = (await paymentRows(db, branchId, { supplier_id: supplierId, state: 'OPEN', oldestFirst: true })).map(entry => entry.row);
  return {
    supplier,
    brought_forward: query.date_from === undefined ? null : { date: query.date_from, balance: head.brought },
    lines: lines.map(row => ({
      kind: row.kind, date: row.date, number: statementNumber(row), details: statementDetails(row), ...(row.receipt_id ? { receipt_id: row.receipt_id } : {}),
      up: row.up, down: row.down, balance: row.balance,
    })),
    totals: { up: head.total_up, down: head.total_down },
    closing_balance: head.closing, current_balance: head.current, pending: open.filter(row => row.state !== 'REVERSAL_WAITING'),
    reversals_waiting: open.filter(row => row.state === 'REVERSAL_WAITING'), balance_if_all_count: head.if_all,
    opening: (await openingOf(db, supplierId, branchId)),
  };
}

/** The opening balance in force (the newest version); null when none was written. */
export async function openingOf(db: Db, supplierId: string, branchId: string): Promise<SupplierStatementData['opening']> {
  const result = await db.query<NonNullable<SupplierStatementData['opening']>>(
    `SELECT version_no, amount::text AS amount, ${ymd('as_of_date')} AS as_of_date FROM supplier_opening_balance
     WHERE branch_id = $1 AND supplier_id = $2 ORDER BY version_no DESC LIMIT 1`,
    [branchId, supplierId],
  );
  return result.rows[0] ?? null;
}

/** Every opening balance version, newest first, and the supplier's first bill or payment in the software (D-5); null without a supplier. */
export async function supplierOpenings(db: Db, supplierId: string, branchId: string): Promise<SupplierOpenings | null> {
  const first = (await db.query<{ first_entry_date: string | null }>(
    `SELECT ${ymd(`least((SELECT min(receipt_date) FROM purchase_bill WHERE branch_id = $1 AND supplier_id = sm.id),
                         (SELECT min(payment_date) FROM supplier_payment WHERE branch_id = $1 AND supplier_id = sm.id))`)} AS first_entry_date
     FROM supplier_master sm WHERE sm.id = $2`,
    [branchId, supplierId],
  )).rows[0];
  if (!first) return null;
  const versions = await db.query<Omit<SupplierOpenings['versions'][number], 'at'> & { at: Date }>(
    `SELECT o.version_no, o.amount::text AS amount, ${ymd('o.as_of_date')} AS as_of_date, o.note, o.reason, u.display_name AS by, o.created_at AS at
     FROM supplier_opening_balance o LEFT JOIN app_user u ON u.id = o.created_by
     WHERE o.branch_id = $1 AND o.supplier_id = $2 ORDER BY o.version_no DESC`,
    [branchId, supplierId],
  );
  const latest = versions.rows[0];
  return {
    first_entry_date: first.first_entry_date,
    // Dates as YYYY-MM-DD text compare as dates.
    after_first_entry: latest !== undefined && first.first_entry_date !== null && latest.as_of_date > first.first_entry_date,
    versions: versions.rows.map(row => ({ ...row, at: row.at.toISOString() })),
  };
}
