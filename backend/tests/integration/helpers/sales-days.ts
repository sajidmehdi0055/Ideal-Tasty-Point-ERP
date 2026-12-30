import { createHarness, uniq } from './pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './pos3-fixtures.js';
import { addDays, subtractMoney } from '../../../src/pos/domain/sales-report.js';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * The three business days of the sales report tests (Mahir 8.1, 8.2), made through the API: day 1 and 2 closed (riders
 * carried over the close, tax from day 2), day 3 open with an unpaid order.
 */
export function salesDays(prefix: string) {
  const h = createHarness(prefix);
  const f = pos3(h);
  let m: Menu;
  let methods: Methods;

  const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
  const DATES = [addDays(today, -2), addDays(today, -1), today];
  const days: string[] = [];
  const receiver = (who: string) => ({ username: h.users[who]!.username, password: 'pos2-integration-password-1' });
  const post = (who: string, url: string, body: unknown, status = 201) => h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() });
  const cancel = (order: string, body: Json) => post('Manager', `/api/pos/orders/${order}/cancellations`, body);
  /** 2 000 and extra cheese on its pizza (150): the add-on is on the part's line. */
  const DEAL = () => ({
    kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
    parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
  });
  const get = async (url: string, who = 'Manager'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
  /** The schema owner, past the guards: moves a closed day to an earlier date (the API opens days only today). */
  async function asOwner(sql: string, params: unknown[]) {
    const client = await h.admin.connect();
    try {
      await client.query('SET session_replication_role = replica');
      await client.query(sql, params);
    } finally {
      await client.query('SET session_replication_role = origin');
      client.release();
    }
  }
  async function closeDay(index: number, short: Record<string, number> = {}) {
    const open = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [days[index]])).rows;
    for (const { id } of open) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    for (const who of ['Cashier', 'Cashier2', 'Manager']) {
      const shift = await f.currentShift(who);
      if (!shift) continue;
      const expected = shift.figures.expected_cash as string;
      const counted = subtractMoney(expected, `${short[who] ?? 0}.00`);
      await h.ok(who, 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, ...(short[who] ? { note: '=Khulla dene mein ghalti' } : {}) }, 200);
    }
    const first = await h.call('Manager', 'POST', `/api/pos/days/${days[index]}/close`, {});
    if (first.statusCode !== 200) {
      const closed = await h.call('Manager', 'POST', `/api/pos/days/${days[index]}/close`, { riders_out_confirm: first.json().blockers?.riders_out?.confirm });
      if (closed.statusCode !== 200) throw new Error(`close: ${closed.body}`);
    }
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[index], DATES[index]]);
  }

  /** `endOfDay2`: more orders at the end of day 2 (tax 16 %), before it closes — for a test that needs its own orders in a closed day. */
  async function seed(extra: { endOfDay2?: (menu: Menu, methods: Methods) => Promise<void> } = {}) {
    await h.setUp();
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Cashier', 'CASHIER');
    await h.addUser('Cashier2', 'CASHIER');
    await h.addUser('NoReport', 'MANAGER', { overrides: [['pos.report.view', 'DENY']] });
    await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
    ({ m, methods } = await f.setUpMenu());
    await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
    const customer = await f.customer({ credit_limit: '50000' });
    const area = await h.deliveryAreaFixture('150');
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
    const gas = (await h.ok('Manager', 'POST', '/api/pos/expense-heads', { name: 'Gas' })).json().id as string;
    const riksha = (await h.ok('Manager', 'POST', '/api/pos/expense-heads', { name: 'Riksha' })).json().id as string;
    const entry = async (who: string, body: Json) => (await post(who, `/api/pos/shifts/${(await f.currentShift(who)).id}/cash-entries`, body)).json();
    const mango = (n = 1) => ITEM(m.mango.size, n, `${300 * n}.00`);
    const delivery = () => f.send('Cashier', { ...f.delivery([mango()], '300.00'), ...area.fields });
    const partOf = async (bill: string, kind: string) => (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = $2', [bill, kind])).rows[0].id as string;

    /* ----- day 1 ----- */
    days.push((await get('/api/pos/start', 'Owner')).day.id);
    await f.openShift('Cashier', m.counter, '5000');
    await f.openShift('Cashier2', m.counter2, '2000');
    await f.openShift('Manager', m.counter3, '1000');
    // A deal with an item; a discount and a split payment.
    await f.paid('Cashier', f.takeaway([DEAL(), mango()], '2450.00'), f.payment('2450.00', [f.cash('2450.00')]));
    const discounted = await f.send('Cashier', f.dineIn([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    await post('Manager', `/api/pos/orders/${discounted.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240' });
    await f.payLater('Cashier', discounted.id, f.payment('2160.00', [f.cash('1160.00'), f.card('1000.00', 'A1')]));
    // Part cancelled before and after Ready, the rest on credit.
    const part = await f.send('Cashier2', f.takeaway([ITEM(m.pizza.medium, 3, '3600.00'), mango()], '3900.00', m.counter2));
    const pizza = part.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium);
    await cancel(part.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Customer changed', expected_amount: '1200' });
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${part.tickets.find((t: Json) => t.department_id === m.pizzaDept).id}/ready`, { line_ids: [pizza.id] }, 200);
    await cancel(part.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Took too long', expected_amount: '1200' });
    await f.payLater('Cashier2', part.id, f.payment('1500.00', [f.credit('1500.00', customer.id)]));
    // A whole order cancelled before payment.
    const gone = await f.send('Cashier', f.takeaway([mango(2)], '600.00'));
    await cancel(gone.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '600' });
    // Riders: A received today, B received on day 2, C written off, D cancelled on day 2, E still out.
    const [a, b, c, d, e] = [await delivery(), await delivery(), await delivery(), await delivery(), await delivery()];
    const slip = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [a, b, c, d, e].map(x => x.id), change_amount: '500', confirm_not_ready: true })).json().slip;
    const handover = (order: Json) => slip.handovers.find((x: Json) => x.order_id === order.id || x.order?.id === order.id || x.order_number === order.order_number).id as string;
    await post('Cashier2', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(a) }], change_slip_ids: [slip.id], expected_total: '950.00' });
    await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handover(c)], change_slip_ids: [], reason: 'Never came back', expected_total: '450', before_due_confirmed: true });
    await post('Cashier', `/api/pos/riders/${rider}/debt-payments`, { amount: '200', expected_debt: '450' });
    // The drawer: an expense, a corrected expense, a handover, other in and out, credit recovered.
    await entry('Cashier', { kind: 'CASH_OUT', amount: '500', reason: 'Cylinder', expense_head_id: gas });
    const wrong = await entry('Cashier', { kind: 'CASH_OUT', amount: '80', reason: 'Riksha', expense_head_id: riksha });
    await post('Cashier', `/api/pos/shifts/${wrong.id}/cash-entries`, { kind: 'CASH_IN', amount: '80', reason: 'Ghalat likha', corrects_entry_id: wrong.entries[0].id });
    await entry('Cashier', { kind: 'CASH_OUT', amount: '1000', receiver: receiver('Manager') });
    await entry('Cashier', { kind: 'CASH_IN', amount: '100', reason: 'Khulla' });
    await entry('Cashier', { kind: 'CASH_OUT', amount: '50', reason: 'Chai' });
    await post('Cashier2', `/api/pos/customers/${customer.id}/collections`, { method_id: methods.cash, amount: '300', tendered: '300' });
    // A refund that also takes an item back: a refund, never a cancellation of the sale.
    const back = await f.paid('Manager', f.takeaway([mango(2)], '600.00', m.counter3), f.payment('600.00', [f.cash('600.00')]));
    await post('Manager', `/api/pos/bills/${back.bill.id}/refunds`, { parts: [{ payment_id: await partOf(back.bill.id, 'CASH'), amount: '300' }], reason: 'Not sweet',
      expected_refundable: '600', cancel: { scope: 'LINES', lines: [{ line_id: back.order.lines[0].id, quantity: 1 }] } });
    await closeDay(0, { Cashier2: 50 });

    /* ----- day 2: tax, yesterday's riders ----- */
    days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier', m.counter, '5000');
    await f.openShift('Manager', m.counter3, '0');
    await post('Cashier', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(b) }], change_slip_ids: [], expected_total: '450.00' });
    await cancel(d.id, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300', food_came_back: true });
    // A deal with an add-on cancelled out of an order, the rest paid.
    const dealGone = await f.send('Cashier', f.takeaway([DEAL(), mango()], '2450.00'));
    await cancel(dealGone.id, { scope: 'LINES', lines: [{ line_id: dealGone.lines.find((l: Json) => l.kind === 'DEAL').id, quantity: 1 }], reason: 'Wrong item', expected_amount: '2150' });
    await f.payLater('Cashier', dealGone.id, f.payment('300.00', [f.cash('300.00')]));
    // Past the guard: the API refuses a tax change while riders are out with unpaid orders.
    await asOwner(`UPDATE pos_setting SET tax_mode = 'EXCLUSIVE', tax_rate = 16, tax_label = 'GST' WHERE branch_id = 'branch-main'`, []);
    await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 1, '100.00')], '100.00'), f.payment('116.00', [f.cash('116.00')]));
    const card = await f.paid('Manager', f.takeaway([mango()], '300.00', m.counter3), f.payment('348.00', [f.card('348.00', 'B2')]));
    await post('Manager', `/api/pos/bills/${card.bill.id}/refunds`, { parts: [{ payment_id: await partOf(card.bill.id, 'CARD'), amount: '48' }], reason: 'Late', expected_refundable: '348' });
    await extra.endOfDay2?.(m, methods);
    await closeDay(1);

    /* ----- day 3, open ----- */
    days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier', m.counter, '1000');
    await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 2, '200.00')], '200.00'), f.payment('232.00', [f.cash('232.00')]));
    await f.send('Cashier', f.takeaway([mango()], '300.00'));
    return { m, methods, customer };
  }

  return { h, f, DATES, today, days, get, post, asOwner, closeDay, seed };
}
