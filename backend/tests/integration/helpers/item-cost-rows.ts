import type { Pool } from 'pg';

/**
 * Test-only, for the Down tests of migrations OLDER than Mahir 4.1 (202612310040_inventory_prices_levels):
 * their schemas now hold average cost rows written by goods receipts, so the 4.1 Down (which rightly refuses
 * while such rows exist) would stop the roll-back before the migration under test is reached. In a disposable
 * test schema, as the schema owner, the no-delete triggers are bypassed for this one statement batch
 * (session_replication_role = replica) and the cost rows removed. Never used on a real database.
 * Mahir 4.2 (202612310150_inventory_purchase_bill): its Down refuses while purchase bills or GR numbers exist, so the
 * bill rows of those receipts (files, lines, bills, the GR counter) are removed the same way.
 */
export async function removeItemCostRowsForDownTest(admin: Pool): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    if ((await client.query(`SELECT to_regclass('item_cost') AS t`)).rows[0].t) {
      await client.query('DELETE FROM item_cost');
      await client.query('DELETE FROM item_cost_history');
      await client.query('DELETE FROM item_stock_alert');
    }
    if ((await client.query(`SELECT to_regclass('purchase_bill') AS t`)).rows[0].t) {
      await client.query('DELETE FROM purchase_bill_file');
      await client.query('DELETE FROM purchase_bill_line');
      await client.query('DELETE FROM purchase_bill');
      await client.query('DELETE FROM inventory_doc_counter');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
