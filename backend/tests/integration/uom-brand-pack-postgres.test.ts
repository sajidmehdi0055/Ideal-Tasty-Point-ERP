import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import type { ItemInput } from '../../src/inventory/domain/item.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const SEEDED_UOM_NAMES = ['KG', 'GRAM', 'LITER', 'ML', 'PCS', 'PACKET', 'BOX', 'BAG', 'TIN', 'CARTON', 'CRATE', 'BOTTLE'];
const GENERIC_BRAND_NAME = 'Generic / No Brand';

/** Creates a fresh, empty, uniquely-named schema. Migrating it is the caller's
 * job, via runAuthoritativeMigrate -- the real CLI, never a bespoke runner
 * invocation -- so every test exercises the exact same authoritative command. */
async function createTestSchema(schemaSuffix: string): Promise<{ schema: string; admin: Pool }> {
  const schema = `inv_s02_test_${schemaSuffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  await admin.query(`CREATE SCHEMA ${schema}`);
  return { schema, admin };
}

/** A failed child_process invocation's stdout/stderr/message, concatenated for assertions. */
function describeChildProcessError(error: unknown): string {
  const e = error as { stdout?: string; stderr?: string; message?: string };
  return `${e.stdout ?? ''}${e.stderr ?? ''}${e.message ?? ''}`;
}

describe('S-02 UOM/Brand/Pack Variant Masters (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `inv_s02_test_${suffix}`;
  const role = `inv_s02_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const itemRepository = new PgItemRepository(runtime);
  const uomRepository = new PgUomRepository(runtime);
  const brandRepository = new PgBrandRepository(runtime);
  const packVariantRepository = new PgPackVariantRepository(runtime);
  const supplierRepository = new PgSupplierRepository(runtime);
  const purchaseRecordRepository = new PgPurchaseRecordRepository(runtime);
  const stockLocationRepository = new PgStockLocationRepository(runtime);
  const stockRepository = new PgStockRepository(runtime);
  const owner: AuthContext = { userId: 'owner-a', role: 'OWNER', branchId: 'branch-a' };
  const manager: AuthContext = { userId: 'manager-b', role: 'MANAGER', branchId: 'branch-b' };
  const itemInput: ItemInput = { item_name: 'Ghee', primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    // Applies via the real node-pg-migrate CLI binary, the same authoritative
    // command `npm run migrate` runs (see tests/integration/helpers/migrate-cli.ts).
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    // Single authoritative grant source (MINOR 2): executes the actual shipped
    // scripts/runtime-grants.sql rather than a hand-duplicated grant list, so
    // tests and deployment cannot silently drift apart. Every test below that
    // exercises create/update through itemRepository/uomRepository/
    // brandRepository/packVariantRepository (all built on `runtime`, which
    // only has these shipped grants) is itself proof the shipped grants are
    // sufficient for real application use; the dedicated test in "Runtime
    // privilege limits" below proves they are not more than sufficient.
    await applyRuntimeGrants(admin, role, schema);
  });

  afterAll(async () => { await runtime.end(); await admin.end(); });

  describe('UOM Master', () => {
    it('seeds exactly the twelve approved UOMs with correct unit_type', async () => {
      const rows = (await admin.query('SELECT name, unit_type, active FROM uom_master ORDER BY name')).rows;
      expect(rows.map(r => r.name).sort()).toEqual([...SEEDED_UOM_NAMES].sort());
      expect(rows.every(r => r.active === true)).toBe(true);
      expect(rows.find(r => r.name === 'KG')).toMatchObject({ unit_type: 'WEIGHT' });
      expect(rows.find(r => r.name === 'PCS')).toMatchObject({ unit_type: 'COUNT' });
      expect(rows.find(r => r.name === 'TIN')).toMatchObject({ unit_type: 'PACKAGING' });
    });

    it('creates and edits a custom UOM through HTTP with atomic immutable audit snapshots', async () => {
      const app = buildApp({
        repository: itemRepository, uomRepository, brandRepository, packVariantRepository,
        supplierRepository, purchaseRecordRepository, stockLocationRepository, stockRepository, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime), purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime), authProvider: async () => withRoleDefaults(owner),
      });
      try {
        const created = await app.inject({ method: 'POST', url: '/api/inventory/uoms', payload: { name: 'Sack', unit_type: 'PACKAGING' } });
        expect(created.statusCode).toBe(201);
        const uom = created.json();
        const edited = await app.inject({ method: 'PATCH', url: `/api/inventory/uoms/${uom.id}`, payload: { active: false } });
        expect(edited.statusCode).toBe(200);
        const audit = await admin.query('SELECT * FROM uom_audit WHERE uom_id=$1 ORDER BY occurred_at', [uom.id]);
        expect(audit.rows).toHaveLength(2);
        expect(audit.rows[0]).toMatchObject({ action: 'CREATE', before_data: null });
        expect(audit.rows[1].before_data).toEqual(uom);
      } finally { await app.close(); }
    });

    it('rejects duplicate names case-insensitively under concurrency, exactly one winner', async () => {
      const variants = ['Drum', 'drum', ' DRUM ', 'DrUm'];
      const results = await Promise.allSettled(variants.map(name => uomRepository.create({ name, unit_type: 'PACKAGING' }, owner)));
      const fulfilled = results.filter(r => r.status === 'fulfilled');
      const rejected = results.filter(r => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(3);
      for (const r of rejected) expect((r as PromiseRejectedResult).reason).toMatchObject({ status: 409, code: 'DUPLICATE_UOM_NAME' });
    });

    it('enforces unit_type and non-blank name at the database layer', async () => {
      await expect(admin.query(`INSERT INTO uom_master (id, name, unit_type) VALUES ($1, 'Sachet', 'INVALID')`, [randomUUID()])).rejects.toThrow();
      await expect(admin.query(`INSERT INTO uom_master (id, name, unit_type) VALUES ($1, '', 'WEIGHT')`, [randomUUID()])).rejects.toThrow();
    });

    it('rejects delete/truncate and identity mutation on uom_master and uom_audit', async () => {
      const uom = await uomRepository.create({ name: 'Reel', unit_type: 'PACKAGING' }, owner);
      await expect(admin.query('DELETE FROM uom_master WHERE id=$1', [uom.id])).rejects.toThrow('immutable');
      await expect(admin.query('TRUNCATE uom_master CASCADE')).rejects.toThrow('immutable');
      await expect(admin.query('UPDATE uom_master SET id=$1 WHERE id=$2', [randomUUID(), uom.id])).rejects.toThrow('immutable');
      await expect(admin.query('UPDATE uom_audit SET actor_id=$1 WHERE uom_id=$2', ['other', uom.id])).rejects.toThrow('immutable');
      await expect(admin.query('DELETE FROM uom_audit WHERE uom_id=$1', [uom.id])).rejects.toThrow('immutable');
      await expect(admin.query('TRUNCATE uom_audit')).rejects.toThrow('immutable');
    });
  });

  describe('Brand Master', () => {
    it('seeds the approved non-branded sentinel', async () => {
      const rows = (await admin.query('SELECT name, active FROM brand_master WHERE name=$1', [GENERIC_BRAND_NAME])).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ active: true });
    });

    it('creates and edits a brand through HTTP with atomic immutable audit snapshots', async () => {
      const app = buildApp({
        repository: itemRepository, uomRepository, brandRepository, packVariantRepository,
        supplierRepository, purchaseRecordRepository, stockLocationRepository, stockRepository, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime), purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime), authProvider: async () => withRoleDefaults(owner),
      });
      try {
        const created = await app.inject({ method: 'POST', url: '/api/inventory/brands', payload: { name: 'Brand Z' } });
        expect(created.statusCode).toBe(201);
        const brand = created.json();
        const edited = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { active: false } });
        expect(edited.statusCode).toBe(200);
        const audit = await admin.query('SELECT * FROM brand_audit WHERE brand_id=$1 ORDER BY occurred_at', [brand.id]);
        expect(audit.rows).toHaveLength(2);
      } finally { await app.close(); }
    });

    it('rejects duplicate names case-insensitively under concurrency, exactly one winner', async () => {
      const variants = ['Brand Q', 'brand q', ' BRAND Q ', 'BrAnD q'];
      const results = await Promise.allSettled(variants.map(name => brandRepository.create({ name }, owner)));
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter(r => r.status === 'rejected');
      expect(rejected).toHaveLength(3);
      for (const r of rejected) expect((r as PromiseRejectedResult).reason).toMatchObject({ status: 409, code: 'DUPLICATE_BRAND_NAME' });
    });

    it('rejects delete/truncate and identity mutation on brand_master and brand_audit', async () => {
      const brand = await brandRepository.create({ name: 'Brand Immutable' }, owner);
      await expect(admin.query('DELETE FROM brand_master WHERE id=$1', [brand.id])).rejects.toThrow('immutable');
      await expect(admin.query('TRUNCATE brand_master CASCADE')).rejects.toThrow('immutable');
      await expect(admin.query('UPDATE brand_audit SET actor_id=$1 WHERE brand_id=$2', ['other', brand.id])).rejects.toThrow('immutable');
    });
  });

  describe('Pack Variant', () => {
    it('creates and edits through HTTP, scoped to the authorized branch item, with atomic audit', async () => {
      const app = buildApp({
        repository: itemRepository, uomRepository, brandRepository, packVariantRepository,
        supplierRepository, purchaseRecordRepository, stockLocationRepository, stockRepository, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime), purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime), authProvider: async () => withRoleDefaults(owner),
      });
      try {
        const item = await itemRepository.create(itemInput, owner);
        const brand = await brandRepository.create({ name: 'Ghee Brand A' }, owner);
        const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
        const created = await app.inject({
          method: 'POST', url: '/api/inventory/pack-variants',
          payload: { item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '16' },
        });
        expect(created.statusCode).toBe(201);
        const variant = created.json();
        expect(variant.conversion_factor).toBe('16.000000');
        const edited = await app.inject({ method: 'PATCH', url: `/api/inventory/pack-variants/${variant.id}`, payload: { conversion_factor: '5' } });
        expect(edited.statusCode).toBe(200);
        const audit = await admin.query('SELECT * FROM pack_variant_audit WHERE pack_variant_id=$1 ORDER BY occurred_at', [variant.id]);
        expect(audit.rows).toHaveLength(2);
      } finally { await app.close(); }
    });

    it('allows multiple pack sizes of the same item/brand/pack UOM, distinguished by conversion_factor', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Multi Size Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const small = await packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '5' }, owner);
      const large = await packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '16' }, owner);
      expect(small?.id).not.toBe(large?.id);
    });

    it('rejects an exact duplicate item/brand/pack-uom/conversion_factor combination', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Exact Dup Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const payload = { item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '16' };
      await packVariantRepository.create(payload, owner);
      await expect(packVariantRepository.create(payload, owner)).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_PACK_VARIANT' });
    });

    it('MINOR 3: races many identical concurrent create attempts -- exactly one succeeds, the DB unique constraint is the final race-safe protection', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Race Condition Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const payload = { item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '7' };
      const attempts = 12;
      const results = await Promise.allSettled(Array.from({ length: attempts }, () => packVariantRepository.create(payload, owner)));
      const fulfilled = results.filter(r => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(attempts - 1);
      for (const r of rejected) expect(r.reason).toMatchObject({ status: 409, code: 'DUPLICATE_PACK_VARIANT' });
      const stored = await admin.query(
        'SELECT count(*)::int AS n FROM pack_variant WHERE item_id=$1 AND brand_id=$2 AND pack_uom_id=$3 AND conversion_factor=$4',
        [item.id, brand.id, tin.id, '7'],
      );
      expect(stored.rows[0].n).toBe(1);
    });

    it('rejects references to a nonexistent brand or pack UOM', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      await expect(packVariantRepository.create({ item_id: item.id, brand_id: randomUUID(), pack_uom_id: tin.id, conversion_factor: '1' }, owner))
        .rejects.toMatchObject({ status: 400, code: 'INVALID_REFERENCE' });
      const brand = await brandRepository.create({ name: 'Ref Check Brand' }, owner);
      await expect(packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: randomUUID(), conversion_factor: '1' }, owner))
        .rejects.toMatchObject({ status: 400, code: 'INVALID_REFERENCE' });
    });

    it('denies creation for an item that belongs to a different branch, without leaking existence', async () => {
      const item = await itemRepository.create(itemInput, owner); // branch-a
      const brand = await brandRepository.create({ name: 'Cross Branch Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const result = await packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '1' }, manager); // branch-b
      expect(result).toBeNull();
    });

    it('denies edit for a pack variant whose item belongs to a different branch', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Cross Branch Edit Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const variant = await packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '1' }, owner);
      expect(await packVariantRepository.update(variant!.id, { conversion_factor: '2' }, manager)).toBeNull();
    });

    it('rejects conversion_factor <= 0 at the database layer', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Zero Factor Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      await expect(admin.query(
        `INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1,$2,$3,$4,0)`,
        [randomUUID(), item.id, brand.id, tin.id],
      )).rejects.toThrow();
    });

    it('rejects redefinition of item/brand/pack UOM identity, and audit mutation, even with the schema-owner connection', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const otherItem = await itemRepository.create(itemInput, owner);
      const brand = await brandRepository.create({ name: 'Immutable Identity Brand' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const variant = await packVariantRepository.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '1' }, owner);
      await expect(admin.query('UPDATE pack_variant SET item_id=$1 WHERE id=$2', [otherItem.id, variant!.id])).rejects.toThrow('immutable');
      await expect(admin.query('DELETE FROM pack_variant WHERE id=$1', [variant!.id])).rejects.toThrow('immutable');
      await expect(admin.query('TRUNCATE pack_variant CASCADE')).rejects.toThrow('immutable');
      await expect(admin.query('UPDATE pack_variant_audit SET actor_id=$1 WHERE pack_variant_id=$2', ['other', variant!.id])).rejects.toThrow('immutable');
    });
  });

  describe('BLOCKER 1: Pack Variant list is branch-isolated', () => {
    it('GET/list only ever returns the caller branch\'s pack variants, never another branch\'s', async () => {
      const app = buildApp({
        repository: itemRepository, uomRepository, brandRepository, packVariantRepository,
        supplierRepository, purchaseRecordRepository, stockLocationRepository, stockRepository, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime), purchaseOrderRepository: new PgPurchaseOrderRepository(runtime), stockTransferRepository: new PgStockTransferRepository(runtime), authProvider: async () => withRoleDefaults(owner),
      });
      try {
        const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
        const brand = await brandRepository.create({ name: 'Cross Branch List Brand' }, owner);

        // Branch A: item + pack variant, created/owned by `owner` (branch-a).
        const itemA = await itemRepository.create(itemInput, owner);
        const variantA = await packVariantRepository.create(
          { item_id: itemA.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '11' }, owner,
        );

        // Branch B: a *separate* item created directly under `manager` (branch-b),
        // with its own pack variant -- proves the leak scenario the review found.
        const itemB = await itemRepository.create(itemInput, manager);
        const variantB = await packVariantRepository.create(
          { item_id: itemB.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '22' }, manager,
        );
        expect(variantB).not.toBeNull();

        // Authenticate as Owner for Branch A and list.
        const response = await app.inject({ method: 'GET', url: '/api/inventory/pack-variants' });
        expect(response.statusCode).toBe(200);
        const listed = response.json<Array<{ id: string; item_id: string }>>();
        const listedIds = listed.map(v => v.id);

        expect(listedIds).toContain(variantA!.id);
        expect(listedIds).not.toContain(variantB!.id);
        expect(listed.every(v => v.item_id !== itemB.id)).toBe(true);
      } finally { await app.close(); }
    });

    it('repository.list itself never returns another branch\'s pack variants, independent of the HTTP layer', async () => {
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const brand = await brandRepository.create({ name: 'Repo Level List Brand' }, owner);
      const itemA = await itemRepository.create(itemInput, owner);
      const itemB = await itemRepository.create(itemInput, manager);
      const variantA = await packVariantRepository.create({ item_id: itemA.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '33' }, owner);
      const variantB = await packVariantRepository.create({ item_id: itemB.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '44' }, manager);

      const forOwner = await packVariantRepository.list(owner);
      const forManager = await packVariantRepository.list(manager);

      expect(forOwner.map(v => v.id)).toContain(variantA!.id);
      expect(forOwner.map(v => v.id)).not.toContain(variantB!.id);
      expect(forManager.map(v => v.id)).toContain(variantB!.id);
      expect(forManager.map(v => v.id)).not.toContain(variantA!.id);
    });
  });

  describe('Zero-Pack-Variant items and S-01 compatibility', () => {
    it('keeps an item with no pack variants fully valid', async () => {
      const item = await itemRepository.create(itemInput, owner);
      const variants = await admin.query('SELECT count(*)::int AS n FROM pack_variant WHERE item_id=$1', [item.id]);
      expect(variants.rows[0].n).toBe(0);
      const stillThere = await admin.query('SELECT * FROM item_master WHERE id=$1', [item.id]);
      expect(stillThere.rows).toHaveLength(1);
    });
  });

  describe('Runtime privilege limits for new tables', () => {
    it('denies destructive operations on the new tables to the runtime role', async () => {
      await expect(runtime.query('DELETE FROM uom_master')).rejects.toThrow('permission denied');
      await expect(runtime.query('DELETE FROM brand_master')).rejects.toThrow('permission denied');
      await expect(runtime.query('DELETE FROM pack_variant')).rejects.toThrow('permission denied');
      await expect(runtime.query('TRUNCATE uom_audit')).rejects.toThrow('permission denied');
      await expect(runtime.query('TRUNCATE brand_audit')).rejects.toThrow('permission denied');
      await expect(runtime.query('TRUNCATE pack_variant_audit')).rejects.toThrow('permission denied');
    });

    it('MINOR 2: the shipped runtime-grants.sql alone is sufficient for a full create+edit cycle on every S-02 entity', async () => {
      // `runtime` in this file carries ONLY the grants applied via
      // scripts/runtime-grants.sql (see beforeAll) -- no test-only extra
      // grants exist. A full, real, end-to-end cycle succeeding here is
      // direct proof the shipped file is deployable as-is.
      const uom = await uomRepository.create({ name: 'Grant Proof Uom', unit_type: 'PACKAGING' }, owner);
      await uomRepository.update(uom.id, { active: false }, owner);
      const brand = await brandRepository.create({ name: 'Grant Proof Brand' }, owner);
      const item = await itemRepository.create(itemInput, owner);
      await itemRepository.update(item.id, { item_name: 'Grant Proof Item' }, owner);
      const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0];
      const variant = await packVariantRepository.create(
        { item_id: item.id, brand_id: brand.id, pack_uom_id: tin.id, conversion_factor: '9' }, owner,
      );
      await packVariantRepository.update(variant!.id, { active: false }, owner);
      // Deactivated only now: since ADR-0016 D-02 a new pack variant cannot use an inactive brand.
      await brandRepository.update(brand.id, { active: false }, owner);
      const list = await packVariantRepository.list(owner);
      expect(list.map(v => v.id)).toContain(variant!.id);
    });
  });
});

