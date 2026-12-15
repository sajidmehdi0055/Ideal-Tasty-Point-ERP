import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, RECEIVER_CODES } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-2 speed over real HTTP on localhost (docs/engineering/pur-2-contract.md
 * 14.4, plan acceptance 7, ADR-0021 D-03). Data volume (the contract's
 * DEFAULT): 3 purchasers with 15 000 cash entries each; 30 days x 30 POs x
 * 30 lines in the matching window (27 000 PO lines); 20 000 purchaser
 * purchases and 200 010 goods receipt lines in the tables. The contract gives
 * the totals, not the spread (as PUR-1 14.4): here the window's 900 POs carry
 * 2 purchases of 15 lines each and one receipt of all 30 lines (27 000 receipt
 * lines, every line compared), and the rest sits on 5 767 older POs (31 to
 * 400 days back). The worst case, all 200 000 receipt lines and 20 000
 * purchases on the window's lines, is reported in the build report.
 * Bulk-loaded as the schema owner with the triggers off, then measured with
 * fetch against the listening server.
 * Percentiles are printed for the report.
 */
const h = createHarness('pur2sp');
const f = pur1(h);
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pur2-speed] ${line}\n`);
  return { p50: percentile(values, 50), p95: percentile(values, 95) };
};
async function http(who: string, path: string) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, { headers: { authorization: `Bearer ${h.users[who]!.token}` } });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, headers: response.headers, json: () => JSON.parse(text) };
}
async function measure(who: string, path: string, times: number, check: (r: Awaited<ReturnType<typeof http>>) => void) {
  await http(who, path); // warm-up (prepared statements, first connection)
  const values: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const r = await http(who, path);
    expect(r.status).toBe(200);
    if (i === 0) check(r);
    values.push(r.ms);
  }
  return values;
}
const purchasers = ['Aslam', 'Bilal', 'Chand'];
/** 900 POs in the 30-day window and 5 767 older ones: 6 667 POs of 30 lines, one receipt each = 200 010 receipt lines. */
const POS = 6667;

beforeAll(async () => {
  await h.setUp();
  await f.init();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Keeper', 'STORE_KEEPER', { overrides: RECEIVER_CODES });
  for (const who of purchasers) await h.addUser(who, 'PURCHASER');
  const products = await f.products(30);
  const sup = await h.supplier();
  const store = (await h.location('STORE')).id;
  const a = h.admin;
  const users = purchasers.map(w => h.users[w]!.id);
  const manager = h.users.Manager!.id;
  const keeper = h.users.Keeper!.id;
  await a.query('SET session_replication_role = replica');
  // Window: 900 POs (30 per day over the last 30 days); history: 5 767 older POs (31 ... 400 days back). 30 lines each.
  // Deterministic ids (md5) so the rows below can refer to them.
  await a.query(
    `INSERT INTO purchase_order (id, po_number, branch_id, supplier_id, order_date, status, revision, assigned_purchaser_id, assigned_at, assigned_by)
     SELECT md5('po' || k)::uuid, 'PO-' || lpad((700000 + k)::text, 6, '0'), 'branch-main', $1,
            (now() AT TIME ZONE 'Asia/Karachi')::date - CASE WHEN k <= 900 THEN (k - 1) / 30 ELSE 31 + (k - 901) % 370 END,
            'ISSUED', 1, ($2::uuid[])[1 + k % 3], now(), $3
     FROM generate_series(1, ${POS}) k`,
    [sup.id, users, manager]);
  await a.query(
    `INSERT INTO purchase_order_line (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity, rate)
     SELECT md5('pol' || k || '-' || n)::uuid, md5('po' || k)::uuid, 1, n, ($1::uuid[])[n], ($2::uuid[])[n], ($3::uuid[])[n], 1, 400 + n
     FROM generate_series(1, ${POS}) k CROSS JOIN generate_series(1, 30) n`,
    [products.map(p => p.item.id), products.map(p => p.brand.id), products.map(p => p.pack.id)]);
  // One goods receipt per PO, 30 lines each = 200 010 receipt lines (27 000 in the window), each with its purchase record and movement.
  await a.query(
    `INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date, purchase_order_id)
     SELECT md5('gr' || k)::uuid, $1, $2, (now() AT TIME ZONE 'Asia/Karachi')::date, md5('po' || k)::uuid FROM generate_series(1, ${POS}) k`,
    [sup.id, store]);
  await a.query(
    `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
     SELECT md5('pr' || k || '-' || n)::uuid, $1, ($2::uuid[])[n], ($3::uuid[])[n], ($4::uuid[])[n], 1, 400 + n, (now() AT TIME ZONE 'Asia/Karachi')::date
     FROM generate_series(1, ${POS}) k CROSS JOIN generate_series(1, 30) n`,
    [sup.id, products.map(p => p.item.id), products.map(p => p.brand.id), products.map(p => p.pack.id)]);
  await a.query(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, ledger_seq)
     SELECT md5('sm' || k || '-' || n)::uuid, ($1::uuid[])[n], $2, 'ADJUSTMENT', 1, 'bulk', nextval('stock_movement_ledger_seq')
     FROM generate_series(1, ${POS}) k CROSS JOIN generate_series(1, 30) n`,
    [products.map(p => p.item.id), store]);
  await a.query(
    `INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity,
                                     rate, purchase_record_id, stock_movement_id, purchase_order_line_id)
     SELECT gen_random_uuid(), md5('gr' || k)::uuid, n, ($1::uuid[])[n], ($2::uuid[])[n], ($3::uuid[])[n], 1, 1, 1, 400 + n,
            md5('pr' || k || '-' || n)::uuid, md5('sm' || k || '-' || n)::uuid, md5('pol' || k || '-' || n)::uuid
     FROM generate_series(1, ${POS}) k CROSS JOIN generate_series(1, 30) n`,
    [products.map(p => p.item.id), products.map(p => p.brand.id), products.map(p => p.pack.id)]);
  // 20 000 cash purchases. Window: 2 per PO (lines 1-15 and 16-30), the first RECEIVED, the second RECEIVED on two POs of
  // three and SUBMITTED on the third. History: 18 200 RECEIVED purchases of 2 lines on the older POs.
  // A purchase line pays the PO rate except on every fifth line (a difference: NEEDS_REVIEW).
  await a.query(
    `INSERT INTO purchaser_purchase (id, purchase_number, branch_id, purchase_order_id, purchaser_id, status, shop_name, purchased_on, no_bill,
                                     no_bill_reason, total, submitted_at, received_goods_receipt_id, received_at, received_by, receive_source,
                                     created_at, updated_at)
     SELECT md5('pp' || g)::uuid, 'PUR-' || lpad((600000 + g)::text, 6, '0'), 'branch-main', po.id, po.assigned_purchaser_id,
            x.status, 'Bazaar ' || (g % 50), po.order_date, true, 'no slip', 20, now() - make_interval(mins => g),
            CASE WHEN x.status = 'RECEIVED' THEN md5('gr' || x.k)::uuid END, CASE WHEN x.status = 'RECEIVED' THEN now() END,
            CASE WHEN x.status = 'RECEIVED' THEN $1::uuid END, CASE WHEN x.status = 'RECEIVED' THEN 'RECEIPT' END,
            now() - make_interval(mins => g), now() - make_interval(mins => g)
     FROM generate_series(1, 20000) g
     CROSS JOIN LATERAL (SELECT CASE WHEN g <= 1800 THEN 1 + (g - 1) % 900 ELSE 901 + (g - 1801) % ${POS - 900} END AS k) kk
     CROSS JOIN LATERAL (SELECT kk.k, CASE WHEN g > 900 AND g <= 1800 AND kk.k % 3 = 0 THEN 'SUBMITTED' ELSE 'RECEIVED' END AS status) x
     JOIN purchase_order po ON po.id = md5('po' || x.k)::uuid`,
    [keeper]);
  await a.query(
    `INSERT INTO purchaser_purchase_line (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
     SELECT gen_random_uuid(), md5('pp' || g)::uuid, 1, ln.no, md5('pol' || ln.k || '-' || ln.n)::uuid, ($1::uuid[])[ln.n], 1,
            CASE WHEN ln.n % 5 = 0 THEN 10 ELSE 400 + ln.n END, CASE WHEN ln.n % 5 = 0 THEN 10 ELSE 400 + ln.n END
     FROM generate_series(1, 20000) g
     CROSS JOIN LATERAL (
       SELECT no, 1 + (g - 1) % 900 AS k, CASE WHEN g <= 900 THEN no ELSE 15 + no END AS n FROM generate_series(1, 15) no WHERE g <= 1800
       UNION ALL
       SELECT no, 901 + (g - 1801) % ${POS - 900}, no + 2 * ((g - 1801) / ${POS - 900}) FROM generate_series(1, 2) no WHERE g > 1800) ln`,
    [products.map(p => p.pack.id)]);
  // 15 000 entries per purchaser: an advance of 1 000 from hand, then expenses of 10.
  await a.query(`INSERT INTO purchaser_account (purchaser_id, branch_id) SELECT unnest($1::uuid[]), 'branch-main' ON CONFLICT DO NOTHING`, [users]);
  await a.query(
    `INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, source, reason, recorded_by, recorded_role, created_at)
     SELECT gen_random_uuid(), 'branch-main', u.id, CASE WHEN g % 10 = 0 THEN 'ADVANCE' ELSE 'EXPENSE' END,
            CASE WHEN g % 10 = 0 THEN 1000 ELSE -10 END, ((now() - make_interval(mins => g * 20)) AT TIME ZONE 'Asia/Karachi')::date,
            CASE WHEN g % 10 = 0 THEN 'HAND' END, CASE WHEN g % 10 = 0 THEN NULL ELSE 'Tea and transport' END,
            CASE WHEN g % 10 = 0 THEN $2::uuid ELSE u.id END, CASE WHEN g % 10 = 0 THEN 'MANAGER' ELSE 'PURCHASER' END,
            now() - make_interval(mins => g * 20)
     FROM unnest($1::uuid[]) AS u(id) CROSS JOIN generate_series(1, 15000) g`,
    [users, manager]);
  await a.query('SET session_replication_role = origin');
  await a.query('ANALYZE');
}, 600_000);
afterAll(async () => { await h.tearDown(); }, 120_000);

