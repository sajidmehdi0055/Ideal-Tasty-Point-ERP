import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ActivityLogRow, IdsByEntity, NamesByEntity } from '../../src/activity/domain/activity-types.js';
import { accessOf, ENTITY_CODES, SEARCH_CODES } from '../../src/activity/domain/access.js';
import { FIELD_MAP } from '../../src/activity/domain/field-map.js';
import { activityCsv, changeText, present } from '../../src/activity/domain/present.js';
import { addQty, dateText, HIDDEN_CHANGED, NAME_MISSING, qtyText } from '../../src/activity/domain/row-view.js';
import { activityQuerySchema, countsQuerySchema, numberSearch, orderTrailQuerySchema, rangeOf } from '../../src/activity/domain/schemas.js';
import { isKnownPermission } from '../../src/identity/domain/permissions.js';
import { formatRs, groupedRupees } from '../../src/platform/text/money.js';

/** Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 5, 7, 9): the field map, the sentences, the queries and the CSV, without a database. */
const ACTOR = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NAMES: Record<string, Record<string, Record<string, string | null>>> = {
  person: { [ACTOR]: { name: 'Cashier 1' }, [OTHER]: { name: 'Manager' } },
  order_line: { [id(10)]: { name: 'Zinger Burger' }, [id(11)]: { name: 'Pepsi' } },
  size: { [id(12)]: { name: 'Chicken Tikka Pizza Large' } }, price_group: { [id(13)]: { name: 'Delivery' } },
  item: { [id(14)]: { name: 'Chicken', unit: 'kg' } }, uom: { [id(15)]: { name: 'kg' } }, adjustment_reason: { [id(16)]: { name: 'Kharab hua' } },
  location: { [id(17)]: { name: 'Main store' } }, shift: { [id(18)]: { name: 'Counter 1', cashier: 'Cashier 2' } },
  day: { [id(19)]: { name: '2026-12-29', shifts: '4', expected: '86450.00', counted: '86300.00', difference: '-150.00' } },
  permission: { 'pos.discount.approve': { name: 'Discount manzoor karna' } }, purchase_order: { [id(20)]: { name: 'PO-000215' } }, supplier: { [id(21)]: { name: 'Al-Rehman' } },
  recipe: { [id(22)]: { name: null, size_id: id(12), addon_id: null } }, customer: { [id(23)]: { name: 'Ahmed' } },
  supplier_cheque: { [id(24)]: { name: 'SP-000012', of: 'supplier payment', reference: 'CHQ-1', amount: '2000.00' }, [id(25)]: { name: 'GR-000007', of: 'purchase', reference: null, amount: '150.00' } },
};
const load = async (ids: IdsByEntity): Promise<NamesByEntity> =>
  Object.fromEntries(Object.entries(ids).map(([entity, list]) => [entity, new Map(list.flatMap(one => (NAMES[entity]?.[one] ? [[one, NAMES[entity][one]] as const] : [])))]));
const row = (entity_type: string, action: string, after_data: unknown, more: Partial<ActivityLogRow> = {}): ActivityLogRow => ({
  source: 'pos_money_audit', id: id(99), at: '2026-12-30T10:36:00.000000Z', at_text: '2026-12-30 10:36:00+00', section: 'ORDERS', kind: 'CHANGE', important: true,
  actor_id: ACTOR, actor_role: 'CASHIER', entity_type, action, entity_id: null, before_data: null, after_data, ip: null, ...more,
});
const one = async (...args: Parameters<typeof row>) => (await present([row(...args)], load))[0]!;
const lines = async (...args: Parameters<typeof row>) => (await one(...args)).changes.map(changeText);

