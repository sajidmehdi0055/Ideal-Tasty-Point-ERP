import { Pool, type PoolClient } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRetriedTransaction, withTransaction } from '../../src/inventory/persistence/transaction.js';
import { PushSender } from '../../src/notifications/application/push-sender.js';
import { NotificationEventProcessor } from '../../src/notifications/persistence/notification-worker.js';
import { PgChannelListener } from '../../src/notifications/persistence/pg-listener.js';
import { PUSH_OFF } from '../../src/notifications/push/config.js';
import { inTransaction } from '../../src/platform/db/pg-transaction.js';
import { dyingPostgres, type Death, type DyingPostgres } from '../helpers/dying-postgres.js';
import { noUncaughtErrors } from '../helpers/uncaught.js';

/** docs/engineering/fix-lost-database-connection.md: a lost connection fails its own work, never the process. */
const open: { server: DyingPostgres; pool: Pool }[] = [];
async function world(death: Death) {
  const server = await dyingPostgres(death);
  const pool = new Pool({ connectionString: server.connectionString, max: 1 });
  // As server.ts: a connection already given back belongs to the pool.
  pool.on('error', () => {});
  open.push({ server, pool });
  return { server, pool };
}
afterEach(async () => {
  for (const { server, pool } of open.splice(0)) {
    // A connection that was never given back must fail its own test, not hang this one.
    await Promise.race([pool.end(), new Promise(done => setTimeout(done, 1000))]);
    await server.close();
  }
});
const log = () => ({ warn: vi.fn(), error: vi.fn() });

const runners: Record<string, <T>(pool: Pool, work: (client: PoolClient) => Promise<T>) => Promise<T>> = {
  inTransaction: (pool, work) => inTransaction(pool, 'BEGIN', work),
  'inTransaction, original error kept': (pool, work) => inTransaction(pool, 'BEGIN', work, undefined, true),
  withTransaction,
  withRetriedTransaction,
};

