import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money, refundTax } from '../../src/pos/domain/bill-math.js';
import { paisa } from '../../src/pos/domain/schemas.js';
import { onTop, restOfBill, splitRefundTax, splitTax, taxInside, type SplitTax, type TaxRates } from '../../src/pos/domain/tax-split.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 3, 4, 10): what the database itself holds, as the runtime
 * role and without the service: the arithmetic (database = tax-split.ts), the rate of each payment, the snapshots, refunds per
 * rate, riders, the entry of a closed day, Down / Up over real bills, and a backup of two-rate bills that restores.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MIGRATION = '202612310820_pos_tax_by_payment_method';
const url = process.env.TEST_DATABASE_URL!;
const h = createHarness('mahir113');
const f = pos3(h);
let m: Menu;
let methods: Methods;
const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
const NEW_COLUMNS: Record<string, string[]> = {
  pos_setting: ['digital_tax_rate', 'bill_mark', 'tax_invoice_on', 'tax_invoice_authority', 'tax_registered_name', 'tax_registration_no'],
  pos_payment_method: ['tax_group'],
  pos_bill: ['tax_group', 'digital_tax_rate', 'digital_amount', 'digital_tax_amount', 'bill_mark', 'tax_invoice_authority', 'tax_registered_name', 'tax_registration_no'],
  pos_payment: ['tax_group'], pos_rider_handover: ['digital_tax_rate', 'digital_due'], pos_refund: ['digital_amount', 'digital_tax_amount'],
};
const setTax = (tax: Json | null) => h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax, receipt_header: null, receipt_footer: null });
/** The setting as the runtime role writes it (the screen is the builder's part). */
const setSetting = (values: Json) => {
  const names = Object.keys(values);
  return h.runtime.query(`UPDATE pos_setting SET ${names.map((n, i) => `${n} = $${i + 1}`).join(', ')} WHERE branch_id = 'branch-main'`, names.map(n => values[n]));
};
const setGroup = (method: string, group: string) => h.runtime.query('UPDATE pos_payment_method SET tax_group = $2 WHERE id = $1', [method, group]);
const RATES: TaxRates = { mode: 'EXCLUSIVE', rate: '15.00', digital_rate: '8.00' };
const TWO = { tax_mode: 'EXCLUSIVE', tax_rate: '15', tax_label: 'GST', digital_tax_rate: '8' };

