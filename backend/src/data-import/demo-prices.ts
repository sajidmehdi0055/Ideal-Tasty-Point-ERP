import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { ItemService } from '../inventory/application/item-service.js';
import { PgItemRepository } from '../inventory/persistence/pg-item-repository.js';
import { demoDatabaseName, DemoLoadRefused, demoOwnerContext } from './demo-load.js';
import { decodeUtf8, readCsvTable } from './domain/csv.js';
import { exactKey } from './domain/evaluate.js';

export interface DemoPrice { item_name: string; base_uom: string; price: string; result: 'SET' | 'KEPT' }

/**
 * Guessed default prices for the demo stock items (owner 2026-12-30, PKQ-326: test copy only), so that stock value,
 * food cost and variance show money. Through the item service as the named Owner: checked, audited. A receipt
 * starts the average cost, which is then used instead (the guess stays in it for the stock that was already there). An item that already has a price keeps it. All or nothing before the
 * first write: a missing item or another unit stops it.
 */
export async function loadDemoPrices(options: { pool: Pool; ownerUsername: string; dataDir: string; log?: (line: string) => void }): Promise<DemoPrice[]> {
  const log = options.log ?? (() => {});
  const database = await demoDatabaseName(options.pool);
  const auth = await demoOwnerContext(options.pool, options.ownerUsername, database);
  const rows = readCsvTable(decodeUtf8(await readFile(join(options.dataDir, 'prices.csv'))), [
    { name: 'item_name', required: true }, { name: 'base_uom', required: true }, { name: 'price', required: true },
  ]).rows;
  const found = (await options.pool.query<{ id: string; item_name: string; unit: string; default_price: string | null }>(
    `SELECT i.id, i.item_name, u.name AS unit, i.default_price::text AS default_price
     FROM item_master i JOIN uom_master u ON u.id = i.base_uom_id WHERE i.branch_id = $1`, [auth.branchId],
  )).rows;
  const stored = new Map(found.map(item => [exactKey(item.item_name), item]));
  const twice = rows.map(({ values }) => values.item_name!).filter(name => found.filter(item => exactKey(item.item_name) === exactKey(name)).length > 1);
  if (twice.length > 0) throw new DemoLoadRefused(`Refused: more than one item is called ${twice.join(', ')}. Nothing was changed.`);
  const plan = rows.map(({ values }) => ({ price: values.price!, name: values.item_name!, unit: values.base_uom!, item: stored.get(exactKey(values.item_name!)) }));
  const wrong = plan.filter(row => !row.item || exactKey(row.item.unit) !== exactKey(row.unit));
  if (wrong.length > 0) {
    throw new DemoLoadRefused(`Refused: ${wrong.length} item(s) are not in "${database}" with this unit (${wrong.slice(0, 5).map(row => `${row.name}, ${row.unit}`).join('; ')}). Load the demo data first; nothing was changed.`);
  }
  const items = new ItemService(new PgItemRepository(options.pool));
  const done: DemoPrice[] = [];
  for (const row of plan) {
    const kept = row.item!.default_price;
    if (kept === null) await items.update(row.item!.id, { default_price: row.price }, auth);
    done.push({ item_name: row.name, base_uom: row.item!.unit, price: kept ?? row.price, result: kept === null ? 'SET' : 'KEPT' });
  }
  for (const row of done) log(`${row.item_name}: Rs ${row.price} per ${row.base_uom}${row.result === 'KEPT' ? ' (had this price already)' : ''}`);
  return done;
}
