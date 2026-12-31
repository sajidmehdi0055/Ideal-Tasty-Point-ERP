import type { Json } from './activity-types.js';
import {
  changed, created, date, hidden, named, NAME_MISSING, qtyText, rowsOf, rs, rsText, scalar, txt, words, yesNo,
  type ActionEntry, type Field, type ListField, type RowView,
} from './row-view.js';
import { PAY_KIND_WORDS, PAYMENT_DIRECTION_WORDS, SUPPLIER_TYPE_WORDS } from './words.js';

/** Mahir 11.1: the section Purchases (orders, receipts, returns, demands, suppliers and what is paid to them). */
const supplier = (x: RowView) => x.name('supplier', x.after('supplier_id'));
const packName = (line: Json, x: RowView) => {
  const item = x.name('item', line.item_id) ?? NAME_MISSING;
  const pack = x.name('pack', line.pack_variant_id);
  return pack === null ? item : `${item} (${pack})`;
};
const packLines = (key: string, by?: ListField['by']): ListField => ({
  list: 'lines', kind: 'text', label: packName, ...(by ? { by } : {}),
  value: line => [qtyText(line[key]), rsText(line.rate)].filter(part => part !== null).join(' × '),
});
const byPack = (line: Json) => scalar(line.pack_variant_id);
const why = txt('reason', 'Wajah', { always: true });

const order = (did: string, fields: readonly Field[]): ActionEntry => ({ text: x => `ne purchase order ${x.text('po_number')} ${did}`, where: supplier, fields });
const DAYS = ['Pir', 'Mangal', 'Budh', 'Jumerat', 'Juma', 'Hafta', 'Itwar'];
const daysText = (mask: unknown) => (typeof mask === 'number' ? DAYS.filter((_, day) => (mask & (1 << day)) !== 0).join(', ') || null : null);
const repeatDays: Field = {
  derive: x => (x.b.days_mask === x.a.days_mask ? [] : [{ label: 'Kis din', kind: 'text', before: daysText(x.b.days_mask), after: daysText(x.a.days_mask) }]),
};
const repeat = (did: string, fields: readonly Field[]): ActionEntry => ({
  text: x => `ne ${x.name('repeat_order', x.after('repeat_order_id') ?? x.row.entity_id)} ka repeating order ${did}`, fields,
});
const price = (did: string): ActionEntry => ({
  text: x => `ne ${x.name('item', x.after('item_id'))} ka supplier rate ${did}`, where: supplier,
  fields: [rs('rate', 'Rate'), named('pack_variant_id', 'Pack', 'pack', { always: true }), date('start_date', 'Kab se'), txt('note', 'Note')],
});
const payment = (x: RowView) => x.name('supplier_payment', x.after('payment_id'));
/**
 * A cheque pays a supplier payment, or a purchase at its receipt. Since 10.4a the event names only its part; before, the
 * payment or the bill itself. The event holds neither number nor amount: they are read with the name of the document.
 */
const cheque = (did: string): ActionEntry => ({
  text: x => {
    const found = x.info('supplier_cheque', x.after('payment_part_id') ?? x.after('payment_id') ?? x.after('purchase_bill_id'));
    if (!found) return `ne cheque ${NAME_MISSING} ${did}`;
    return ['ne', found.of, found.name, 'ka cheque', found.reference, `(${rsText(found.amount) ?? 'Rs ?'})`, did].filter(Boolean).join(' ');
  },
  where: supplier, fields: [why],
});
const reversed = (x: RowView) => x.name('supplier_reversal', x.after('reversal_id'));
const opening: Field[] = [rs('amount', 'Purana hisaab'), date('as_of_date', 'Kis tareekh ka'), txt('note', 'Note'), why];

