import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { lockOrderForPurchaser, orderOfCurrentLine } from '../../inventory/contracts/purchaser-reads.js';
import { readerFor, withTransaction } from '../../inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { markRecordLocked, queuePurchaserChange } from '../../platform/outbox/record-locks.js';
import type { DrawerCashOutContract } from '../../pos/contracts/drawer-cash-out.js';
import { fromMicro, paisaText, toPaisa } from '../domain/decimal.js';
import { ADVANCE_GIVEN, advanceGivenFacts, clip, MATCH_DIFFERENCE, matchDifferenceFacts } from '../domain/events.js';
import { matchLiveFields } from '../domain/live-rows.js';
import type { AdjustmentBody, AdvanceBody, EntriesQuery, ExpenseBody, MatchingQuery, ReviewBody, SettlementBody } from '../domain/money-schemas.js';
import type { AccountRow, AccountView, AdvanceRecipient, MatchDetail, MoneyResult, PosDrawerPart, Settlement } from '../domain/money-types.js';
import {
  balanceOf, entryById, entryOfSettlement, entryPage, givenAdvance, insertEntry, lockAccount, queueAccountRow, recentSettlements, settlementById,
} from './account-sql.js';
import { computedLine, computeLines, lineState, matchDetail, matchingPage, toMatchRow, type ComputedLine } from './matching.js';
import { inReadSnapshot } from './read-snapshot.js';
import { karachiToday } from './purchase-write.js';

/**
 * Persistence of PUR-2 (docs/engineering/pur-2-contract.md 6, 8): the
 * purchaser cash account, settlements, adjustments and the store matching.
 * Every method is scoped to auth.branchId; the service checks the route's
 * permission and the request shape first. Lock order (2.4): retry identity
 * (advisory) -> PO FOR SHARE -> purchases -> match line (advisory) ->
 * account FOR UPDATE -> POS (drawer advance only) -> inserts -> outbox ->
 * queued live rows (written at commit).
 */
export type MoneyAction = 'ADVANCE' | 'EXPENSE' | 'SETTLEMENT' | 'ADJUSTMENT' | 'MATCH_REVIEW';
export interface Retry { key: string; hash: string }
export interface Posted<T> { answer: T; replay: boolean }

const UNIQUE_VIOLATION = '23505';
export const purchaserNotFound = () => new AppError(404, 'PURCHASER_NOT_FOUND', 'Purchaser not found');
const lineNotFound = () => new AppError(404, 'PO_LINE_NOT_FOUND', 'Purchase order line not found');
const roleForbidden = () => new AppError(403, 'PURCHASER_ROLE_FORBIDDEN', 'A purchaser never records advances, settlements, adjustments or reviews');
const ownForbidden = () => new AppError(403, 'OWN_ACCOUNT_FORBIDDEN', 'Nobody records an advance, settlement or adjustment on his own account');
const reasonRequired = () => new AppError(400, 'REASON_REQUIRED', 'Write the reason (at least 3 characters)');

interface Target { id: string; display_name: string; active: boolean }

/** A PURCHASER user of the caller's branch, else 404 PURCHASER_NOT_FOUND. */
async function purchaserOf(client: Pick<PoolClient, 'query'>, auth: AuthContext, userId: string): Promise<Target> {
  const row = (await client.query<Target>({
    name: 'pur2-purchaser-of', text: `SELECT id, display_name, active FROM app_user WHERE id = $1 AND branch_id = $2 AND role = 'PURCHASER'`,
    values: [userId, auth.branchId],
  })).rows[0];
  if (!row) throw purchaserNotFound();
  return row;
}

/** Self-rules of advance, settlement and adjustment (3): role first, then own account. */
function notPurchaserNotOwn(auth: AuthContext, targetId: string): void {
  if (auth.role === 'PURCHASER') throw roleForbidden();
  if (targetId === auth.userId) throw ownForbidden();
}

