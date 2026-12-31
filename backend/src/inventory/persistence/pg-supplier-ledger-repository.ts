import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { fieldOf } from '../../platform/pg-errors.js';
import type {
  ChequeSubject, LedgerRetry, PaymentPageQuery, PaymentScope, SupplierLedgerRepository,
} from '../application/supplier-ledger-repository.js';
import { toPage, type Page } from '../domain/paging.js';
import {
  SUPPLIER_PAYMENT_APPROVAL_NEEDED, SUPPLIER_PAYMENT_APPROVAL_RESOLVED, supplierPaymentNeededFacts, supplierPaymentResolvedFacts,
} from '../domain/supplier-ledger-events.js';
import {
  invalidPayment, type SupplierBalanceQuery, type SupplierChequeInput, type SupplierDecisionInput, type SupplierOpeningInput,
  type SupplierPaymentDetail, type SupplierPaymentFilters, type SupplierPaymentInput, type SupplierPaymentOptions, type SupplierPaymentRecord,
  type SupplierStatementQuery,
} from '../domain/supplier-ledger.js';
import { readActor, type ActorRow } from './actor-row.js';
import { checkPartsInDatabase, insertParts, moneyAccounts } from './payment-parts.js';
import { nextDocNumber } from './purchase-bill.js';
import {
  openingOf, paymentRows, paymentSummary, rejectedReversals, supplierBalances, supplierOpenings, supplierStatement, supplierTotal,
} from './supplier-ledger.js';
import { readerFor, withTransaction } from './transaction.js';

/**
 * Mahir parity slice 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 2, 4, 5). Every write is one insert-only
 * row (a password approval is a second one in the same transaction) under the ledger's own lock: request lock → the
 * first record of the same key → the acting user's row → the ledger lock of the payment / cheque / opening → the checks of
 * contract 5 → the insert. The database guards repeat the checks and write the audit row; the application writes none.
 */
type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';
const supplierNotFound = () => new AppError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
const supplierInactive = () => new AppError(409, 'SUPPLIER_INACTIVE', 'This supplier is switched off; no new payment can be written');
const notWaiting = () => new AppError(409, 'SUPPLIER_PAYMENT_NOT_WAITING', 'This payment or reversal is not waiting for approval (any more)');
const notCounted = () => new AppError(409, 'SUPPLIER_PAYMENT_NOT_COUNTED', 'Only a payment that counts in the balance can be reversed');
const reversalExists = () => new AppError(409, 'SUPPLIER_PAYMENT_REVERSAL_EXISTS', 'This payment already has a reversal');
const chequeNotWaiting = () => new AppError(409, 'SUPPLIER_CHEQUE_NOT_WAITING', 'This is not a cheque that is waiting to clear');
const chequePartRequired = () => new AppError(400, 'CHEQUE_PART_REQUIRED', 'More than one cheque of this payment is waiting; say which one (part_id)');
const ownerOnly = () => new AppError(403, 'FORBIDDEN', 'Only an Owner can do this');
const dateInFuture = () => new AppError(400, 'OPENING_DATE_IN_FUTURE', 'The date of the opening balance cannot be after today');
const afterFirstEntry = (firstEntry: string | null) => new AppError(409, 'OPENING_AFTER_FIRST_ENTRY',
  "The date cannot be after the supplier's first bill or payment in the software", { first_entry_date: firstEntry });

