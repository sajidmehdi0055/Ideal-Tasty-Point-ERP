import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../../src/auth/context.js';
import { AppError } from '../../../src/errors.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../../src/platform/live/visibility.js';
import { clearRecordLocks, queuePurchaserChange, takePurchaserChanges } from '../../../src/platform/outbox/record-locks.js';
import { ShiftService } from '../../../src/pos/application/shift-service.js';
import type { PosPaymentRepository } from '../../../src/pos/application/payment-repository.js';
import { PurchaserMoneyService } from '../../../src/purchaser/application/purchaser-money-service.js';
import { paisaText, toPaisa } from '../../../src/purchaser/domain/decimal.js';
import { advanceGivenFacts, matchDifferenceFacts } from '../../../src/purchaser/domain/events.js';
import { accountLiveFields, matchLiveFields } from '../../../src/purchaser/domain/live-rows.js';
import { adjustmentSchema, advanceSchema, expenseSchema, reviewSchema, settlementSchema } from '../../../src/purchaser/domain/money-schemas.js';
import type { PgPurchaserMoneyRepository } from '../../../src/purchaser/persistence/pg-purchaser-money-repository.js';
import { stateToken } from '../../../src/purchaser/persistence/matching.js';

/**
 * PUR-2 pieces without a database (docs/engineering/pur-2-contract.md 2.1,
 * 5.2, 8, 10, 11): money parsing, request schemas, live row allowlists and
 * visibility, notification facts, the service's check order, and the POS
 * route's refusal of the reserved "pur-adv-" key (review note b).
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = id(1);
const OTHER = id(2);
const ctx = (role: string, permissions: string[], extra: Partial<AuthContext> = {}): AuthContext =>
  ({ userId: ME, role, branchId: 'b1', permissions: new Set(permissions), ...extra });
const change = (type: string, userId: string | null, over: Partial<LiveChange> = {}): LiveChange => ({
  branch_id: 'b1', type, id: id(50), location_ids: [], view_permission: type === 'PURCHASER_ACCOUNT' ? 'purchaser.account.view_all' : 'purchaser.match.view',
  version: '1', seq: 1, op: 'UPSERT', fields: {}, department_id: null, user_id: userId, ...over,
});
const codeOf = (fn: () => unknown) => {
  try { fn(); } catch (error) { return error instanceof AppError ? error.code : (error as Error).name; }
  return 'OK';
};

describe('money (2.1): integer paisa, two decimals, never floats', () => {
  it('parses and prints exactly', () => {
    expect(toPaisa('20000')).toBe(2_000_000n);
    expect(toPaisa('-300.5')).toBe(-30_050n);
    expect(paisaText(-30_050n)).toBe('-300.50');
    expect(paisaText(0n)).toBe('0.00');
    expect(paisaText(toPaisa('0.1') + toPaisa('0.2'))).toBe('0.30');
    expect(() => toPaisa('1.005')).toThrow();
  });

  it('request money: > 0 and ≤ 99 999 999.99; signed ≠ 0 for adjustments; normalised to two decimals', () => {
    expect(advanceSchema.parse({ amount: '20000', source: 'HAND' })).toEqual({ amount: '20000.00', source: 'HAND', note: null });
    expect(advanceSchema.parse({ amount: '99999999.99', source: 'POS_DRAWER', note: '  ' }).note).toBeNull();
    for (const amount of ['0', '0.00', '-1', '1.234', '100000000', '1e3', ' ', '', '١٢']) {
      expect({ amount, ok: advanceSchema.safeParse({ amount, source: 'HAND' }).success }).toEqual({ amount, ok: false });
    }
    expect(advanceSchema.safeParse({ amount: '5', source: 'HAND', note: 'ab' }).success).toBe(false);
    expect(advanceSchema.safeParse({ amount: '5', source: 'HAND', balance: '1' }).success).toBe(false);
    expect(adjustmentSchema.parse({ amount: '-450.5', reason: 'Short tin' })).toEqual({ amount: '-450.50', reason: 'Short tin' });
    expect(adjustmentSchema.safeParse({ amount: '0', reason: 'Short tin' }).success).toBe(false);
    expect(adjustmentSchema.parse({ amount: '5' }).reason).toBeNull();
    expect(settlementSchema.parse({ expected_balance: '-300', amount: '300' })).toEqual({ expected_balance: '-300.00', amount: '300.00', note: null });
    expect(expenseSchema.safeParse({ amount: '5', reason: 'Fare', spent_on: '2026-02-30' }).success).toBe(false);
    expect(expenseSchema.safeParse({ amount: '5', reason: 'Fare⁦', spent_on: '2026-12-14' }).success).toBe(false);
  });

  it('review: adjustment exactly when ADJUSTED; the state is a sha256 token', () => {
    const state = 'a'.repeat(64);
    expect(reviewSchema.safeParse({ outcome: 'ACCEPTED', state }).success).toBe(true);
    expect(reviewSchema.safeParse({ outcome: 'ADJUSTED', state }).success).toBe(false);
    expect(reviewSchema.safeParse({ outcome: 'ACCEPTED', state, adjustment: { purchaser_id: ME, amount: '5', reason: 'abc' } }).success).toBe(false);
    expect(reviewSchema.safeParse({ outcome: 'ADJUSTED', state, adjustment: { purchaser_id: ME, amount: '5', reason: 'abc' } }).success).toBe(true);
    expect(reviewSchema.safeParse({ outcome: 'ACCEPTED', state: 'x' }).success).toBe(false);
    const token = stateToken(10_000_000n, 10_000_000n, 9_000_000n, 450_000n, 405_000n, null);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(stateToken(10_000_000n, 10_000_000n, 9_000_000n, 450_000n, 405_000n, id(3))).not.toBe(token);
  });
});

describe('live rows and visibility (10.1, 10.2)', () => {
  it('the row schemas carry exactly their keys, no amount', () => {
    const account = { purchaser_id: ME, purchaser_name: 'Aslam', entry_count: 3, last_entry_at: '2026-12-14T08:00:00.000Z' };
    expect(accountLiveFields.safeParse(account).success).toBe(true);
    for (const extra of [{ balance: '1' }, { amount: '1' }, { reason: 'x' }]) expect(accountLiveFields.safeParse({ ...account, ...extra }).success).toBe(false);
    const match = { purchase_order_line_id: ME, purchase_order_id: OTHER, last_review_id: id(3) };
    expect(matchLiveFields.safeParse(match).success).toBe(true);
    for (const extra of [{ difference_quantity: '1' }, { store_amount: '1' }]) expect(matchLiveFields.safeParse({ ...match, ...extra }).success).toBe(false);
  });

  it('PURCHASER_ACCOUNT: its own purchaser with purchaser.account.own, or view_all holders of the branch; never Kitchen or Station', () => {
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.account.own']), null, change('PURCHASER_ACCOUNT', ME))).toBe(true);
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.account.own']), null, change('PURCHASER_ACCOUNT', OTHER))).toBe(false);
    expect(canSeeChange(ctx('PURCHASER', []), null, change('PURCHASER_ACCOUNT', ME))).toBe(false);
    expect(canSeeChange(ctx('MANAGER', ['purchaser.account.view_all']), null, change('PURCHASER_ACCOUNT', OTHER))).toBe(true);
    expect(canSeeChange(ctx('MANAGER', ['purchaser.account.view_all'], { branchId: 'b2' }), null, change('PURCHASER_ACCOUNT', OTHER))).toBe(false);
    expect(canSeeChange(ctx('CASHIER', ['purchaser.advance.drawer', 'pos.cash.inout']), null, change('PURCHASER_ACCOUNT', OTHER))).toBe(false);
    for (const role of ['KITCHEN', 'STATION']) {
      expect(canSeeChange(ctx(role, ['purchaser.account.view_all', 'purchaser.account.own']), [id(9)], change('PURCHASER_ACCOUNT', ME))).toBe(false);
    }
  });

  it('PURCHASER_MATCH: purchaser.match.view holders of the branch; a Kitchen login never (no locations)', () => {
    expect(canSeeChange(ctx('MANAGER', ['purchaser.match.view']), null, change('PURCHASER_MATCH', null))).toBe(true);
    expect(canSeeChange(ctx('MANAGER', []), null, change('PURCHASER_MATCH', null))).toBe(false);
    expect(canSeeChange(ctx('KITCHEN', ['purchaser.match.view']), [id(9)], change('PURCHASER_MATCH', null))).toBe(false);
    expect(acceptedTopics('PURCHASER_ACCOUNT,PURCHASER_MATCH', ctx('PURCHASER', ['purchaser.account.own']))).toEqual(['PURCHASER_ACCOUNT']);
    expect(acceptedTopics('PURCHASER_ACCOUNT,PURCHASER_MATCH', ctx('MANAGER', ['purchaser.account.view_all', 'purchaser.match.view'])))
      .toEqual(['PURCHASER_ACCOUNT', 'PURCHASER_MATCH']);
    expect(acceptedTopics('PURCHASER_ACCOUNT', ctx('CASHIER', ['purchaser.advance.drawer']))).toEqual([]);
  });

  it('queued account and match rows replace earlier ones of the same key', () => {
    const client = {};
    queuePurchaserChange(client, 'b1', { kind: 'account', purchaserId: ME, fields: { n: 1 } });
    queuePurchaserChange(client, 'b1', { kind: 'match', poLineId: OTHER, fields: { m: 1 } });
    queuePurchaserChange(client, 'b1', { kind: 'account', purchaserId: ME, fields: { n: 2 } });
    expect(takePurchaserChanges(client).get('b1')!.map(c => c.fields)).toEqual([{ m: 1 }, { n: 2 }]);
    clearRecordLocks(client);
  });
});

describe('notification facts (11): strict, no figures', () => {
  it('refuse an amount, a quantity or a reason', () => {
    const advance = { entry_id: id(1), purchaser_user_id: id(2), given_by_name: 'Ali', source: 'HAND' };
    expect(advanceGivenFacts.safeParse(advance).success).toBe(true);
    const diff = { purchase_order_id: id(1), po_number: 'PO-000045', purchase_order_line_id: id(3), item_name: 'Oil', purchaser_name: 'Aslam' };
    expect(matchDifferenceFacts.safeParse(diff).success).toBe(true);
    for (const extra of [{ amount: '1' }, { quantity: '1' }, { reason: 'x' }]) {
      expect(advanceGivenFacts.safeParse({ ...advance, ...extra }).success).toBe(false);
      expect(matchDifferenceFacts.safeParse({ ...diff, ...extra }).success).toBe(false);
    }
  });
});

describe('service order (8): permission 403, then key and shape 400, before the repository', () => {
  const repository = new Proxy({}, { get: () => vi.fn(async () => { throw new Error('repository must not be reached'); }) }) as unknown as PgPurchaserMoneyRepository;
  const service = new PurchaserMoneyService(repository);
  const body = { amount: '5', source: 'HAND' };

  it('advance: either code; a Cashier with the drawer code passes the route check', () => {
    expect(codeOf(() => service.advance(ME, body, 'k1', ctx('STORE_KEEPER', [])))).toBe('FORBIDDEN');
    expect(codeOf(() => service.advance(ME, body, undefined, ctx('CASHIER', ['purchaser.advance.drawer'])))).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(codeOf(() => service.advance(ME, body, 'bad key', ctx('CASHIER', ['purchaser.advance.drawer'])))).toBe('INVALID_IDEMPOTENCY_KEY');
    expect(codeOf(() => service.advance('nope', body, 'k1', ctx('MANAGER', ['purchaser.advance.give'])))).toBe('PURCHASER_NOT_FOUND');
    expect(codeOf(() => service.advance(ME, { amount: '0', source: 'HAND' }, 'k1', ctx('MANAGER', ['purchaser.advance.give'])))).toBe('ZodError');
  });

  it('every route checks its own code first', () => {
    const none = ctx('STORE_KEEPER', []);
    for (const call of [
      () => service.expense({}, 'k', none), () => service.ownAccount({}, none), () => service.accounts(none), () => service.accountDetail(ME, {}, none),
      () => service.advanceRecipients(none), () => service.settle(ME, {}, 'k', none), () => service.adjust(ME, {}, 'k', none),
      () => service.matchLine(ME, none), () => service.review(ME, {}, 'k', none),
    ]) expect(codeOf(call)).toBe('FORBIDDEN');
  });
});

describe('POS cash in / out route (review note b)', () => {
  it('refuses an Idempotency-Key starting with "pur-adv-" (any case) before the repository; other keys pass', async () => {
    const cashEntry = vi.fn(async () => ({ shift: {} as never, replay: false }));
    const service = new ShiftService({ cashEntry } as unknown as PosPaymentRepository);
    const auth = ctx('CASHIER', ['pos.cash.inout', 'pos.shift.own', 'pos.order.view']);
    const payload = { kind: 'CASH_OUT', amount: '10', reason: 'Ice' };
    for (const reserved of [`pur-adv-${id(4)}`, 'PUR-ADV-1', 'Pur-Adv-x']) {
      expect(codeOf(() => service.cashEntry(auth, id(5), payload, reserved))).toBe('INVALID_IDEMPOTENCY_KEY');
    }
    expect(cashEntry).not.toHaveBeenCalled();
    await service.cashEntry(auth, id(5), payload, 'pur-adv');
    await service.cashEntry(auth, id(5), payload, 'k-pur-adv-1');
    expect(cashEntry).toHaveBeenCalledTimes(2);
  });
});
