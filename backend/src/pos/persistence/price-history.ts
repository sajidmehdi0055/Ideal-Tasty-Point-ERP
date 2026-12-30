import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

export interface PriceHistoryEntry {
  /** DEAL_OPTION (Mahir 3.2, D-3): a deal choice option's extra amount. GROUP_PRICE (Mahir 3.6b): a price group's price of a size (3.6c: or of an add-on). */
  target: 'SIZE' | 'ADDON' | 'DEAL_OPTION' | 'GROUP_PRICE';
  id: string;
  /** null: the first price (record created); for a GROUP_PRICE also "was empty". */
  oldPrice: string | null;
  /** null only for a GROUP_PRICE: emptied (the size's or add-on's normal price applies again). */
  newPrice: string | null;
  /** Mahir 3.5 (D-5): the price row this change undoes (written back as a new SCREEN change). */
  undoOf?: string | null;
}

/**
 * One menu_price_history row per price set or changed (R-16), in the same
 * transaction and AFTER the size / add-on / deal option it points to (immediate foreign
 * key), inside a menuWrite with `prices` (it holds the OPEN day; the bulk
 * change and the import not yet, PKQ-359). tx_id and changed_at are stamped by
 * the database. One statement for all entries.
 */
export async function appendPriceHistory(
  client: PoolClient, auth: AuthContext, entries: PriceHistoryEntry[], source: 'SCREEN' | 'IMPORT' = 'SCREEN', importBatchId: string | null = null,
): Promise<void> {
  if (entries.length === 0) return;
  // Mahir 3.5: undo_of is named only when an entry carries it (an undo), so every other write keeps its statement.
  const undo = entries.some(entry => entry.undoOf)
    ? { name: '-undo', column: ', undo_of', value: ', e.undo_of', param: ', $12::uuid[]', alias: ', undo_of' }
    : { name: '', column: '', value: '', param: '', alias: '' };
  // Mahir 3.6b: the group price column likewise only when an entry is one (other writes keep their statement).
  const group = entries.some(entry => entry.target === 'GROUP_PRICE')
    ? { name: '-group', column: ', menu_price_group_price_id', value: ', e.group_price_id', param: `, $${undo.name ? 13 : 12}::uuid[]`, alias: ', group_price_id' }
    : { name: '', column: '', value: '', param: '', alias: '' };
  await client.query({
    name: `pos-append-price-history${undo.name}${group.name}`,
    text: `INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, menu_addon_id, menu_deal_part_option_id, old_price, new_price, source,
       import_batch_id, actor_id, actor_role${undo.column}${group.column})
     SELECT e.id, $1::text, e.size_id, e.addon_id, e.option_id, e.old_price, e.new_price, $2::text, $3::uuid, $4::text, $5::text${undo.value}${group.value}
     FROM unnest($6::uuid[], $7::uuid[], $8::uuid[], $9::numeric[], $10::numeric[], $11::uuid[]${undo.param}${group.param})
       AS e(id, size_id, addon_id, old_price, new_price, option_id${undo.alias}${group.alias})`,
    values: [auth.branchId, source, importBatchId, auth.userId, auth.role,
      entries.map(() => randomUUID()),
      entries.map(entry => (entry.target === 'SIZE' ? entry.id : null)),
      entries.map(entry => (entry.target === 'ADDON' ? entry.id : null)),
      entries.map(entry => entry.oldPrice),
      entries.map(entry => entry.newPrice),
      entries.map(entry => (entry.target === 'DEAL_OPTION' ? entry.id : null)),
      ...(undo.name ? [entries.map(entry => entry.undoOf ?? null)] : []),
      ...(group.name ? [entries.map(entry => (entry.target === 'GROUP_PRICE' ? entry.id : null))] : [])],
  });
}
