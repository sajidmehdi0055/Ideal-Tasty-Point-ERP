import { randomUUID } from 'node:crypto';
import { notificationRuntimeOf } from '../../../src/app.js';
import { uniq, type createHarness } from './pos2-harness.js';

type Harness = ReturnType<typeof createHarness>;

/**
 * RCP-1 / PRD-0 fixture (docs/engineering/rcp-1-prd-0-contract.md 2.6 and
 * 13.2): units, a brand, stock items (cheese raw kg with a 2 kg block,
 * dough ball WIP pcs with a tray of 10, pizza sauce WIP kg, marinated
 * chicken WIP needing kitchen approval, an inactive item), locations (store,
 * Upper / Lower / Pizza kitchens, a freezer under the Upper Kitchen), the
 * users of 4.2 and the POS-2 menu (Pizza Medium / Large, a deal, an add-on).
 * Everything through the API as the Owner, except what the runtime may not
 * do (switching an item off, purchase records) which is written as the
 * schema owner.
 */
export async function rcp1Fixtures(h: Harness) {
  const owner = async (method: 'POST' | 'PATCH', url: string, body: unknown) => (await h.ok('Owner', method, url, body, method === 'POST' ? 201 : 200)).json();
  const uom = async (name: string, unit_type: string) => (await owner('POST', '/api/inventory/uoms', { name: uniq(name), unit_type })) as { id: string; name: string };
  const kg = await uom('kg', 'WEIGHT');
  const pcs = await uom('PCS', 'COUNT');
  const block = await uom('BLOCK', 'PACKAGING');
  const tray = await uom('TRAY', 'PACKAGING');
  const brand = (await owner('POST', '/api/inventory/brands', { name: uniq('House') })) as { id: string };
  const item = async (name: string, type: string, base: { name: string }, needs = false) =>
    (await owner('POST', '/api/inventory/items', { item_name: uniq(name), primary_item_type: type, base_uom: base.name, brand: 'House', needs_kitchen_approval: needs })) as
      { id: string; item_code: string; item_name: string };
  const cheese = await item('Cheese', 'RAW_MATERIAL', kg);
  const dough = await item('Dough ball', 'WIP_SEMI_FINISHED', pcs);
  const sauce = await item('Pizza sauce', 'WIP_SEMI_FINISHED', kg);
  const chicken = await item('Marinated chicken', 'WIP_SEMI_FINISHED', kg, true);
  const oil = await item('Oil', 'RAW_MATERIAL', kg);
  const retired = await item('Retired item', 'RAW_MATERIAL', kg);
  await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [retired.id]);
  const pack = async (itemId: string, packUom: string, factor: string) =>
    ((await owner('POST', '/api/inventory/pack-variants', { item_id: itemId, brand_id: brand.id, pack_uom_id: packUom, conversion_factor: factor })) as { id: string }).id;
  const cheeseBlock = await pack(cheese.id, block.id, '2');
  const doughTray = await pack(dough.id, tray.id, '10');
  const location = async (name: string, location_type: string, parent_id?: string) =>
    ((await owner('POST', '/api/inventory/locations', { name: uniq(name), location_type, ...(parent_id ? { parent_id } : {}) })) as { id: string; name: string });
  const store = await location('Store', 'STORE');
  const upper = await location('Upper Kitchen', 'KITCHEN');
  const lower = await location('Lower Kitchen', 'KITCHEN');
  const pizzaLoc = await location('Pizza', 'KITCHEN');
  const biryaniLoc = await location('Biryani', 'KITCHEN');
  const freezer = await location('Upper freezer', 'FREEZER', upper.id);
  // Two purchases of cheese typed on the Purchases screen (a 2 kg block at Rs 2 600, then 2 900): they start no average (PKQ-313, D-2).
  const supplier = randomUUID();
  await h.admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CASH')`, [supplier, uniq('Supplier')]);
  await h.admin.query(
    `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
     VALUES ($1, $2, $3, $4, $5, 1, 2600, DATE '2026-11-01'), ($6, $2, $3, $4, $5, 3, 2900, DATE '2026-12-03')`,
    [randomUUID(), supplier, cheese.id, brand.id, cheeseBlock, randomUUID()],
  );
  await h.addUser('Owner2', 'OWNER');
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Upper', 'KITCHEN', { kitchen: upper.id, overrides: [['production.batch.record', 'GRANT'], ['transfer.send', 'GRANT']] });
  await h.addUser('UpperNoGrant', 'KITCHEN', { kitchen: upper.id });
  await h.addUser('Pizza', 'KITCHEN', { kitchen: pizzaLoc.id });
  const headGrants: [string, 'GRANT'][] = ['recipe.view', 'recipe.manage', 'pack_variant.view', 'brand.view', 'uom.view'].map(code => [code, 'GRANT']);
  await h.addUser('Head', 'KITCHEN', { kitchen: lower.id, overrides: headGrants });
  await h.addUser('Keeper', 'STORE_KEEPER', { overrides: [['production.batch.view', 'GRANT'], ['production.batch.record', 'GRANT']] });
  const menu = await h.menuFixtures();
  /** Goods receipt of one 2 kg block of cheese at Rs 2 900 into the store: its average becomes Rs 1 450 / kg. */
  async function receiveCheese() {
    const today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
    await owner('POST', '/api/inventory/receipts', { supplier_id: supplier, location_id: store.id, receipt_date: today,
      lines: [{ item_id: cheese.id, brand_id: brand.id, pack_variant_id: cheeseBlock, pack_quantity: '1', rate: '2900' }] });
  }
  async function drainOutbox() {
    const runtime = notificationRuntimeOf(h.app)!;
    while (await runtime.processor.processOne()) { /* drain */ }
  }
  return {
    kg, pcs, brand, cheese, dough, sauce, chicken, oil, retired, cheeseBlock, doughTray, store, upper, lower, pizzaLoc, biryaniLoc, freezer, menu,
    drainOutbox, receiveCheese,
  };
}

let keyNo = 0;
/** A fresh Idempotency-Key header. */
export const key = () => ({ 'idempotency-key': `k${Date.now()}-${(keyNo += 1)}` });
