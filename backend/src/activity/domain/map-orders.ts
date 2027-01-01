import type { Change, Json } from './activity-types.js';
import {
  created, date, dateText, hidden, isObject, NAME_MISSING, named, qty, qtyText, rowsOf, rs, rsText, scalar, txt, words, yesNo, type ActionEntry, type DerivedField, type EachField, type ListField, type RowView,
} from './row-view.js';
import { APPROVAL_WORDS, ORDER_TYPE_WORDS, PAY_KIND_WORDS, TAX_GROUP_WORDS, TAX_MODE_WORDS } from './words.js';

/** Mahir 11.1: "Orders and bills" and "Shift and day close" (pos_order_audit, pos_money_audit), from the values these rows really hold. */
const ofSelf = (x: RowView) => x.text('order_number') ?? x.self('order');
const ofOrderId = (x: RowView) => x.text('order_number') ?? x.name('order', x.after('order_id'));
const ofBill = (x: RowView) => x.self('bill', 'order_number');
/** "#15240", with its mark as printed "ITP-15240" (Mahir 11.3; `label` is built by POS). */
const billNo = (number: string | null, label: string | null) => (label === null || label === number ? `#${number ?? NAME_MISSING}` : label);
const billOf: DerivedField = { derive: x => [{ label: 'Bill', kind: 'text', before: null, after: billNo(x.text('bill_number'), x.text('bill_label')) }] };
const ofRequest = (x: RowView) => x.info('approval', x.row.entity_id)?.order_number ?? null;
const counterOf = (x: RowView) => x.name('shift', x.after('shift_id'));

/** A line that is a part of a deal has no amount of its own; the deal's line stands for it. */
const notPart = (line: Json) => line.kind !== 'DEAL_PART';
const lines: ListField = {
  list: 'lines', kind: 'qty', keep: notPart, label: (line, x) => x.name('size', line.size_id) ?? 'Item', value: line => qtyText(line.quantity),
};
const payParts = (value: 'method_name' | 'payout_kind' = 'method_name'): ListField => ({
  list: 'parts', kind: 'rs', value: line => rsText(line.amount),
  label: line => (value === 'payout_kind' ? PAY_KIND_WORDS[String(line.payout_kind)] : null) ?? scalar(line.method_name) ?? 'Payment',
});
/** A refund that also cancelled items: its row names the cancellation, whose own row is left out (contract 3). */
const refundedItems: EachField = {
  each: x => (x.name('cancellation', x.after('cancellation_id')) ?? '').split('\n').filter(item => item !== '').map(item => ({ item })),
  show: line => [{ label: 'Cancel', kind: 'text', before: null, after: scalar(line.item) }],
};
const orderSums = (list: string): ListField => ({
  list, kind: 'rs', label: line => `Order #${scalar(line.order_number) ?? '?'}`, value: line => rsText(line.amount ?? line.amount_due),
});

/** Mahir 11.3: a rider can bring less than his slip says (paid by card at the digital rate). Then the line says all three. */
const receivedOrders: EachField = {
  each: x => rowsOf(x.after('lines')),
  show: line => {
    const [slip, received] = [rsText(line.amount), rsText(line.received ?? line.amount)];
    const label = `Order #${scalar(line.order_number) ?? '?'}`;
    if (slip === received) return [{ label, kind: 'rs', before: null, after: received }];
    const method = scalar(line.method_name) ?? PAY_KIND_WORDS[String(line.method_kind)];
    return [{ label, kind: 'text', before: null, after: [`Slip ${slip}`, `liye ${received}`, method].filter(Boolean).join(', ') }];
  },
};

/** Who asked and who allowed, when it was not the person of the row himself. */
export function approvalNote(x: RowView): string | null {
  const [asked, allowed] = [x.after('requested_by') ?? x.after('refunded_by'), x.after('approved_by')];
  if (scalar(allowed) !== null && !x.isActor(allowed)) {
    return `${x.person(allowed)} ne ${x.after('approved_at_counter') === true ? 'password diya' : 'ijazat di'}`;
  }
  return scalar(asked) !== null && !x.isActor(asked) ? `${x.person(asked)} ne manga` : null;
}
const decidedFor = (x: RowView) => scalar(x.after('requested_by')) !== null && x.isActor(x.after('approved_by')) && !x.isActor(x.after('requested_by'));

function cancelText(x: RowView): string {
  const order = `order #${ofOrderId(x)}`;
  if (x.after('scope') === 'ORDER') return `ne poora ${order} cancel kiya`;
  const cancelled = rowsOf(x.after('lines')).filter(notPart);
  const [only] = cancelled;
  if (cancelled.length === 1) return `ne ${order} se ${scalar(only!.quantity) ?? '?'} × ${x.name('order_line', only!.line_id)} cancel kiya`;
  return `ne ${order} se ${cancelled.length} items cancel kiye`;
}

