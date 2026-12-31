import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { forCaller } from '../../src/pos/application/bill-settings-service.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosPaymentRepository } from '../../src/pos/application/payment-repository.js';
import { refundSchema } from '../../src/pos/domain/approval-schemas.js';
import { accountNoText, methodCreateSchema, methodPatchSchema } from '../../src/pos/domain/pay-schemas.js';
import type { PaymentMethod } from '../../src/pos/domain/pay-types.js';
import type { PosApprovalRepository } from '../../src/pos/persistence/pg-pos-approval-repository.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.9 without a database (docs/engineering/mahir-1.9-pay-in-bank-contract.md 2 D-7, 4 K-8 / K-9, 6):
 * the account number rule, the BANK kind in the method and refund schemas, and the full account number shown only to a
 * holder of pos.bill.setup (Fastify inject with a fake repository).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const bank: PaymentMethod = { id: ID, name: 'Meezan Bank', kind: 'BANK', reference_required: true, sort_order: 5, active: true, tax_group: 'DIGITAL',
  account_last4: '9001', account_no: '0123-4567890-01' };
const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

describe('account number (D-7)', () => {
  it('trimmed; 4 – 34 characters of letters, digits, spaces and hyphens; at least 4 letters / digits', () => {
    expect(accountNoText.parse('  0123-4567890-01 ')).toBe('0123-4567890-01');
    expect(accountNoText.parse('PK36 SCBL 0000 0011 2345 6702')).toBe('PK36 SCBL 0000 0011 2345 6702');
    expect(accountNoText.parse('1234')).toBe('1234');
    expect(accountNoText.parse('A'.repeat(34))).toBe('A'.repeat(34));
    for (const bad of ['123', 'A'.repeat(35), '12/34', '-1234', '1234-', '1 - 2 3', '12_34', '١٢٣٤', '']) {
      expect([bad, accountNoText.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it('create: BANK needs account_no, other kinds refuse it; Cash and Credit are still never created', () => {
    const base = { name: 'Meezan Bank', reference_required: true };
    expect(methodCreateSchema.parse({ ...base, kind: 'BANK', account_no: ' 0123-4567890-01 ' })).toEqual({ ...base, kind: 'BANK', account_no: '0123-4567890-01' });
    const missing = methodCreateSchema.safeParse({ ...base, kind: 'BANK' });
    expect(missing.success ? [] : missing.error.issues.map(i => i.path.join('.'))).toEqual(['account_no']);
    const onCard = methodCreateSchema.safeParse({ ...base, kind: 'CARD', account_no: '1234' });
    expect(onCard.success ? [] : onCard.error.issues.map(i => i.path.join('.'))).toEqual(['account_no']);
    expect(methodCreateSchema.safeParse({ ...base, kind: 'ONLINE' }).success).toBe(true);
    for (const kind of ['CASH', 'CREDIT', 'WALLET']) expect(methodCreateSchema.safeParse({ ...base, kind }).success).toBe(false);
    expect(methodPatchSchema.parse({ account_no: '9876 5432' })).toEqual({ account_no: '9876 5432' });
    expect(methodPatchSchema.safeParse({ account_no: '12' }).success).toBe(false);
    expect(methodPatchSchema.safeParse({ kind: 'BANK' }).success).toBe(false);
  });

  it('refund payout_kind accepts BANK (K-9)', () => {
    const body = { parts: [{ payment_id: ID, amount: '100', payout_kind: 'BANK', reference: 'TX-1' }], reason: 'Wrong order', expected_refundable: '100' };
    expect(refundSchema.parse(body).parts[0]!.payout_kind).toBe('BANK');
  });

  it('forCaller: the full number only for a holder of pos.bill.setup; the key is absent otherwise', () => {
    expect(forCaller(bank, ctx('MANAGER'))).toEqual(bank);
    const cashier = forCaller(bank, ctx('CASHIER'));
    expect('account_no' in cashier).toBe(false);
    expect(cashier).toEqual({ ...bank, account_no: undefined, account_last4: '9001' });
    expect(bank.account_no).toBe('0123-4567890-01');
  });
});

describe('payment-method routes (contract 6)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

  function setup(auth: AuthContext) {
    const calls: { method: string; args: unknown[] }[] = [];
    const fake = <T>(answer: (method: string) => unknown) => new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answer(method); }),
    }) as T;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, posOrderRepository: fake<PosOrderRepository>(() => null),
      posPaymentRepository: fake<PosPaymentRepository>(method => (method === 'methods' ? [{ ...bank }] : { ...bank })),
      posApprovalRepository: fake<PosApprovalRepository>(() => null), authProvider: async () => auth,
    });
    apps.push(app);
    return { app, calls };
  }

  it('GET: a Cashier sees account_last4 only; a Manager (pos.bill.setup) also the full account_no', async () => {
    const cashier = setup(ctx('CASHIER'));
    const seen = await cashier.app.inject({ method: 'GET', url: '/api/pos/payment-methods' });
    expect(seen.statusCode).toBe(200);
    expect(seen.json()).toEqual([{ id: ID, name: 'Meezan Bank', kind: 'BANK', reference_required: true, sort_order: 5, active: true, account_last4: '9001', tax_group: 'DIGITAL' }]);
    expect(seen.body).not.toContain('4567890');
    const manager = setup(ctx('MANAGER'));
    expect((await manager.app.inject({ method: 'GET', url: '/api/pos/payment-methods' })).json()[0].account_no).toBe('0123-4567890-01');
  });

  it('POST: a Cashier 403; a BANK without / with a bad account_no 400 at account_no, nothing called; a good one 201', async () => {
    const cashier = setup(ctx('CASHIER'));
    const body = { name: 'Meezan Bank', kind: 'BANK', reference_required: true, account_no: '0123-4567890-01' };
    const post = (app: FastifyInstance, payload: object) => app.inject({ method: 'POST', url: '/api/pos/payment-methods', payload, headers: { 'idempotency-key': `k-${randomUUID()}` } });
    expect((await post(cashier.app, body)).statusCode).toBe(403);
    expect(cashier.calls).toEqual([]);
    const manager = setup(ctx('MANAGER'));
    for (const payload of [{ ...body, account_no: undefined }, { ...body, account_no: '12/3456' }, { ...body, kind: 'CARD' }]) {
      const refused = await post(manager.app, payload);
      expect([refused.statusCode, refused.json().error, refused.json().issues?.[0]?.path])
        .toEqual([400, 'VALIDATION_ERROR', ['account_no']]);
    }
    expect(manager.calls).toEqual([]);
    const created = await post(manager.app, body);
    expect([created.statusCode, created.json().account_no]).toEqual([201, '0123-4567890-01']);
    expect(manager.calls.map(c => [c.method, c.args[0]])).toEqual([['createMethod', body]]);
  });
});