describe('the sentences of Khaas kaam, as drawn', () => {
  it('cancel: the cancelled quantity and amount, who allowed it', async () => {
    const answer = await one('CANCELLATION', 'CANCEL', {
      order_id: id(1), order_number: 1042, scope: 'LINES', amount: '650.00', reason: 'Customer ne mana kiya', requested_by: ACTOR, approved_by: OTHER, refund_number: null,
      lines: [{ kind: 'ITEM', line_id: id(10), quantity: 1, amount: '650.00', stage: 'BEFORE_READY' }],
    }, { kind: 'CANCEL' });
    expect(answer).toMatchObject({ who: { id: ACTOR, name: 'Cashier 1', role: 'CASHIER' }, text: 'ne order #1042 se 1 × Zinger Burger cancel kiya', where: 'Manager ne ijazat di', order_number: '1042' });
    expect(answer.changes.map(changeText)).toEqual(['Cancel: 1 × Zinger Burger', 'Wajah: Customer ne mana kiya', 'Cancel ki raqam: Rs 650']);
  });

  it('cancel of several items and of the whole order; the parts of a deal are not counted', async () => {
    const item = (line: string, kind = 'ITEM') => ({ kind, line_id: line, quantity: 2, amount: '1.00' });
    const after = { order_number: 7, scope: 'LINES', amount: '2.00', lines: [item(id(10)), item(id(11)), item(id(12), 'DEAL_PART')] };
    expect((await one('CANCELLATION', 'CANCEL', after)).text).toBe('ne order #7 se 2 items cancel kiye');
    expect((await one('CANCELLATION', 'CANCEL', { ...after, scope: 'ORDER' })).text).toBe('ne poora order #7 cancel kiya');
  });

  it('a rider receipt: slip, received and method where he brought less, else the amount alone (Mahir 11.3)', async () => {
    const line = (order_number: number, received: string, more = {}) => ({ order_number, amount: '1150.00', received, method_kind: 'CARD', ...more });
    const after = { receipt_number: 4, rider_id: null, orders_total: '3310.00', change_total: '0.00', lines: [line(1, '1080.00', { method_name: 'HBL Card' }), line(2, '1080.00'), line(3, '1150.00', { method_kind: 'CASH' })] };
    expect(await lines('RIDER_RECEIPT', 'RECEIVE', after)).toEqual(expect.arrayContaining(['Order #1: Slip Rs 1,150, liye Rs 1,080, HBL Card',
      'Order #2: Slip Rs 1,150, liye Rs 1,080, Card', 'Order #3: Rs 1,150']));
  });

  it('the rider\'s return (UI Counter 8) is not "badla"; its time, and the order when it was one', async () => {
    const after = { returned_at: '2026-12-30T09:32:00.000Z', slip_id: null, orders: [{ handover_id: id(40), order_id: id(1), order_number: 1042 }] };
    expect(await one('RIDER', 'UPDATE', after)).toMatchObject({ text: expect.stringMatching(/^ne rider .*ki wapsi likhi$/), order_number: '1042' });
    expect(await lines('RIDER', 'UPDATE', after)).toEqual([expect.stringMatching(/^Kab: /)]);
    expect((await one('RIDER', 'UPDATE', { note: 'x' }, { before_data: { note: null } })).text).toMatch(/ badla$/);
  });

  it('discount: given, approved from a list, or with a password at the counter', async () => {
    const after = { order_number: 1039, amount: '200.00', kind: 'AMOUNT', value: '200.00', line_id: null, reason: 'Regular customer' };
    expect(await one('DISCOUNT', 'APPLY', { ...after, requested_by: ACTOR, approved_by: null })).toMatchObject({ text: 'ne order #1039 par Rs 200 ka discount diya', where: null });
    expect(await one('DISCOUNT', 'APPLY', { ...after, requested_by: OTHER, approved_by: ACTOR })).toMatchObject({ text: 'ne order #1039 par Rs 200 ka discount manzoor kiya', where: 'Manager ne manga' });
    expect(await one('DISCOUNT', 'APPLY', { ...after, requested_by: ACTOR, approved_by: OTHER, approved_at_counter: true })).toMatchObject({ where: 'Manager ne password diya' });
    expect(await lines('DISCOUNT', 'APPLY', { ...after, kind: 'PERCENT', value: '10.00' })).toEqual(['Discount: Rs 200', 'Percent: 10%', 'Wajah: Regular customer']);
  });

  it('Due orders (UI Counter 7): put in and taken out, without the rider it left or the customer', async () => {
    const after = { order_id: id(1), order_number: 1039, customer_name: 'Farhan Ali', customer_phone: '(hidden)', amount_due: '330.00', from_rider: { id: id(40), name: 'Imran' } };
    expect(await one('DUE_ORDER', 'CREATE', after)).toMatchObject({ text: 'ne order #1039 Due mein dala, Rs 330' });
    expect(await lines('DUE_ORDER', 'CREATE', after)).toEqual(['Lene hain: Rs 330']);
    expect(await one('DUE_ORDER', 'UPDATE', { in_due: false, order_id: id(1), order_number: 1039 }, { before_data: { in_due: true } })).toMatchObject({ text: 'ne order #1039 Due se nikala' });
  });

  it('price change: one row per save, the price group or "Qeemat", the item when there are several', async () => {
    const before = [{ target: 'SIZE', id: id(12), price: '1350.00' }];
    const after = [{ target: 'SIZE', id: id(12), price: '1450.00' }];
    expect(await one('PRICES', 'PRICE_CHANGE', after, { before_data: before })).toMatchObject({
      text: 'ne Chicken Tikka Pizza Large ki qeemat badli', changes: [{ label: 'Qeemat', kind: 'rs', before: 'Rs 1,350', after: 'Rs 1,450' }],
    });
    const group = { target: 'GROUP_PRICE', id: id(30), group_id: id(13), size_id: id(12) };
    expect(await lines('PRICES', 'PRICE_CHANGE', [{ ...group, price: null }], { before_data: [{ ...group, price: '1500.00' }] })).toEqual(['Delivery: Rs 1,500 → Koi nahi']);
  });

  it('stock adjustment: before and after from the balance; without a balance only the change', async () => {
    const line = { item_id: id(14), base_uom_id: id(15), direction: 'DOWN', quantity_base: '1.500000', reason_id: id(16), note: null, balance_after: '40.500000' };
    const after = { adjustment_number: 3, location_id: id(17), line_count: 1, reason: null, requested_by: ACTOR, lines: [line] };
    expect(await one('STOCK_ADJUSTMENT', 'APPROVED', after)).toMatchObject({ text: 'ne Chicken ka stock adjust kiya', where: 'Main store' });
    expect(await lines('STOCK_ADJUSTMENT', 'APPROVED', after)).toEqual(['Chicken: 42 kg → 40.5 kg', 'Wajah: Kharab hua']);
    expect(await one('STOCK_ADJUSTMENT', 'APPROVED', { ...after, requested_by: OTHER })).toMatchObject({ text: 'ne Chicken ki stock adjustment manzoor ki', where: 'Main store, Manager ne likha' });
    expect(await lines('STOCK_MOVEMENT', 'ADJUSTMENT', { item_id: id(14), location_id: id(17), quantity_delta: '-2.000000', reason: 'Purana' })).toEqual(['Stock: 2 kg kam', 'Wajah: Purana']);
  });

  it('permission change of a role and of a person: the words of the catalog', async () => {
    const users = { section: 'USERS' as const, source: 'identity_audit' };
    expect(await one('LOGIN', 'PERMISSIONS_CHANGED', { scope: 'ROLE', role: 'MANAGER', added: ['pos.discount.approve'], removed: [] }, users)).toMatchObject({
      text: 'ne Manager role ki ijazat badli', where: 'Roles and permissions', changes: [{ label: 'Discount manzoor karna', before: 'Nahi', after: 'Haan' }],
    });
    expect(await one('LOGIN', 'PERMISSIONS_CHANGED', { scope: 'USER', added: [{ code: 'pos.discount.approve', effect: 'DENY' }], removed: [] }, { ...users, entity_id: OTHER }))
      .toMatchObject({ text: 'ne Manager ki ijazat badli', changes: [{ before: 'Role ke mutabiq', after: 'Nahi' }] });
  });

  it('logins: wrong password, locked, and an unknown name that is never shown', async () => {
    const users = { section: 'USERS' as const, source: 'identity_audit', entity_id: ACTOR, ip: '192.168.1.5' };
    expect(await one('LOGIN', 'LOGIN_FAILED', { reason: 'WRONG_PASSWORD', source: 'login' }, users)).toMatchObject({ text: 'ka password ghalat dala gaya', ip: '192.168.1.5' });
    expect(await one('LOGIN', 'ACCOUNT_LOCKED', { failed_attempts: 5 }, users)).toMatchObject({ text: 'ka login ghalat password se band hua' });
    expect(await one('LOGIN', 'LOGIN_FAILED', { reason: 'UNKNOWN' }, { ...users, actor_id: null, actor_role: null, entity_id: null })).toMatchObject({ who: null, text: 'Na-maloom naam se login ki koshish' });
  });

  it('day close: the closed shifts of the day together', async () => {
    const answer = await one('DAY', 'DAY_CLOSE', { business_date: '2026-12-29', order_count: 80, status: 'CLOSED' }, { entity_id: id(19), before_data: { order_count: 80 } });
    expect(answer).toMatchObject({ text: 'ne din band kiya, 29 Dec 2026', where: '4 shift, Rs 150 cash kam' });
    expect(answer.changes.map(changeText)).toEqual(['Cash hona chahiye: Rs 86,450', 'Cash mila: Rs 86,300', 'Farq: Rs 150 kam', 'Orders: 80']);
  });

  it('other drawn rows: order, receipt, shift; a recipe named by its menu size', async () => {
    expect(await one('ORDER', 'CREATE', { order_number: 1041, items_total: '2300.00', order_type: 'TAKEAWAY', counter: { id: id(1), name: 'Counter 1' }, lines: [] }))
      .toMatchObject({ text: 'ne order #1041 banaya, Rs 2,300', where: 'Counter 1' });
    expect(await one('GOODS_RECEIPT', 'CREATE', { purchase_order_id: id(20), location_id: id(17), supplier_id: id(21), lines: [], bill: { bill_total: '38400.00' } }))
      .toMatchObject({ text: 'ne purchase PO-000215 receive ki', where: 'Main store, Al-Rehman' });
    expect(await one('SHIFT', 'CLOSE', { own_shift: false, expected_cash: '100.00', counted_cash: '90.00', cash_difference: '-10.00' }, { entity_id: id(18) }))
      .toMatchObject({ text: 'ne Cashier 2 ki shift band ki', where: 'Counter 1' });
    expect((await one('RECIPE', 'APPROVE', { decision_note: null }, { entity_id: id(22) })).text).toBe('ne Chicken Tikka Pizza Large ki recipe ki tabdeeli manzoor ki');
  });
});