describe('S-02 base_uom migration safety refinement (real authoritative CLI command, isolated schemas)', () => {
  const S01_MIGRATION = '202609170001_inventory_s01';

  it('Migration A (UOM/Brand) commits independently and Migration B backfills existing S-01 items, case-insensitively and trimmed, via the real authoritative command', async () => {
    const { schema, admin } = await createTestSchema(`${randomUUID().replaceAll('-', '')}_ok`);
    try {
      // Precondition: as if only S-01 had ever been applied.
      await runAuthoritativeMigrate(connectionString, schema, S01_MIGRATION);

      const fixtures = [
        { id: randomUUID(), base_uom: 'kg' },
        { id: randomUUID(), base_uom: ' KG ' },
        { id: randomUUID(), base_uom: 'Pcs' },
      ];
      for (const fixture of fixtures) {
        await admin.query(
          `INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom, brand)
           VALUES ($1, 'branch-a', 'Fixture', 'RAW_MATERIAL', $2, 'Generic / No Brand')`,
          [fixture.id, fixture.base_uom],
        );
      }

      // The actual command under test: one real invocation, applying whatever
      // is pending (Migration A then Migration B), exactly like `npm run migrate`.
      await runAuthoritativeMigrate(connectionString, schema);

      const rows = (await admin.query(
        `SELECT im.id, im.base_uom_legacy_text, um.name AS resolved_name
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id
         WHERE im.id = ANY($1)`,
        [fixtures.map(f => f.id)],
      )).rows;
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.resolved_name).toBe(row.base_uom_legacy_text.trim().toUpperCase());
      }
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });

  it('BLOCKER 2: halts safely without guessing unit_type when a legacy base_uom has no match, while Migration A (uom_master/brand_master) stays committed, via the real authoritative command', async () => {
    const { schema, admin } = await createTestSchema(`${randomUUID().replaceAll('-', '')}_fail`);
    try {
      await runAuthoritativeMigrate(connectionString, schema, S01_MIGRATION);
      await admin.query(
        `INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom, brand)
         VALUES ($1, 'branch-a', 'Mystery Item', 'RAW_MATERIAL', 'Nonexistent Unit XYZ', 'Generic / No Brand')`,
        [randomUUID()],
      );

      let caught: unknown;
      try {
        await runAuthoritativeMigrate(connectionString, schema);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      const output = describeChildProcessError(caught);
      expect(output).toContain('Nonexistent Unit XYZ');
      expect(output).toMatch(/never.*guess/i);

      // Migration A committed as its own, separate, already-applied migration --
      // confirmed via pgmigrations, not inferred -- and only Migration B failed.
      const appliedNames = (await admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map(r => r.name);
      expect(appliedNames).toEqual([S01_MIGRATION, '202609180001_inventory_s02_uom_brand']);
      const uomCount = await admin.query('SELECT count(*)::int AS n FROM uom_master');
      expect(uomCount.rows[0].n).toBe(12);
      const brandCount = await admin.query(`SELECT count(*)::int AS n FROM brand_master WHERE name=$1`, [GENERIC_BRAND_NAME]);
      expect(brandCount.rows[0].n).toBe(1);

      // Migration B's own objects/changes must NOT exist.
      const tables = (await admin.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema=$1 ORDER BY table_name`, [schema],
      )).rows.map(r => r.table_name);
      expect(tables).not.toContain('pack_variant');
      const columns = (await admin.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='item_master'`, [schema],
      )).rows.map(r => r.column_name);
      expect(columns).toContain('base_uom');
      expect(columns).not.toContain('base_uom_id');
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });

  it('BLOCKER 2: complete executable recovery -- start from S-01, run the real authoritative command, classify the missing UOM, rerun the SAME command, backfill succeeds', async () => {
    // Step a: start from S-01 database state.
    const { schema, admin } = await createTestSchema(`${randomUUID().replaceAll('-', '')}_recover`);
    try {
      await runAuthoritativeMigrate(connectionString, schema, S01_MIGRATION);

      // Prepare a legacy item containing an unknown UOM.
      const itemId = randomUUID();
      await admin.query(
        `INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom, brand)
         VALUES ($1, 'branch-a', 'Recoverable Item', 'RAW_MATERIAL', 'Firkin', 'Generic / No Brand')`,
        [itemId],
      );

      // Step b/c/d: run the normal authoritative migration command. Migration A
      // must commit; Migration B must halt on the unknown legacy UOM.
      let haltError: unknown;
      try {
        await runAuthoritativeMigrate(connectionString, schema);
      } catch (error) {
        haltError = error;
      }
      expect(haltError).toBeDefined();
      expect(describeChildProcessError(haltError)).toContain('Firkin');

      // Step e: verify uom_master exists with seeded rows, Migration A recorded, Migration B not.
      const appliedAfterHalt = (await admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map(r => r.name);
      expect(appliedAfterHalt).toEqual([S01_MIGRATION, '202609180001_inventory_s02_uom_brand']);
      const uomCountAfterHalt = await admin.query('SELECT count(*)::int AS n FROM uom_master');
      expect(uomCountAfterHalt.rows[0].n).toBe(12);

      // Step f: explicitly insert/classify the missing UOM with the correct chosen unit_type.
      const firkinId = randomUUID();
      await admin.query(`INSERT INTO uom_master (id, name, unit_type) VALUES ($1, 'Firkin', 'PACKAGING')`, [firkinId]);

      // Step g: rerun the SAME normal authoritative migration command.
      await runAuthoritativeMigrate(connectionString, schema);

      // Step h: Migration B must now succeed (recorded as applied).
      const appliedAfterRecovery = (await admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map(r => r.name);
      // This recovery step reruns the plain authoritative command with no
      // upTo limit, so it also picks up every later migration (S-03, S-04, S-05), not
      // only the S-02 pair this describe block is otherwise scoped to.
      expect(appliedAfterRecovery).toEqual([
        S01_MIGRATION, '202609180001_inventory_s02_uom_brand', '202609180002_inventory_s02_item_base_uom_pack_variant',
        '202609250001_inventory_s03_purchasing_supplier',
        '202609260001_inventory_s04_locations_opening_stock',
        '202609270001_inventory_s05_goods_receiving',
        '202609270002_inventory_s06_purchase_order',
        '202609270003_inventory_s07_stock_transfer',
        '202609270004_ai_s01_audit_log',
        '202610030001_inventory_receipt_idempotency',
        '202612090001_remove_ai_audit_log',
        '202612090002_identity_users_sessions',
        '202612090003_identity_permissions',
        '202612090004_data_import_batch',
        '202612090010_inventory_negative_stock_transfers',
        '202612090020_identity_kitchen_role', '202612090040_inventory_stock_count', '202612090050_inventory_kitchen_demand',
        '202612090060_perf_list_indexes',
        '202612100010_platform_notifications',
        '202612100020_perf_batch2_indexes_demand_progress',
        '202612110010_platform_live_data',
        '202612110020_identity_approval_phone_session',
        '202612110030_platform_push',
        '202612120010_pos_menu_setup',
        '202612130005_pos_name_key_function',
        '202612130010_pos_orders_kds',
        '202612130020_pos_name_key_unique',
        '202612140005_pos_name_key_spaces',
        '202612140010_pos_bills_payments_shifts',
        '202612150010_pos_riders_delivery',
        '202612160030_inventory_recipes_production',
        '202612170010_purchaser_pur1',
        '202612190010_purchaser_pur2',
        '202612200010_pos_discounts_cancels_refunds',
        '202612210010_inventory_stock_from_sales',
        '202612220010_remove_purchaser',
        '202612230010_pos_customer_address_book',
        '202612240010_pos_order_types_reference',
        '202612250010_pos_waiter_covers',
        '202612260010_pos_remarks',
        '202612270010_pos_order_drafts',
        '202612280010_menu_variants',
        '202612290010_inventory_recipe_line_order_types',
        '202612300010_pos_rider_delivered',
        '202612300020_pos_market_delivery_unpaid_send',
        '202612310010_deal_option_extra',
        '202612310020_inventory_batch_recipes',
        '202612310040_inventory_prices_levels',
        '202612310050_addon_group_rules',
        '202612310060_deal_cancel_addons',
        '202612310070_inventory_wastage',
        '202612310090_inventory_recipe_tools',
        '202612310100_pos_counter_discount_approval',
        '202612310110_menu_food_timing',
        '202612310140_inventory_production',
        '202612310150_pos_bank_methods',
        '202612310160_menu_change_undo',
        '202612310200_inventory_expiry_label',
        '202612310230_pos_expenses_handover',
        '202612310250_menu_bulk_edit',
        '202612310270_menu_import_kinds',
        '202612310300_inventory_purchase_bill',
        '202612310320_menu_price_groups',
        '202612310340_pos_customer_delivery',
        '202612310360_menu_price_group_addons',
        '202612310370_inventory_purchase_demand_return',
        '202612310390_inventory_supplier_ledger',
        '202612310400_inventory_supplier_price_list',
        '202612310410_identity_custom_roles',
        '202612310420_inventory_repeating_order',
        '202612310430_inventory_station_stock_categories',
        '202612310440_inventory_stock_day_snapshot',
        '202612310450_inventory_stock_adjustment',
        '202612310500_accounts_ledger_core',
        '202612310600_pos_complaints_reviews',
        '202612310610_pos_halls_bookings',
        '202612310620_inventory_closing_reconciliation',
        '202612310630_inventory_food_cost_target',
        '202612310650_identity_dashboard_permissions',
        '202612310660_pos_customer_groups_levels',
        '202612310670_identity_session_expired_reason',
        '202612310680_inventory_kitchen_levels',
        '202612310690_pos_delivery_time_limit',
        '202612310700_pos_discount_counts_before_payment',
        '202612310710_menu_item_preparation_time',
        '202612310720_accounts_opening_balances',
        '202612310730_platform_sync_heartbeat',
        '202612310735_identity_store_keeper_item_create',
        '202612310740_pos_customer_lists',
        '202612310750_accounts_counter_entries',
        '202612310755_pos_discount_amount_search_path',
        '202612310760_pos_follow_up_call',
        '202612310770_inventory_supplier_payment_parts',
        '202612310790_activity_log_read',
        '202612310800_pos_customer_special_days',
        '202612310820_pos_tax_by_payment_method',
        '202612310830_accounts_purchase_stock_entries',
        '202612310850_pos_due_orders',
        '202612310860_inventory_average_rate_source',
        '202612310870_activity_hide_customer_days',
        '202612310900_staff_record',
        '202612310930_activity_follow_up_calls',
        '202612310950_pos_rider_return',
        '202612310960_accounts_late_opening_stock',
      ]);

      // Step i: confirm successful backfill, FK, preserved legacy text, Pack Variant structures, and valid Item behavior.
      const resolved = await admin.query(
        `SELECT im.base_uom_id, im.base_uom_legacy_text, um.name AS resolved_name
         FROM item_master im JOIN uom_master um ON um.id = im.base_uom_id WHERE im.id = $1`,
        [itemId],
      );
      expect(resolved.rows).toHaveLength(1);
      expect(resolved.rows[0]).toMatchObject({ base_uom_id: firkinId, base_uom_legacy_text: 'Firkin', resolved_name: 'Firkin' });

      const fkCheck = await admin.query(
        `SELECT 1 FROM pg_constraint WHERE conname = 'item_master_base_uom_fk' AND conrelid = 'item_master'::regclass`,
      );
      expect(fkCheck.rows).toHaveLength(1);

      const packVariantTables = (await admin.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema=$1 AND table_name IN ('pack_variant', 'pack_variant_audit')`,
        [schema],
      )).rows.map(r => r.table_name);
      expect(packVariantTables.sort()).toEqual(['pack_variant', 'pack_variant_audit']);

      // Valid Item behavior: the recovered item is usable through the repository like any other.
      // Roles are cluster-wide (not dropped by DROP SCHEMA), so the name must
      // be genuinely unique per run, and it is explicitly dropped afterward.
      const runtimeRole = `inv_s02_recover_app_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE ROLE ${runtimeRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      try {
        await applyRuntimeGrants(admin, runtimeRole, schema);
        const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${runtimeRole}` });
        try {
          const repository = new PgItemRepository(runtime);
          const owner: AuthContext = { userId: 'owner-a', role: 'OWNER', branchId: 'branch-a' };
          const updated = await repository.update(itemId, { item_name: 'Recovered and usable' }, owner);
          expect(updated).toMatchObject({ item_name: 'Recovered and usable', base_uom: 'Firkin' });
        } finally { await runtime.end(); }
      } finally {
        // DROP ROLE alone fails while the role still holds granted privileges;
        // DROP OWNED BY revokes them (and drops anything it owns) first.
        await admin.query(`DROP OWNED BY ${runtimeRole}`);
        await admin.query(`DROP ROLE ${runtimeRole}`);
      }
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
});
