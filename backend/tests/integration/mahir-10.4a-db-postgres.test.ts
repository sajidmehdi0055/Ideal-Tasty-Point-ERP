import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 10.4a (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 2, 7 points 4, 7, 8), the database
 * alone, on real PostgreSQL: a database with payments and cheques of before the parts is upgraded without a changed row or
 * figure and goes on through the API; the runtime role cannot write a part without its payment, add one later, change or
 * delete one, nor get past a guard with a TEMP table; Down is exact without parts and refused with them.
 */
const h = createHarness('mahir104adb');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MIGRATION = '202612310770_inventory_supplier_payment_parts';
const connectionString = process.env.TEST_DATABASE_URL!;
const PAY = '/api/inventory/supplier-payments';
const BAL = '/api/inventory/supplier-balances';
const HASH = 'a'.repeat(64);
let n = 0;
const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': `d104-${n += 1}` })).json() as Json;
const rows = async (sql: string, params: unknown[] = []): Promise<Json[]> => (await h.admin.query(sql, params)).rows;
let [s, store, bank, wallet, otherBank, today, schema] = ['', '', '', '', '', '', ''];
let product: Json = {};
const old: Record<string, string> = {};

async function tx<T>(pool: typeof h.admin, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
const insert = (c: Pick<PoolClient, 'query'>, table: string, values: Json) => c.query(
  `INSERT INTO ${table} (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(values));
const written = (who = 'Owner') => ({ created_by: h.users[who]!.id, request_key: randomUUID(), request_hash: HASH });
async function payment(c: PoolClient, amount: string, extra: Json = {}, who = 'Owner'): Promise<string> {
  const id = randomUUID();
  const number = (await c.query(`INSERT INTO inventory_doc_counter AS d (branch_id, doc_kind, last_number) VALUES ('branch-main', 'SUPPLIER_PAYMENT', 1)
    ON CONFLICT (branch_id, doc_kind) DO UPDATE SET last_number = d.last_number + 1 RETURNING last_number`)).rows[0].last_number;
  await insert(c, 'supplier_payment', { id, branch_id: 'branch-main', payment_number: number, direction: 'TO_SUPPLIER', supplier_id: s, amount, ...written(who), ...extra });
  return id;
}
/** A receipt of 1,000 with its bill, written as SQL (the API writes no bill of the old shape any more). */
async function bill(c: PoolClient, paid: string, extra: Json = {}, before: (receipt: string) => Promise<unknown> = async () => undefined): Promise<string> {
  const [receipt, record, movement, receiptLine, id] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await insert(c, 'goods_receipt', { id: receipt, supplier_id: s, location_id: store, receipt_date: today });
  await insert(c, 'purchase_record', { id: record, supplier_id: s, ...product, quantity: 2, rate: 500, purchase_date: today });
  await insert(c, 'stock_movement', { id: movement, item_id: product.item_id, location_id: store, movement_type: 'RECEIPT', quantity_delta: 2 });
  await insert(c, 'goods_receipt_line', { id: receiptLine, goods_receipt_id: receipt, line_no: 1, ...product, pack_quantity: 2, conversion_factor: 1, base_quantity: 2, rate: 500,
    purchase_record_id: record, stock_movement_id: movement });
  await before(receipt);
  await insert(c, 'purchase_bill', { id, branch_id: 'branch-main', goods_receipt_id: receipt, supplier_id: s, receipt_date: today, bill_number: 900_000 + (n += 1), items_amount: 1000,
    discount_type: 'AMOUNT', discount_value: 0, discount_amount: 0, tax_amount: 0, other_charges: 0, bill_total: 1000, amount_paid: paid, created_by: h.users.Owner!.id, ...extra });
  await insert(c, 'purchase_bill_line', { goods_receipt_line_id: receiptLine, purchase_bill_id: id, branch_id: 'branch-main', line_amount: 1000, discount_share: 0, tax_share: 0, charges_share: 0, landed_amount: 1000 });
  return id;
}
const cheque = (c: PoolClient, subject: Json, outcome = 'CLEARED') =>
  insert(c, 'supplier_cheque_event', { id: randomUUID(), branch_id: 'branch-main', ...subject, outcome, reason: outcome === 'BOUNCED' ? 'No funds' : null, ...written() });
const reversal = async (c: PoolClient, paymentId: string, who: string) => {
  const id = randomUUID();
  await insert(c, 'supplier_payment_reversal', { id, branch_id: 'branch-main', payment_id: paymentId, reason: 'Wrong', ...written(who) });
  return id;
};

const TABLES = ['supplier_payment', 'supplier_payment_reversal', 'supplier_payment_decision', 'supplier_cheque_event', 'purchase_bill', 'supplier_ledger_audit'];
/** Every row and every answer of the two views of 4.4 without the new columns. */
const state = async () => ({
  tables: Object.fromEntries(await Promise.all(TABLES.map(async t => [t, (await rows(`SELECT (to_jsonb(x) - 'payment_part_id')::text AS r FROM ${t} x ORDER BY id`)).map(r => r.r)]))),
  states: (await rows(`SELECT (to_jsonb(x) - ARRAY['part_count', 'counted_amount', 'to_clear_amount'])::text AS r FROM supplier_payment_state x ORDER BY source, id`)).map(r => r.r),
  ledger: (await rows(`SELECT (to_jsonb(x) - ARRAY['part_id', 'part_no'])::text AS r FROM supplier_ledger_line x ORDER BY kind_order, source_id`)).map(r => r.r),
});
const definition = async () => (await rows(`
  SELECT 'f ' || p.proname || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
  UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
  UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
  UNION ALL SELECT 'v ' || viewname || definition FROM pg_views WHERE schemaname = $2 ORDER BY 1`, [schema, schema])).map(r => r.line as string);
const total = async () => (await h.ok('Owner', 'GET', `${BAL}/${s}/total`)).json().balance as string;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  schema = (await rows('SELECT current_schema() AS s'))[0]!.s;
  today = (await rows(`SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS d`))[0]!.d;
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
  const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: 'a0000000-0000-4000-8000-000000000009', conversion_factor: '1' });
  product = { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
  const method = async (who: string, body: Json) => (await post(who, '/api/pos/payment-methods', { reference_required: true, sort_order: 5, ...body })).id as string;
  bank = await method('Owner', { name: 'Test Bank', kind: 'BANK', account_no: '0123-4567890-01' });
  wallet = await method('Owner', { name: 'Test Wallet', kind: 'ONLINE' });
  otherBank = await method('Other', { name: 'Other Bank', kind: 'BANK', account_no: '0123-4567890-02' });
  s = (await post('Owner', '/api/inventory/suppliers', { name: 'Supplier One', type: 'CREDIT' })).id;
  // The database as it was before the parts, with a payment and a cheque in every state.
  await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
  await runAuthoritativeMigrateDown(connectionString, schema);
  const named = { method: 'CHEQUE', bank_method_id: bank, reference: 'CHQ-1' };
  const add = (name: string, work: (c: PoolClient) => Promise<string>) => tx(h.admin, work).then(id => { old[name] = id; });
  await add('billCash', c => bill(c, '300', { payment_method: 'CASH' }));
  await add('billCheque', c => bill(c, '400', { payment_method: 'CHEQUE' }));
  await add('billBounced', c => bill(c, '500', { payment_method: 'CHEQUE' }));
  await add('waiting', c => payment(c, '110', { method: 'CASH' }, 'Cashier'));
  await add('bank', c => payment(c, '120', { method: 'BANK', bank_method_id: bank, reference: 'T1' }));
  await add('card', c => payment(c, '130', { method: 'CARD' }));
  await add('cheque', c => payment(c, '140', named));
  await add('cleared', c => payment(c, '150', named));
  await add('reversed', c => payment(c, '170', { method: 'CASH' }));
  await add('asked', c => payment(c, '180', { method: 'CASH' }));
  await add('back', c => payment(c, '200', { method: 'CASH', direction: 'FROM_SUPPLIER' }));
  await tx(h.admin, async c => {
    await cheque(c, { purchase_bill_id: old.billBounced }, 'BOUNCED');
    await cheque(c, { payment_id: old.cleared });
    await reversal(c, old.reversed!, 'Owner');
  });
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade with old payments (contract 7, points 4 and 8)', () => {
  it('no row and no figure changes; a re-run is a no-op; Down restores the schema and the data exactly; Up again is identical', async () => {
    const before = { state: await state(), schema: await definition() };
    expect(before.state.states).toHaveLength(10); // 8 payments and the 2 bills with a cheque
    await runAuthoritativeMigrate(connectionString, schema);
    const after = await definition();
    expect(await state()).toEqual(before.state);
    expect((await runAuthoritativeMigrate(connectionString, schema)).stdout).toContain('No migrations to run!');
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect({ state: await state(), schema: await definition() }).toEqual(before);
    await runAuthoritativeMigrate(connectionString, schema);
    expect({ state: await state(), schema: await definition() }).toEqual({ state: before.state, schema: after });
    const role = (await h.runtime.query('SELECT current_user AS r')).rows[0].r;
    await applyRuntimeGrants(h.admin, role, schema);
    await applyRuntimeGrants(h.admin, role, schema);
  }, 240_000);

  it('through the API an old payment is one part without a cash source; the waiting one is approved, the old cheques cleared, a reversal asked', async () => {
    // 3 bills of 1,000 − 300 − 120 − 130 − 150 − 180 + 200 (170 was reversed)
    expect(await total()).toBe('2320.00');
    const list = (await h.ok('Owner', 'GET', PAY)).json() as Json[];
    const of = (name: string) => list.find(r => r.id === old[name])!;
    expect(list.every(r => r.parts.length === 1 && r.parts[0].id === r.id && r.parts[0].cash_from === null && r.parts[0].state === r.state && r.parts[0].amount === r.amount)).toBe(true);
    expect(of('bank')).toMatchObject({ method: 'BANK', bank_name: 'Test Bank', parts: [{ account_name: 'Test Bank', reference: 'T1' }] });
    expect(of('billCheque')).toMatchObject({ source: 'RECEIVING', state: 'CHEQUE_TO_CLEAR', parts: [{ account_name: null, reference: null }] });
    expect(list.some(r => r.id === old.billCash)).toBe(false);
    const receiptOf = async (name: string) => (await rows('SELECT goods_receipt_id AS id FROM purchase_bill WHERE id = $1', [old[name]]))[0]!.id;
    expect((await h.ok('Owner', 'GET', `/api/inventory/receipts/${await receiptOf('billCash')}`)).json().bill)
      .toMatchObject({ cheque_state: null, payments: [{ part_no: 1, amount: '300.00', method: 'CASH', cash_from: null, account_name: null, state: 'COUNTED', counted_on: today }] });
    const before = (await h.ok('Owner', 'GET', `${BAL}/${s}/statement`)).json() as Json;
    expect(before.lines.filter((l: Json) => l.kind === 'PAID_AT_RECEIVING').map((l: Json) => l.details)).toEqual(['Cash']);
    expect(before.lines.find((l: Json) => l.kind === 'REVERSAL').details).toMatch(/^SP-\d+ ki ulti entry · Wrong$/);

    await post('Owner', `${PAY}/${old.waiting}/decision`, { decision: 'APPROVE' }, 200);
    expect(await post('Owner', `${PAY}/${old.cheque}/cheque`, { outcome: 'CLEARED' }, 200)).toMatchObject({ state: 'COUNTED', cheque: { outcome: 'CLEARED' } });
    // The screen may name the old cheque like a part.
    expect(await post('Owner', `${PAY}/receiving/${old.billCheque}/cheque`, { outcome: 'CLEARED', part_id: old.billCheque }, 200)).toMatchObject({ state: 'COUNTED' });
    expect(await total()).toBe('1670.00');
    expect(await rows('SELECT payment_id, purchase_bill_id, payment_part_id FROM supplier_cheque_event WHERE payment_id = $1 OR purchase_bill_id = $2 ORDER BY payment_id', [old.cheque, old.billCheque]))
      .toEqual([{ payment_id: old.cheque, purchase_bill_id: null, payment_part_id: null }, { payment_id: null, purchase_bill_id: old.billCheque, payment_part_id: null }]);
    await post('Owner', `${PAY}/${old.asked}/reversal`, { reason: 'x' });
    expect(await total()).toBe('1850.00');
    // Mahir 11.1: the Activity names an old cheque by its payment or purchase too; an old purchase has no cheque number.
    const texts = ((await h.ok('Owner', 'GET', '/api/activity?section=PURCHASES&limit=100')).json() as Json[]).map(r => r.text as string).filter(text => text.includes('cheque'));
    expect(texts.slice(0, 2)).toEqual([expect.stringMatching(/^ne purchase GR-\d+ ka cheque \(Rs 400\) clear likha$/), expect.stringMatching(/^ne supplier payment SP-\d+ ka cheque CHQ-1 \(Rs 140\) clear likha$/)]);
    expect(texts.filter(text => /null|undefined|naam nahi mila/.test(text))).toEqual([]);
  });
});

describe('the runtime role (contract 7, point 7)', () => {
  const PART = { branch_id: 'branch-main', amount: '100', method: 'CASH', cash_from: 'COUNTER' };
  const parts = async (c: PoolClient, subject: Json, list: Json[], from = 1) => {
    for (const [i, part] of list.entries()) await insert(c, 'supplier_payment_part', { id: randomUUID(), ...subject, part_no: from + i, ...PART, ...part });
  };
  const make = (amount: string, list: Json[]) => tx(h.runtime, async c => {
    const id = await payment(c, amount);
    await parts(c, { payment_id: id }, list);
    return id;
  });
  const bankPart = { method: 'BANK', cash_from: null, account_method_id: '', reference: 'x' };
  const refused = (work: () => Promise<unknown>, text: RegExp) => expect(work()).rejects.toThrow(text);

  it('parts are complete, of the right kind and written only together with their payment or bill', async () => {
    const all = await rows('SELECT count(*)::int AS n FROM supplier_payment_part');
    await refused(() => make('100', []), /PAYMENT_PARTS_NOT_EQUAL/);
    await refused(() => make('100', [{ amount: '99.99' }]), /PAYMENT_PARTS_NOT_EQUAL/);
    await refused(() => tx(h.runtime, async c => parts(c, { payment_id: await payment(c, '100') }, [{}], 2)), /PAYMENT_PARTS_NOT_EQUAL/);
    // Security review: NaN is "greater than 0" for PostgreSQL; neither a part nor its payment or bill can be one.
    await refused(() => make('NaN', [{ amount: 'NaN' }]), /supplier_payment_part_amount_check/);
    await refused(() => make('100', [{}, { amount: 'NaN' }]), /supplier_payment_part_amount_check/);
    await refused(() => make('NaN', [{}]), /PAYMENT_PARTS_NOT_EQUAL/);
    await refused(() => tx(h.runtime, async c => parts(c, { purchase_bill_id: await bill(c, '100') }, [{ amount: 'NaN' }])), /supplier_payment_part_amount_check/);
    for (const amount of ['Infinity', '-Infinity']) await refused(() => make('100', [{ amount }]), /numeric field overflow/);
    await refused(() => make('1100', Array(11).fill({})), /part_no_check/);
    await refused(() => make('100', [{ cash_from: null }]), /supplier_payment_part_cash/);
    await refused(() => make('100', [{ ...bankPart, account_method_id: null }]), /supplier_payment_part_account/);
    await refused(() => make('100', [{ ...bankPart, account_method_id: bank, reference: null }]), /supplier_payment_part_reference/);
    await refused(() => make('100', [{ ...bankPart, account_method_id: wallet, method: 'CHEQUE' }]), /ACCOUNT_INVALID/);
    await refused(() => make('100', [{ ...bankPart, account_method_id: otherBank }]), /ACCOUNT_INVALID/);
    await refused(() => tx(h.runtime, c => payment(c, '100', { method: 'CASH' })), /PAYMENT_PARTS_REQUIRED/);
    await refused(() => tx(h.runtime, c => bill(c, '100', { payment_method: 'CASH' })), /PAYMENT_PARTS_REQUIRED/);
    await refused(() => tx(h.runtime, c => bill(c, '100')), /PAYMENT_PARTS_NOT_EQUAL/);
    await refused(() => tx(h.runtime, async c => parts(c, { purchase_bill_id: await bill(c, '0') }, [{}])), /PAYMENT_PARTS_NOT_EQUAL/);
    expect(await rows('SELECT count(*)::int AS n FROM supplier_payment_part')).toEqual(all);
    const id = await make('100', [{}]);
    await refused(() => tx(h.runtime, c => parts(c, { payment_id: id }, [{}], 2)), /only together with its payment/);
    await refused(() => tx(h.runtime, c => parts(c, { payment_id: old.bank }, [{}])), /only together with its payment/);
  });

  it('no change, no deletion, no stamped column; a TEMP table does not stand in for the accounts', async () => {
    const id = await make('100', [{}]);
    await refused(() => h.runtime.query('UPDATE supplier_payment_part SET amount = 1'), /permission denied/);
    await refused(() => h.runtime.query('DELETE FROM supplier_payment_part'), /permission denied/);
    await refused(() => h.runtime.query(`INSERT INTO supplier_payment_part (id, account_name) VALUES (gen_random_uuid(), 'x')`), /permission denied/);
    for (const sql of ['UPDATE supplier_payment_part SET amount = 1', 'DELETE FROM supplier_payment_part', 'TRUNCATE supplier_payment_part CASCADE']) {
      await refused(() => h.admin.query(sql), /immutable/);
    }
    // One database that lets its users make TEMP tables; if not, that is refused before.
    await refused(() => tx(h.runtime, async c => {
      await c.query(`CREATE TEMP TABLE pos_money_account_read AS SELECT $1::uuid AS id, 'branch-main'::text AS branch_id, 'BANK'::text AS kind, 'Mine'::text AS name, true AS active`, [otherBank]);
      await parts(c, { payment_id: await payment(c, '100') }, [{ ...bankPart, account_method_id: otherBank }]);
    }), /ACCOUNT_INVALID/);
    expect(await rows('SELECT action, actor_role, after_data->>\'amount\' AS amount FROM supplier_ledger_audit WHERE entity_id = (SELECT id FROM supplier_payment_part WHERE payment_id = $1)', [id]))
      .toEqual([{ action: 'PAYMENT_PART', actor_role: 'OWNER', amount: '100.00' }]);
  });

  it('a TEMP table does not stand in for the receipt of a bill or a return (security review)', async () => {
    const other = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier Two'), type: 'CREDIT' })).id;
    const fake = (c: PoolClient, receipt: string) => c.query(
      'CREATE TEMP TABLE goods_receipt AS SELECT id, $2::uuid AS supplier_id, location_id, receipt_date, purchase_order_id FROM goods_receipt WHERE id = $1', [receipt, other]);
    await refused(() => tx(h.runtime, c => bill(c, '0', { supplier_id: other }, receipt => fake(c, receipt))), /supplier and date must be the receipt/);
    // The bill of 1,000 as one of 2,000, with a receipt line of twice the rate beside the real one.
    await refused(() => tx(h.runtime, async c => {
      const id = await bill(c, '0', { items_amount: 2000, bill_total: 2000 }, receipt =>
        c.query('CREATE TEMP TABLE goods_receipt_line AS SELECT id, goods_receipt_id, stock_movement_id, pack_quantity, rate * 2 AS rate FROM goods_receipt_line WHERE goods_receipt_id = $1', [receipt]));
      await c.query('CREATE TEMP TABLE purchase_bill_line AS SELECT goods_receipt_line_id, purchase_bill_id, 2000::numeric AS line_amount, discount_share, tax_share, charges_share FROM purchase_bill_line WHERE purchase_bill_id = $1', [id]);
    }), /the lines do not add up to the bill/);
    const [real] = await rows('SELECT id, goods_receipt_id FROM purchase_bill WHERE id = $1', [old.billCash]);
    await refused(() => tx(h.runtime, async c => {
      await fake(c, real!.goods_receipt_id);
      await insert(c, 'purchase_return', { id: randomUUID(), branch_id: 'branch-main', return_number: 900_000, goods_receipt_id: real!.goods_receipt_id, purchase_bill_id: real!.id,
        supplier_id: other, location_id: store, goods_amount: 1, discount_amount: 0, tax_amount: 0, return_value: 1, created_by: h.users.Owner!.id });
    }), /supplier and location must be the receipt/);
  });

  it('every guard of the payments, bills, receipts and returns that reads a table has a fixed search_path', async () => {
    const loose = await rows(`SELECT DISTINCT p.proname AS name FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal AND c.relname ~ '^(supplier_payment|supplier_cheque|supplier_opening|supplier_ledger|purchase_bill|purchase_return|goods_receipt)'
        AND p.proconfig IS DISTINCT FROM ARRAY[$2::text]`, [schema, `search_path=${schema}, pg_temp`]);
    expect(loose).toEqual([{ name: 'inventory_reject_history_mutation' }]); // reads nothing
  });

  it('Down is refused once a part exists and changes nothing', async () => {
    const before = await state();
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await refused(() => runAuthoritativeMigrateDown(connectionString, schema), /refused/);
    expect(await state()).toEqual(before);
    expect(await rows('SELECT count(*)::int AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toEqual([{ n: 1 }]);
  }, 60_000);
});
