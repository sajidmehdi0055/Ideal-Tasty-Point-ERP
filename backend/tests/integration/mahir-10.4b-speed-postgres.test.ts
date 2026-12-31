import { afterAll, beforeAll, expect, it } from 'vitest';
import { purchaseBooks, type Json } from './helpers/purchase-books.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 7 point 9): the first run after an
 * upgrade and the lock of a month, beside three years of papers: 8,600 bills, 6,300 payments, 1,000 items, 500,000 movements.
 */
const k = purchaseBooks('mahir104bs');
const { h, w, on } = k;
const timed = async <T>(work: () => Promise<T>): Promise<[number, T]> => { const from = performance.now(); const result = await work(); return [performance.now() - from, result]; };

beforeAll(async () => {
  await k.world('2026-11-01');
  await on('2026-10-20', () => k.bill('2026-10-20', '100', '100'));
  await on('2026-11-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
  await k.asOwner(async q => {
    await q(`INSERT INTO item_master SELECT (jsonb_populate_record(m, jsonb_build_object('id', gen_random_uuid(), 'item_code', 'SPD-' || g, 'item_name', 'Speed item ' || g, 'default_price', 50))).*
      FROM item_master m, generate_series(1, 1000) g WHERE m.id = $1`, [w.item]);
    await q(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) SELECT gen_random_uuid(), i.id, $1, 'OPENING', 1000, '2024-01-01' FROM item_master i WHERE item_name LIKE 'Speed item%'`, [w.store]);
    await q(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) SELECT gen_random_uuid(), i.id, $1, 'SALE', -1, '2024-01-02'::timestamptz + g * interval '1 day'
      FROM item_master i, generate_series(1, 500) g WHERE item_name LIKE 'Speed item%'`, [w.store]);
    // The years before are in the opening; 600 bills and 300 payments of two parts are of November.
    await q(`INSERT INTO purchase_bill (id, branch_id, goods_receipt_id, supplier_id, receipt_date, bill_number, items_amount, discount_type, discount_value, discount_amount, tax_amount, other_charges, bill_total,
        amount_paid, created_by, created_at)
      SELECT gen_random_uuid(), 'branch-main', gen_random_uuid(), $1, d::date, 1000 + g, 100, 'AMOUNT', 0, 0, 10, 0, 110, 0, $2, d
      FROM (SELECT g, CASE WHEN g > 8000 THEN '2026-11-02'::timestamptz + (g - 8000) * interval '1 hour' ELSE '2024-01-01'::timestamptz + g * interval '3 hours' END AS d FROM generate_series(1, 8600) g) x`, [w.s1, h.users.Owner!.id]);
    await q(`INSERT INTO supplier_payment (id, branch_id, payment_number, direction, supplier_id, amount, payment_date, created_by, created_role, request_key, request_hash, created_at)
      SELECT gen_random_uuid(), 'branch-main', 1000 + g, 'TO_SUPPLIER', $1, 100, d::date, $2::uuid, 'OWNER', 'sp' || g, repeat('a', 64), d
      FROM (SELECT g, CASE WHEN g > 6000 THEN '2026-11-02'::timestamptz + (g - 6000) * interval '2 hours' ELSE '2024-01-01'::timestamptz + g * interval '3 hours' END AS d FROM generate_series(1, 6300) g) x`, [w.s1, h.users.Owner!.id]);
    await q(`INSERT INTO supplier_payment_part (id, branch_id, supplier_id, payment_id, part_no, amount, method, cash_from)
      SELECT gen_random_uuid(), 'branch-main', supplier_id, id, n, 50, 'CASH', CASE n WHEN 1 THEN 'OFFICE' ELSE 'COUNTER' END FROM supplier_payment, generate_series(1, 2) n`);
  });
  await h.admin.query('ANALYZE');
}, 240_000);
afterAll(async () => { await h.tearDown(); });

it('1,200 events in a first run, checks, preview and lock: within the limits of the contract', async () => {
  const [run, answer] = await timed(k.runNow);
  expect(answer).toEqual({ posted: 1200, nothing: 0, pending: [] });
  expect(run).toBeLessThan(40_000); // 600 in 20 s
  const [checks, month] = await timed(() => k.get('/api/accounts/checks?month=2026-11'));
  // (The suppliers differ: the years before were put in after the opening was saved.)
  expect(month.stock.filter((x: Json) => x.purchases.difference !== '0.00')).toEqual([]);
  expect(checks).toBeLessThan(5000);
  const id = await k.monthId('2026-11-01');
  const [preview] = await timed(() => k.get(`/api/accounts/months/${id}/close-preview`));
  expect(preview).toBeLessThan(5000);
  const [lock, locked] = await timed(() => k.close('2026-11-01', 'Owner', [w.store]));
  expect(locked.status).toBe(200);
  expect(lock).toBeLessThan(5000); // 3 s, and the answer with the years
  const [years] = await timed(() => k.get('/api/accounts/years'));
  expect(years).toBeLessThan(2000);
}, 120_000);