async function asRuntime<T>(work: (q: (sql: string, params?: unknown[]) => Promise<Json[]>) => Promise<T>): Promise<T> {
  const client: PoolClient = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    const result = await work(async (sql, params = []) => (await client.query(sql, params)).rows as Json[]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
type Q = (sql: string, params?: unknown[]) => Promise<Json[]>;
const draw = async (q: Q, kind: string) => (await q(`INSERT INTO pos_doc_counter AS c (branch_id, doc_kind, last_number) VALUES ('branch-main', $1, 1)
  ON CONFLICT (branch_id, doc_kind) DO UPDATE SET last_number = c.last_number + 1 RETURNING last_number::text AS n`, [kind]))[0]!.n as string;

interface Part { method: 'cash' | 'card'; amount: string; group?: string | null }
/** One payment as the service writes it: bill, parts, drawer entry, order paid. `change` is what a wrong service would write. */
async function writeBill(q: Q, order: Json, shift: Json, base: string, tax: SplitTax, parts: Part[], change: Json = {}, afterBill = async () => { /* nothing */ }): Promise<string> {
  const setting = (await q(`SELECT * FROM pos_setting WHERE branch_id = 'branch-main'`))[0]!;
  const on = setting.tax_invoice_on as boolean;
  const bill: Json = {
    id: randomUUID(), branch_id: 'branch-main', bill_number: await draw(q, 'BILL'), order_id: order.id, business_day_id: shift.business_day_id, shift_id: shift.id,
    pos_counter_id: shift.pos_counter_id, paid_by: h.users.Cashier!.id, subtotal: base, delivery_charge: '0', cancelled_total: '0', discount_total: '0',
    tax_mode: setting.tax_mode, tax_rate: tax.tax_rate, tax_label: setting.tax_label, tax_amount: tax.tax_amount, total: tax.total, tax_group: tax.tax_group,
    digital_tax_rate: tax.digital?.rate ?? null, digital_amount: tax.digital?.amount ?? null, digital_tax_amount: tax.digital?.tax ?? null, bill_mark: setting.bill_mark,
    tax_invoice_authority: on ? setting.tax_invoice_authority : null, tax_registered_name: on ? setting.tax_registered_name : null,
    tax_registration_no: on ? setting.tax_registration_no : null, ...change,
  };
  const names = Object.keys(bill);
  await q(`INSERT INTO pos_bill (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map(n => bill[n]));
  await afterBill();
  for (const [i, part] of parts.entries()) {
    const id = randomUUID();
    const cash = part.method === 'cash';
    const group = part.group !== undefined ? part.group : tax.tax_group === null ? null : cash ? 'CASH' : 'DIGITAL';
    await q(`INSERT INTO pos_payment (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, tendered, change_due, received_by, tax_group)
      SELECT $1, 'branch-main', $2, $3, $4, m.id, m.kind, m.name, $6, $7, $8, $9, $10 FROM pos_payment_method m WHERE m.id = $5`,
    [id, bill.id, i + 1, shift.id, cash ? methods.cash : methods.card, part.amount, cash ? part.amount : null, cash ? '0' : null, h.users.Cashier!.id, group]);
    if (cash) await q(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, payment_id, created_by) VALUES (gen_random_uuid(), 'branch-main', $1, 'SALE', $2, $3, $4)`,
      [shift.id, part.amount, id, h.users.Cashier!.id]);
  }
  await q('UPDATE pos_order SET paid_at = clock_timestamp() WHERE id = $1', [order.id]);
  return bill.id as string;
}
const shiftRow = async () => (await rows(`SELECT id, business_day_id, pos_counter_id FROM pos_shift WHERE cashier_id = $1 AND status = 'OPEN'`, [h.users.Cashier!.id]))[0]!;
const newOrder = (n = 1) => f.send('Cashier', f.takeaway([ITEM(m.pepsi.size, 10 * n, `${1000 * n}.00`)], `${1000 * n}.00`));
/** A new order of 1,000 paid by these parts. */
async function pay(parts: Part[], tax: SplitTax, change: Json = {}): Promise<string> {
  const order = await newOrder();
  const shift = await shiftRow();
  return asRuntime(q => writeBill(q, order, shift, '1000.00', tax, parts, change));
}
const split = (cash: string, digital: string, rates: TaxRates = RATES, base = '1000.00') => splitTax(base, rates, cash, digital)!;
const HALF: Part[] = [{ method: 'card', amount: '540.00' }, { method: 'cash', amount: '575.00' }];

const random = (n: number) => Math.floor(Math.random() * n);
const amountOf = () => money(BigInt(random(5) === 0 ? 1 + random(300) : 1 + random(random(2) === 0 ? 500_000 : 100_000_000)));
const rateOf = () => (random(4) === 0 ? ['5.00', '8.00', '13.00', '15.00', '16.00', '17.00', '18.00'][random(7)]! : money(BigInt(1 + random(9999))));

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m, methods } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '20000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('Down / Up over real bills made through the API (before any record of the new kind exists)', () => {
  it('bills without tax, with added and with included tax, refunds: not one old value changes; Down restores, Up again is identical', async () => {
    const partOf = async (bill: string) => (await rows('SELECT id FROM pos_payment WHERE bill_id = $1 ORDER BY part_no', [bill]))[0]!.id as string;
    for (const tax of [null, { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, { mode: 'INCLUSIVE', rate: '16', label: 'GST' }]) {
      await setTax(tax);
      const total = tax?.mode === 'EXCLUSIVE' ? '1972.00' : '1700.00';
      await f.paid('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment(total, [f.cash(total)]));
      const rest = money(paisa(total) - 70_000n);
      const two = await f.paid('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment(total, [f.card('700.00', 'A1'), f.cash(rest)]));
      await h.ok('Manager', 'POST', `/api/pos/bills/${two.bill.id}/refunds`, { parts: [{ payment_id: await partOf(two.bill.id), amount: '333.33' }], reason: 'Not sweet',
        expected_refundable: total }, 201, { 'idempotency-key': key() });
    }
    await setTax(null);
    const snapshot = async () => Object.fromEntries(await Promise.all(Object.keys(NEW_COLUMNS).map(async table =>
      [table, (await rows(`SELECT (to_jsonb(t) - $1::text[])::text AS r FROM ${table} t ORDER BY 1`, [NEW_COLUMNS[table]])).map(x => x.r)])));
    const before = await snapshot();
    expect(before.pos_bill).toHaveLength(6);
    expect(await rows('SELECT 1 FROM pos_bill WHERE num_nonnulls(tax_group, digital_amount, bill_mark) > 0')).toEqual([]);
    await runAuthoritativeMigrateDownTo(url, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(url, h.schema);
    expect(await rows(`SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND column_name IN ('tax_group', 'digital_amount', 'bill_mark')`, [h.schema])).toEqual([]);
    expect(await snapshot()).toEqual(before);
    await runAuthoritativeMigrate(url, h.schema);
    await runAuthoritativeMigrate(url, h.schema); // a re-run is a no-op
    const { applyRuntimeGrants } = await import('./helpers/runtime-grants.js');
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await snapshot()).toEqual(before);
    expect(await rows('SELECT DISTINCT kind, tax_group FROM pos_payment_method ORDER BY 1')).toEqual([
      { kind: 'CARD', tax_group: 'DIGITAL' }, { kind: 'CASH', tax_group: 'CASH' }, { kind: 'CREDIT', tax_group: 'CASH' }]);
    // One rate: every old bill has one line under its rate, refunds taken off (333.33 × 272 / 1,972 = 45.98).
    expect(await rows('SELECT refund_id IS NOT NULL AS refund, tax_group, amount::text, tax_amount::text FROM pos_tax_line ORDER BY 1, 3, 4')).toEqual([
      { refund: false, tax_group: null, amount: '1700.00', tax_amount: '234.48' }, { refund: false, tax_group: null, amount: '1700.00', tax_amount: '234.48' },
      { refund: false, tax_group: null, amount: '1972.00', tax_amount: '272.00' }, { refund: false, tax_group: null, amount: '1972.00', tax_amount: '272.00' },
      { refund: true, tax_group: null, amount: '-333.33', tax_amount: '-45.98' }, { refund: true, tax_group: null, amount: '-333.33', tax_amount: '-45.98' }]);
  }, 180_000);
});

describe('the arithmetic: database = tax-split.ts', () => {
  /** The CHECKs of pos_bill themselves, over given rows. */
  async function accepted(list: { base: string; mode: string; rate: string; digital_rate: string; cash: string; digital: string }[]): Promise<boolean[]> {
    const check = (await rows(`SELECT string_agg('(' || substr(pg_get_constraintdef(oid), 7) || ')', ' AND ') AS sql FROM pg_constraint
      WHERE conrelid = 'pos_bill'::regclass AND conname IN ('pos_bill_tax', 'pos_bill_total', 'pos_bill_tax_group', 'pos_bill_tax_amount_check')`))[0]!.sql as string;
    const pick = (k: keyof typeof list[number]) => list.map(x => x[k]);
    return (await rows(`SELECT COALESCE(${check}, false) AS ok FROM (
      SELECT i, base AS subtotal, 0::numeric AS cancelled_total, 0::numeric AS delivery_charge, 0::numeric AS discount_total, mode AS tax_mode, rate AS tax_rate, 'CASH' AS tax_group,
             digital_rate AS digital_tax_rate, digital AS digital_amount, pos_bill_tax(digital, 'INCLUSIVE', digital_rate) AS digital_tax_amount, cash + digital AS total,
             pos_bill_tax(digital, 'INCLUSIVE', digital_rate) + pos_bill_tax(cash, 'INCLUSIVE', rate) AS tax_amount
      FROM unnest($1::numeric(14,2)[], $2::text[], $3::numeric(5,2)[], $4::numeric(5,2)[], $5::numeric(14,2)[], $6::numeric(14,2)[]) WITH ORDINALITY AS x(base, mode, rate, digital_rate, cash, digital, i)) b ORDER BY i`,
    [pick('base'), pick('mode'), pick('rate'), pick('digital_rate'), pick('cash'), pick('digital')])).map(x => x.ok as boolean);
  }

  it('120 000 random bills and splits, typed on either side: no paisa lost, both taxes right, one paisa more or less is judged the same on both sides', async () => {
    let split2 = 0; let wrong = 0; let nearOnly = 0;
    for (let round = 0; round < 12; round += 1) {
      const list: Parameters<typeof accepted>[0] = [];
      const says: boolean[] = [];
      while (list.length < 10_000) {
        const rates: TaxRates = { mode: random(2) ? 'EXCLUSIVE' : 'INCLUSIVE', rate: rateOf(), digital_rate: rateOf() };
        if (rates.rate === rates.digital_rate) continue;
        const base = amountOf();
        const group = random(2) ? 'DIGITAL' as const : 'CASH' as const;
        const full = paisa(onTop(base, rates.mode, group === 'DIGITAL' ? rates.digital_rate! : rates.rate).amount);
        const typed = money(random(6) === 0 ? BigInt(1 + random(3)) : random(6) === 0 ? full - BigInt(random(3)) : BigInt(1 + random(Number(full))));
        if (paisa(typed) <= 0n) continue;
        const found = restOfBill(base, rates, group, typed);
        if (!found || paisa(found.rest.amount) === 0n) continue;
        // No paisa is lost: both bases are the food (added) or both amounts are the total (included).
        const sum = (k: 'amount' | 'base' | 'tax') => paisa(found.typed[k]) + paisa(found.rest[k]);
        if (sum(rates.mode === 'EXCLUSIVE' ? 'base' : 'amount') !== paisa(base) || sum('amount') !== sum('base') + sum('tax')) throw new Error(JSON.stringify({ base, rates, found }));
        let [cash, digital] = group === 'DIGITAL' ? [found.rest.amount, typed] : [typed, found.rest.amount];
        const right = splitTax(base, rates, cash, digital);
        if (!right?.digital || right.digital.tax !== taxInside(digital, rates.digital_rate!).tax) throw new Error(JSON.stringify({ base, rates, cash, digital, right }));
        if (random(2) === 0) { // a wrong payment: a paisa or more on one side
          const by = BigInt([-2, -1, 1, 2, 100][random(5)]!);
          if (random(2) === 0) cash = money(paisa(cash) + by > 0n ? paisa(cash) + by : 1n); else digital = money(paisa(digital) + by > 0n ? paisa(digital) + by : 1n);
        } else split2 += 1;
        const says1 = splitTax(base, rates, cash, digital) !== null;
        list.push({ base, mode: rates.mode, rate: rates.rate, digital_rate: rates.digital_rate!, cash, digital });
        says.push(says1);
        if (!says1) wrong += 1;
        else if (paisa(cash) + paisa(digital) !== paisa(right.total)) nearOnly += 1;
      }
      const db = await accepted(list);
      const different = list.filter((_, i) => db[i] !== says[i]);
      expect(different).toEqual([]);
    }
    console.info(`11.3 arithmetic: 120000 cases, ${split2} right splits, ${wrong} wrong ones refused by both, ${nearOnly} changed ones that are a valid split of their own`);
    expect(split2).toBeGreaterThan(50_000);
    expect(wrong).toBeGreaterThan(20_000);
  }, 300_000);

  it('60 000 random refunds of two-rate bills: the same share on both sides, and the refunds of a bill add up to its two taxes exactly', async () => {
    const cases: string[][] = [];
    const ours: string[] = [];
    while (cases.length < 120_000) {
      const cashBill = taxInside(amountOf(), rateOf());
      const digitalBill = taxInside(amountOf(), rateOf());
      const bill = { cash: cashBill.amount, cash_tax: cashBill.tax, digital: digitalBill.amount, digital_tax: digitalBill.tax };
      const before = { cash: '0.00', cash_tax: '0.00', digital: '0.00', digital_tax: '0.00' };
      for (let n = 0; paisa(before.cash) < paisa(bill.cash) || paisa(before.digital) < paisa(bill.digital); n += 1) {
        const take = (k: 'cash' | 'digital') => { const left = paisa(bill[k]) - paisa(before[k]); return money(n >= 3 || random(3) === 0 ? left : BigInt(random(Number(left) + 1))); };
        const refund = { cash: take('cash'), digital: take('digital') };
        const tax = splitRefundTax({ ...refund, bill, before });
        const cashTax = money(paisa(tax.tax_amount) - paisa(tax.digital_tax_amount));
        cases.push([refund.cash, bill.cash, bill.cash_tax, before.cash, before.cash_tax], [refund.digital, bill.digital, bill.digital_tax, before.digital, before.digital_tax]);
        ours.push(cashTax, tax.digital_tax_amount);
        if (paisa(cashTax) > paisa(refund.cash) || paisa(tax.digital_tax_amount) > paisa(refund.digital)) throw new Error(JSON.stringify({ bill, before, refund, tax }));
        before.cash = money(paisa(before.cash) + paisa(refund.cash)); before.cash_tax = money(paisa(before.cash_tax) + paisa(cashTax));
        before.digital = money(paisa(before.digital) + paisa(refund.digital)); before.digital_tax = money(paisa(before.digital_tax) + paisa(tax.digital_tax_amount));
      }
      expect([before.cash_tax, before.digital_tax]).toEqual([bill.cash_tax, bill.digital_tax]);
    }
    const column = (i: number) => cases.map(c => c[i]);
    const db = await rows(`SELECT pos_refund_tax(a, t, x, b, y)::text AS t FROM unnest($1::numeric[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[]) WITH ORDINALITY AS c(a, t, x, b, y, i) ORDER BY i`,
      [0, 1, 2, 3, 4].map(column));
    expect(ours.filter((t, i) => db[i]!.t !== t)).toEqual([]);
  }, 300_000);

  it('the owner\'s example, small parts, equal rates, a bill of zero', () => {
    expect(split('575.00', '540.00')).toEqual({ tax_group: 'CASH', tax_rate: '15.00', tax_amount: '115.00', total: '1115.00', digital: { rate: '8.00', amount: '540.00', tax: '40.00' } });
    expect(restOfBill('1000.00', RATES, 'DIGITAL', '0.01')).toEqual({ typed: { amount: '0.01', base: '0.01', tax: '0.00' }, rest: { amount: '1149.99', base: '999.99', tax: '150.00' } });
    expect(restOfBill('1000.00', RATES, 'DIGITAL', '1080.01')).toBeNull();
    expect(splitTax('1000.00', { ...RATES, digital_rate: '15.00' }, '610.00', '540.00')).toMatchObject({ tax_group: null, total: '1150.00', digital: null });
    expect(splitTax('0.00', RATES, '0.00', '0.00')).toMatchObject({ tax_group: 'CASH', tax_amount: '0.00', total: '0.00' });
    expect(refundTax('540.00', '540.00', '40.00', '0.00', '0.00')).toBe('40.00');
  });
});

describe('two rates, as the runtime role', () => {
  beforeAll(async () => { await setSetting({ ...TWO, bill_mark: 'ITP', tax_invoice_on: true, tax_invoice_authority: 'SRB', tax_registered_name: 'Ideal Tasty Point', tax_registration_no: '0000000-0' }); });

  it('cash only, card only, half and half, and a bill of zero are written; the tax lines per rate', async () => {
    const at = (await rows('SELECT clock_timestamp()::text AS at'))[0]!.at as string;
    await pay([{ method: 'cash', amount: '1150.00' }], split('1150.00', '0.00'));
    await pay([{ method: 'card', amount: '1080.00' }], split('0.00', '1080.00'));
    await pay([...HALF].reverse(), split('575.00', '540.00'));
    await pay([{ method: 'card', amount: '300.00' }, { method: 'cash', amount: '575.00' }, { method: 'card', amount: '240.00' }], split('575.00', '540.00'));
    expect(await rows(`SELECT tax_group, tax_rate::text, count(*)::int AS n, sum(amount)::text AS amount, sum(tax_amount)::text AS tax, sum(amount - tax_amount)::text AS before_tax
      FROM pos_tax_line WHERE at > $1::timestamptz GROUP BY 1, 2 ORDER BY 1`, [at])).toEqual([
      { tax_group: 'CASH', tax_rate: '15.00', n: 3, amount: '2300.00', tax: '300.00', before_tax: '2000.00' },
      { tax_group: 'DIGITAL', tax_rate: '8.00', n: 3, amount: '2160.00', tax: '160.00', before_tax: '2000.00' }]);
    expect((await rows(`SELECT bill_mark, tax_invoice_authority AS a, tax_registered_name AS n, tax_registration_no AS r FROM pos_bill ORDER BY bill_number DESC LIMIT 1`))[0])
      .toEqual({ bill_mark: 'ITP', a: 'SRB', n: 'Ideal Tasty Point', r: '0000000-0' });
    // 100 % discount through the API-made discount: total 0, no part.
    const order = await newOrder();
    await h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '100', reason: 'Dost', expected_amount: '1000' }, 201, { 'idempotency-key': key() });
    const shift = await shiftRow();
    const zero = splitTax('0.00', RATES, '0.00', '0.00')!;
    await expect(asRuntime(q => writeBill(q, order, shift, '1000.00', { ...zero, tax_group: 'DIGITAL', tax_rate: '8.00' }, [], { discount_total: '1000.00' }))).rejects.toThrow(/carry the digital rate/);
    await asRuntime(q => writeBill(q, order, shift, '1000.00', zero, [], { discount_total: '1000.00' }));
  });

  it('a wrong tax, a wrong rate for the method, another mark or invoice text is refused', async () => {
    const half = split('575.00', '540.00');
    const card = split('0.00', '1080.00');
    const cash = split('1150.00', '0.00');
    const refused: [string, Part[], SplitTax, Json, RegExp][] = [
      ['card at the cash rate', [{ method: 'card', amount: '1150.00' }], cash, {}, /carry the digital rate|digital payments/],
      ['cash at the digital rate', [{ method: 'cash', amount: '1080.00' }], card, {}, /digital payments/],
      ['card called cash', [{ method: 'card', amount: '1150.00', group: 'CASH' }], cash, {}, /is at the digital rate/],
      ['cash called digital', [{ method: 'cash', amount: '1080.00', group: 'DIGITAL' }], card, {}, /is at the cash rate/],
      ['no group', [{ method: 'cash', amount: '1150.00' }], { ...cash, tax_group: null }, {}, /takes the tax setting of the moment/],
      ['an invented rate', [{ method: 'card', amount: '1050.00' }], { ...card, tax_rate: '5.00', tax_amount: '50.00', total: '1050.00' }, {}, /takes the tax setting of the moment/],
      ['tax 0.01 less', [{ method: 'card', amount: '1079.99' }], { ...card, tax_amount: '79.99', total: '1079.99' }, {}, /pos_bill_tax/],
      ['digital tax moved to cash', HALF, { ...half, digital: { ...half.digital!, tax: '39.00' } }, {}, /pos_bill_tax/],
      ['a paisa more cash', [HALF[0]!, { method: 'cash', amount: '575.02' }], { ...half, total: '1115.02', tax_amount: '115.02' }, {}, /pos_bill_tax/],
      ['parts another way round', [{ method: 'card', amount: '575.00' }, { method: 'cash', amount: '540.00' }], half, {}, /digital payments/],
      ['another digital rate', HALF, half, { digital_tax_rate: '9' }, /takes the tax setting of the moment|pos_bill_tax/],
      ['no digital rate', HALF, half, { digital_tax_rate: null }, /pos_bill_tax_group|pos_bill_tax/],
      ['no mark', HALF, half, { bill_mark: null }, /its mark and its tax invoice lines/],
      ['another registration number', HALF, half, { tax_registration_no: '1' }, /its mark and its tax invoice lines/],
    ];
    for (const [name, parts, tax, change, reason] of refused) await expect(pay(parts, tax, change), name).rejects.toThrow(reason);
    const bill = await pay(HALF, half);
    for (const change of ['digital_amount = 1', `bill_mark = 'X'`, 'tax_registration_no = NULL', `tax_group = 'DIGITAL'`]) {
      await expect(h.runtime.query(`UPDATE pos_bill SET ${change} WHERE id = $1`, [bill]), change).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(`UPDATE pos_bill SET ${change} WHERE id = $1`, [bill]), change).rejects.toThrow(/never changes/);
    }
    await expect(h.admin.query('UPDATE pos_payment SET tax_group = NULL WHERE bill_id = $1', [bill])).rejects.toThrow();
  });

  it('a TEMP table of the same name does not stand in front of the setting, the methods or the bill', async () => {
    const order = await newOrder();
    const shift = await shiftRow();
    const zero: SplitTax = { tax_group: null, tax_rate: null, tax_amount: '0.00', total: '1000.00', digital: null };
    await expect(asRuntime(async q => {
      await q(`CREATE TEMP TABLE pos_setting ON COMMIT DROP AS SELECT * FROM ${h.schema}.pos_setting`);
      await q(`UPDATE pg_temp.pos_setting SET tax_mode = NULL, tax_rate = NULL, tax_label = NULL, digital_tax_rate = NULL, bill_mark = NULL, tax_invoice_on = false`);
      await writeBill(q, order, shift, '1000.00', zero, [{ method: 'cash', amount: '1000.00' }]);
    })).rejects.toThrow(/takes the tax setting of the moment/);
    await expect(asRuntime(async q => {
      await q(`CREATE TEMP TABLE pos_payment_method ON COMMIT DROP AS SELECT * FROM ${h.schema}.pos_payment_method`);
      await q(`UPDATE pg_temp.pos_payment_method SET tax_group = 'DIGITAL'`);
      await writeBill(q, order, shift, '1000.00', split('0.00', '1080.00'), [{ method: 'cash', amount: '1080.00', group: 'DIGITAL' }]);
    })).rejects.toThrow(/is at the cash rate/);
    const loose = await rows(`SELECT proname FROM pg_proc WHERE pronamespace = $1::regnamespace AND proconfig IS DISTINCT FROM ARRAY[$2::text] AND proname = ANY ($3)`, [h.schema, `search_path=${h.schema}, pg_temp`,
      ['pos_guard_bill', 'pos_guard_bill_rider', 'pos_guard_refund', 'pos_check_rider_settlement_state', 'pos_guard_setting_riders', 'pos_order_fingerprint', 'pos_guard_method_tax_group',
        'pos_guard_payment_tax_group', 'pos_check_bill_tax_group', 'pos_guard_rider_handover', 'pos_check_refund_tax_group', 'pos_price_before_tax', 'pos_accounts_day_read', 'acc_counter_day_lines']]);
    expect(loose).toEqual([]);
  });

  it('settings: the invoice only with tax and all three texts; the second rate differs and needs tax; Cash stays at the cash rate; a new method takes its group by kind', async () => {
    await expect(setSetting({ tax_registration_no: null })).rejects.toThrow(/pos_setting_tax_invoice/);
    await expect(setSetting({ tax_mode: null, tax_rate: null, tax_label: null, digital_tax_rate: null })).rejects.toThrow(/pos_setting_tax_invoice/);
    await expect(setSetting({ digital_tax_rate: '15' })).rejects.toThrow(/pos_setting_two_rates/);
    await expect(setSetting({ tax_mode: null, tax_rate: null, tax_label: null, tax_invoice_on: false })).rejects.toThrow(/pos_setting_two_rates/);
    for (const mark of ['itp', '1TP', 'IT-P', '', 'ABCDEFGHI']) await expect(setSetting({ bill_mark: mark }), mark).rejects.toThrow(/pos_setting_bill_mark_check/);
    await expect(setGroup(methods.cash, 'DIGITAL')).rejects.toThrow(/pos_payment_method_cash_rate/);
    await setGroup(methods.credit, 'DIGITAL');
    await setGroup(methods.credit, 'CASH');
    const jazz = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: 'JazzCash', kind: 'ONLINE', reference_required: false })).json().id as string;
    expect((await rows('SELECT tax_group FROM pos_payment_method WHERE id = $1', [jazz]))[0]!.tax_group).toBe('DIGITAL');
    expect((await rows(`SELECT pos_price_before_tax('branch-main', 1150)::text AS p`))[0]!.p).toBe('1150');
  });

  it('a change of a rate or a group waits for a payment being saved, so its bill and its parts see one setting', async () => {
    const order = await newOrder();
    const shift = await shiftRow();
    let saved = false;
    const changes: Promise<boolean>[] = [];
    await asRuntime(async q => {
      await writeBill(q, order, shift, '1000.00', split('575.00', '540.00'), HALF);
      changes.push(setGroup(methods.card, 'CASH').then(() => saved), setSetting({ digital_tax_rate: '9' }).then(() => saved));
      await new Promise(resolve => setTimeout(resolve, 400));
      saved = true;
    });
    expect(await Promise.all(changes)).toEqual([true, true]);
    // The next one sees the new setting: the same payment is refused.
    await expect(pay(HALF, split('575.00', '540.00'))).rejects.toThrow(/takes the tax setting of the moment/);
    await setGroup(methods.card, 'DIGITAL');
    await setSetting({ digital_tax_rate: '8' });
  });

  it('the check brought forward (SET CONSTRAINTS ... IMMEDIATE) before the parts are there does not let a wrong bill through', async () => {
    const early = (q: Q, name: string) => async () => { await q(`SET CONSTRAINTS ${name} IMMEDIATE`); await q(`SET CONSTRAINTS ${name} DEFERRED`); };
    const attack = async (tax: SplitTax, parts: Part[]) => {
      const order = await newOrder();
      const shift = await shiftRow();
      return asRuntime(q => writeBill(q, order, shift, '1000.00', tax, parts, {}, early(q, 'pos_bill_tax_group_state')));
    };
    // The whole bill by card at the cash rate; and half of it.
    await expect(attack(split('1150.00', '0.00'), [{ method: 'card', amount: '1150.00' }])).rejects.toThrow(/its digital payments \(1150\.00\) carry the digital rate/);
    await expect(attack(split('1150.00', '0.00'), [{ method: 'cash', amount: '610.00' }, { method: 'card', amount: '540.00' }])).rejects.toThrow(/its digital payments \(540\.00\)/);
    // A right bill written the same way passes.
    await attack(split('1150.00', '0.00'), [{ method: 'cash', amount: '1150.00' }]);
  });

  it('refunds of a two-rate bill: each rate gives back its own tax, the last refund takes the rest; a wrong share is refused', async () => {
    const bill = await pay(HALF, split('575.00', '540.00'));
    const parts = Object.fromEntries((await rows('SELECT id, tax_group FROM pos_payment WHERE bill_id = $1', [bill])).map(p => [p.tax_group, p.id])) as Record<string, string>;
    const shift = await shiftRow();
    const order = (await rows('SELECT order_id FROM pos_bill WHERE id = $1', [bill]))[0]!.order_id as string;
    const refund = (cash: string, digital: string, tax: string, digitalTax: string | null, digitalAmount: string | null = digital, early = false) => asRuntime(async q => {
      const id = randomUUID();
      await q(`INSERT INTO pos_refund (id, branch_id, refund_number, bill_id, order_id, business_day_id, shift_id, refunded_by, amount, tax_amount, digital_amount, digital_tax_amount, reason)
        VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Not sweet')`,
      [id, await draw(q, 'REFUND'), bill, order, shift.business_day_id, shift.id, h.users.Cashier!.id, money(paisa(cash) + paisa(digital)), tax, digitalAmount, digitalTax]);
      if (early) {
        await q('SET CONSTRAINTS pos_refund_tax_group_state IMMEDIATE');
        await q('SET CONSTRAINTS pos_refund_tax_group_state DEFERRED');
      }
      let no = 0;
      for (const [group, amount] of [['CASH', cash], ['DIGITAL', digital]] as const) {
        if (paisa(amount) === 0n) continue;
        const part = randomUUID();
        no += 1;
        await q(`INSERT INTO pos_refund_part (id, branch_id, refund_id, part_no, payment_id, method_kind, method_name, amount, payout_kind)
          SELECT $1, 'branch-main', $2, $3, p.id, p.method_kind, p.method_name, $4, p.method_kind FROM pos_payment p WHERE p.id = $5`, [part, id, no, amount, parts[group]]);
        if (group === 'CASH') await q(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, refund_part_id, created_by) VALUES (gen_random_uuid(), 'branch-main', $1, 'REFUND', -$2::numeric, $3, $4)`,
          [shift.id, amount, part, h.users.Cashier!.id]);
      }
    });
    await expect(refund('0.00', '100.00', '10.31', '10.31')).rejects.toThrow(/its share of the bill's tax/); // the mixed rate
    await expect(refund('0.00', '100.00', '7.41', null, null)).rejects.toThrow(/how much of it is digital/);
    await expect(refund('100.00', '0.00', '7.41', '7.41', '100.00')).rejects.toThrow(/its digital money/);
    // The refund's own check brought forward while it has no part yet: card money given back at the cash rate.
    await expect(refund('0.00', '100.00', '13.04', '0.00', '0.00', true)).rejects.toThrow(/its digital money \(0\.00\)/);
    await expect(refund('0.00', '541.00', '40.00', '40.00')).rejects.toThrow(/more than what is left/);
    await refund('0.00', '100.00', '7.41', '7.41'); // 100 × 40 / 540
    await refund('200.00', '0.00', '26.09', '0.00'); // 200 × 75 / 575
    await refund('375.00', '440.00', '81.50', '32.59'); // the rest: 48.91 + 32.59
    expect((await rows('SELECT sum(amount)::text AS a, sum(tax_amount)::text AS t, sum(digital_tax_amount)::text AS d FROM pos_refund WHERE bill_id = $1', [bill]))[0]).toEqual({ a: '1115.00', t: '115.00', d: '40.00' });
    expect(await rows('SELECT tax_group, sum(amount)::text AS amount, sum(tax_amount)::text AS tax FROM pos_tax_line WHERE bill_id = $1 GROUP BY 1 ORDER BY 1', [bill])).toEqual([
      { tax_group: 'CASH', amount: '0.00', tax: '0.00' }, { tax_group: 'DIGITAL', amount: '0.00', tax: '0.00' }]);
  });
});

describe('riders and the closed day', () => {
  it('the slip holds both totals; rates and marks are locked while he is out; received next day by card he owes less, and the entry balances', async () => {
    for (const mode of ['EXCLUSIVE', 'INCLUSIVE'] as const) {
      await setSetting({ ...TWO, tax_mode: mode });
      const rates = { ...RATES, mode };
      const area = await h.deliveryAreaFixture('0');
      const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: `Imran ${mode}`, phone: mode === 'EXCLUSIVE' ? '0300 1112223' : '0300 1112224' })).json().id as string;
      const order = await f.send('Cashier', { ...f.delivery([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00'), ...area.fields });
      await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
      const shift = await shiftRow();
      const cash = onTop('1000.00', mode, '15.00');
      const card = onTop('1000.00', mode, '8.00');
      const handover = randomUUID();
      const hand = (digitalRate: string | null, digitalDue: string | null) => asRuntime(async q => {
        const slip = randomUUID();
        await q(`INSERT INTO pos_rider_slip (id, branch_id, slip_number, business_day_id, rider_id, handed_by, request_key, request_hash) VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, $7)`,
          [slip, await draw(q, 'RIDER_SLIP'), shift.business_day_id, rider, h.users.Cashier!.id, key(), 'a'.repeat(64)]);
        await q(`INSERT INTO pos_rider_handover (id, branch_id, slip_id, rider_id, order_id, business_day_id, delivery_area_id, return_minutes, paid_before, subtotal, delivery_charge, tax_mode, tax_rate,
            tax_label, tax_amount, amount_due, digital_tax_rate, digital_due) VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, 45, false, 1000, 0, $7, 15, 'GST', $8, $9, $10, $11)`,
        [handover, slip, rider, order.id, shift.business_day_id, area.id, mode, cash.tax, cash.amount, digitalRate, digitalDue]);
      });
      await expect(hand(null, null)).rejects.toThrow(/records its order's bill of this moment/);
      await expect(hand('8', '999.00')).rejects.toThrow(/pos_rider_handover_digital/);
      await hand('8', card.amount);
      await expect(setSetting({ digital_tax_rate: '9' })).rejects.toThrow(/while unpaid bills are out with riders/);
      await expect(setGroup(methods.card, 'CASH')).rejects.toThrow(/while unpaid bills are out with riders/);
      await setSetting({ bill_mark: 'KHI' });
      // The day closes with him out; the next day he brings the money.
      const own = await f.currentShift('Cashier');
      await h.ok('Cashier', 'POST', `/api/pos/shifts/${own.id}/close`, { counted_cash: own.figures.expected_cash, expected_cash: own.figures.expected_cash }, 200);
      for (const { id } of await rows(`SELECT o.id FROM pos_order o WHERE o.business_day_id = $1 AND o.kitchen_status <> 'DONE'`, [shift.business_day_id])) {
        const done = await h.call('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true });
        if (done.statusCode !== 200) throw new Error(done.body);
      }
      for (const { id } of await rows(`SELECT o.id FROM pos_order o WHERE o.business_day_id = $1 AND o.paid_at IS NULL AND o.id <> $2
          AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')`, [shift.business_day_id, order.id])) {
        await h.ok('Manager', 'POST', `/api/pos/orders/${id}/cancellations`, { scope: 'ORDER', reason: 'Test only', expected_amount: '1000', food_came_back: false }, 201, { 'idempotency-key': key() });
      }
      const first = await h.call('Manager', 'POST', `/api/pos/days/${shift.business_day_id}/close`, {});
      if (first.statusCode !== 200) await h.ok('Manager', 'POST', `/api/pos/days/${shift.business_day_id}/close`, { riders_out_confirm: first.json().blockers?.riders_out?.confirm }, 200);
      await h.ok('Owner', 'POST', '/api/pos/days/start', {});
      await f.openShift('Cashier', m.counter, own.figures.expected_cash);
      const next = await shiftRow();
      const receive = (tax: SplitTax, part: Part, ordersTotal: string) => asRuntime(async q => {
        const receipt = randomUUID();
        await q(`INSERT INTO pos_rider_settlement (id, branch_id, receipt_number, rider_id, shift_id, received_by, orders_total, change_total, cash_total, request_key, request_hash)
          VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, 0, 0, $7, $8)`, [receipt, await draw(q, 'RIDER_RECEIPT'), rider, next.id, h.users.Cashier!.id, ordersTotal, key(), 'a'.repeat(64)]);
        await writeBill(q, order, next, '1000.00', tax, [part], { rider_settlement_id: receipt });
        await q(`UPDATE pos_rider_handover SET status = 'SETTLED', settlement_id = $2 WHERE id = $1`, [handover, receipt]);
      });
      const digital = splitTax('1000.00', rates, '0.00', card.amount)!;
      if (mode === 'EXCLUSIVE') await expect(receive(digital, { method: 'card', amount: card.amount }, cash.amount)).rejects.toThrow(/its totals/);
      await receive(digital, { method: 'card', amount: card.amount }, card.amount);
      const last = await f.currentShift('Cashier');
      await h.ok('Cashier', 'POST', `/api/pos/shifts/${last.id}/close`, { counted_cash: last.figures.expected_cash, expected_cash: last.figures.expected_cash }, 200);
      await h.ok('Manager', 'POST', `/api/pos/days/${next.business_day_id}/close`, {}, 200);
      const facts = async (day: string) => Object.fromEntries((await rows(`SELECT part, sum(amount)::text AS a FROM pos_accounts_day_read('branch-main', $1, now()) GROUP BY part`, [day])).map(x => [x.part, x.a]));
      expect(await facts(shift.business_day_id)).toMatchObject({ OUT_DUE: cash.amount, OUT_TAX: cash.tax });
      const less = money(paisa(cash.tax) - paisa(card.tax));
      expect(await facts(next.business_day_id)).toMatchObject({ EARLIER_DUE: cash.amount, EARLIER_PAID: card.amount, EARLIER_TAX: less, ...(mode === 'INCLUSIVE' ? { EARLIER_GOODS: less } : {}) });
      for (const day of [shift.business_day_id, next.business_day_id]) {
        const [sum] = await rows(`SELECT COALESCE(sum(debit), 0)::text AS d, COALESCE(sum(credit), 0)::text AS c FROM acc_counter_day_lines('branch-main', $1, now())`, [day]);
        expect(sum!.d).toBe(sum!.c);
      }
      await h.ok('Owner', 'POST', '/api/pos/days/start', {});
      await f.openShift('Cashier', m.counter, last.figures.expected_cash);
    }
    expect((await rows(`SELECT pos_price_before_tax('branch-main', 1150)::text AS p`))[0]!.p).toBe('1000.00');
  }, 120_000);
});

