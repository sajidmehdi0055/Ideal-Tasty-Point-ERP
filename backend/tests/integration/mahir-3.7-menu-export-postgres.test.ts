import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { MENU_EXPORT_COLUMNS, type MenuExportPart } from '../../src/pos/domain/menu-export.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 3.7 export on real PostgreSQL (docs/engineering/mahir-3.7-menu-export-import-contract.md E-1 –
 * E-8): every part's rows from the real tables (items with their sizes and prices, deals in the items part and their
 * parts / options in the deals part, add-ons, inactive records included), Urdu names kept, the file read back by the
 * data-import parser, menu.view required (a Cashier may), the caller's branch only. Real login, the shipped
 * runtime-grants.sql (the runtime role can read everything the export reads).
 */
const h = createHarness('mahir37');
let m: Awaited<ReturnType<typeof h.menuFixtures>>;
const OTHER_BRANCH = 'branch-other';
let otherCategory = '';

const download = async (part: MenuExportPart, who = 'Manager') => {
  const response = await h.ok(who, 'GET', `/api/pos/menu/export.csv?part=${part}`);
  // A file with the header only (the parser refuses it as an import): no rows.
  if (response.body === `\ufeff${MENU_EXPORT_COLUMNS[part].join(',')}\r\n`) return { response, rows: [] as Record<string, string>[] };
  const table = readCsvTable(response.body, MENU_EXPORT_COLUMNS[part].map(name => ({ name, required: true })));
  return { response, rows: table.rows.map(row => row.values) };
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoView', 'MANAGER', { overrides: [['menu.view', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  m = await h.menuFixtures();
  otherCategory = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/categories', { name: 'Other branch category' })).json().id as string;
  // An inactive size and an item code, so the file shows both.
  await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pizza.id}/sizes/${m.pizza.large}`, { active: false });
  await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pizza.id}`, { code: 'PZ1' });
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('the files (E-3, E-6, E-7)', () => {
  it('items: one row per size with its price, deals too, inactive sizes included, Urdu kept; BOM and download headers', async () => {
    const { response, rows } = await download('items');
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="menu-items.csv"');
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    expect(response.body.startsWith('\ufeffcode,kind,name,')).toBe(true);
    const pizza = rows.filter(row => row.code === 'PZ1');
    expect(pizza).toEqual([
      expect.objectContaining({ kind: 'ITEM', name_ur: 'پیزا', size: 'Medium', price: '1200.00', size_active: 'true', item_active: 'true', available: 'true' }),
      expect.objectContaining({ kind: 'ITEM', size: 'Large', price: '1600.00', size_active: 'false' }),
    ]);
    expect(pizza[0]!.name).toMatch(/^Pizza /);
    expect(pizza[0]!.department).toMatch(/^Pizza /);
    expect(rows.find(row => row.kind === 'DEAL')).toMatchObject({ price: '2000.00', department: '' });
    expect(rows).toHaveLength(6);
  });

  it('categories, add-ons and deals', async () => {
    const categories = (await download('categories')).rows;
    expect(categories).toHaveLength(1);
    expect(categories[0]).toMatchObject({ sort_order: '0', color: '', active: 'true' });
    const addons = (await download('addons')).rows;
    expect(addons).toEqual([expect.objectContaining({ addon: 'Extra cheese', addon_name_ur: 'اضافی پنیر', price: '150.00', min_select: '0', max_select: '', addon_active: 'true' })]);
    const deals = (await download('deals')).rows;
    expect(deals.map(row => [row.part, row.part_kind, row.quantity, row.option_size, row.extra_price])).toEqual([
      ['Pizza', 'FIXED', '1', 'Medium', '0.00'], ['Drink', 'CHOICE', '2', 'Regular', '0.00'], ['Drink', 'CHOICE', '2', 'Regular', '0.00'],
    ]);
    expect(deals[0]!.option_item_code).toBe('PZ1');
  });

  it('a group without add-ons: one row with empty add-on columns', async () => {
    const name = uniq('Sauces');
    await h.ok('Manager', 'POST', '/api/pos/menu/addon-groups', { name });
    const row = (await download('addons')).rows.find(r => r.group === name);
    expect(row).toMatchObject({ addon: '', price: '', addon_active: '' });
  });
});

describe('who and which branch (E-4, E-5)', () => {
  it('a Cashier (menu.view) may download, prices included; without menu.view 403', async () => {
    expect((await download('items', 'Cashier')).rows.some(row => row.price === '1200.00')).toBe(true);
    const refused = await h.call('NoView', 'GET', '/api/pos/menu/export.csv?part=items');
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
  });

  it("another branch's records are never in the file", async () => {
    const other = (await download('categories', 'OtherOwner')).rows;
    expect(other).toEqual([expect.objectContaining({ name: 'Other branch category' })]);
    expect((await download('items', 'OtherOwner')).rows).toEqual([]);
    expect((await download('categories')).rows.some(row => row.name === 'Other branch category')).toBe(false);
    expect(otherCategory).not.toBe('');
  });

  it('an unknown part: 400', async () => {
    expect((await h.call('Manager', 'GET', '/api/pos/menu/export.csv?part=prices')).statusCode).toBe(400);
  });
});
