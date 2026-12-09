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
