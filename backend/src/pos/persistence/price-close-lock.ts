import type { PoolClient } from 'pg';

/**
 * Price writes and the day close of a branch, in one clear order (PKQ-359, POS-5 2.4): a deal part's spare is valued at
 * its size's menu price at closed_at. Every write of menu_price_history holds this lock SHARED before it stamps changed_at,
 * the close holds it alone before it stamps closed_at. Not the day row: an order create needs that one alone, so it would
 * wait for a long import. Each side takes it FIRST, holding nothing the other waits for, so no deadlock can come of it;
 * PostgreSQL queues later price writes behind a waiting close, so they cannot hold it off for ever. Freed at COMMIT / ROLLBACK.
 */
const lockKey = (branchId: string) => `pos-prices:${branchId}`;

export async function sharePricesWithClose(client: PoolClient, branchId: string): Promise<void> {
  await client.query({ name: 'pos-prices-share', text: 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', values: [lockKey(branchId)] });
}

export async function holdPricesForClose(client: PoolClient, branchId: string): Promise<void> {
  await client.query({ name: 'pos-prices-close', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [lockKey(branchId)] });
}
