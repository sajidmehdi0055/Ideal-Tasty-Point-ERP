import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  accountDetailQuerySchema, accountQuerySchema, adjustmentSchema, advanceSchema, expenseSchema, matchingQuerySchema, reviewSchema, settlementSchema,
} from '../domain/money-schemas.js';
import { idSchema, requestHash, requestKey } from '../domain/schemas.js';
import { purchaserNotFound, type PgPurchaserMoneyRepository } from '../persistence/pg-purchaser-money-repository.js';

/** 401 without a context; 403 unless it holds at least one of the codes. */
function requireAny(context: unknown, codes: string[]): AuthContext {
  const auth = requireAuthenticated(context);
  if (!codes.some(code => hasPermission(auth, code))) {
    throw new AppError(403, 'FORBIDDEN', `This action needs one of the permissions ${codes.map(c => `"${c}"`).join(', ')}`);
  }
  return auth;
}

/** A path id: anything that is not a uuid is simply not found. */
function pathId(value: unknown, notFound: () => AppError): string {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
}

const lineNotFound = () => new AppError(404, 'PO_LINE_NOT_FOUND', 'Purchase order line not found');

/**
 * PUR-2 service (docs/engineering/pur-2-contract.md 8): permission first
 * (403), then the Idempotency-Key and the request shape (400), then the
 * repository. The retry hash covers the route, the path ids and the
 * normalised body (8.1).
 */
export class PurchaserMoneyService {
  constructor(readonly repository: PgPurchaserMoneyRepository) {}

  /** 8.3 My expense. */
  expense(body: unknown, key: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.expense.record');
    const k = requestKey(key);
    const input = expenseSchema.parse(body);
    return this.repository.expense(auth, input, { key: k, hash: requestHash({ route: 'EXPENSE', body: input }) });
  }

  /** 8.4 My account. */
  ownAccount(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.account.own');
    return this.repository.ownAccount(auth, accountQuerySchema.parse(query ?? {}));
  }

  /** 8.5 Purchaser accounts. */
  accounts(context: unknown) {
    return this.repository.accounts(requirePermission(context, 'purchaser.account.view_all'));
  }

  /** 8.5 Account detail. */
  accountDetail(userId: unknown, query: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.account.view_all');
    const id = pathId(userId, purchaserNotFound);
    return this.repository.accountDetail(auth, id, accountDetailQuerySchema.parse(query ?? {}));
  }

  /** 8.6 Advance (hand: purchaser.advance.give; drawer: purchaser.advance.drawer, checked per source by the repository). */
  advance(userId: unknown, body: unknown, key: unknown, context: unknown) {
    const auth = requireAny(context, ['purchaser.advance.give', 'purchaser.advance.drawer']);
    const k = requestKey(key);
    const id = pathId(userId, purchaserNotFound);
    const input = advanceSchema.parse(body);
    return this.repository.advance(auth, id, input, { key: k, hash: requestHash({ route: 'ADVANCE', user_id: id, body: input }) });
  }

  /** 8.6a The advance picker. */
  advanceRecipients(context: unknown) {
    return this.repository.advanceRecipients(requireAny(context, ['purchaser.advance.give', 'purchaser.advance.drawer']));
  }

  /** 8.7 Settlement. */
  settle(userId: unknown, body: unknown, key: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.account.settle');
    const k = requestKey(key);
    const id = pathId(userId, purchaserNotFound);
    const input = settlementSchema.parse(body);
    return this.repository.settle(auth, id, input, { key: k, hash: requestHash({ route: 'SETTLEMENT', user_id: id, body: input }) });
  }

  /** 8.8 Adjustment. */
  adjust(userId: unknown, body: unknown, key: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.account.settle');
    const k = requestKey(key);
    const id = pathId(userId, purchaserNotFound);
    const input = adjustmentSchema.parse(body);
    return this.repository.adjust(auth, id, input, { key: k, hash: requestHash({ route: 'ADJUSTMENT', user_id: id, body: input }) });
  }

  /** 8.9 Matching list: default the last 30 days, at most 92 (400 VALIDATION_ERROR beyond). */
  async matching(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.match.view');
    const parsed = matchingQuerySchema.parse(query ?? {});
    const today = await this.repository.today();
    const to = parsed.date_to ?? today;
    const from = parsed.date_from ?? shiftDate(to, -30);
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (days < 0) throw new AppError(400, 'VALIDATION_ERROR', 'date_from must not be after date_to', { field: 'date_from' });
    if (days > 92) throw new AppError(400, 'VALIDATION_ERROR', 'The matching window is at most 92 days', { field: 'date_from' });
    return this.repository.matching(auth, parsed, { from, to });
  }

  /** 8.10 Matching detail. */
  matchLine(poLineId: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.match.view');
    return this.repository.matchLine(auth, pathId(poLineId, lineNotFound));
  }

  /** 8.11 Review. */
  review(poLineId: unknown, body: unknown, key: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.match.review');
    const k = requestKey(key);
    const id = pathId(poLineId, lineNotFound);
    const input = reviewSchema.parse(body);
    return this.repository.review(auth, id, input, { key: k, hash: requestHash({ route: 'MATCH_REVIEW', po_line_id: id, body: input }) });
  }
}

/** "2026-12-14" + n days (UTC calendar arithmetic on a plain date). */
function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