function requestText(x: RowView): string {
  const amount = rsText(x.after('amount'));
  switch (x.after('kind')) {
    case 'DISCOUNT': return `ne order #${ofOrderId(x)} par ${amount ?? ''} discount ki ijazat mangi`.replace('  ', ' ');
    case 'CANCEL': return `ne order #${ofOrderId(x)} se cancel karne ki ijazat mangi`;
    case 'REFUND': return `ne order #${ofOrderId(x)} ke ${amount ?? 'paise'} wapas karne ki ijazat mangi`;
    default: return `ne ${x.name('customer', x.after('customer_id')) ?? 'customer'} ko blacklist karne ki ijazat mangi`;
  }
}
const requestOf = (x: RowView) => {
  const info = x.info('approval', x.row.entity_id);
  const kind = info?.kind ? APPROVAL_WORDS[info.kind] ?? '' : '';
  return `${kind} ki darkhwast #${x.self('approval')}`.trim();
};

const customerOfBill = named('customer_id', 'Customer', 'customer');
const areaName = txt('delivery_area.name', 'Area');

/** The day's closed shifts together (contract 9): nothing of it stands in the audit row itself. */
function dayCash(x: RowView): Change[] {
  const day = x.info('day', x.row.entity_id);
  if (!day || day.expected === null || day.expected === undefined) return [];
  return [
    { label: 'Cash hona chahiye', kind: 'rs', before: null, after: rsText(day.expected) },
    { label: 'Cash mila', kind: 'rs', before: null, after: rsText(day.counted) },
    { label: 'Farq', kind: 'rs', before: null, after: differenceText(day.difference) },
  ];
}
/** "Rs 150 kam", "Rs 20 zyada", "Barabar". */
export function differenceText(value: unknown): string | null {
  const text = scalar(value);
  if (text === null || rsText(text) === null) return null;
  if (/^-?0+(\.0+)?$/.test(text)) return 'Barabar';
  return text.startsWith('-') ? `${rsText(text.slice(1))} kam` : `${rsText(text)} zyada`;
}
function dayNote(x: RowView): string | null {
  const day = x.info('day', x.row.entity_id);
  if (!day || day.shifts === null || day.shifts === undefined) return null;
  const cash = differenceText(day.difference);
  return `${day.shifts} shift${cash === null ? '' : `, ${cash === 'Barabar' ? 'cash barabar' : cash.replace(/ (kam|zyada)$/, ' cash $1')}`}`;
}
const cashMove = (label: string): ActionEntry['fields'] => [
  rs('amount', label), txt('reason', 'Wajah'), txt('expense_head_name', 'Kharcha'), txt('handover_to_name', 'Kis ko diya'),
  rs('expected_cash', 'Drawer mein cash'),
];

/** Mahir 11.3: "Tax %" while one rate is in force before and after, else the two rates. */
const taxRates: DerivedField = {
  derive: x => {
    const sides = [x.b, x.a].map(side => (isObject(side.tax) ? side.tax : {})).map(tax => ({ cash: qtyText(tax.rate), digital: qtyText(tax.digital_rate ?? tax.rate) }));
    const [before, after] = sides as [typeof sides[number], typeof sides[number]];
    const change = (label: string, was: string | null, now: string | null): Change[] =>
      (was === now ? [] : [{ label, kind: 'qty', before: was, after: now }]);
    return sides.every(side => side.cash === side.digital) ? change('Tax %', before.cash, after.cash)
      : [...change('Cash rate %', before.cash, after.cash), ...change('Digital rate %', before.digital, after.digital)];
  },
};