for (const [name, run] of Object.entries(runners)) {
  describe(`${name}: the connection is lost`, () => {
    noUncaughtErrors();
    const moments: [string, string, boolean, boolean][] = [
      ['in the packet that opened it', 'ready', true, false],
      ['in BEGIN', 'BEGIN', false, false],
      ['right after BEGIN', 'BEGIN', true, false],
      ['in a statement', 'WORK', false, false],
      ['between two statements', 'WORK', true, false],
      ['in ROLLBACK', 'ROLLBACK', false, true],
      ['right after ROLLBACK', 'ROLLBACK', true, true],
      ['in COMMIT (the answer is lost)', 'COMMIT', false, false],
    ];
    for (const [when, at, answered, fails] of moments) {
      it(`${when}: the caller gets the error, the next call has a new connection`, async () => {
        const { server, pool } = await world({ at, answered });
        const work = async (client: PoolClient) => {
          await client.query('WORK');
          await client.query(fails ? 'FAIL' : 'MORE');
          return 'done';
        };
        const failure = await run(pool, work).then(() => null, (error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        if (at === 'ROLLBACK' && answered) expect((failure as Error).message).toBe('planned fault');
        // Not one try more than before: a lost connection is no reason to run the work again.
        expect(server.statements).toHaveLength(1);
        await expect(run(pool, async client => { await client.query('WORK'); return 'done'; })).resolves.toBe('done');
        expect(server.statements).toHaveLength(2);
        expect(pool.totalCount).toBe(1);
      });
    }

    it('right after the answer of COMMIT: the work is saved and says so; the pool drops the connection', async () => {
      const { server, pool } = await world({ at: 'COMMIT', answered: true });
      await expect(run(pool, async () => 'done')).resolves.toBe('done');
      await expect(run(pool, async () => 'done')).resolves.toBe('done');
      expect(server.statements).toHaveLength(2);
    });

    it('while the work waits for something else: the error comes with the next statement', async () => {
      const { pool } = await world({ at: 'WORK', answered: true });
      await expect(run(pool, async client => {
        await client.query('WORK');
        await new Promise(done => setTimeout(done, 20));
        return 'done';
      })).rejects.toThrow();
    });

    it('200 transactions leave no listener on the connection', async () => {
      const { pool } = await world({ at: 'never', answered: false });
      const count = (client: PoolClient) => ['error', 'end', 'notification'].map(event => client.listenerCount(event));
      const during = await run(pool, async client => count(client));
      for (let i = 0; i < 200; i += 1) await run(pool, async client => client.query(i % 3 === 0 ? 'FAIL' : 'WORK')).catch(() => undefined);
      expect(await run(pool, async client => count(client))).toEqual(during);
      const client = await pool.connect();
      expect(client.listenerCount('error')).toBe(0);
      client.release();
      expect(pool.totalCount).toBe(1);
    });
  });
}

describe('the notification workers and the listener: the connection is lost', () => {
  noUncaughtErrors();
  const vapid = { publicKey: 'x', privateKey: 'x' };
  const directory = { listUsersWithPermission: async () => [] };
  for (const [when, at, answered] of [['in the packet that opened it', 'ready', true], ['in BEGIN', 'BEGIN', false], ['right after BEGIN', 'BEGIN', true]] as const) {
    it(`event worker, ${when}`, async () => {
      const { pool } = await world({ at, answered });
      await expect(new NotificationEventProcessor(pool, directory as never, 'main', log()).processOne()).rejects.toThrow();
      await vi.waitFor(() => expect(pool.totalCount).toBe(0));
    });
    it(`push claim, ${when}`, async () => {
      const { pool } = await world({ at, answered });
      await expect(new PushSender(pool, { ...PUSH_OFF, enabled: true, vapid }, {} as never, directory as never, log()).processOne()).rejects.toThrow();
      await vi.waitFor(() => expect(pool.totalCount).toBe(0));
    });
    it(`push result, ${when}`, async () => {
      const { pool } = await world({ at, answered });
      const sender = new PushSender(pool, { ...PUSH_OFF, enabled: true, vapid }, {} as never, directory as never, log());
      const record = (sender as unknown as { record(row: unknown, result: unknown): Promise<void> }).record.bind(sender);
      await expect(record({}, { status: 201, retryAfterSeconds: null })).rejects.toThrow();
      await vi.waitFor(() => expect(pool.totalCount).toBe(0));
    });
  }

  for (const [when, at, answered] of [
    ['in the packet that opened it', 'ready', true], ['in LISTEN', 'LISTEN one', false],
    ['between two LISTEN', 'LISTEN one', true], ['in the packet that answered the last LISTEN', 'LISTEN two', true],
  ] as const) {
    it(`listener, ${when}: it listens again on a new connection`, async () => {
      const { server, pool } = await world({ at, answered });
      const back = vi.fn();
      const listener = new PgChannelListener(pool, ['one', 'two'], () => {}, back, log());
      await listener.start();
      await vi.waitFor(() => { expect(back).toHaveBeenCalledTimes(1); }, { timeout: 5000 });
      expect(listener.connected).toBe(true);
      expect(server.statements).toHaveLength(2);
      expect(server.statements[1]).toEqual(['LISTEN one', 'LISTEN two']);
      await listener.stop();
      const client = await pool.connect();
      expect(['error', 'end', 'notification'].map(event => client.listenerCount(event))).toEqual([0, 0, 0]);
      client.release();
    });
  }

  it('listener stopped while it connects: the connection is given back', async () => {
    const { pool } = await world({ at: 'never', answered: false });
    const listener = new PgChannelListener(pool, ['one'], () => {}, () => {}, log());
    const starting = listener.start();
    await listener.stop();
    await starting;
    expect(listener.connected).toBe(false);
    await vi.waitFor(() => expect(pool.totalCount - pool.idleCount).toBe(0));
  });
});
