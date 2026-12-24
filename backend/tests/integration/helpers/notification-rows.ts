import type { Pool } from 'pg';

/**
 * Test-only, for the Down tests of migrations OLDER than P1a
 * (202612100010_platform_notifications): their schemas now hold outbox
 * events written by the producer hooks, so the P1a Down (which rightly
 * refuses while such rows exist) would stop the roll-back before the
 * migration under test is reached. In a disposable test schema, as the schema
 * owner, the no-delete triggers are bypassed for this one statement batch
 * (session_replication_role = replica) and the notification rows removed.
 * Never used on a real database.
 */
export async function removeNotificationRowsForDownTest(admin: Pool): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    // L1 live data (202612110010, newer still): its rows and live versions go too, when present.
    if ((await client.query(`SELECT to_regclass('data_change') AS t`)).rows[0].t) {
      await client.query('DELETE FROM data_change');
      await client.query('DELETE FROM data_change_cursor');
      for (const table of ['stock_transfer', 'stock_requisition', 'stock_count']) {
        await client.query(`UPDATE ${table} SET live_version = 0 WHERE live_version > 0`);
      }
    }
    // Mahir 4.6 (202612310450, newer still; contract 8): since it, the old POST /stock/adjustments writes a stock adjustment
    // document, and the 4.6 Down rightly refuses while one exists. The documents and their number counter go, when
    // present; their ledger rows stay (as the free-text ADJUSTMENT rows they were before 4.6).
    if ((await client.query(`SELECT to_regclass('stock_adjustment') AS t`)).rows[0].t) {
      for (const table of ['stock_adjustment_posting', 'stock_adjustment_decision', 'stock_adjustment_line', 'stock_adjustment']) {
        await client.query(`DELETE FROM ${table}`);
      }
      await client.query(`DELETE FROM inventory_doc_counter WHERE doc_kind = 'STOCK_ADJUSTMENT'`);
    }
    await client.query('DELETE FROM notification_action');
    await client.query('DELETE FROM notification');
    await client.query('DELETE FROM notification_user_cursor');
    await client.query('DELETE FROM outbox_event');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Test-only, for the Down tests of migrations older than L1
 * (202612110010_platform_live_data): removes only the live data rows and
 * versions (same bypass, disposable schema), so the L1 Down passes and the
 * older migration's own Down is what is tested.
 */
export async function removeLiveDataRowsForDownTest(admin: Pool): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    if ((await client.query(`SELECT to_regclass('data_change') AS t`)).rows[0].t) {
      await client.query('DELETE FROM data_change');
      await client.query('DELETE FROM data_change_cursor');
      for (const table of ['stock_transfer', 'stock_requisition', 'stock_count']) {
        await client.query(`UPDATE ${table} SET live_version = 0 WHERE live_version > 0`);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