describe('PUR-2 speed (14.4)', () => {
  it('GET /account and GET /accounts: one request, under 200 ms (95 %)', async () => {
    const own = await measure('Aslam', '/api/purchaser/account', 40, r => {
      const body = r.json();
      expect(body.entries).toHaveLength(50);
      expect(body.balance).toBe('1365000.00'); // 1 500 advances of 1 000, 13 500 expenses of 10
      expect(r.headers.get('x-next-cursor')).toBeTruthy();
    });
    const list = await measure('Manager', '/api/purchaser/accounts', 40, r => {
      const body = r.json();
      expect(body).toHaveLength(3);
      expect(body[0].entry_count).toBe(15000);
    });
    const detail = await measure('Manager', `/api/purchaser/accounts/${h.users.Bilal!.id}`, 40, r => expect(r.json().entries).toHaveLength(50));
    expect(report('GET /account (balance + 50 of 15 000 entries)', own).p95).toBeLessThan(200);
    expect(report('GET /accounts (3 purchasers x 15 000 entries)', list).p95).toBeLessThan(200);
    report('GET /accounts/:id (balance + 50 + settlements, informative)', detail);
  }, 120_000);

  it('GET /matching page 50 with the summary header: one request, under 300 ms (95 %; Master decision 2026-12-14, contract 14.4)', async () => {
    const needs = await measure('Manager', '/api/purchaser/matching?limit=50', 40, r => {
      expect(r.json()).toHaveLength(50);
      expect(JSON.parse(r.headers.get('x-purchaser-match-summary')!).needs_review).toBeGreaterThan(0);
      expect(r.headers.get('x-next-cursor')).toBeTruthy();
    });
    const all = await measure('Manager', '/api/purchaser/matching?status=ALL&limit=50', 40, r => expect(r.json()).toHaveLength(50));
    const mine = await measure('Manager', `/api/purchaser/matching?status=ALL&limit=50&purchaser_id=${h.users.Chand!.id}`, 40,
      r => expect(r.json()).toHaveLength(50));
    const p95 = [
      report('GET /matching NEEDS_REVIEW page 50 (27 000 lines in the window, 20 000 purchases, 200 010 receipt lines)', needs).p95,
      report('GET /matching ALL page 50', all).p95,
      report('GET /matching ALL page 50, one purchaser', mine).p95,
    ];
    // Master decision 2026-12-14 (contract 14.4): the matching list derives 27 000 window lines
    // (about 3x a realistic month) on every read; measured p95 152-256 ms on the shared VM, so 300 ms.
    for (const value of p95) expect(value).toBeLessThan(300);
  }, 120_000);
});
