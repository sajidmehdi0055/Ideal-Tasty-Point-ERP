import { randomUUID } from 'node:crypto';
import { BRANCH, uniq, type createHarness } from './pos2-harness.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Stock items and recipes for the cost of the menu (Mahir 8.7), through the API as `owner`; the average rate as the schema owner. */
export function menuCosts(h: ReturnType<typeof createHarness>, owner = 'Owner') {
  let kg = '';
  let pcs = '';
  const post = async (url: string, body: unknown) => (await h.ok(owner, 'POST', url, body)).json();
  const saveKey = () => ({ 'idempotency-key': `mc-${randomUUID()}` });
  async function raw(sql: string, params: unknown[] = []) {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(sql, params);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function units() {
    kg = (await post('/api/inventory/uoms', { name: uniq('kg'), unit_type: 'WEIGHT' })).name;
    pcs = (await post('/api/inventory/uoms', { name: uniq('PCS'), unit_type: 'COUNT' })).name;
  }
  /** A stock item with (or without) a default price; its id. */
  const stock = async (name: string, price?: string, extra: { type?: string; unit?: 'kg' | 'pcs' } = {}): Promise<string> =>
    (await post('/api/inventory/items', { item_name: uniq(name), primary_item_type: extra.type ?? 'RAW_MATERIAL', base_uom: extra.unit === 'kg' ? kg : pcs, brand: 'House', ...(price ? { default_price: price } : {}) })).id;
  const average = async (item: string, rate: string) => {
    await raw('DELETE FROM item_cost WHERE item_id = $1', [item]);
    await raw('INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, $2, $3, $4)', [item, BRANCH, rate, randomUUID()]);
  };
  const line = (item_id: string, quantity: string, extra: Json = {}) => ({ item_id, pack_variant_id: null, quantity, ...extra });
  /** The recipe of a size or an add-on; no lines = uses no stock. Answers "ACTIVE" or "PENDING". */
  async function recipe(target: string, lines: Json[], who = owner): Promise<string> {
    const base = (await h.ok(owner, 'GET', `/api/inventory/recipes/${target}`)).json().active?.id ?? null;
    return (await h.ok(who, 'PUT', `/api/inventory/recipes/${target}`,
      { base_version_id: base, lines, ...(lines.length === 0 ? { uses_no_stock: true } : {}), ...(base ? { change_note: 'Changed for the test' } : {}) }, 200, saveKey())).json().outcome;
  }
  const batch = async (item: string, output_quantity: string, lines: Json[], extra: Json = {}) => {
    await h.ok(owner, 'PUT', `/api/inventory/batch-recipes/${item}`, { base_version_id: null, output_quantity, lines, ...extra }, 200, saveKey());
  };
  return { raw, units, stock, average, line, recipe, batch };
}
