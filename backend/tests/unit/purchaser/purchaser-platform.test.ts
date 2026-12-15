import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../../../src/auth/context.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../../src/platform/live/visibility.js';
import { queuePurchaserChange, takePurchaserChanges, clearRecordLocks } from '../../../src/platform/outbox/record-locks.js';
import { UploadLimits } from '../../../src/purchaser/application/upload-limits.js';
import { loadPurchaserConfig, PurchaserConfigError } from '../../../src/purchaser/config.js';
import { purchaseLiveFields } from '../../../src/purchaser/domain/live-rows.js';
import { fromMicro, money, qty, toMicro } from '../../../src/purchaser/domain/decimal.js';

/**
 * PUR-1 platform pieces (docs/engineering/pur-1-contract.md 7.3, 7.4, 10.2,
 * 10.3): the user-scoped live visibility, the queued writer, the photo
 * settings, the in-flight limits and the exact decimals.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = id(1);
const OTHER = id(2);
const ctx = (role: string, permissions: string[], extra: Partial<AuthContext> = {}): AuthContext =>
  ({ userId: ME, role, branchId: 'b1', permissions: new Set(permissions), ...extra });
const change = (type: string, userId: string | null, over: Partial<LiveChange> = {}): LiveChange => ({
  branch_id: 'b1', type, id: id(50), location_ids: [], view_permission: type === 'PURCHASER_PO' ? 'purchaser.po.view' : 'purchaser.purchase.view_all',
  version: '1', seq: 1, op: 'UPSERT', fields: {}, department_id: null, user_id: userId, ...over,
});

describe('live visibility of the purchaser types (10.2)', () => {
  it('PURCHASER_PO: only its own user holding purchaser.po.view, same branch; an Owner does not receive others\' rows', () => {
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.po.view']), null, change('PURCHASER_PO', ME))).toBe(true);
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.po.view']), null, change('PURCHASER_PO', OTHER))).toBe(false);
    expect(canSeeChange(ctx('PURCHASER', []), null, change('PURCHASER_PO', ME))).toBe(false);
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.po.view'], { branchId: 'b2' }), null, change('PURCHASER_PO', ME))).toBe(false);
    expect(canSeeChange(ctx('OWNER', ['purchaser.po.view', 'purchaser.purchase.view_all']), null, change('PURCHASER_PO', OTHER))).toBe(false);
  });

  it('PURCHASER_PURCHASE: view_all holders of the branch and its own purchaser; never a Kitchen or Station login (fails closed)', () => {
    expect(canSeeChange(ctx('MANAGER', ['purchaser.purchase.view_all']), null, change('PURCHASER_PURCHASE', OTHER))).toBe(true);
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.po.view']), null, change('PURCHASER_PURCHASE', ME))).toBe(true);
    expect(canSeeChange(ctx('PURCHASER', ['purchaser.po.view']), null, change('PURCHASER_PURCHASE', OTHER))).toBe(false);
    expect(canSeeChange(ctx('MANAGER', ['purchaser.purchase.view_all'], { branchId: 'b2' }), null, change('PURCHASER_PURCHASE', OTHER))).toBe(false);
    for (const role of ['KITCHEN', 'STATION']) {
      const all = ctx(role, ['purchaser.po.view', 'purchaser.purchase.view_all'], { kitchenLocationId: id(9), posDepartmentId: id(8) });
      expect(canSeeChange(all, [id(9)], change('PURCHASER_PURCHASE', ME))).toBe(false);
      expect(canSeeChange(all, [id(9)], change('PURCHASER_PO', ME))).toBe(false);
    }
  });

  it('topics: PURCHASER_PO needs purchaser.po.view; PURCHASER_PURCHASE either code; a Station never', () => {
    expect(acceptedTopics('PURCHASER_PO,PURCHASER_PURCHASE', ctx('PURCHASER', ['purchaser.po.view']))).toEqual(['PURCHASER_PO', 'PURCHASER_PURCHASE']);
    expect(acceptedTopics('PURCHASER_PO,PURCHASER_PURCHASE', ctx('MANAGER', ['purchaser.purchase.view_all']))).toEqual(['PURCHASER_PURCHASE']);
    expect(acceptedTopics('PURCHASER_PO,PURCHASER_PURCHASE', ctx('CASHIER', ['pos.order.view']))).toEqual([]);
    expect(acceptedTopics('PURCHASER_PURCHASE', ctx('STATION', ['purchaser.purchase.view_all']))).toEqual([]);
  });

  it('the live row schema refuses an amount, a rate or a typed reason (MINOR-9)', () => {
    const row = {
      id: id(3), purchase_number: 'PUR-000001', purchase_order_id: id(4), po_number: 'PO-000001', purchaser_id: ME, purchaser_name: 'A',
      shop_name: 'Bazaar', shop_typed: true, purchased_on: '2026-12-13', back_dated: false, status: 'SUBMITTED', no_bill: false,
      line_count: 1, photo_count: 1, submitted_at: '2026-12-13T10:00:00.000Z', received_at: null,
    };
    expect(purchaseLiveFields.safeParse(row).success).toBe(true);
    for (const extra of [{ total: '1.00' }, { rate: '1' }, { no_bill_reason: 'x' }, { note: 'x' }, { cancel_reason: 'x' }, { lines: [] }]) {
      expect(purchaseLiveFields.safeParse({ ...row, ...extra }).success).toBe(false);
    }
  });
});

describe('queued purchaser rows (10.3, review MINOR-6)', () => {
  it('a later entry for the same key replaces an earlier one; taken once; cleared with the record locks', () => {
    const client = {};
    queuePurchaserChange(client, 'b1', { kind: 'order', poId: id(4), userId: ME, fields: { a: 1 } });
    queuePurchaserChange(client, 'b1', { kind: 'purchase', id: id(5), fields: { b: 1 } });
    queuePurchaserChange(client, 'b1', { kind: 'order', poId: id(4), userId: ME, fields: { a: 2 } });
    queuePurchaserChange(client, 'b1', { kind: 'order', poId: id(4), userId: OTHER, fields: { assigned: false } });
    const taken = takePurchaserChanges(client).get('b1')!;
    expect(taken.map(c => (c.kind === 'order' ? `${c.userId}:${JSON.stringify(c.fields)}` : c.kind === 'purchase' ? c.id : c.kind))).toEqual([id(5), `${ME}:{"a":2}`, `${OTHER}:{"assigned":false}`]);
    expect(takePurchaserChanges(client).size).toBe(0);
    queuePurchaserChange(client, 'b1', { kind: 'purchase', id: id(5), fields: {} });
    clearRecordLocks(client);
    expect(takePurchaserChanges(client).size).toBe(0);
  });

  it('appendPurchaserChanges is called only by flushPendingLiveChanges (written right before COMMIT)', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
    const callers = files(resolve('src')).filter(path => /appendPurchaserChanges\(/.test(readFileSync(path, 'utf8')))
      .map(path => relative(resolve('.'), path).replaceAll('\\', '/')).sort();
    expect(callers).toEqual(['src/platform/outbox/data-change-writer.ts', 'src/platform/outbox/live-flush.ts']);
    expect(readFileSync(resolve('src/platform/outbox/data-change-writer.ts'), 'utf8').match(/appendPurchaserChanges\(/g)).toHaveLength(1);
  });
});

describe('bill photo settings and limits (7.3, 7.4, 7.6)', () => {
  it('defaults; a daily cap above the database ceiling or fewer than one concurrent upload stops the start', () => {
    expect(loadPurchaserConfig({})).toEqual({
      photoDir: null, maxBytes: 5_242_880, ratePerHour: 60, maxConcurrent: 2, maxPerUser: 1, bodyDeadlineMs: 60_000, serveDeadlineMs: 60_000, maxUnused: 12,
      dailyBytes: 157_286_400, minFreeBytes: 5_368_709_120, serveMaxConcurrent: 8, serveMaxPerUser: 4,
    });
    expect(loadPurchaserConfig({ PURCHASER_PHOTO_DIR: '/srv/photos' }).photoDir).toBe('/srv/photos');
    expect(loadPurchaserConfig({ PURCHASER_PHOTO_SERVE_DEADLINE_MS: '30000' }).serveDeadlineMs).toBe(30_000);
    expect(() => loadPurchaserConfig({ PURCHASER_PHOTO_SERVE_DEADLINE_MS: '999' })).toThrow(PurchaserConfigError);
    expect(() => loadPurchaserConfig({ PURCHASER_PHOTO_DAILY_BYTES: '157286401' })).toThrow(PurchaserConfigError);
    expect(() => loadPurchaserConfig({ PURCHASER_PHOTO_MAX_CONCURRENT: '0' })).toThrow(PurchaserConfigError);
    expect(() => loadPurchaserConfig({ PURCHASER_PHOTO_MAX_BYTES: '5242881' })).toThrow(PurchaserConfigError);
    expect(() => loadPurchaserConfig({ PURCHASER_PHOTO_DIR: 'relative/photos' })).toThrow(PurchaserConfigError);
  });

  it('2 in flight server-wide, 1 per user, the hourly rate separate; a slot is released exactly once', () => {
    let now = 0;
    const limits = new UploadLimits(3, 2, 1, () => now);
    const a = limits.acquire('a');
    expect('release' in a).toBe(true);
    expect(limits.acquire('a')).toEqual({ reason: 'BUSY', retryAfterSeconds: 1 });
    const b = limits.acquire('b');
    expect(limits.acquire('c')).toEqual({ reason: 'BUSY', retryAfterSeconds: 1 });
    expect(limits.state).toEqual({ inFlight: 2, users: 2 });
    if ('release' in a) { a.release(); a.release(); }
    expect(limits.state).toEqual({ inFlight: 1, users: 1 });
    // 'a' has used 2 of its 3 per hour (refused requests count too); the 4th in the hour is refused by rate.
    const a2 = limits.acquire('a');
    expect('release' in a2).toBe(true);
    if ('release' in a2) a2.release();
    expect(limits.acquire('a')).toEqual({ reason: 'RATE', retryAfterSeconds: 60 });
    now = 3_600_001;
    expect('release' in limits.acquire('a')).toBe(true);
    if ('release' in b) b.release();
  });
});

describe('exact decimals (8.1)', () => {
  it('quantities and money as strings, never floats', () => {
    expect(qty('12.500000')).toBe('12.5');
    expect(qty('10.000000')).toBe('10');
    expect(money('4600')).toBe('4600.00');
    expect(money('12.345600')).toBe('12.3456');
    expect(fromMicro(toMicro('0.1') + toMicro('0.2'))).toBe('0.3');
    expect(fromMicro(toMicro('-3.5'))).toBe('-3.5');
    expect(() => toMicro('1e3')).toThrow();
  });
});
