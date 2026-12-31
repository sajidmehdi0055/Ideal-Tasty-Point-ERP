import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { B, purchaseBooks, type Json } from './helpers/purchase-books.js';

/**
 * Mahir parity slice 10.4b, the findings of the security review of 2026-12-31 on real PostgreSQL, everything as the runtime role:
 * a month of the books is locked by its own closing only, and a paper that the ledger posts gets no line after it was saved, also
 * not with SET CONSTRAINTS ... IMMEDIATE followed by DEFERRED.
 */
const k = purchaseBooks('mahir104bx');
const { h, w, on, run, rows } = k;
const NOT_WITH = /PAPER_IS_SAVED/;
let receipt: Json;
let returned: Json;

type Work = (q: (sql: string, params?: unknown[]) => Promise<Json[]>, c: PoolClient) => Promise<unknown>;
/** One transaction of the runtime role; its error, or "committed". Begun again while another database of the server has one open. */
async function attempt(work: Work): Promise<string> {
  for (let n = 0; ; n += 1) {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await work(async (sql, params = []) => (await client.query(sql, params)).rows as Json[], client);
      await client.query('COMMIT');
      return 'committed';
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as Error).message !== 'unsettled' || n === 60) return (error as Error).message;
      await new Promise(done => setTimeout(done, 100));
    } finally { client.release(true); }
  }
}
const insert = (q: Parameters<Work>[0], table: string, row: Json) =>
  q(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
const totalOf = async (table: string) => (await rows(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n as number;

/** A line of a return with its movement and its cost row, as the software writes them. */
async function returnLine(q: Parameters<Work>[0], returnId: string, lineNo: number, of: Json, packs: string, money: string, cost: string): Promise<void> {
  const movement = randomUUID();
  const id = randomUUID();
  await insert(q, 'stock_movement', { id: movement, item_id: w.item, location_id: w.store, movement_type: 'PURCHASE_RETURN', quantity_delta: `-${packs}` });
  await insert(q, 'purchase_return_line', { id, purchase_return_id: returnId, branch_id: B, line_no: lineNo, goods_receipt_line_id: of.id, item_id: w.item, pack_quantity: packs, goods_amount: money,
    discount_amount: '0', tax_amount: '0', return_value: money, cost_value: cost, reason: 'x', stock_movement_id: movement });
  await insert(q, 'item_cost_history', { id: randomUUID(), branch_id: B, item_id: w.item, source: 'PURCHASE_RETURN', purchase_return_line_id: id, stock_before: '50', avg_before: '100', quantity: `-${packs}`,
    line_value: `-${cost}`, avg_after: '100' });
}
async function returnHead(q: Parameters<Work>[0], money: string): Promise<string> {
  const id = randomUUID();
  await insert(q, 'purchase_return', { id, branch_id: B, return_number: String(100 + await totalOf('purchase_return')), goods_receipt_id: receipt.id, purchase_bill_id: receipt.bill.id, supplier_id: w.s1, location_id: w.store,
    goods_amount: money, discount_amount: '0', tax_amount: '0', return_value: money, created_by: h.users.Manager!.id, request_key: id, request_hash: 'a'.repeat(64) });
  return id;
}
/** A line of a receipt: `packs` at 100. */
async function receiptLine(q: Parameters<Work>[0], receiptId: string, lineNo: number, packs: string): Promise<string> {
  const movement = randomUUID();
  const record = randomUUID();
  const id = randomUUID();
  await insert(q, 'purchase_record', { id: record, supplier_id: w.s1, ...w.line, quantity: packs, rate: '100', purchase_date: '2026-11-05' });
  await insert(q, 'stock_movement', { id: movement, item_id: w.item, location_id: w.store, movement_type: 'RECEIPT', quantity_delta: packs });
  await insert(q, 'goods_receipt_line', { id, goods_receipt_id: receiptId, line_no: lineNo, ...w.line, pack_quantity: packs, conversion_factor: '1', base_quantity: packs, rate: '100', purchase_record_id: record,
    stock_movement_id: movement });
  return id;
}
const billLine = (q: Parameters<Work>[0], billId: string, lineId: string, amount: string) => insert(q, 'purchase_bill_line',
  { goods_receipt_line_id: lineId, purchase_bill_id: billId, branch_id: B, line_amount: amount, discount_share: '0', tax_share: '0', charges_share: '0', landed_amount: amount });
const receiptHead = async (q: Parameters<Work>[0]) => {
  const id = randomUUID();
  await insert(q, 'goods_receipt', { id, supplier_id: w.s1, location_id: w.store, receipt_date: '2026-11-05' });
  return id;
};
async function billHead(q: Parameters<Work>[0], receiptId: string, amount: string): Promise<string> {
  const id = randomUUID();
  await insert(q, 'purchase_bill', { id, branch_id: B, goods_receipt_id: receiptId, supplier_id: w.s1, receipt_date: '2026-11-05', bill_number: String(500 + await totalOf('purchase_bill')), items_amount: amount,
    discount_type: 'AMOUNT', discount_value: '0', discount_amount: '0', tax_amount: '0', other_charges: '0', bill_total: amount, amount_paid: '0', created_by: h.users.Manager!.id });
  return id;
}
/** The checks run now, and again only at the commit for what follows. */
async function checkedNow(q: Parameters<Work>[0]): Promise<void> {
  await q('SET CONSTRAINTS ALL IMMEDIATE');
  await q('SET CONSTRAINTS ALL DEFERRED');
}

beforeAll(async () => {
  await k.world('2026-11-01');
  await on('2026-11-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
  receipt = await on('2026-11-05', () => k.post('/api/inventory/receipts', { supplier_id: w.s1, location_id: w.store, receipt_date: '2026-11-05',
    lines: [1, 2].map(() => ({ ...w.line, pack_quantity: '50', rate: '100' })), bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0', payments: [] } }));
  returned = await on('2026-11-06', () => k.giveBack(receipt, '1'));
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('a saved return gets no more lines', () => {
  it('in a later transaction, also of no money', async () => {
    const before = await totalOf('purchase_return_line');
    expect(await attempt(q => returnLine(q, returned.id, 2, receipt.lines[1], '4', '400', '400'))).toMatch(NOT_WITH);
    expect(await attempt(q => returnLine(q, returned.id, 2, receipt.lines[1], '4', '0', '400'))).toMatch(NOT_WITH);
    expect(await attempt(async q => { await checkedNow(q); await returnLine(q, returned.id, 2, receipt.lines[1], '4', '0', '400'); })).toMatch(NOT_WITH);
    expect(await totalOf('purchase_return_line')).toBe(before);
  });

  it('in its own transaction after its checks were run: they run again', async () => {
    expect(await attempt(async q => {
      const id = await returnHead(q, '100');
      await returnLine(q, id, 1, receipt.lines[0], '1', '100', '100');
      await checkedNow(q);
      await returnLine(q, id, 2, receipt.lines[1], '4', '400', '400');
    })).toMatch(/lines that add up to its amounts/);
  });

  it('in its own transaction after it was posted: it is posted once it is saved', async () => {
    expect(await attempt(async q => {
      const id = await returnHead(q, '100');
      await returnLine(q, id, 1, receipt.lines[0], '1', '100', '100');
      expect((await q(`SELECT acc_post_event($1, 'PURCHASE_RETURN', $2, 'SAVED') AS a`, [B, id]))[0]!.a).toBe('NOT_SETTLED');
      throw new Error('looked');
    })).toBe('looked');
  });
});

describe('a saved bill and its receipt get no more lines', () => {
  it('a receipt line of 1,000 with a bill line of 7, or of 1,000', async () => {
    for (const amount of ['7', '1000']) {
      expect(await attempt(async q => billLine(q, receipt.bill.id, await receiptLine(q, receipt.id, 3, '10'), amount))).toMatch(NOT_WITH);
    }
    expect((await rows('SELECT count(*)::int AS n FROM goods_receipt_line WHERE goods_receipt_id = $1', [receipt.id]))[0]!.n).toBe(2);
  });

  it('in the transaction of the bill, after its checks were run: they run again', async () => {
    for (const amount of ['7', '1000']) {
      expect(await attempt(async q => {
        const gr = await receiptHead(q);
        const first = await receiptLine(q, gr, 1, '1');
        const bill = await billHead(q, gr, '100');
        await billLine(q, bill, first, '100');
        await checkedNow(q);
        await billLine(q, bill, await receiptLine(q, gr, 2, '10'), amount);
      })).toMatch(/do not add up to the bill|its amount/);
    }
  });

  it('an old receipt without a bill (before 4.2) gets neither a line nor a bill', async () => {
    const old = randomUUID();
    await k.asOwner(q => q(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, '2026-11-05')`, [old, w.s1, w.store]));
    expect(await attempt(q => receiptLine(q, old, 1, '10'))).toMatch(NOT_WITH);
    expect(await attempt(async q => { const line = await receiptLine(q, old, 1, '10'); await billLine(q, await billHead(q, old, '1000'), line, '1000'); })).toMatch(NOT_WITH);
    await k.asOwner(q => q('DELETE FROM goods_receipt WHERE id = $1', [old]));
  });
});

it('an unknown kind of event is not found', async () => {
  expect((await k.rt(`SELECT acc_post_event($1, 'NOTHING', $2, 'SAVED') AS a, acc_post_event($1, NULL, $2, 'SAVED') AS b`, [B, randomUUID()]))[0]).toEqual({ a: 'EVENT_NOT_FOUND', b: 'EVENT_NOT_FOUND' });
});

it('a closing locks its month once: closed, reopened, written in and locked by hand, in one transaction or in several', async () => {
  await run();
  const id = await k.monthId('2026-11-01');
  const manager = h.users.Manager!.id;
  const owner = h.users.Owner!.id;
  const closeIt = async (q: Parameters<Work>[0]) => {
    const answer = (await q('SELECT acc_close_month($1, $2, $3, $4::uuid[]) AS a', [B, id, owner, [w.store, w.store2]]))[0]!.a;
    if (answer === 'NOT_SETTLED') throw new Error('unsettled');
    expect(answer).toBe('LOCKED');
  };
  const reopen = (q: Parameters<Work>[0]) => q(`UPDATE acc_month SET status = 'OPEN', changed_by = $2, reason = 'x' WHERE id = $1`, [id, owner]);
  const lockByHand = (q: Parameters<Work>[0]) => q(`UPDATE acc_month SET status = 'LOCKED', changed_by = $2 WHERE id = $1`, [id, manager]);
  const required = /MONTH_CLOSE_REQUIRED/;
  expect(await attempt(async q => { await closeIt(q); await reopen(q); await lockByHand(q); })).toMatch(required);
  expect(await attempt(async q => { await closeIt(q); await reopen(q); await closeIt(q); await reopen(q); await lockByHand(q); })).toMatch(required);
  expect(await attempt(async q => { await closeIt(q); await q('UPDATE acc_month SET close_id = gen_random_uuid() WHERE id = $1', [id]); })).toMatch(/permission denied/);
  expect((await rows('SELECT status FROM acc_month WHERE id = $1', [id]))[0]!.status).toBe('OPEN');
  // Closed twice in one transaction, and by hand after a real closing and reopening.
  expect(await attempt(async q => { await closeIt(q); await reopen(q); await closeIt(q); })).toBe('committed');
  expect((await rows(`SELECT m.status, c.close_no FROM acc_month m JOIN acc_month_close c ON c.id = m.close_id WHERE m.id = $1`, [id]))[0]).toEqual({ status: 'LOCKED', close_no: 2 });
  expect(await attempt(reopen)).toBe('committed');
  expect(await attempt(lockByHand)).toMatch(required);
  // The schema owner too: neither an old closing nor one of another month.
  for (const other of [`(SELECT id FROM acc_month_close WHERE month_id = '${id}' AND close_no = 1)`, 'gen_random_uuid()']) {
    await expect(h.admin.query(`UPDATE acc_month SET status = 'LOCKED', changed_by = $2, close_id = ${other} WHERE id = $1`, [id, owner])).rejects.toThrow(required);
  }
}, 120_000);