/** The guards' message prefixes (migration 202612310390 part 11) as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, (message: string) => AppError>> = {
  SUPPLIER_INACTIVE: supplierInactive,
  SUPPLIER_PAYMENT_NOT_WAITING: notWaiting,
  SUPPLIER_PAYMENT_NOT_COUNTED: notCounted,
  SUPPLIER_PAYMENT_REVERSAL_EXISTS: reversalExists,
  SUPPLIER_CHEQUE_NOT_WAITING: chequeNotWaiting,
  SUPPLIER_PAYMENT_OWNER_ONLY: ownerOnly,
  SUPPLIER_OPENING_OWNER_ONLY: ownerOnly,
  OPENING_DATE_IN_FUTURE: dateInFuture,
  OPENING_AFTER_FIRST_ENTRY: message => afterFirstEntry(/\((\d{4}-\d{2}-\d{2})\)/.exec(message)?.[1] ?? null),
  ACTOR_INVALID: () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again'),
};

export function mapLedgerGuard(error: unknown): unknown {
  if (fieldOf(error, 'code') !== RAISED) return error;
  const message = fieldOf(error, 'message') ?? '';
  const prefix = /^([A-Z_]+):/.exec(message)?.[1];
  return prefix !== undefined && Object.hasOwn(GUARD_ERRORS, prefix) ? GUARD_ERRORS[prefix]!(message) : error;
}

/** Per table: the payment (or supplier) a stored request belongs to. */
const REPLAY_SUBJECT = {
  supplier_payment: 'id', supplier_payment_reversal: 'payment_id', supplier_opening_balance: 'supplier_id',
  supplier_payment_decision: 'COALESCE(payment_id, (SELECT r.payment_id FROM supplier_payment_reversal r WHERE r.id = reversal_id))',
  supplier_cheque_event: `COALESCE(payment_id, purchase_bill_id,
    (SELECT COALESCE(t.payment_id, t.purchase_bill_id) FROM supplier_payment_part t WHERE t.id = payment_part_id))`,
} as const;
type LedgerTable = keyof typeof REPLAY_SUBJECT;

/** The record the caller already wrote under this key: what it is about; null when none; another body → 409 IDEMPOTENCY_CONFLICT. */
async function replayOf(db: Db, table: LedgerTable, auth: AuthContext, retry: LedgerRetry): Promise<string | null> {
  const previous = (await db.query<{ subject: string; request_hash: string }>(
    `SELECT ${REPLAY_SUBJECT[table]} AS subject, request_hash FROM ${table} WHERE branch_id = $1 AND created_by = $2 AND request_key = $3`,
    [auth.branchId, auth.userId, retry.key],
  )).rows[0];
  if (!previous) return null;
  assertSameRequest(previous.request_hash, retry.hash);
  return previous.subject;
}

async function paymentDetail(db: Db, id: string, branchId: string, scope: PaymentScope & { userId?: string } = { own: false }): Promise<SupplierPaymentDetail | null> {
  const found = (await paymentRows(db, branchId, { id, ...(scope.own ? { ownerId: scope.userId } : {}) }))[0];
  return found ? { ...found.row, rejected_reversals: await rejectedReversals(db, id) } : null;
}

/** The ledger lock of the database guards (same key), taken before the checks; held until commit. */
const lockLedger = (db: Db, key: string) => db.query('SELECT inventory_lock_supplier_ledger($1)', [key]);

const clip = (value: string) => (value.length <= 120 ? value : `${value.slice(0, 119)}…`);

async function tellOwners(client: Db, auth: AuthContext, actor: ActorRow, kind: 'PAYMENT' | 'REVERSAL', entityId: string, payment: SupplierPaymentRecord) {
  const facts = supplierPaymentNeededFacts.parse({
    payment_id: payment.id, kind, payment_number: payment.number, supplier_name: clip(payment.supplier.name), direction: payment.direction,
    // A reversal takes back only what counts (10.4a, A-6): the same as `amount` unless a cheque of it bounced.
    method: payment.method, amount: kind === 'REVERSAL' ? payment.counted_amount : payment.amount, written_by_name: clip(actor.display_name), written_role: actor.role,
  });
  await appendOutboxEvent(client, {
    eventType: SUPPLIER_PAYMENT_APPROVAL_NEEDED, branchId: auth.branchId, entityType: 'SUPPLIER_PAYMENT', entityId, locationId: null, facts,
    dedupeKey: `${SUPPLIER_PAYMENT_APPROVAL_NEEDED}:${entityId}`, actorId: actor.id,
  });
}

