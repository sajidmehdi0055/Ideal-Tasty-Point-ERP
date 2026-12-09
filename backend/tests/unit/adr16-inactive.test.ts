import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { AppError } from '../../src/errors.js';
import { assertPackBrandAndUnitActive } from '../../src/inventory/persistence/active-references.js';
import { identityApp } from './helpers/identity-app.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

function fakeClient(rows: { id: string; brand_active: boolean; uom_active: boolean }[]) {
  const query = vi.fn().mockResolvedValue({ rows });
  return { client: { query } as unknown as PoolClient, query };
}

describe('ADR-0016 D-02: brand and pack unit of a pack variant must be active', () => {
  it('passes when both are active and asks the database once with unique ids, locking brand and unit', async () => {
    const { client, query } = fakeClient([{ id: 'p1', brand_active: true, uom_active: true }]);
    await expect(assertPackBrandAndUnitActive(client, ['p1', 'p1'])).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toMatch(/FOR SHARE OF b, u/);
    expect(query.mock.calls[0]![1]).toEqual([['p1']]);
  });

  it('refuses an inactive brand with 409 BRAND_INACTIVE, naming the line', async () => {
    const { client } = fakeClient([{ id: 'p1', brand_active: true, uom_active: true }, { id: 'p2', brand_active: false, uom_active: false }]);
    await expect(assertPackBrandAndUnitActive(client, ['p1', 'p2'], i => `lines[${i}]: `))
      .rejects.toMatchObject({ status: 409, code: 'BRAND_INACTIVE', message: 'lines[1]: brand is inactive' });
  });

  it('refuses an inactive pack unit with 409 UOM_INACTIVE', async () => {
    const { client } = fakeClient([{ id: 'p1', brand_active: true, uom_active: false }]);
    await expect(assertPackBrandAndUnitActive(client, ['p1'])).rejects.toMatchObject({ status: 409, code: 'UOM_INACTIVE', message: 'pack unit is inactive' });
  });

  it('leaves unknown pack variants to the caller (they are reported as INVALID_REFERENCE there)', async () => {
    const { client } = fakeClient([]);
    await expect(assertPackBrandAndUnitActive(client, ['missing'])).resolves.toBeUndefined();
  });
});

describe('ADR-0016 error codes reach the client unchanged', () => {
  const id = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
  it.each([
    ['POST', '/api/inventory/purchases', 'BRAND_INACTIVE'],
    ['POST', '/api/inventory/purchases', 'UOM_INACTIVE'],
    ['POST', '/api/inventory/pack-variants', 'BRAND_INACTIVE'],
    ['POST', '/api/inventory/pack-variants', 'UOM_INACTIVE'],
    ['PATCH', `/api/inventory/brands/${id}`, 'BRAND_NAME_LOCKED'],
  ] as const)('%s %s → 409 %s', async (method, url, code) => {
    const ctx = identityApp(undefined, async () => withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-1' }));
    const error = new AppError(409, code, 'refused');
    const appWithRejectingRepos = ctx.app;
    const payloads: Record<string, Record<string, string>> = {
      '/api/inventory/purchases': { supplier_id: id, item_id: id, brand_id: id, pack_variant_id: id, quantity: '1', rate: '1', purchase_date: '2026-01-01' },
      '/api/inventory/pack-variants': { item_id: id, brand_id: id, pack_uom_id: id, conversion_factor: '2' },
      [`/api/inventory/brands/${id}`]: { name: 'Other' },
    };
    const repos = ctx.repositories;
    repos.purchaseRecordRepository.create.mockRejectedValue(error);
    repos.packVariantRepository.create.mockRejectedValue(error);
    repos.brandRepository.update.mockRejectedValue(error);
    const response = await appWithRejectingRepos.inject({ method, url, payload: payloads[url] ?? {} });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: code, message: 'refused' });
    await ctx.app.close();
  });
});