const isUniqueOn = (error: unknown, constraint: string) => typeof error === 'object' && error !== null && 'code' in error
  && error.code === UNIQUE_VIOLATION && 'constraint' in error && error.constraint === constraint;

export class PgPurchaserMoneyRepository {
  /** `drawer`: the POS drawer cash-out contract (server.ts passes POS's implementation); without it a drawer advance is refused. */
  constructor(readonly pool: Pool, private readonly drawer: DrawerCashOutContract | null = null) {}

  /**
   * 2.4 point 0 (rev 3): the retry advisory lock FIRST, then the stored
   * identity under it (replay, or 409 IDEMPOTENCY_CONFLICT); otherwise the
   * work and the identity in the same transaction. A lost race on the
   * identity's primary key rolls back the whole transaction; the stored row is
   * then read and replayed in a NEW transaction.
   */
  private async post<T>(auth: AuthContext, action: MoneyAction, retry: Retry,
    work: (client: PoolClient) => Promise<{ resultId: string; answer: T }>, replay: (client: PoolClient, resultId: string) => Promise<T>): Promise<Posted<T>> {
    const stored = async (client: PoolClient): Promise<Posted<T> | null> => {
      const row = (await client.query<{ request_hash: string; action: string; result_id: string }>({
        name: 'pur2-money-request',
        text: 'SELECT request_hash, action, result_id FROM purchaser_money_request WHERE branch_id = $1 AND actor_id = $2 AND request_key = $3',
        values: [auth.branchId, auth.userId, retry.key],
      })).rows[0];
      if (!row) return null;
      if (row.request_hash !== retry.hash || row.action !== action) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for another request');
      }
      return { answer: await replay(client, row.result_id), replay: true };
    };
    try {
      return await withTransaction(this.pool, async client => {
        await client.query({
          name: 'pur2-money-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          values: [`purchaser-money:${auth.branchId}:${auth.userId}:${retry.key}`],
        });
        const known = await stored(client);
        if (known) return known;
        const done = await work(client);
        await client.query({
          name: 'pur2-money-request-insert',
          text: 'INSERT INTO purchaser_money_request (branch_id, actor_id, request_key, request_hash, action, result_id) VALUES ($1, $2, $3, $4, $5, $6)',
          values: [auth.branchId, auth.userId, retry.key, retry.hash, action, done.resultId],
        });
        return { answer: done.answer, replay: false };
      });
    } catch (error) {
      if (!isUniqueOn(error, 'purchaser_money_request_pkey')) throw error;
      const known = await withTransaction(this.pool, stored);
      if (!known) throw error;
      return known;
    }
  }

  /** 8.2 MoneyResult of an entry: FULL for view_all holders and the account holder himself, GIVER otherwise. */
  private async moneyResult(client: PoolClient, auth: AuthContext, entryId: string, extra: { settlement?: Settlement } = {}): Promise<MoneyResult> {
    const entry = await entryById(client, auth.branchId, entryId, this.drawer);
    const { purchaser_id: purchaserId, ...cashEntry } = entry;
    let pos: PosDrawerPart | undefined;
    if (entry.kind === 'ADVANCE' && entry.source === 'POS_DRAWER') {
      const link = (await client.query<{ pos_cash_entry_id: string }>({
        name: 'pur2-entry-pos-link', text: 'SELECT pos_cash_entry_id FROM purchaser_cash_entry WHERE id = $1', values: [entryId],
      })).rows[0];
      const part = link && this.drawer ? (await this.drawer.drawerParts(client, auth.branchId, [link.pos_cash_entry_id])).get(link.pos_cash_entry_id) : undefined;
      if (part) pos = { shift_id: part.shiftId, counter_name: part.counterName, drawer_after: paisaText(toPaisa(part.drawerAfter)) };
    }
    if (hasPermission(auth, 'purchaser.account.view_all') || purchaserId === auth.userId) {
      return { view: 'FULL', entry: cashEntry, balance: paisaText(await balanceOf(client, purchaserId)), ...extra, ...(pos ? { pos } : {}) };
    }
    return { view: 'GIVER', entry: givenAdvance(cashEntry), ...(pos ? { pos } : {}) };
  }

  /* ---------- 8.3 expense ---------- */

  async expense(auth: AuthContext, input: ExpenseBody, retry: Retry): Promise<Posted<MoneyResult>> {
    return this.post(auth, 'EXPENSE', retry, async client => {
      await purchaserOf(client, auth, auth.userId);
      if (input.reason === null || input.reason.length < 3) throw reasonRequired();
      const { today, twoBack } = await karachiToday(client);
      if (input.spent_on < twoBack || input.spent_on > today) {
        throw new AppError(400, 'EXPENSE_DATE_INVALID', `The expense date must be from ${twoBack} to ${today}`, { earliest: twoBack, latest: today });
      }
      if (!await lockAccount(client, auth.branchId, auth.userId)) throw purchaserNotFound();
      const id = await insertEntry(client, auth, {
        purchaserId: auth.userId, kind: 'EXPENSE', amount: -toPaisa(input.amount), entryDate: input.spent_on, reason: input.reason,
      });
      await queueAccountRow(client, auth.branchId, auth.userId);
      return { resultId: id, answer: await this.moneyResult(client, auth, id) };
    }, (client, id) => this.moneyResult(client, auth, id));
  }

  /* ---------- 8.6 advance ---------- */

  async advance(auth: AuthContext, userId: string, input: AdvanceBody, retry: Retry): Promise<Posted<MoneyResult>> {
    return this.post(auth, 'ADVANCE', retry, async client => {
      // 6.2 step 2.
      const target = await purchaserOf(client, auth, userId);
      notPurchaserNotOwn(auth, target.id);
      if (!target.active) throw new AppError(409, 'PURCHASER_NOT_ACTIVE', `${target.display_name} is not active`);
      const code = input.source === 'HAND' ? 'purchaser.advance.give' : 'purchaser.advance.drawer';
      if (!hasPermission(auth, code)) throw new AppError(403, 'FORBIDDEN', `This action needs the permission "${code}"`);
      const roles = input.source === 'HAND' ? ['OWNER', 'MANAGER'] : ['OWNER', 'MANAGER', 'CASHIER'];
      if (!roles.includes(auth.role)) {
        throw new AppError(403, 'ADVANCE_ROLE_FORBIDDEN', input.source === 'HAND'
          ? 'An advance from hand is given by an Owner or a Manager' : 'An advance from a POS drawer is given by an Owner, a Manager or a Cashier');
      }
      // Step 3: the account; step 4: POS (its errors roll everything back).
      if (!await lockAccount(client, auth.branchId, target.id)) throw purchaserNotFound();
      const id = randomUUID();   // server-generated (review note a): the POS key 'pur-adv-<id>' never comes from a client
      let posCashEntryId: string | null = null;
      if (input.source === 'POS_DRAWER') {
        if (!this.drawer) throw new AppError(409, 'NO_OPEN_SHIFT', 'POS drawers are not available on this server');
        const written = await this.drawer.cashOutForPurchaserAdvance(client, auth, {
          amount: input.amount, reason: `Advance to purchaser ${clip(target.display_name, 170)}`, requestKey: `pur-adv-${id}`,
          requestHash: createHash('sha256').update(`PURCHASER_ADVANCE:${id}:${input.amount}`).digest('hex'),
        });
        posCashEntryId = written.cashEntryId;
      }
      // Step 5.
      const { today } = await karachiToday(client);
      await insertEntry(client, auth, {
        purchaserId: target.id, kind: 'ADVANCE', amount: toPaisa(input.amount), entryDate: today, source: input.source, posCashEntryId,
        reason: input.note,
      }, id);
      const giver = (await client.query<{ name: string }>({ name: 'pur2-user-name', text: 'SELECT display_name AS name FROM app_user WHERE id = $1', values: [auth.userId] })).rows[0]!;
      await appendOutboxEvent(client, {
        eventType: ADVANCE_GIVEN, branchId: auth.branchId, entityType: 'PURCHASER_ACCOUNT', entityId: target.id, locationId: null,
        facts: advanceGivenFacts.parse({ entry_id: id, purchaser_user_id: target.id, given_by_name: clip(giver.name, 120), source: input.source }),
        dedupeKey: `pca:${id}`, actorId: auth.userId,
      });
      await queueAccountRow(client, auth.branchId, target.id);
      return { resultId: id, answer: await this.moneyResult(client, auth, id) };
    }, (client, id) => this.moneyResult(client, auth, id));
  }

  /** 8.6a: active PURCHASER users of the branch, by name, never the caller; no balance. */
  async advanceRecipients(auth: AuthContext): Promise<AdvanceRecipient[]> {
    return (await readerFor(this.pool).query<AdvanceRecipient>({
      name: 'pur2-advance-recipients',
      text: `SELECT id AS purchaser_id, display_name AS name FROM app_user
             WHERE branch_id = $1 AND role = 'PURCHASER' AND active AND id <> $2 ORDER BY display_name, id`,
      values: [auth.branchId, auth.userId],
    })).rows;
  }

  /* ---------- 8.7 settlement ---------- */

  async settle(auth: AuthContext, userId: string, input: SettlementBody, retry: Retry): Promise<Posted<MoneyResult>> {
    const answer = async (client: PoolClient, settlementId: string) => this.moneyResult(client, auth, await entryOfSettlement(client, settlementId),
      { settlement: await settlementById(client, auth.branchId, settlementId) });
    return this.post(auth, 'SETTLEMENT', retry, async client => {
      const target = await purchaserOf(client, auth, userId);
      notPurchaserNotOwn(auth, target.id);
      if (!await lockAccount(client, auth.branchId, target.id)) throw purchaserNotFound();
      const balance = await balanceOf(client, target.id);
      if (balance !== toPaisa(input.expected_balance)) {
        throw new AppError(409, 'BALANCE_CHANGED', 'The balance changed since you opened the dialog', { balance: paisaText(balance) });
      }
      if (balance === 0n) throw new AppError(409, 'NOTHING_TO_SETTLE', `${target.display_name}'s account is settled`);
      const amount = toPaisa(input.amount);
      const abs = balance < 0n ? -balance : balance;
      if (amount > abs) throw new AppError(400, 'SETTLEMENT_TOO_LARGE', `At most Rs ${paisaText(abs)} can be settled`, { balance: paisaText(balance) });
      const returned = balance > 0n ? amount : 0n;
      const paid = balance < 0n ? amount : 0n;
      const id = randomUUID();
      await client.query({
        name: 'pur2-insert-settlement',
        text: `INSERT INTO purchaser_settlement (id, branch_id, purchaser_id, balance_before, returned_amount, paid_amount, balance_after, note, settled_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        values: [id, auth.branchId, target.id, paisaText(balance), paisaText(returned), paisaText(paid), paisaText(balance - returned + paid),
          input.note, auth.userId],
      });
      const { today } = await karachiToday(client);
      await insertEntry(client, auth, {
        purchaserId: target.id, kind: returned > 0n ? 'RETURNED' : 'PAID_TO_PURCHASER', amount: returned > 0n ? -returned : paid, entryDate: today,
        settlementId: id,
      });
      await queueAccountRow(client, auth.branchId, target.id);
      return { resultId: id, answer: await answer(client, id) };
    }, answer);
  }

  /* ---------- 8.8 adjustment ---------- */

  async adjust(auth: AuthContext, userId: string, input: AdjustmentBody, retry: Retry): Promise<Posted<MoneyResult>> {
    return this.post(auth, 'ADJUSTMENT', retry, async client => {
      const target = await purchaserOf(client, auth, userId);
      notPurchaserNotOwn(auth, target.id);
      if (input.reason === null || input.reason.length < 3) throw reasonRequired();
      if (!await lockAccount(client, auth.branchId, target.id)) throw purchaserNotFound();
      const { today } = await karachiToday(client);
      const id = await insertEntry(client, auth, {
        purchaserId: target.id, kind: 'ADJUSTMENT', amount: toPaisa(input.amount), entryDate: today, reason: input.reason,
      });
      await queueAccountRow(client, auth.branchId, target.id);
      return { resultId: id, answer: await this.moneyResult(client, auth, id) };
    }, (client, id) => this.moneyResult(client, auth, id));
  }

  /* ---------- 8.4, 8.5 reads ---------- */

  private async accountView(client: Pick<PoolClient, 'query'>, auth: AuthContext, target: Target, query: EntriesQuery):
    Promise<{ view: AccountView; next_cursor: string | null }> {
    const balance = (await client.query<{ n: string }>({
      name: 'pur2-account-balance-branch',
      text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM purchaser_cash_entry WHERE purchaser_id = $1 AND branch_id = $2',
      values: [target.id, auth.branchId],
    })).rows[0]!.n;
    const page = await entryPage(client, auth.branchId, target.id, query, this.drawer);
    return {
      view: { purchaser_id: target.id, purchaser_name: target.display_name, active: target.active, balance: paisaText(toPaisa(balance)), entries: page.entries },
      next_cursor: page.next_cursor,
    };
  }

  /** 8.4: his own account; a caller who is not a Purchaser of the branch has none (404). */
  async ownAccount(auth: AuthContext, query: EntriesQuery): Promise<{ view: AccountView; next_cursor: string | null }> {
    return inReadSnapshot(this.pool, async client => this.accountView(client, auth, await purchaserOf(client, auth, auth.userId), query));
  }

  /** 8.5 list: every PURCHASER of the branch, active first, then name. */
  async accounts(auth: AuthContext): Promise<AccountRow[]> {
    const rows = (await readerFor(this.pool).query<{
      purchaser_id: string; purchaser_name: string; active: boolean; balance: string; last_entry_at: Date | null; last_settlement_at: Date | null;
      entry_count: number;
    }>({
      name: 'pur2-accounts',
      text: `SELECT u.id AS purchaser_id, u.display_name AS purchaser_name, u.active,
                    COALESCE(e.balance, 0)::numeric(14,2)::text AS balance, e.last_entry_at, s.last_settlement_at, COALESCE(e.n, 0)::int AS entry_count
             FROM app_user u
             LEFT JOIN LATERAL (SELECT sum(amount) AS balance, max(created_at) AS last_entry_at, count(*) AS n
                                FROM purchaser_cash_entry WHERE purchaser_id = u.id AND branch_id = u.branch_id) e ON true
             LEFT JOIN LATERAL (SELECT max(created_at) AS last_settlement_at FROM purchaser_settlement
                                WHERE purchaser_id = u.id AND branch_id = u.branch_id) s ON true
             WHERE u.branch_id = $1 AND u.role = 'PURCHASER'
             ORDER BY u.active DESC, u.display_name, u.id`,
      values: [auth.branchId],
    })).rows;
    return rows.map(r => ({
      purchaser_id: r.purchaser_id, purchaser_name: r.purchaser_name, active: r.active, balance: paisaText(toPaisa(r.balance)),
      last_entry_at: r.last_entry_at ? r.last_entry_at.toISOString() : null,
      last_settlement_at: r.last_settlement_at ? r.last_settlement_at.toISOString() : null, entry_count: r.entry_count,
    }));
  }

  /** 8.5 detail: the account view with filters, and the last 20 settlements. */
  async accountDetail(auth: AuthContext, userId: string, query: EntriesQuery):
    Promise<{ view: AccountView & { settlements: Settlement[] }; next_cursor: string | null }> {
    return inReadSnapshot(this.pool, async client => {
      const { view, next_cursor } = await this.accountView(client, auth, await purchaserOf(client, auth, userId), query);
      return { view: { ...view, settlements: await recentSettlements(client, auth.branchId, userId) }, next_cursor };
    });
  }

  /* ---------- 8.9 – 8.11 matching ---------- */

  /** Asia/Karachi today (the matching window's default end). */
  async today(): Promise<string> {
    return (await readerFor(this.pool).query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  }

  async matching(auth: AuthContext, query: MatchingQuery, window: { from: string; to: string }) {
    return inReadSnapshot(this.pool, client => matchingPage(client, auth, query, window));
  }

  async matchLine(auth: AuthContext, poLineId: string): Promise<MatchDetail> {
    return inReadSnapshot(this.pool, async client => {
      const po = await orderOfCurrentLine(client, auth.branchId, poLineId);
      const line = po ? await computedLine(client, auth.branchId, po.purchase_order_id, poLineId) : null;
      if (!line) throw lineNotFound();
      return matchDetail(client, auth, line);
    });
  }

  /** 8.11 / 6.5: accept the difference or post an adjustment for it (PKQ-16). */
  async review(auth: AuthContext, poLineId: string, input: ReviewBody, retry: Retry): Promise<Posted<MatchDetail>> {
    const detailOf = async (client: PoolClient, reviewId: string) => {
      const row = (await client.query<{ purchase_order_id: string; purchase_order_line_id: string }>({
        name: 'pur2-review-of', text: 'SELECT purchase_order_id, purchase_order_line_id FROM purchaser_match_review WHERE id = $1 AND branch_id = $2',
        values: [reviewId, auth.branchId],
      })).rows[0];
      const line = row ? await computedLine(client, auth.branchId, row.purchase_order_id, row.purchase_order_line_id) : null;
      if (!line) throw lineNotFound();
      return matchDetail(client, auth, line);
    };
    return this.post(auth, 'MATCH_REVIEW', retry, async client => {
      if (auth.role === 'PURCHASER') throw roleForbidden();
      // 6.5 step 2: the PO row FOR SHARE (serialised with receipts), then re-check the line is still a current line of that PO (review note c).
      const head = await orderOfCurrentLine(client, auth.branchId, poLineId);
      if (!head) throw lineNotFound();
      const po = await lockOrderForPurchaser(client, auth.branchId, head.purchase_order_id);
      if (!po || !po.lines.some(l => l.id === poLineId && l.revision === po.revision)) throw lineNotFound();
      await client.query({
        name: 'pur2-match-line-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [`purchaser_match:${poLineId}`],
      });
      markRecordLocked(client, 'PURCHASER_MATCH', poLineId);
      const line = await computedLine(client, auth.branchId, po.purchase_order_id, poLineId);
      if (!line) throw lineNotFound();
      if (line.status !== 'NEEDS_REVIEW') {
        throw new AppError(409, 'MATCH_NOT_REVIEWABLE', `This line is ${line.status}; only a line that needs review can be reviewed`, { row: toMatchRow(line, auth) });
      }
      if (lineState(line) !== input.state) {
        throw new AppError(409, 'MATCH_CHANGED', 'The figures of this line changed; check it again', { row: toMatchRow(line, auth) });
      }
      // Step 3.
      let cashEntryId: string | null = null;
      if (input.outcome === 'ADJUSTED' && input.adjustment) {
        const adjustment = input.adjustment;
        if (adjustment.reason === null || adjustment.reason.length < 3) throw reasonRequired();
        if (!line.receivedBy.has(adjustment.purchaser_id)) {
          throw new AppError(400, 'ADJUSTMENT_PURCHASER_INVALID', 'The adjustment goes to a purchaser with a received purchase on this line');
        }
        notPurchaserNotOwn(auth, adjustment.purchaser_id);
        if (!await lockAccount(client, auth.branchId, adjustment.purchaser_id)) throw purchaserNotFound();
        const { today } = await karachiToday(client);
        cashEntryId = await insertEntry(client, auth, {
          purchaserId: adjustment.purchaser_id, kind: 'ADJUSTMENT', amount: toPaisa(adjustment.amount), entryDate: today, reason: adjustment.reason,
          poLineId,
        });
        await queueAccountRow(client, auth.branchId, adjustment.purchaser_id);
      }
      // Step 4.
      const id = randomUUID();
      await client.query({
        name: 'pur2-insert-review',
        text: `INSERT INTO purchaser_match_review (id, branch_id, purchase_order_id, purchase_order_line_id, outcome, ordered_quantity, bought_quantity,
                 received_quantity, purchaser_amount, store_amount, note, cash_entry_id, reviewed_by, session_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        values: [id, auth.branchId, po.purchase_order_id, poLineId, input.outcome, fromMicro(line.ordered), fromMicro(line.bought),
          fromMicro(line.received), paisaText(line.purchaserAmount), paisaText(line.storeAmount), input.note, cashEntryId, auth.userId,
          auth.sessionId ?? null],
      });
      queuePurchaserChange(client, auth.branchId, {
        kind: 'match', poLineId,
        fields: matchLiveFields.parse({ purchase_order_line_id: poLineId, purchase_order_id: po.purchase_order_id, last_review_id: id }),
      });
      return { resultId: id, answer: await detailOf(client, id) };
    }, detailOf);
  }
}

