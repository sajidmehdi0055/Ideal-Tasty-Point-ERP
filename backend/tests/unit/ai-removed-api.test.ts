import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppOptions } from '../../src/app.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

// ADR-0013: the AI layer was removed. These routes must not exist, whoever asks.
const repositories: Omit<AppOptions, 'authProvider'> = {
  repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() },
  uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() },
  stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() },
  goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() },
  purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() },
  stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() },
};
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('AI layer removed (ADR-0013)', () => {
  it.each([
    { method: 'GET' as const, url: '/api/ai/status' },
    { method: 'POST' as const, url: '/api/ai/chat' },
  ])('$method $url is not a route (404), also for an Owner', async ({ method, url }) => {
    const app = buildApp({ ...repositories, authProvider: async () => withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-1' }) });
    apps.push(app);
    const response = await app.inject({ method, url, ...(method === 'POST' ? { payload: { message: 'How much oil?' } } : {}) });
    expect(response.statusCode).toBe(404);
  });
});