export const ORDER_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'ORDER CREATE': {
    text: x => `ne order #${ofSelf(x)} banaya, ${x.rs('items_total')}`, where: x => x.text('counter.name'), order: ofSelf,
    fields: [
      words('order_type', 'Order type', ORDER_TYPE_WORDS), rs('items_total', 'Items ka total'), txt('table.name', 'Table'), txt('waiter.name', 'Waiter'),
      qty('covers', 'Log'), customerOfBill, areaName, rs('area_delivery_charge', 'Delivery charge'), lines,
    ],
  },
  'ORDER ADD_LINES': {
    text: x => `ne order #${ofSelf(x)} mein aur items dale`, order: ofSelf, fields: [rs('items_total', 'Items ka total'), lines],
  },
  'ORDER PRINT_UNPAID': { text: x => `ne order #${ofSelf(x)} ka bill print kiya`, order: ofSelf, fields: [rs('printed_total', 'Total')] },
  'ORDER DELIVERY_CHARGE': {
    text: x => `ne order #${ofSelf(x)} ka delivery charge badla`, where: x => x.text('area.name'), order: ofSelf,
    fields: [
      { derive: x => [{ label: 'Delivery charge', kind: 'rs', before: rsText(x.after('old_charge')), after: rsText(x.after('new_charge')) }] },
      txt('reason', 'Wajah'),
    ],
  },
  'ORDER DELIVERY_CORRECTION': {
    text: x => `ne order #${ofSelf(x)} ka area ya pata theek kiya`, order: ofSelf,
    fields: [
      { derive: x => (scalar(x.after('old_area.name')) === scalar(x.after('new_area.name')) ? []
        : [{ label: 'Area', kind: 'text', before: x.text('old_area.name'), after: x.text('new_area.name') }]) },
      { derive: x => (scalar(x.after('delivery_charge_before')) === scalar(x.after('delivery_charge_after')) ? []
        : [{ label: 'Delivery charge', kind: 'rs', before: rsText(x.after('delivery_charge_before')), after: rsText(x.after('delivery_charge_after')) }]) },
      txt('reason', 'Wajah'),
    ],
  },
  'ORDER DELIVERED': {
    text: x => `ne order #${ofSelf(x)} ko delivered kiya`, where: x => x.name('rider', x.after('rider_id')), order: ofSelf,
    fields: [named('rider_id', 'Rider', 'rider'), date('delivered_at', 'Kab')],
  },
  'SETTING UPDATE': {
    text: () => 'ne POS ki setting badli',
    fields: [
      qty('late_after_minutes', 'Kitni der baad late (minute)'), yesNo('car_service_enabled', 'Car service'), qty('delivery_limit_minutes', 'Delivery ki had (minute)'),
      txt('tax.label', 'Tax'), taxRates, words('tax.mode', 'Tax kahan', TAX_MODE_WORDS), txt('receipt_header', 'Receipt ke upar'),
      txt('receipt_footer', 'Receipt ke neeche'),
      txt('bill_mark', 'Bill ka nishan'), yesNo('tax_invoice.on', 'Tax invoice'), txt('tax_invoice.authority', 'Tax invoice par idara'),
      hidden('tax_invoice.registered_name', 'Tax invoice par naam'), hidden('tax_invoice.registration_no', 'Tax invoice par number'),
      // The limits of the customer lists (CRM-2), with the words of their page.
      qty('crm_new_days', 'Naye customer, din'), qty('crm_regular_days', 'Rozana wale, din'), qty('crm_regular_orders', 'Rozana wale, orders'),
      qty('crm_not_seen_days', 'Nahi aaye pehli list, din'), qty('crm_lost_days', 'Nahi aaye doosri list, din'), qty('crm_top_days', 'Zyada khareedne wale, din'),
      qty('crm_top_count', 'Zyada khareedne wale, tadaad'), qty('crm_complaint_days', 'Shikayat wale, din'),
    ],
  },
  'BILL PAY': {
    text: x => `ne order #${ofOrderId(x)} ki payment li, ${x.rs('total')}`, where: counterOf, order: ofOrderId,
    fields: [
      billOf, rs('total', 'Total'),
      { derive: x => nonZero('Discount', x.after('discount_total')) }, { derive: x => nonZero('Delivery charge', x.after('delivery_charge')) },
      { derive: x => nonZero('Tax', x.after('tax.amount')) }, payParts(),
    ],
  },
  'BILL REPRINT': {
    text: x => `ne bill ${billNo(x.self('bill'), x.info('bill', x.row.entity_id)?.label ?? null)} dobara print kiya`, order: ofBill,
    fields: [qty('reprint_no', 'Kitni dafa dobara')],
  },
  'DISCOUNT APPLY': {
    text: x => `ne order #${ofOrderId(x)} par ${x.rs('amount')} ka discount ${decidedFor(x) ? 'manzoor kiya' : 'diya'}`, where: approvalNote, order: ofOrderId,
    fields: [
      rs('amount', 'Discount'), { derive: x => (x.after('kind') === 'PERCENT' ? [{ label: 'Percent', kind: 'qty', before: null, after: `${qtyText(x.after('value'))}%` }] : []) },
      named('line_id', 'Item', 'order_line'), txt('reason', 'Wajah'),
    ],
  },
  'DISCOUNT REMOVE': {
    text: x => `ne order #${ofOrderId(x)} se discount hataya`, order: ofOrderId, fields: [rs('amount', 'Discount'), txt('remove_reason', 'Wajah')],
  },
  // UI Counter 7 (contract 7). The rider it left and the customer's name are not shown: this row needs no right to see riders or customers.
  'DUE_ORDER CREATE': {
    text: x => `ne order #${ofOrderId(x)} Due mein dala, ${x.rs('amount_due')}`, order: ofOrderId, fields: [rs('amount_due', 'Lene hain')],
  },
  'DUE_ORDER UPDATE': { text: x => `ne order #${ofOrderId(x)} Due se nikala`, order: ofOrderId, fields: [] },
  'CANCELLATION CANCEL': {
    text: cancelText, where: approvalNote, order: ofOrderId,
    fields: [
      { list: 'lines', kind: 'text', keep: notPart, label: () => 'Cancel', value: (line, x) => `${scalar(line.quantity) ?? '?'} × ${x.name('order_line', line.line_id)}` },
      txt('reason', 'Wajah'), // The value of the cancelled items as recorded; with a discount or tax the bill goes down by another amount.
      rs('amount', 'Cancel ki raqam'),
    ],
  },
  'REFUND REFUND': {
    text: x => `ne order #${ofOrderId(x)} ke ${x.rs('amount')} wapas kiye`, where: approvalNote, order: ofOrderId,
    fields: [
      rs('amount', 'Wapas'), refundedItems, billOf, txt('reason', 'Wajah'),
      payParts('payout_kind'),
    ],
  },
  'APPROVAL_REQUEST REQUEST': {
    text: requestText, order: x => (scalar(x.after('order_id')) === null ? null : ofOrderId(x)),
    fields: [rs('amount', 'Raqam'), txt('reason', 'Wajah'), rs('bill_total_before', 'Bill abhi'), rs('bill_total_after', 'Bill baad mein')],
  },
  'APPROVAL_REQUEST REJECT': { text: x => `ne ${requestOf(x)} radd ki`, order: ofRequest, fields: [txt('decision_note', 'Wajah')] },
  'APPROVAL_REQUEST WITHDRAW': { text: x => `ne ${requestOf(x)} wapas li`, order: ofRequest, fields: [txt('decision_note', 'Wajah')] },
  'RIDER CREATE': created('rider', [txt('note', 'Note'), yesNo('active', 'Chalu')]),
  'RIDER UPDATE': {
    // UI Counter 8: a row with `returned_at` is his return ("Rider wapas"), not a change of the rider.
    text: x => `ne rider ${x.self('rider')} ${x.after('returned_at') ? 'ki wapsi likhi' : 'badla'}`, partial: true, order: x => onlyOrder(x, 'orders'),
    fields: [date('returned_at', 'Kab'), txt('name', 'Naam'), hidden('phone', 'Phone'), txt('note', 'Note'), yesNo('active', 'Chalu')],
  },
  'RIDER_SLIP HANDOVER': {
    text: x => `ne rider ${x.text('rider.name')} ko ${ordersText(x)}`,
    where: x => `Parchi #${x.text('slip_number')}`, order: x => onlyOrder(x, 'orders'),
    fields: [rs('orders_due', 'Rider se lene hain'), { derive: x => nonZero('Change diya', x.after('change_amount')) }, orderSums('orders')],
  },
  'RIDER_RECEIPT RECEIVE': {
    text: x => `ne rider ${x.name('rider', x.after('rider_id'))} se ${x.rs('orders_total')} liye`, where: counterOf, order: x => onlyOrder(x, 'lines'),
    fields: [
      qty('receipt_number', 'Receipt number'), rs('orders_total', 'Orders ke paise'), { derive: x => nonZero('Change wapas', x.after('change_total')) }, txt('note', 'Note'),
      receivedOrders,
    ],
  },
  'RIDER_WRITEOFF WRITE_OFF': {
    text: x => `ne rider ${x.text('rider.name')} ka hisaab maaf kiya`, order: x => onlyOrder(x, 'handovers'),
    fields: [rs('orders_total', 'Orders ke paise'), { derive: x => nonZero('Change', x.after('change_total')) }, txt('reason', 'Wajah'), orderSums('handovers')],
  },
  'RIDER_DEBT_PAYMENT RECEIVE': {
    text: x => `ne rider ${x.name('rider', x.after('rider_id'))} ke udhaar ke ${x.rs('amount')} liye`, where: counterOf,
    fields: [rs('amount', 'Raqam'), { derive: x => [{ label: 'Baqi udhaar', kind: 'rs', before: rsText(x.before('debt')), after: rsText(x.after('debt_after')) }] }, txt('note', 'Note')],
  },
  'SPARE USE': {
    text: x => `ne bacha hua ${x.self('spare')} order #${ofOrderId(x)} mein diya`, order: ofOrderId, fields: [qty('quantity', 'Kitne')],
  },
  'SPARE WASTE': { text: x => `ne bacha hua ${x.self('spare')} zaya likha`, fields: [qty('wasted_quantity', 'Kitne'), txt('reason', 'Wajah')] },
  'DELIVERY_AREA CREATE': created('delivery area', [rs('delivery_charge', 'Delivery charge'), qty('return_minutes', 'Wapsi (minute)'), yesNo('active', 'Chalu')]),
  'DELIVERY_AREA UPDATE': {
    text: x => `ne delivery area ${x.self('delivery_area')} badla`, partial: true,
    fields: [txt('name', 'Naam'), txt('name_ur', 'Urdu naam'), rs('delivery_charge', 'Delivery charge'), qty('return_minutes', 'Wapsi (minute)'), qty('sort_order', 'Tarteeb'), yesNo('active', 'Chalu')],
  },
  'PAYMENT_METHOD CREATE': created('payment ka tareeqa', [words('kind', 'Qism', PAY_KIND_WORDS), yesNo('reference_required', 'Reference zaroori'), yesNo('active', 'Chalu')]),
  'PAYMENT_METHOD UPDATE': {
    text: x => `ne payment ka tareeqa ${x.self('payment_method')} badla`, partial: true,
    fields: [txt('name', 'Naam'), words('tax_group', 'Rate', TAX_GROUP_WORDS), hidden('account_no', 'Account number'), yesNo('reference_required', 'Reference zaroori'), qty('sort_order', 'Tarteeb'), yesNo('active', 'Chalu')],
  },
  'EXPENSE_HEAD CREATE': created('kharche ka naam', [yesNo('active', 'Chalu')]),
  'EXPENSE_HEAD UPDATE': {
    text: x => `ne kharche ka naam ${x.self('expense_head')} badla`, partial: true, fields: [txt('name', 'Naam'), qty('sort_order', 'Tarteeb'), yesNo('active', 'Chalu')],
  },
  'DAY DAY_START': { text: x => `ne din shuru kiya, ${dayOf(x)}`, fields: [] },
  'DAY DAY_CLOSE': {
    text: x => `ne din band kiya, ${dayOf(x)}`, where: dayNote,
    fields: [
      { derive: dayCash }, qty('order_count', 'Orders', { always: true }),
      { derive: x => nonZero('Riders ke paas baqi', x.after('riders_carried.orders_due')) },
    ],
  },
  'SHIFT OPEN': {
    text: x => `ne shift kholi, ${x.rs('opening_float')} se`, where: x => x.name('counter', x.after('pos_counter_id')), fields: [rs('opening_float', 'Shuru ka cash')],
  },
  'SHIFT CASH_IN': { text: x => `ne drawer mein ${x.rs('amount')} dale`, where: x => x.self('shift'), fields: cashMove('Cash dala') },
  'SHIFT CASH_OUT': {
    text: x => `ne drawer se ${x.rs('amount')} nikale`, where: x => x.self('shift'), fields: cashMove('Cash nikala'),
  },
  'SHIFT CLOSE': {
    text: x => (x.after('own_shift') === false ? `ne ${x.self('shift', 'cashier')} ki shift band ki` : 'ne shift band ki'), where: x => x.self('shift'),
    fields: [
      rs('expected_cash', 'Cash hona chahiye'), rs('counted_cash', 'Cash mila'),
      { derive: x => [{ label: 'Farq', kind: 'rs', before: null, after: differenceText(x.after('cash_difference')) }] }, txt('close_note', 'Note'),
    ],
  },
  'SHIFT REVIEW': {
    text: x => `ne ${x.self('shift', 'cashier')} ki shift check ki`, where: x => x.self('shift'), fields: [txt('review_note', 'Note')],
  },
};

const dayOf = (x: RowView) => dateText(x.after('business_date')) ?? '';
function nonZero(label: string, value: unknown): Change[] {
  const text = scalar(value);
  const shown = rsText(text);
  return shown === null || /^-?0+(\.0+)?$/.test(text!) ? [] : [{ label, kind: 'rs', before: null, after: shown }];
}
function onlyOrder(x: RowView, list: string): string | null {
  const orders = rowsOf(x.after(list));
  return orders.length === 1 ? scalar(orders[0]!.order_number) : null;
}
function ordersText(x: RowView): string {
  const orders = rowsOf(x.after('orders'));
  return orders.length === 1 ? `order #${scalar(orders[0]!.order_number)} diya` : `${orders.length} orders diye`;
}