describe('what may leave the server (contract 5)', () => {
  it('an unknown action gives a general sentence and no field; a key outside the map is dropped', async () => {
    expect(await one('ROCKET', 'LAUNCH', { secret: 'x', amount: '5.00' })).toMatchObject({ text: 'ne ek kaam kiya', where: null, changes: [], more_changes: 0 });
    const answer = await one('BILL', 'PAY', {
      order_id: id(1), bill_number: 5, total: '10.00', surprise: 'SECRET-1', parts: [{ method_name: 'Card', amount: '10.00', reference: 'SECRET-2', customer_id: id(23) }], shift_id: id(18),
    });
    expect(JSON.stringify(answer)).not.toMatch(/SECRET/);
    expect(answer.changes.map(changeText)).toEqual(['Bill: #5', 'Total: Rs 10', 'Card: Rs 10']);
  });

  it('a hidden value: only that it changed; nothing on a new record; not guessed in a whole row', async () => {
    const customer = { entity_id: id(23), section: 'CUSTOMERS' as const };
    expect((await one('CUSTOMER', 'UPDATE', { phone: '(hidden)', balance: '0.00' }, { ...customer, before_data: { phone: '(hidden)' } })).changes)
      .toEqual([{ label: 'Phone', kind: 'hidden', before: null, after: HIDDEN_CHANGED }]);
    expect(await lines('CUSTOMER', 'CREATE', { name: 'Ahmed', phone: '(hidden)', email: null }, customer)).toEqual([]);
    const supplier = (contact: unknown) => ({ name: 'Al-Rehman', contact, type: 'CASH', active: true });
    expect(await lines('SUPPLIER', 'UPDATE', supplier('(hidden)'), { before_data: supplier('(hidden)') })).toEqual([]);
    expect(await lines('SUPPLIER', 'UPDATE', supplier('(hidden)'), { before_data: supplier(null) })).toEqual(['Contact: Badla gaya']);
    const item = { source: 'inventory_audit', section: 'STOCK' as const };
    expect(await lines('ITEM', 'UPDATE', { item_name: 'Rice', default_price: '9.000000' }, { ...item, before_data: { item_name: 'Rice', default_price: '7.000000' } })).toEqual(['Default qeemat: Badla gaya']);
  });

  it('no cost of a recipe, batch or wastage; a count shows no quantity before it is posted', async () => {
    const stock = { section: 'STOCK' as const, source: 'production_audit' };
    const batch = await one('PRODUCTION', 'FINALIZE', {
      batch_number: 'PB-000001', location_id: id(17), costs: { total_cost: '777.00' }, outputs: [{ item_id: id(14), quantity_base: '5', cost: '777.00', unit_cost: '777' }], lines: [],
    }, stock);
    expect(JSON.stringify(batch)).not.toMatch(/777/);
    const count = { count_number: 'CNT-000001', count_type: 'DAILY', location_name: 'Main store', lines: [{ id: id(40), item_id: id(14), counted_quantity: '777', book_at_count: '778' }] };
    for (const action of ['START', 'SUBMIT', 'SEND_BACK', 'CANCEL']) expect(JSON.stringify(await one('STOCK_COUNT', action, count, { ...stock, before_data: count }))).not.toMatch(/77[78]/);
    const results = [{ stock_count_line_id: id(40), difference_quantity: '-2.000000', difference_value: '-777.00', unit_cost: '777', adjustment_movement_id: id(41) }];
    const posted = await one('STOCK_COUNT', 'FINALISE', { ...count, results }, { ...stock, before_data: count });
    expect(posted.changes.map(changeText)).toEqual(['Qism: Rozana', 'Kitne items: 1', 'Chicken: 2 kg kam']);
  });

  it('a list shows 20 lines and counts the rest; a missing name says so', async () => {
    const many = Array.from({ length: 27 }, (_, n) => ({ kind: 'ITEM', size_id: id(500 + n), quantity: 1 }));
    const answer = await one('ORDER', 'ADD_LINES', { items_total: '2.00', lines: many }, { entity_id: id(1), before_data: { items_total: '1.00' } });
    expect(answer.changes).toHaveLength(21);
    expect(answer.more_changes).toBe(7);
    expect(answer.changes[1]).toEqual({ label: NAME_MISSING, kind: 'qty', before: null, after: '1' });
    expect(answer.order_number).toBeUndefined();
  });

  it('whole lines are shown and the lines left out are counted, however many fields a line has', async () => {
    const line = (n: number, reason: boolean) => ({ item_id: id(14), base_uom_id: id(15), direction: 'UP', quantity_base: '1', reason_id: reason ? id(16) : null, note: null, balance_after: String(n + 1) });
    const adjusted = (lines: unknown[]) => one('STOCK_ADJUSTMENT', 'APPROVED', { adjustment_number: 1, location_id: id(17), line_count: lines.length, reason: null, requested_by: ACTOR, lines });
    const all = await adjusted(Array.from({ length: 25 }, (_, n) => line(n, true)));
    expect([all.changes.length, all.more_changes, all.text]).toEqual([20, 15, 'ne 25 items ka stock adjust kiya']);
    // A line of two fields is never cut in the middle.
    const mixed = await adjusted(Array.from({ length: 25 }, (_, n) => line(n, n > 0)));
    expect([mixed.changes.length, mixed.more_changes]).toEqual([19, 15]);
    const parts = (count: number) => [{ id: id(1), label: 'Pizza', quantity: 1, options: Array.from({ length: count }, (_, n) => ({ id: id(600 + n), item_name: `Pizza ${n}`, size_name: '', extra_price: '0.00' })) }];
    const deal = await one('ITEM', 'UPDATE', { deal_parts: parts(41) }, { before_data: { deal_parts: parts(40) }, section: 'MENU' });
    expect(deal.changes.map(changeText)).toEqual([expect.stringMatching(/Pizza 9, aur 30 → 1 × Pizza 0, .*Pizza 9, aur 31$/)]);
  });

  it('every entry can be written from an empty row without failing or showing a raw object', async () => {
    for (const key of FIELD_MAP.keys()) {
      const [entity = '', action = ''] = key.split(' ');
      const source = entity === 'STOCK_ITEM' ? 'inventory_audit' : 'x';
      const answer = await one(entity.replace('STOCK_ITEM', 'ITEM'), action, {}, { source, entity_id: id(77) });
      expect({ key, bad: /undefined|\[object/.test(JSON.stringify(answer)) }).toEqual({ key, bad: false });
    }
  });

  it('no sentence, place or field of any entry has the word null or undefined, whatever the row lacks', async () => {
    const words = (answer: Awaited<ReturnType<typeof one>>) => [answer.text, answer.where, ...answer.changes.flatMap(change => [change.label, change.before, change.after])].filter(word => word !== null);
    for (const key of [...FIELD_MAP.keys(), 'ROCKET LAUNCH']) {
      const [entity = '', action = ''] = key.split(' ');
      const more = { source: entity === 'STOCK_ITEM' ? 'inventory_audit' : 'x', actor_id: null, actor_role: null };
      for (const [after, before, entity_id] of [[{}, null, null], [{}, {}, null], [{}, {}, id(77)], [null, null, null]] as const) {
        const answer = await one(entity.replace('STOCK_ITEM', 'ITEM'), action, after, { ...more, before_data: before, entity_id });
        expect({ key, bad: words(answer).filter(word => /null|undefined/i.test(word)) }).toEqual({ key, bad: [] });
      }
    }
  });

  it('a cheque: its payment or purchase, number and amount; what is not recorded is left out, one that is not found says so', async () => {
    const event = (more: object) => ({ outcome: 'CLEARED', reason: null, payment_id: null, purchase_bill_id: null, payment_part_id: null, supplier_id: id(21), ...more });
    const text = async (action: string, more: object) => (await one('SUPPLIER_LEDGER', action, event(more), { section: 'PURCHASES' })).text;
    expect(await text('CHEQUE_CLEAR', { payment_part_id: id(24) })).toBe('ne supplier payment SP-000012 ka cheque CHQ-1 (Rs 2,000) clear likha');
    expect(await text('CHEQUE_BOUNCE', { purchase_bill_id: id(25) })).toBe('ne purchase GR-000007 ka cheque (Rs 150) bounce likha');
    expect(await text('CHEQUE_CLEAR', { payment_id: id(26) })).toBe(`ne cheque ${NAME_MISSING} clear likha`);
  });

  it('birthday and special days say only that they changed; "Rabta na karein" says Haan or Nahi', async () => {
    const customer = (after: object, before: object) => lines('CUSTOMER', 'UPDATE', after, { entity_id: id(23), section: 'CUSTOMERS', before_data: before });
    expect(await customer({ birthday: '(hidden)', special_days: '(hidden)' }, { birthday: null, special_days: '(hidden)' })).toEqual(['Salgirah: Badla gaya', 'Khaas din: Badla gaya']);
    expect(await customer({ birthday: null, date_of_birth: '(hidden)' }, { birthday: '(hidden)', date_of_birth: null })).toEqual(['Salgirah: Badla gaya']);
    // Also when the database had not hidden them.
    expect(JSON.stringify(await customer({ birthday: '02-29', special_days: [{ name: 'Shaadi', day: '07-19' }] }, { birthday: '03-01', special_days: [] }))).not.toMatch(/02-29|03-01|Shaadi|07-19/);
    expect(await customer({ no_contact_via: 'PAGE', no_contact_by: ACTOR }, { no_contact_via: null, no_contact_by: null })).toEqual(['Rabta na karein: Nahi → Haan']);
    expect(await customer({ no_contact_via: null, no_contact_by: null }, { no_contact_via: 'CALL', no_contact_by: ACTOR })).toEqual(['Rabta na karein: Haan → Nahi']);
    expect(await customer({ city: 'Lahore' }, { city: null })).toEqual(['Shehar: Lahore']);
  });
});

describe('who may see which rows (contract 6)', () => {
  it('every entity of the field map has its codes in one section, and every code is a real one', () => {
    const entities = Object.values(ENTITY_CODES).flatMap(Object.keys);
    const known = new Set(entities.map(key => key.split(':')[0]));
    // ITEM is the menu's and the stock's.
    expect([...new Set([...FIELD_MAP.keys()].map(key => key.split(' ')[0]!.replace('STOCK_ITEM', 'ITEM')))].filter(entity => !known.has(entity))).toEqual([]);
    expect(ENTITY_CODES.MENU.ITEM).toBeDefined();
    expect(ENTITY_CODES.STOCK.ITEM).toBeDefined();
    for (const key of entities.filter(entity => entity.includes(':'))) expect(FIELD_MAP.has(key.replace(':', ' '))).toBe(true);
    expect(Object.values(ENTITY_CODES).flatMap(Object.values).flat(2).filter(code => !isKnownPermission(code as string))).toEqual([]);
    expect(Object.values(SEARCH_CODES).flat(2).filter(code => !isKnownPermission(code as string))).toEqual([]);
    // Every kind that a module's search answers with is judged here.
    const kinds = ['pos', 'inventory'].flatMap(name => [...readFileSync(`src/${name}/application/activity-read-contract.ts`, 'utf8').split('export async function idsFor')[1]!.matchAll(/, '([a-z_]+)' FROM/g)].map(x => x[1]!));
    expect(kinds.length).toBeGreaterThan(10);
    expect([...new Set(kinds)].filter(kind => !(kind in SEARCH_CODES))).toEqual([]);
    const tables = [...readFileSync('src/inventory/application/activity-read-contract.ts', 'utf8').matchAll(/as(?:Text|Number)\('[A-Z]+', '([a-z_]+)'/g)].map(x => x[1]!);
    expect(tables.length).toBeGreaterThan(8);
    expect(tables.filter(kind => !(kind in SEARCH_CODES))).toEqual([]);
  });

  it('all codes: nothing is hidden; one code less hides what it guards and no more', () => {
    expect(accessOf(() => true)).toMatchObject({ hidden: null });
    const without = (...codes: string[]) => accessOf(code => !codes.includes(code)).hidden;
    const unsearched = (...codes: string[]) => accessOf(code => !codes.includes(code)).unsearched;
    expect(without('complaint.view')).toEqual(['CUSTOMERS:COMPLAINT']);
    expect(without('booking.view')).toEqual(['CUSTOMERS:BOOKING']);
    for (const code of ['crm.followup.view', 'crm.followup.manage']) expect(without(code)).toEqual(['CUSTOMERS:FOLLOW_UP_CALL']);
    expect(unsearched('crm.followup.manage')).toEqual(['follow_up_call']);
    expect(without('count.finalise')).toEqual(['STOCK:STOCK_COUNT:FINALISE']);
    expect(without('recipe.view')).toEqual(['STOCK:RECIPE', 'STOCK:RECIPE_GROUP']);
    expect(without('supplier.balance.view')).toEqual(['PURCHASES:SUPPLIER_LEDGER:OPENING_SET', 'PURCHASES:SUPPLIER_LEDGER:OPENING_CORRECT']);
    expect(unsearched()).toEqual([]);
    expect(unsearched('customer.view')).toEqual(['credit_request', 'complaint', 'follow_up_call', 'customer']);
    expect(unsearched('po.view')).toEqual([]);
    expect(unsearched('po.view', 'receipt.view')).toEqual(['purchase_order', 'purchase_bill', 'purchase_return']);
    // One of two codes is enough where the module's own screen asks for either.
    expect(without('stock.adjust.request')).toBeNull();
    expect(without('stock.adjust', 'stock.adjust.request')).toEqual(['STOCK:STOCK_ADJUSTMENT', 'STOCK:ADJUSTMENT_REASON']);
    expect(accessOf(code => code === 'menu.view').sections).toEqual([]);
  });
});

describe('values, queries and the CSV', () => {
  it('writes Rs, quantities and times as the screens do', () => {
    expect([formatRs('1350.00'), formatRs('80.50'), formatRs('-50.00'), formatRs('9000.000000'), groupedRupees('1234567.5')]).toEqual(['Rs 1,350', 'Rs 80.50', 'Rs -50', 'Rs 9,000', '1,234,567.50']);
    expect([qtyText('42.500000', 'kg'), qtyText('100'), qtyText('x')]).toEqual(['42.5 kg', '100', null]);
    expect([addQty('40.5', '1.5', 1), addQty('1', '2.5', -1), addQty(null, '1', 1)]).toEqual(['42.000000', '-1.500000', null]);
    expect([dateText('2026-12-30T10:36:00Z'), dateText('2026-12-30'), dateText('x')]).toEqual(['30 Dec 2026, 3:36 PM', '30 Dec 2026', null]);
  });

  it('a number is a document number, with or without its prefix; anything else is a name', () => {
    expect([numberSearch('1042'), numberSearch('#1042'), numberSearch('po-000215')]).toEqual([{ prefix: null, digits: '1042' }, { prefix: null, digits: '1042' }, { prefix: 'PO', digits: '215' }]);
    expect([numberSearch('7up'), numberSearch('Ahmed'), numberSearch('1234567890123456')]).toEqual([null, null, null]);
  });

  it('strict queries: 50 by default and 100 at most, both dates or none, 31 days, no unknown key', () => {
    expect(activityQuerySchema.parse({})).toEqual({ section: 'important', limit: 50 });
    const bad = [{ limit: '101' }, { branch_id: 'x' }, { from: '2026-12-01T00:00:00Z' }, { from: '2026-11-01T00:00:00Z', to: '2026-12-30T00:00:00Z' }, { kind: 'OTHER' }, { section: 'LOGINS' }, { person: 'x' }, { cursor: 'x' }];
    for (const query of bad) expect({ query, ok: activityQuerySchema.safeParse(query).success }).toEqual({ query, ok: false });
    expect(countsQuerySchema.safeParse({ search: 'x' }).success).toBe(false);
    for (const number of ['', 'x', '1'.repeat(16), '-1']) expect(orderTrailQuerySchema.safeParse({ number }).success).toBe(false);
    // Today is the calendar day of Karachi: 1:30 at night there is still the evening before in UTC.
    expect(rangeOf({}, new Date('2026-12-29T20:30:00Z'))).toEqual({ from: '2026-12-29T19:00:00.000Z', to: '2026-12-30T19:00:00.000Z' });
  });

  it('CSV: the sentence and fields of the screen, the formula guard, the IP only when asked for', async () => {
    const answer = await present([row('DISCOUNT', 'REMOVE', { order_number: 9, remove_reason: '=1+1' }, { before_data: { amount: '50.00' }, ip: '10.0.0.1' }),
      row('SUPPLIER', 'CREATE', { name: '=cmd' }, { actor_id: null, section: 'PURCHASES' })], load);
    const [header, first, second] = activityCsv(answer, false).replace('\ufeff', '').split('\r\n');
    expect(header).toBe('Time,Who,Role,Section,Kind,What,Where,Details');
    expect(first).toBe('2026-12-30 15:36:00,Cashier 1,Cashier,Orders and bills,Badla,ne order #9 se discount hataya,,Discount: Rs 50 →; Wajah: =1+1');
    expect(second).toContain(',Purchases,Badla,ne naya supplier =cmd banaya,');
    const guarded = activityCsv([{ ...answer[0]!, where: '=HYPERLINK("x")', who: { id: ACTOR, name: '+Ali', role: null } }], true);
    expect(guarded).toContain(`'+Ali`);
    expect(guarded).toContain(`"'=HYPERLINK(""x"")"`);
    expect(guarded.split('\r\n')[0]).toMatch(/,Details,IP$/);
  });
});