describe('backup and Down with two-rate bills', () => {
  it('pg_dump and pg_restore give the same bills and tax lines; Down is refused and changes nothing', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'itp-113-'));
    const database = `itp_113_${randomUUID().slice(0, 8)}`;
    const target = new URL(url);
    target.pathname = `/${database}`;
    const read = `SELECT to_jsonb(b)::text AS r FROM ${h.schema}.pos_bill b UNION ALL SELECT to_jsonb(l)::text FROM ${h.schema}.pos_tax_line l
      UNION ALL SELECT to_jsonb(r)::text FROM ${h.schema}.pos_refund r UNION ALL SELECT to_jsonb(o)::text FROM ${h.schema}.pos_rider_handover o ORDER BY 1`;
    await h.admin.query(`CREATE DATABASE ${database}`);
    try {
      const run = promisify(execFile);
      const file = join(folder, 'backup.dump');
      await run('pg_dump', ['-Fc', '-n', h.schema, '-d', url, '-f', file]);
      await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '-d', target.toString(), file], { maxBuffer: 16 * 1024 * 1024 });
      const copy = new Client({ connectionString: target.toString() });
      await copy.connect();
      try {
        const here = await rows(read);
        expect(here.length).toBeGreaterThan(20);
        expect((await copy.query(read)).rows).toEqual(here);
        expect((await copy.query(`SELECT ${h.schema}.pos_price_before_tax('branch-main', 1150)::text AS p`)).rows[0].p).toBe('1000.00');
      } finally { await copy.end(); }
      await runAuthoritativeMigrateDownTo(url, h.schema, MIGRATION);
      const before = await rows(read);
      await expect(runAuthoritativeMigrateDown(url, h.schema)).rejects.toThrow(/Rollback of slice 11\.3 refused/);
      expect(await rows(read)).toEqual(before);
      await runAuthoritativeMigrate(url, h.schema);
    } finally {
      await h.admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await rm(folder, { recursive: true, force: true });
    }
  }, 120_000);
});
