import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { PgNotificationRepository, RECORD_ACTION_ATTEMPTS } from '../../src/notifications/persistence/pg-notification-repository.js';
import type { ActionRecord } from '../../src/notifications/application/ports.js';

/** QA 2026-12-10: a deadlock while recording an action is retried, so the row is not lost silently. */
const NOTIFICATION = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const DEMAND = '33333333-3333-4333-8333-333333333333';
const record: ActionRecord = {
  notificationId: NOTIFICATION, userId: USER, role: 'MANAGER', action: 'APPROVE', channel: 'LIVE',
  entityType: 'REQUISITION', entityId: DEMAND, outcome: 'APPLIED', httpStatus: 200, errorCode: null,
};

function fakePool(failures: { code: string }[]) {
  const statements: string[] = [];
  const client = {
    async query(text: string) {
      statements.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
      if (text.startsWith('INSERT INTO notification_action') && failures.length > 0) throw Object.assign(new Error('deadlock'), failures.shift());
      if (text.startsWith('SELECT recipient_user_id')) return { rows: [{ recipient_user_id: USER, entity_type: 'REQUISITION', entity_id: DEMAND }] };
      if (text.startsWith('SELECT acted_at')) return { rows: [{ acted_at: null }] };
      if (text.startsWith('UPDATE notification_user_cursor')) return { rows: [{ last_seq: '5' }] };
      return { rows: [] };
    },
    release() {},
    on: () => client,
    off: () => client,
  };
  return { pool: { connect: async () => client } as unknown as Pool, statements };
}

describe('PgNotificationRepository.recordAction', () => {
  it('locks the cursor before the notification row and before inserting the action row', async () => {
    const { pool, statements } = fakePool([]);
    expect(await new PgNotificationRepository(pool).recordAction(record)).toBe('WRITTEN');
    const cursor = statements.indexOf('INSERT INTO notification_user_cursor');
    const row = statements.indexOf('SELECT acted_at FROM');
    const action = statements.indexOf('INSERT INTO notification_action');
    expect(cursor).toBeGreaterThan(-1);
    expect(cursor).toBeLessThan(row);
    expect(row).toBeLessThan(action);
  });

  it('retries after 40P01 / 40001 and writes the row', async () => {
    const { pool, statements } = fakePool([{ code: '40P01' }, { code: '40001' }]);
    expect(await new PgNotificationRepository(pool).recordAction(record)).toBe('WRITTEN');
    expect(statements.filter(text => text === 'ROLLBACK')).toHaveLength(2);
    expect(statements.filter(text => text === 'COMMIT')).toHaveLength(1);
  });

  it(`gives up after ${RECORD_ACTION_ATTEMPTS} attempts (the caller logs NOTIFICATION_ACTION_NOT_RECORDED); other errors are not retried`, async () => {
    const deadlocks = fakePool(Array.from({ length: RECORD_ACTION_ATTEMPTS }, () => ({ code: '40P01' })));
    await expect(new PgNotificationRepository(deadlocks.pool).recordAction(record)).rejects.toMatchObject({ code: '40P01' });
    expect(deadlocks.statements.filter(text => text === 'BEGIN')).toHaveLength(RECORD_ACTION_ATTEMPTS);
    const other = fakePool([{ code: '23503' }]);
    await expect(new PgNotificationRepository(other.pool).recordAction(record)).rejects.toMatchObject({ code: '23503' });
    expect(other.statements.filter(text => text === 'BEGIN')).toHaveLength(1);
  });
});