interface DecisionWrite { subject: { payment_id: string } | { reversal_id: string }; decision: 'APPROVED' | 'REJECTED'; reason: string | null; by: string; retry: LedgerRetry | null }
/** `retry` null: approved with the Owner's password on the writer's screen (`by`), in the writer's transaction. */
const insertDecision = async (client: Db, auth: AuthContext, write: DecisionWrite): Promise<Date> => (await client.query<{ created_at: Date }>(
  `INSERT INTO supplier_payment_decision (id, branch_id, payment_id, reversal_id, decision, reason, via_password, created_by, request_key, request_hash)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING created_at`,
  [randomUUID(), auth.branchId, 'payment_id' in write.subject ? write.subject.payment_id : null,
    'reversal_id' in write.subject ? write.subject.reversal_id : null, write.decision, write.reason, write.retry === null, write.by,
    write.retry?.key ?? null, write.retry?.hash ?? null],
)).rows[0]!.created_at;

export class PgSupplierLedgerRepository implements SupplierLedgerRepository {
  constructor(private readonly pool: Pool) {}

  /** One write: the request lock, the stored record of the same key (`view` of it), then `work` with the acting user's row. */
  private async write<T>(
    table: LedgerTable, auth: AuthContext, retry: LedgerRetry, view: (client: PoolClient, subject: string) => Promise<T | null>,
    work: (client: PoolClient, actor: ActorRow) => Promise<string | null>,
  ): Promise<T | null> {
    try {
      return await withTransaction(this.pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify([table, auth.branchId, auth.userId, retry.key])]);
        const subject = await replayOf(client, table, auth, retry) ?? await work(client, await readActor(client, auth, { lock: true }));
        return subject === null ? null : view(client, subject);
      });
    } catch (error) {
      throw mapLedgerGuard(error);
    }
  }

  private writePayment(table: LedgerTable, auth: AuthContext, retry: LedgerRetry, work: (client: PoolClient, actor: ActorRow) => Promise<string | null>) {
    return this.write(table, auth, retry, (client, id) => paymentDetail(client, id, auth.branchId), work);
  }

  async options(auth: AuthContext): Promise<SupplierPaymentOptions> {
    const db = readerFor(this.pool);
    const suppliers = await db.query<SupplierPaymentOptions['suppliers'][number]>('SELECT id, name FROM supplier_master WHERE active ORDER BY lower(name), id');
    const accounts = await moneyAccounts(db, auth.branchId);
    const today = await db.query<{ today: string }>("SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today");
    return { suppliers: suppliers.rows, accounts, today: today.rows[0]!.today };
  }

  async listPayments(query: PaymentPageQuery, scope: PaymentScope, auth: AuthContext): Promise<Page<SupplierPaymentRecord>> {
    const rows = await paymentRows(readerFor(this.pool), auth.branchId, {
      ...query, limit: query.limit + 1, ...(scope.own ? { ownerId: auth.userId } : {}),
    });
    return toPage(rows, query.limit, entry => entry.key, entry => entry.row);
  }

  async exportPayments(filters: SupplierPaymentFilters, max: number, auth: AuthContext): Promise<SupplierPaymentRecord[]> {
    return (await paymentRows(readerFor(this.pool), auth.branchId, { ...filters, limit: max + 1 })).map(entry => entry.row);
  }

  paymentSummary(auth: AuthContext) {
    return paymentSummary(readerFor(this.pool), auth.branchId);
  }

  getPayment(id: string, scope: PaymentScope, auth: AuthContext) {
    return paymentDetail(readerFor(this.pool), id, auth.branchId, { ...scope, userId: auth.userId });
  }

  async findReplay(record: 'PAYMENT' | 'REVERSAL', retry: LedgerRetry, auth: AuthContext) {
    const db = readerFor(this.pool);
    const id = await replayOf(db, record === 'PAYMENT' ? 'supplier_payment' : 'supplier_payment_reversal', auth, retry);
    return id === null ? null : paymentDetail(db, id, auth.branchId);
  }

  async createPayment(input: SupplierPaymentInput, approvedBy: string | null, retry: LedgerRetry, auth: AuthContext): Promise<SupplierPaymentDetail> {
    const saved = await this.writePayment('supplier_payment', auth, retry, async (client, actor) => {
      const supplier = (await client.query<{ active: boolean }>('SELECT active FROM supplier_master WHERE id = $1 FOR SHARE', [input.supplier_id])).rows[0];
      if (!supplier) throw supplierNotFound();
      if (!supplier.active) throw supplierInactive();
      await checkPartsInDatabase(client, auth.branchId, input.amount, input.parts, invalidPayment);
      const number = await nextDocNumber(client, auth.branchId, 'SUPPLIER_PAYMENT');
      const id = randomUUID();
      await client.query(
        `INSERT INTO supplier_payment (id, branch_id, payment_number, direction, supplier_id, amount, note, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, auth.branchId, number, input.direction, input.supplier_id, input.amount, input.note ?? null, actor.id, retry.key, retry.hash],
      );
      await insertParts(client, auth.branchId, { payment_id: id }, input.parts, invalidPayment);
      if (approvedBy !== null) {
        await insertDecision(client, auth, { subject: { payment_id: id }, decision: 'APPROVED', reason: null, by: approvedBy, retry: null });
      } else {
        const payment = (await paymentRows(client, auth.branchId, { id }))[0]!.row;
        if (payment.state === 'WAITING_APPROVAL') await tellOwners(client, auth, actor, 'PAYMENT', id, payment);
      }
      return id;
    });
    return saved!;
  }

  createReversal(paymentId: string, reason: string, approvedBy: string | null, retry: LedgerRetry, auth: AuthContext) {
    return this.writePayment('supplier_payment_reversal', auth, retry, async (client, actor) => {
      await lockLedger(client, `supplier_payment:${paymentId}`);
      const payment = (await paymentRows(client, auth.branchId, { id: paymentId, source: 'PAYMENT' }))[0]?.row;
      if (!payment) return null;
      if (payment.state === 'REVERSAL_WAITING' || payment.state === 'REVERSED') throw reversalExists();
      if (payment.state !== 'COUNTED') throw notCounted();
      const id = randomUUID();
      await client.query(
        `INSERT INTO supplier_payment_reversal (id, branch_id, payment_id, reason, created_by, request_key, request_hash) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, auth.branchId, paymentId, reason, actor.id, retry.key, retry.hash],
      );
      if (approvedBy !== null) {
        await insertDecision(client, auth, { subject: { reversal_id: id }, decision: 'APPROVED', reason: null, by: approvedBy, retry: null });
      } else if ((await paymentRows(client, auth.branchId, { id: paymentId }))[0]!.row.state === 'REVERSAL_WAITING') {
        await tellOwners(client, auth, actor, 'REVERSAL', id, payment);
      }
      return paymentId;
    });
  }

  decide(paymentId: string, reversalId: string | null, input: SupplierDecisionInput, retry: LedgerRetry, auth: AuthContext) {
    return this.writePayment('supplier_payment_decision', auth, retry, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      await lockLedger(client, `supplier_payment:${paymentId}`);
      const payment = (await paymentRows(client, auth.branchId, { id: paymentId, source: 'PAYMENT' }))[0]?.row;
      if (!payment) return null;
      if (reversalId === null) {
        if (payment.state !== 'WAITING_APPROVAL') throw notWaiting();
      } else {
        const known = await client.query('SELECT 1 FROM supplier_payment_reversal WHERE id = $1 AND payment_id = $2 AND branch_id = $3', [reversalId, paymentId, auth.branchId]);
        if (known.rowCount === 0) return null;
        if (payment.state !== 'REVERSAL_WAITING' || payment.reversal?.id !== reversalId) throw notWaiting();
      }
      const decision = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      const decidedAt = await insertDecision(client, auth, {
        subject: reversalId === null ? { payment_id: paymentId } : { reversal_id: reversalId }, decision, reason: input.reason ?? null, by: actor.id, retry,
      });
      const entityId = reversalId ?? paymentId;
      const facts = supplierPaymentResolvedFacts.parse({ payment_id: paymentId, outcome: decision, by_name: clip(actor.display_name), at: decidedAt.toISOString() });
      await appendOutboxEvent(client, {
        eventType: SUPPLIER_PAYMENT_APPROVAL_RESOLVED, branchId: auth.branchId, entityType: 'SUPPLIER_PAYMENT', entityId, locationId: null, facts,
        dedupeKey: `${SUPPLIER_PAYMENT_APPROVAL_RESOLVED}:${entityId}`, actorId: actor.id,
      });
      return paymentId;
    });
  }

  markCheque(subject: ChequeSubject, input: SupplierChequeInput, retry: LedgerRetry, auth: AuthContext) {
    const paymentId = 'payment_id' in subject ? subject.payment_id : null;
    const billId = 'purchase_bill_id' in subject ? subject.purchase_bill_id : null;
    const id = (paymentId ?? billId)!;
    return this.writePayment('supplier_cheque_event', auth, retry, async (client, actor) => {
      await lockLedger(client, paymentId !== null ? `supplier_payment:${paymentId}` : `supplier_bill_cheque:${id}`);
      const payment = (await paymentRows(client, auth.branchId, { id }))[0]?.row;
      if (!payment || (payment.source === 'PAYMENT') !== (paymentId !== null)) return null;
      const waiting = payment.parts.filter(part => part.state === 'CHEQUE_TO_CLEAR');
      const partId = input.part_id;
      if (partId !== undefined && !payment.parts.some(part => part.id === partId)) return null;
      if (partId === undefined && waiting.length > 1) throw chequePartRequired();
      const cheque = partId === undefined ? waiting[0] : waiting.find(part => part.id === partId);
      if (!cheque) throw chequeNotWaiting();
      // A cheque before slice 10.4a has no part of its own: its event names the payment or bill.
      const old = cheque.id === id;
      await client.query(
        `INSERT INTO supplier_cheque_event (id, branch_id, payment_id, purchase_bill_id, payment_part_id, outcome, reason, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [randomUUID(), auth.branchId, old ? paymentId : null, old ? billId : null, old ? null : cheque.id, input.outcome, input.reason ?? null, actor.id, retry.key, retry.hash],
      );
      return id;
    });
  }

  total(supplierId: string, auth: AuthContext) {
    return supplierTotal(readerFor(this.pool), supplierId, auth.branchId);
  }

  /**
   * Several figures of one moment: one read-only snapshot, so list, tiles, lines and pending entries always agree. Without
   * JIT: it took 7 of the 8 seconds of a statement over 20,000 payments (as in the variance and customer figures).
   */
  private snapshot<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL jit = off', work, undefined, true);
  }

  balances(query: SupplierBalanceQuery, auth: AuthContext) {
    return this.snapshot(client => supplierBalances(client, query, auth.branchId));
  }

  statement(supplierId: string, query: SupplierStatementQuery, auth: AuthContext) {
    return this.snapshot(client => supplierStatement(client, supplierId, query, auth.branchId));
  }

  openings(supplierId: string, auth: AuthContext) {
    return supplierOpenings(readerFor(this.pool), supplierId, auth.branchId);
  }

  saveOpening(supplierId: string, input: SupplierOpeningInput, retry: LedgerRetry, auth: AuthContext) {
    return this.write('supplier_opening_balance', auth, retry, (client, id) => supplierOpenings(client, id, auth.branchId), async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      await lockLedger(client, `supplier_opening:${auth.branchId}:${supplierId}`);
      const openings = await supplierOpenings(client, supplierId, auth.branchId);
      if (!openings) return null;
      const current = await openingOf(client, supplierId, auth.branchId);
      if ((current?.version_no ?? 0) !== input.expected_version) {
        throw new AppError(409, 'OPENING_CHANGED', 'The opening balance was changed meanwhile; look at it again', { current_version: current?.version_no ?? 0 });
      }
      const today = (await client.query<{ today: string }>("SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today")).rows[0]!.today;
      if (input.as_of_date > today) throw dateInFuture();
      if (openings.first_entry_date !== null && input.as_of_date > openings.first_entry_date) throw afterFirstEntry(openings.first_entry_date);
      await client.query(
        `INSERT INTO supplier_opening_balance (id, branch_id, supplier_id, amount, as_of_date, note, reason, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, CASE $4 WHEN 'SUPPLIER_OWES' THEN -$5::numeric ELSE $5::numeric END, $6, $7, $8, $9, $10, $11)`,
        [randomUUID(), auth.branchId, supplierId, input.side, input.amount, input.as_of_date, input.note ?? null, input.reason ?? null, actor.id, retry.key, retry.hash],
      );
      return supplierId;
    });
  }
}