export const PURCHASE_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'PURCHASE_ORDER CREATE': order('banaya', [date('order_date', 'Tareekh'), packLines('ordered_quantity')]),
  'PURCHASE_ORDER UPDATE': order('badla', [named('supplier_id', 'Supplier', 'supplier'), date('order_date', 'Tareekh'), packLines('ordered_quantity', byPack)]),
  'PURCHASE_ORDER CANCEL': order('cancel kiya', [txt('status_reason', 'Wajah', { always: true })]),
  'PURCHASE_ORDER CLOSE': order('band kiya', [txt('status_reason', 'Wajah', { always: true })]),
  // Given to / taken back from a purchaser (the module was removed 2026-12-15; old rows may still exist).
  'PURCHASE_ORDER ASSIGN': order('purchaser ko diya', []),
  'PURCHASE_ORDER UNASSIGN': order('purchaser se wapas liya', []),
  'GOODS_RECEIPT CREATE': {
    text: x => (scalar(x.after('purchase_order_id')) !== null ? `ne purchase ${x.name('purchase_order', x.after('purchase_order_id'))} receive ki` : `ne ${x.text('bill.gr_number') ?? x.self('receipt')} receive ki`),
    where: x => [x.name('location', x.after('location_id')), supplier(x)].filter(Boolean).join(', '),
    fields: [
      { derive: x => [{ label: 'Items', kind: 'qty', before: null, after: String(rowsOf(x.after('lines')).length) }] },
      rs('bill.bill_total', 'Total'), txt('bill.gr_number', 'GR number'), date('receipt_date', 'Tareekh'), txt('supplier_bill_no', 'Supplier ka bill'), packLines('pack_quantity'),
    ],
  },
  'PURCHASE CREATE': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ki kharidari likhi`, where: supplier,
    fields: [named('pack_variant_id', 'Pack', 'pack'), { ...txt('quantity', 'Kitna'), kind: 'qty' }, rs('rate', 'Rate'), date('purchase_date', 'Tareekh')],
  },
  'PURCHASE_RETURN CREATE': {
    text: x => `ne purchase return ${x.text('return_number')} likhi, ${x.rs('return_value')}`, where: x => x.text('supplier.name'),
    fields: [
      txt('receipt.gr_number', 'GR number'), rs('return_value', 'Total'), txt('location.name', 'Kahan se'),
      { list: 'lines', kind: 'text', label: line => scalar((line.item as Json | undefined)?.item_name) ?? NAME_MISSING,
        value: line => [qtyText(line.base_quantity, scalar((line.item as Json | undefined)?.base_uom)), scalar(line.reason)].filter(Boolean).join(', ') },
    ],
  },
  'PURCHASE_DEMAND CREATE': {
    text: x => `ne purchase demand ${x.text('demand_number')} likhi`, where: x => x.name('location', x.after('location_id')),
    fields: [date('needed_by', 'Kab chahiye'), txt('note', 'Note'), { list: 'lines', kind: 'qty', label: packName, value: (line, x) => qtyText(line.quantity_base, x.itemUnit(line.item_id)) }],
  },
  'PURCHASE_DEMAND CANCEL': { text: x => `ne purchase demand ${x.self('purchase_demand')} cancel ki`, fields: [why] },
  'PURCHASE_DEMAND REJECT': {
    text: x => `ne purchase demand ${x.self('purchase_demand')} ka item radd kiya`, fields: [{ ...txt('rejected_quantity_base', 'Kitna'), kind: 'qty' }, why],
  },
  'REPEATING_ORDER REPEAT_CREATE': repeat('banaya', [repeatDays, packLines('quantity')]),
  'REPEATING_ORDER REPEAT_CHANGE': repeat('badla', [repeatDays, packLines('quantity', byPack), why]),
  'REPEATING_ORDER REPEAT_STOP': repeat('band kiya', [why]),
  'REPEATING_ORDER DRAFT_CONFIRM': repeat('manzoor kiya', [named('purchase_order_id', 'Purchase order', 'purchase_order'), date('business_date', 'Kis din ka')]),
  'REPEATING_ORDER DRAFT_SKIP': repeat('is dafa chhor diya', [date('business_date', 'Kis din ka'), why]),
  'SUPPLIER CREATE': created('supplier', [words('type', 'Qism', SUPPLIER_TYPE_WORDS), yesNo('active', 'Chalu')]),
  'SUPPLIER UPDATE': changed('supplier', [txt('name', 'Naam'), hidden('contact', 'Contact'), words('type', 'Qism', SUPPLIER_TYPE_WORDS), yesNo('active', 'Chalu')]),
  'SUPPLIER_PRICE PRICE_SET': price('likha'),
  'SUPPLIER_PRICE PRICE_CHANGE': price('badla'),
  'SUPPLIER_PRICE PRICE_STOP': price('band kiya'),
  'SUPPLIER_LEDGER PAYMENT_CREATE': {
    text: x => (x.after('direction') === 'FROM_SUPPLIER' ? `ne supplier se ${x.rs('amount')} wapas liye` : `ne supplier ko ${x.rs('amount')} ki payment likhi`), where: supplier,
    fields: [
      { derive: x => [{ label: 'Number', kind: 'text', before: null, after: x.name('supplier_payment', x.after('id')) }] }, rs('amount', 'Raqam'),
      words('direction', 'Kis taraf', PAYMENT_DIRECTION_WORDS), words('method', 'Kaise', PAY_KIND_WORDS), txt('bank_name', 'Bank'), date('payment_date', 'Tareekh'), txt('note', 'Note'),
    ],
  },
  'SUPPLIER_LEDGER PAYMENT_APPROVE': { text: x => `ne supplier payment ${payment(x)} manzoor ki`, where: supplier, fields: [why] },
  'SUPPLIER_LEDGER PAYMENT_REJECT': { text: x => `ne supplier payment ${payment(x)} radd ki`, where: supplier, fields: [why] },
  'SUPPLIER_LEDGER REVERSAL_CREATE': { text: x => `ne supplier payment ${payment(x)} ulat karne ko kaha`, where: supplier, fields: [why] },
  'SUPPLIER_LEDGER REVERSAL_APPROVE': { text: x => `ne supplier payment ${reversed(x)} ka ulat manzoor kiya`, where: supplier, fields: [why] },
  'SUPPLIER_LEDGER REVERSAL_REJECT': { text: x => `ne supplier payment ${reversed(x)} ka ulat radd kiya`, where: supplier, fields: [why] },
  'SUPPLIER_LEDGER CHEQUE_CLEAR': cheque('clear likha'),
  'SUPPLIER_LEDGER CHEQUE_BOUNCE': cheque('bounce likha'),
  'SUPPLIER_LEDGER OPENING_SET': { text: () => 'ne supplier ka purana hisaab likha', where: supplier, fields: opening },
  'SUPPLIER_LEDGER OPENING_CORRECT': { text: () => 'ne supplier ka purana hisaab theek kiya', where: supplier, fields: opening },
};
