import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.7 update without a database (docs/engineering/mahir-1.7-place-order-contract.md 13 Q-2, PKQ-109):
 * POST /api/pos/orders sends a Market Delivery order unpaid through the repository, and its 409 CREDIT_NOT_ALLOWED
 * (customer without credit, raised by the order write) carries the customer's row only for a caller with customer.view,
 * as on Pay & Send.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], codes?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return codes ? { ...base, permissions: new Set(codes) } : base;
};

function setup(auth: AuthContext, createOrder: (...args: unknown[]) => Promise<unknown>) {
  const repository = new Proxy({}, {
    get: (_target, method: string) => (method === 'createOrder' ? vi.fn(createOrder) : vi.fn()),
  }) as PosOrderRepository;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: repository, authProvider: async () => auth,
  });
  apps.push(app);
  return app;
}

const market = {
  pos_counter_id: ID, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '100', customer_id: CUSTOMER,
  lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }],
  delivery_address: 'Shop 4', delivery_area_id: ID, expected_delivery_charge: '50',
};
const notAllowed = () => new AppError(409, 'CREDIT_NOT_ALLOWED', 'Shop is not allowed credit', { customer: { id: CUSTOMER, credit_limit: '5000' } });
const send = (app: FastifyInstance) => app.inject({ method: 'POST', url: '/api/pos/orders', headers: { 'idempotency-key': 'k-md-17' }, payload: market });

describe('POST /api/pos/orders, Market Delivery sent unpaid (contract 13 Q-2)', () => {
  it('a customer without credit: 409 CREDIT_NOT_ALLOWED; the customer row only with customer.view', async () => {
    const without = await send(setup(ctx('CASHIER', ['pos.order.create']), async () => { throw notAllowed(); }));
    expect([without.statusCode, without.json().error, 'customer' in without.json()]).toEqual([409, 'CREDIT_NOT_ALLOWED', false]);
    const withView = await send(setup(ctx('CASHIER', ['pos.order.create', 'customer.view']), async () => { throw notAllowed(); }));
    expect([withView.statusCode, withView.json().error, withView.json().customer?.id]).toEqual([409, 'CREDIT_NOT_ALLOWED', CUSTOMER]);
  });

  it('reaches the repository with pos.order.create, as the send of every type (the bill is taken later, on credit)', async () => {
    const calls: unknown[][] = [];
    const app = setup(ctx('CASHIER', ['pos.order.create']), async (...args) => { calls.push(args); throw new AppError(409, 'STOP', 'stop'); });
    expect((await send(app)).statusCode).toBe(409);
    expect(calls.map(args => (args[0] as { order_type: string }).order_type)).toEqual(['MARKET_DELIVERY']);
  });
});
