import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * POS-3 review fixes (docs/engineering/pos-3-contract.md 21): the Security and
 * QA notes on d7822f8, against a real PostgreSQL schema as the runtime role.
 */
const h = createHarness('pos3fix');
const f = pos3(h);
let m: Menu;

/** A cursor as the server writes it (base64url JSON), with any content. */
const forged = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
const NUL = '\u0000';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Security MINOR-1: a forged cursor with a NUL character is 400 on every POS-3 list (cursorParam)', () => {
  it('customers, ledger, shifts, credit requests, unpaid orders', async () => {
    const c = await f.customer();
    const lists: [string, string][] = [
      ['Owner', `/api/pos/customers?cursor=${forged([`ali${NUL}`, randomUUID()])}`],
      ['Owner', `/api/pos/customers/${c.id}/ledger?cursor=${forged([`1${NUL}`])}`],
      ['Owner', `/api/pos/shifts?cursor=${forged([`2026-12-12 10:00:00+00${NUL}`, randomUUID()])}`],
      ['Owner', `/api/pos/credit-requests?status=APPROVED&cursor=${forged([`2026-12-12 10:00:00+00${NUL}`, randomUUID()])}`],
      ['Owner', `/api/pos/orders/unpaid?cursor=${forged([`2026-12-12 10:00:00+00${NUL}`, randomUUID()])}`],
    ];
    for (const [who, url] of lists) {
      const response = await h.call(who, 'GET', url);
      expect([url, response.statusCode, response.json().error]).toEqual([url, 400, 'VALIDATION_ERROR']);
    }
    // The NUL anywhere in the decoded value (also a key of an object) is refused by cursorParam itself.
    const keyed = await h.call('Owner', 'GET', `/api/pos/customers?cursor=${forged([{ [`a${NUL}`]: 1 }, randomUUID()])}`);
    expect(keyed.statusCode).toBe(400);
    // A forged cursor without NUL still pages (the cursor is opaque, not signed).
    const plain = await h.call('Owner', 'GET', `/api/pos/customers?cursor=${forged(['a', randomUUID()])}`);
    expect(plain.statusCode).toBe(200);
  });
});

describe('Security MINOR-2: numbers in POS-3 cursors stay inside the database range', () => {
  it('ledger cursor above 2147483647 -> 400; at the edge -> 200', async () => {
    const c = await f.customer();
    for (const value of [2147483648, 1e20, 0, -1, 1.5]) {
      const response = await h.call('Owner', 'GET', `/api/pos/customers/${c.id}/ledger?cursor=${forged([value])}`);
      expect([value, response.statusCode, response.json().error]).toEqual([value, 400, 'VALIDATION_ERROR']);
    }
    const edge = await h.call('Owner', 'GET', `/api/pos/customers/${c.id}/ledger?cursor=${forged([2147483647])}`);
    expect([edge.statusCode, edge.json()]).toEqual([200, []]);
  });

  it('limit: digits beyond any number are 400, never 500', async () => {
    for (const url of ['/api/pos/customers', '/api/pos/shifts', '/api/pos/credit-requests', '/api/pos/orders/unpaid']) {
      const response = await h.call('Owner', 'GET', `${url}?limit=99999999999999999999999`);
      expect([url, response.statusCode]).toEqual([url, 400]);
    }
  });
});

describe('Security N-3: typed amounts at most 99,999,999.99', () => {
  const TOO_MUCH = '100000000';
  const message = (response: { json: () => { issues: { message: string }[] } }) => response.json().issues[0]!.message;

  it('credit limit (create and edit), opening balance', async () => {
    const create = await h.call('Manager', 'POST', '/api/pos/customers', { name: 'Big Limit', phone: '03009999999', credit_allowed: true, credit_limit: TOO_MUCH });
    expect([create.statusCode, message(create)]).toEqual([400, 'Credit limit can be at most Rs 99,999,999.99']);
    const c = await f.customer({ credit_limit: '99999999.99' });
    expect(c.credit_limit).toBe('99999999.99');
    const patch = await h.call('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { credit_limit: '999999999999.99' });
    expect([patch.statusCode, message(patch)]).toEqual([400, 'Credit limit can be at most Rs 99,999,999.99']);
    const opening = await h.call('Manager', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: TOO_MUCH, note: 'Register' });
    expect([opening.statusCode, message(opening)]).toEqual([400, 'Opening balance can be at most Rs 99,999,999.99']);
    expect((await h.call('Manager', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '99999999.99', note: 'Register' })).statusCode).toBe(201);
  });

  it('collection and cash in / out', async () => {
    const c = await f.customer();
    const methods = f.methods();
    const collect = await h.call('Cashier', 'POST', `/api/pos/customers/${c.id}/collections`,
      { method_id: methods.cash, amount: TOO_MUCH, tendered: TOO_MUCH }, { 'idempotency-key': key() });
    expect([collect.statusCode, message(collect)]).toEqual([400, 'Amount can be at most Rs 99,999,999.99']);
    const shift = await f.currentShift('Cashier') ?? await f.openShift('Cashier', m.counter, '1000');
    for (const kind of ['CASH_IN', 'CASH_OUT']) {
      const entry = await h.call('Cashier', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind, amount: TOO_MUCH, reason: 'Too much' }, { 'idempotency-key': key() });
      expect([kind, entry.statusCode, message(entry)]).toEqual([kind, 400, 'Amount can be at most Rs 99,999,999.99']);
    }
    const edge = await h.call('Cashier', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_IN', amount: '99999999.99', reason: 'Bank' }, { 'idempotency-key': key() });
    expect(edge.statusCode).toBe(201);
  });
});

describe('Security N-4: receipt header / footer at most 8 lines, blank lines collapsed', () => {
  const put = (header: string | null, footer: string | null = null) =>
    h.call('Manager', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: header, receipt_footer: footer });

  it('nine lines -> 400; runs of blank lines count once', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`).join('\n');
    const header = await put(nine);
    expect([header.statusCode, header.json().issues[0].message]).toEqual([400, 'Receipt header: at most 8 lines']);
    const footer = await put(null, nine);
    expect([footer.statusCode, footer.json().issues[0].message]).toEqual([400, 'Receipt footer: at most 8 lines']);
    // 12 lines typed; each run of blank (or space-only) lines counts as one: 8 lines are kept.
    const padded = 'A\n\n\n\n\nB\r\n   \r\n\r\nC\nD\nE\nF';
    const saved = await put(padded);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().receipt_header).toBe('A\n\nB\n\nC\nD\nE\nF');
    expect(saved.json().receipt_header.split('\n')).toHaveLength(8);
    await put(null);
  });
});