/**
 * 5.3: after a receipt (or a Manager link) marked purchases RECEIVED, the
 * outbox event purchaser.match_difference for each line of those purchases
 * whose status became NEEDS_REVIEW. Runs in the caller's transaction (the PO
 * row is locked; the receipt's lines are written). No figures in the facts.
 */
export async function notifyMatchDifferences(client: PoolClient, auth: AuthContext, input: {
  purchaseOrderId: string; goodsReceiptId: string; purchaseIds: readonly string[];
}): Promise<void> {
  if (input.purchaseIds.length === 0) return;
  const linked = (await client.query<{ pack_variant_id: string; purchaser_id: string }>({
    name: 'pur2-linked-packs',
    text: `SELECT DISTINCT l.pack_variant_id, p.purchaser_id FROM purchaser_purchase p
           JOIN purchaser_purchase_line l ON l.purchase_id = p.id AND l.revision = p.revision
           WHERE p.id = ANY($1::uuid[]) AND p.branch_id = $2`,
    values: [[...input.purchaseIds], auth.branchId],
  })).rows;
  const packs = new Set(linked.map(r => r.pack_variant_id));
  const lines: ComputedLine[] = (await computeLines(client, auth.branchId, [input.purchaseOrderId]))
    .filter(l => packs.has(l.base.pack_variant_id) && l.status === 'NEEDS_REVIEW');
  for (const line of lines) {
    const ids = new Set(linked.filter(r => r.pack_variant_id === line.base.pack_variant_id).map(r => r.purchaser_id));
    const names = line.purchasers.filter(p => ids.has(p.id)).map(p => p.name).join(', ');
    await appendOutboxEvent(client, {
      eventType: MATCH_DIFFERENCE, branchId: auth.branchId, entityType: 'PURCHASE_ORDER', entityId: line.base.purchase_order_id, locationId: null,
      facts: matchDifferenceFacts.parse({
        purchase_order_id: line.base.purchase_order_id, po_number: line.base.po_number, purchase_order_line_id: line.base.purchase_order_line_id,
        item_name: clip(line.base.item_name, 60), purchaser_name: clip(names || line.purchasers[0]?.name || 'Purchaser', 120),
      }),
      dedupeKey: `match:${line.base.purchase_order_line_id}:${input.goodsReceiptId}`, actorId: auth.userId,
    });
  }
}

