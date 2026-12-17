import { randomUUID } from 'node:crypto';
import { notificationRuntimeOf } from '../../../src/app.js';
import type { createHarness } from './pos2-harness.js';
import { uniq } from './pos2-harness.js';

/**
 * POS-3 fixtures on the POS-2 harness (docs/engineering/pos-3-contract.md
 * 14.2): order bodies, payment parts, shifts and customers through the API.
 */
type Harness = ReturnType<typeof createHarness>;
export type Menu = Awaited<ReturnType<Harness['menuFixtures']>> & { burger: string; counter2: string; counter3: string };
export interface Methods { cash: string; card: string; credit: string }

export const key = () => `k-${randomUUID()}`;
export const ITEM = (size: string, quantity: number, total: string) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total });

export function pos3(h: Harness) {
  let m: Menu;
  let methods: Methods;
  /** POS-4: the fixture delivery area (charge 0) every DELIVERY order of these tests names. */
  let area: { delivery_area_id: string; expected_delivery_charge: string };
  let deliveryCustomer: string;

  /** The menu, three counters, the OPEN day (its start seeds the payment methods of a new branch) and the methods. */
  async function setUpMenu(): Promise<{ m: Menu; methods: Methods }> {
    const base = await h.menuFixtures();
    const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Burgers') })).json().id as string;
    const burger = (await h.ok('Owner', 'POST', '/api/pos/menu/items', {
      kind: 'ITEM', name: uniq('Burger'), category_id: category, department_id: base.pizzaDept, sizes: [{ name: 'Regular', price: '850' }],
    })).json();
    const counter2 = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id as string;
    const counter3 = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id as string;
    m = { ...base, burger: burger.sizes[0].id as string, counter2, counter3 };
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    area = (await h.deliveryAreaFixture()).fields as typeof area;
    // Mahir parity 1.2 (contract 3 A9): every DELIVERY order of these tests names this customer (no credit).
    deliveryCustomer = (await h.ok('Owner', 'POST', '/api/pos/customers', { name: 'Sara', phone: '0300 7654321', credit_allowed: false, credit_limit: '0' }))
      .json().id as string;
    return { m, methods: await readMethods() };
  }

  async function readMethods(): Promise<Methods> {
    const list = (await h.ok('Owner', 'GET', '/api/pos/payment-methods')).json() as { id: string; kind: string }[];
    methods = {
      cash: list.find(x => x.kind === 'CASH')!.id, card: list.find(x => x.kind === 'CARD')!.id, credit: list.find(x => x.kind === 'CREDIT')!.id,
    };
    return methods;
  }

  const takeaway = (lines: unknown[], total: string, counter = m.counter, extra: Record<string, unknown> = {}) =>
    ({ pos_counter_id: counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: total, lines, ...extra });
  const dineIn = (lines: unknown[], total: string, counter = m.counter) =>
    ({ pos_counter_id: counter, order_type: 'DINE_IN', pos_table_id: m.table, menu_version: '1', expected_total: total, lines });
  const delivery = (lines: unknown[], total: string, counter = m.counter) => ({
    pos_counter_id: counter, order_type: 'DELIVERY', menu_version: '1', expected_total: total, lines,
    customer_id: deliveryCustomer, delivery_address: 'House 1, Street 2', ...area,
  });
  /** One burger (850). */
  const burger = (n = 1) => [ITEM(m.burger, n, `${850 * n}.00`)];
  /** 1 700 = pizza 1 200 + mango 300 + 2 pepsi 200 (the 5.1 vector). */
  const seventeen = () => [ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00'), ITEM(m.pepsi.size, 2, '200.00')];

  const cash = (amount: string, tendered = amount) => ({ method_id: methods.cash, amount, tendered });
  const card = (amount: string, reference?: string) => ({ method_id: methods.card, amount, ...(reference ? { reference } : {}) });
  const credit = (amount: string, customer: string) => ({ method_id: methods.credit, amount, customer_id: customer });
  const payment = (total: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({ expected_bill_total: total, parts, ...extra });

  const payAndSend = (who: string, order: Record<string, unknown>, pay: unknown, k = key()) =>
    h.call(who, 'POST', '/api/pos/orders/pay-and-send', { ...order, payment: pay }, { 'idempotency-key': k });
  async function paid(who: string, order: Record<string, unknown>, pay: unknown, k = key()) {
    const response = await payAndSend(who, order, pay, k);
    if (response.statusCode !== 201) throw new Error(`pay-and-send: ${response.statusCode} ${response.body}`);
    return response.json();
  }
  const send = async (who: string, order: Record<string, unknown>) => {
    const response = await h.call(who, 'POST', '/api/pos/orders', order, { 'idempotency-key': key() });
    if (response.statusCode !== 201) throw new Error(`send: ${response.statusCode} ${response.body}`);
    return response.json();
  };
  const payLater = (who: string, orderId: string, pay: unknown, k = key()) =>
    h.call(who, 'POST', `/api/pos/orders/${orderId}/payments`, pay, { 'idempotency-key': k });

  async function openShift(who: string, counter: string, float = '0') {
    return (await h.ok(who, 'POST', '/api/pos/shifts', { pos_counter_id: counter, opening_float: float })).json();
  }
  async function currentShift(who: string) {
    return (await h.ok(who, 'GET', '/api/pos/shifts/current')).json().shift;
  }
  async function closeOwnShift(who: string) {
    const shift = await currentShift(who);
    if (!shift) return null;
    return (await h.ok(who, 'POST', `/api/pos/shifts/${shift.id}/close`,
      { counted_cash: shift.figures.expected_cash, expected_cash: shift.figures.expected_cash }, 200)).json();
  }

  let phoneSeq = 1_000_000;
  async function customer(extra: Record<string, unknown> = {}) {
    phoneSeq += 1;
    return (await h.ok('Manager', 'POST', '/api/pos/customers', {
      name: uniq('Customer'), phone: `0300${String(phoneSeq).padStart(7, '0')}`, credit_allowed: true, credit_limit: '1000', ...extra,
    })).json();
  }
  const customerRow = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/customers/${id}`)).json();

  /** Processes the outbox into notifications (the harness runs no worker). */
  async function drainOutbox() {
    const runtime = notificationRuntimeOf(h.app)!;
    while (await runtime.processor.processOne()) { /* drain */ }
  }

  return {
    setUpMenu, readMethods, takeaway, dineIn, delivery, burger, seventeen, cash, card, credit, payment, payAndSend, paid, send, payLater,
    openShift, currentShift, closeOwnShift, customer, customerRow, drainOutbox, m: () => m, methods: () => methods,
    deliveryCustomer: () => deliveryCustomer,
  };
}
