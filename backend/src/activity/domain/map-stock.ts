import type { Change, Json } from './activity-types.js';
import {
  addQty, changed, created, date, hidden, named, NAME_MISSING, qty, qtyText, rowsOf, scalar, txt, words, yesNo,
  type ActionEntry, type Field, type ListField, type RowView,
} from './row-view.js';
import {
  COUNT_TYPE_WORDS, DIRECTION_WORDS, LOCATION_TYPE_WORDS, ORDER_TYPE_WORDS, PRODUCTION_MODE_WORDS, WASTAGE_REASON_WORDS,
} from './words.js';

/** Mahir 11.1: the section Stock. No cost of a recipe, batch, wastage or count is in any map (contract 5.3). */
const itemName = (line: Json, x: RowView) => x.name('item', line.item_id) ?? NAME_MISSING;
const itemQty = (list: string, key: string, by?: ListField['by']): ListField => ({
  list, kind: 'qty', label: itemName, value: (line, x) => qtyText(line[key], x.itemUnit(line.item_id)), ...(by ? { by } : {}),
});
const byLineId = (line: Json) => scalar(line.id);
const place = (key = 'location_id') => (x: RowView) => x.name('location', x.after(key));
const status = txt('status_reason', 'Wajah', { always: true });
const active = yesNo('active', 'Chalu');

/** Stock before and after (contract 9): from the balance after the change and its quantity; without a balance only the change. */
function adjustmentLines(x: RowView): Change[] {
  return rowsOf(x.after('lines')).slice(0, 20).flatMap((line): Change[] => {
    const unit = x.name('uom', line.base_uom_id) ?? x.itemUnit(line.item_id);
    const up = line.direction === 'UP';
    const reason = x.name('adjustment_reason', line.reason_id);
    const before = addQty(line.balance_after, line.quantity_base, up ? -1 : 1);
    const stock: Change = before === null
      ? { label: itemName(line, x), kind: 'qty', before: null, after: `${qtyText(line.quantity_base, unit)} ${up ? 'zyada' : 'kam'}` }
      : { label: itemName(line, x), kind: 'qty', before: qtyText(before, unit), after: qtyText(line.balance_after, unit) };
    const note = scalar(line.note);
    return [stock, ...(reason ? [{ label: 'Wajah', kind: 'text' as const, before: null, after: note ? `${reason}: ${note}` : reason }] : [])];
  });
}
function adjustedWhat(x: RowView): string {
  const names = [...new Set(rowsOf(x.after('lines')).slice(0, 20).map(line => itemName(line, x)))];
  return names.length === 1 && x.after('line_count') === 1 ? names[0]! : `${scalar(x.after('line_count')) ?? names.length} items`;
}
const askedBy = (x: RowView) => (scalar(x.after('requested_by')) !== null && !x.isActor(x.after('requested_by')) ? `, ${x.person(x.after('requested_by'))} ne likha` : '');

/** Blind count (contract 5.4): the number of lines, never a counted or book quantity before the count is posted. */
const countLines: Field = { derive: x => [{ label: 'Kitne items', kind: 'qty', before: null, after: String(rowsOf(x.after('lines')).length) }] };
const countType = words('count_type', 'Qism', COUNT_TYPE_WORDS, { always: true });
const countWhere = (x: RowView) => x.text('location_name') ?? x.name('location', x.after('location_id'));
const countDifferences: Field = {
  derive: x => {
    const items = new Map(rowsOf(x.after('lines')).map(line => [scalar(line.id), line]));
    return rowsOf(x.after('results')).filter(result => !/^-?0*(\.0*)?$/.test(scalar(result.difference_quantity) ?? '0')).slice(0, 20).map(result => {
      const line = items.get(scalar(result.stock_count_line_id)) ?? {};
      const difference = scalar(result.difference_quantity)!;
      const amount = qtyText(difference.replace('-', ''), x.itemUnit(line.item_id));
      return { label: itemName(line, x), kind: 'qty' as const, before: null, after: `${amount} ${difference.startsWith('-') ? 'kam' : 'zyada'}` };
    });
  },
};
const count = (did: string, extra: Field[] = []): ActionEntry => ({
  text: x => `ne ginti ${x.text('count_number')} ${did}`, where: countWhere, fields: [countType, countLines, ...extra],
});

const transferWhere = (x: RowView) => `${x.name('location', x.after('from_location_id'))} se ${x.name('location', x.after('to_location_id'))}`;
const transfer = (did: string, list: ListField, extra: Field[] = []): ActionEntry => ({
  text: x => `ne transfer ${x.text('transfer_number')} ${did}`, where: transferWhere, fields: [txt('requisition_number', 'Kitchen demand'), list, ...extra],
});
const demand = (did: string, fields: Field[]): ActionEntry => ({
  text: x => `ne kitchen demand ${x.text('requisition_number')} ${did}`, where: x => x.text('kitchen_location_name'), fields,
});
const demandLine = (value: ListField['value']): ListField => ({ list: 'lines', kind: 'text', by: byLineId, label: line => scalar(line.item_name) ?? NAME_MISSING, value });
const lineQty = (line: Json, key: string) => qtyText(line[key], scalar(line.base_uom));
const DECISION: Readonly<Record<string, string>> = { NOT_NEEDED: 'Ijazat zaroori nahi', WAITING: 'Ijazat ka intezar', APPROVED: 'Manzoor', REJECTED: 'Radd' };

const production = (did: string, extra: Field[] = []): ActionEntry => ({
  text: x => `ne production ${x.text('batch_number')} ${did}`, where: place(),
  fields: [
    { ...itemQty('outputs', 'quantity_base'), label: (line, x) => `Bana: ${itemName(line, x)}` }, { ...itemQty('lines', 'quantity_base'), label: (line, x) => `Laga: ${itemName(line, x)}` },
    words('mode', 'Kaise', PRODUCTION_MODE_WORDS), txt('note', 'Note'), ...extra,
  ],
});

/** What a recipe makes: a batch item, or a menu size / add-on (their names come from POS). */
function recipeName(x: RowView): string {
  const recipe = x.info('recipe', x.row.entity_id);
  if (!recipe) return NAME_MISSING;
  return recipe.name ?? (recipe.size_id ? x.name('size', recipe.size_id) : x.name('addon', recipe.addon_id)) ?? NAME_MISSING;
}
const recipe = (did: string, fields: Field[]): ActionEntry => ({ text: x => `ne ${recipeName(x)} ki recipe ${did}`, fields });
const recipeLines: Field[] = [qty('version_no', 'Version'), txt('change_note', 'Note'), itemQty('lines', 'quantity_base')];

function wastedName(x: RowView): string {
  if (scalar(x.after('item_id')) !== null) return x.name('item', x.after('item_id'))!;
  if (scalar(x.after('menu_item_size_id')) !== null) return x.name('size', x.after('menu_item_size_id'))!;
  const entry = x.info('wastage', x.row.entity_id);
  return (entry?.item_id ? x.name('item', entry.item_id) : entry?.size_id ? x.name('size', entry.size_id) : null) ?? NAME_MISSING;
}
const wastageNumber = (x: RowView) => x.text('wastage_number') ?? x.self('wastage');
const reasonFields: Field[] = [words('direction', 'Kis taraf', DIRECTION_WORDS), yesNo('note_required', 'Note zaroori'), active];
const reasonChanged: Field[] = [txt('name', 'Naam'), ...reasonFields, qty('sort_order', 'Tarteeb')];

const itemFields: Field[] = [
  named('category_id', 'Category', 'item_category'), txt('base_uom', 'Unit'), txt('primary_item_type', 'Qism'), txt('brand', 'Brand'),
  yesNo('needs_kitchen_approval', 'Kitchen ko ijazat chahiye'), qty('alert_qty', 'Alert'), qty('reorder_qty', 'Reorder'), qty('max_qty', 'Zyada se zyada'),
  qty('shelf_life_value', 'Kitni der theek'), words('shelf_life_unit', 'Ghante ya din', { HOURS: 'Ghante', DAYS: 'Din' }), hidden('default_price', 'Default qeemat'), active,
];

export const STOCK_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'STOCK_ADJUSTMENT CREATE': {
    text: x => `ne stock adjustment ADJ-${number6(x)} likhi, manzoori baqi`, where: place(), fields: [qty('line_count', 'Kitne items')],
  },
  'STOCK_ADJUSTMENT APPROVED': {
    text: x => (askedBy(x) === '' ? `ne ${adjustedWhat(x)} ka stock adjust kiya` : `ne ${adjustedWhat(x)} ki stock adjustment manzoor ki`),
    where: x => `${place()(x)}${askedBy(x)}`, fields: [{ derive: adjustmentLines }, txt('reason', 'Note')],
  },
  'STOCK_ADJUSTMENT REJECTED': {
    text: x => `ne ${adjustedWhat(x)} ki stock adjustment radd ki`, where: x => `${place()(x)}${askedBy(x)}`, fields: [{ derive: adjustmentLines }, txt('reason', 'Radd ki wajah')],
  },
  'STOCK_MOVEMENT OPENING': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ka shuru ka stock likha`, where: place(), fields: [{ derive: movementChange }],
  },
  'STOCK_MOVEMENT ADJUSTMENT': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ka stock adjust kiya`, where: place(), fields: [{ derive: movementChange }, txt('reason', 'Wajah')],
  },
  'STOCK_COUNT START': count('shuru ki'),
  'STOCK_COUNT SUBMIT': count('jama ki'),
  'STOCK_COUNT SEND_BACK': count('dobara ginne ko bheji', [txt('reason', 'Wajah')]),
  'STOCK_COUNT FINALISE': count('final ki', [countDifferences]),
  'STOCK_COUNT CANCEL': count('cancel ki', [status]),
  'STOCK_TRANSFER CREATE': transfer('bheja', itemQty('lines', 'sent_quantity')),
  'STOCK_TRANSFER RECEIVE': transfer('receive kiya', {
    ...itemQty('lines', 'received_quantity'), from: (line, x) => qtyText(line.sent_quantity, x.itemUnit(line.item_id)), label: (line, x) => `${itemName(line, x)} (bheja, mila)`,
  }),
  'STOCK_TRANSFER CANCEL': transfer('cancel kiya', itemQty('lines', 'sent_quantity'), [status]),
  'KITCHEN_DEMAND CREATE': demand('banayi', [date('needed_by', 'Kab chahiye'), txt('note', 'Note'), demandLine(line => lineQty(line, 'requested_quantity'))]),
  'KITCHEN_DEMAND DECIDE': demand('par faisla kiya', [
    demandLine(line => [DECISION[String(line.approval_state)], line.approval_state === 'APPROVED' ? lineQty(line, 'approved_quantity') : null, scalar(line.decision_reason)].filter(Boolean).join(', ')),
  ]),
  'KITCHEN_DEMAND CLOSE_LINES': demand('ka baqi band kiya', [
    demandLine(line => [`Baqi ${lineQty(line, 'open_quantity')}`, line.closed === true ? 'band' : null, scalar(line.close_reason)].filter(Boolean).join(', ')),
  ]),
  'KITCHEN_DEMAND CANCEL': demand('cancel ki', [status]),
  'WASTAGE RECORD': {
    text: x => `ne ${wastedName(x)} ki wastage likhi`, where: place(),
    fields: [
      txt('wastage_number', 'Number'),
      { derive: x => [{ label: 'Kitna', kind: 'qty', before: null, after: qtyText(x.after('quantity_base') ?? x.after('quantity'), scalar(x.after('item_id')) ? x.itemUnit(x.after('item_id')) : null) }] },
      words('reason', 'Wajah', WASTAGE_REASON_WORDS), words('order_type', 'Order type', ORDER_TYPE_WORDS), txt('note', 'Note'),
    ],
  },
  'WASTAGE APPROVE': { text: x => `ne wastage ${wastageNumber(x)} manzoor ki`, where: wastedName, fields: [txt('decision_note', 'Note')] },
  'WASTAGE REJECT': { text: x => `ne wastage ${wastageNumber(x)} radd ki`, where: wastedName, fields: [txt('decision_note', 'Wajah')] },
  'PRODUCTION RECORD': production('likhi'),
  'PRODUCTION EDIT': production('badli'),
  'PRODUCTION FINALIZE': production('final ki'),
  'PRODUCTION CANCEL': production('cancel ki', [txt('reason', 'Wajah')]),
  'PRODUCTION REVERSE': production('ulat ki', [txt('reason', 'Wajah')]),
  'RECIPE PROPOSE': recipe('ki tabdeeli bheji', recipeLines),
  'RECIPE ACTIVATE': recipe('save ki', recipeLines),
  'RECIPE APPROVE': recipe('ki tabdeeli manzoor ki', [txt('decision_note', 'Note')]),
  'RECIPE REJECT': recipe('ki tabdeeli radd ki', [txt('decision_note', 'Wajah')]),
  'RECIPE WITHDRAW': recipe('ki tabdeeli wapas li', []),
  // The menu's ITEM is another record: rows of inventory_audit are looked up as STOCK_ITEM (field-map.ts).
  'STOCK_ITEM CREATE': created('stock item', itemFields, 'naya', 'item_name'),
  'STOCK_ITEM UPDATE': changed('stock item', [txt('item_name', 'Naam'), txt('name_ur', 'Urdu naam'), txt('item_code', 'Code'), ...itemFields], 'badla', 'item_name'),
  'UOM CREATE': created('unit', [active]),
  'UOM UPDATE': changed('unit', [txt('name', 'Naam'), active]),
  'BRAND CREATE': created('brand', [active]),
  'BRAND UPDATE': changed('brand', [txt('name', 'Naam'), active]),
  'PACK CREATE': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ka naya pack banaya`,
    fields: [named('brand_id', 'Brand', 'brand'), named('pack_uom_id', 'Pack', 'uom'), qty('conversion_factor', 'Ek pack mein kitna'), active],
  },
  'PACK UPDATE': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ka pack badla`,
    fields: [named('brand_id', 'Brand', 'brand'), named('pack_uom_id', 'Pack', 'uom'), qty('conversion_factor', 'Ek pack mein kitna'), active],
  },
  'ITEM_CATEGORY CREATE': created('stock category', [active], 'nayi'),
  'ITEM_CATEGORY UPDATE': changed('stock category', [txt('name', 'Naam'), active], 'badli'),
  'RECIPE_GROUP CREATE': created('recipe group', [active]),
  'RECIPE_GROUP UPDATE': changed('recipe group', [txt('name', 'Naam'), active]),
  'LOCATION CREATE': created('jagah', [words('location_type', 'Qism', LOCATION_TYPE_WORDS), named('parent_id', 'Kis ke andar', 'location'), active], 'nayi'),
  'LOCATION UPDATE': changed('jagah', [txt('name', 'Naam'), words('location_type', 'Qism', LOCATION_TYPE_WORDS), named('parent_id', 'Kis ke andar', 'location'), active], 'badli'),
  'STOCK_SETTING UPDATE': { text: () => 'ne stock ki setting badli', fields: [yesNo('expiry_label_enabled', 'Expiry label')], partial: true },
  'ADJUSTMENT_REASON CREATE': created('stock adjustment ki wajah', reasonFields, 'nayi'),
  'ADJUSTMENT_REASON UPDATE': changed('stock adjustment ki wajah', reasonChanged, 'badli'),
  'COUNT_REASON CREATE': created('ginti ke farq ki wajah', reasonFields, 'nayi'),
  'COUNT_REASON UPDATE': changed('ginti ke farq ki wajah', reasonChanged, 'badli'),
  'COUNT_DAILY_ITEM CREATE': { text: x => `ne ${x.name('item', x.after('item_id'))} rozana ginti mein dala`, where: place(), fields: [] },
  'COUNT_DAILY_ITEM UPDATE': {
    text: x => `ne ${x.name('item', x.after('item_id'))} ${x.after('active') === false ? 'rozana ginti se nikala' : 'rozana ginti mein dala'}`, where: place(), fields: [active],
  },
};

/** Before 4.6 an adjustment had no document: only its change is recorded, no stock before and after. */
function movementChange(x: RowView): Change[] {
  const delta = scalar(x.after('quantity_delta'));
  if (delta === null) return [];
  const amount = qtyText(delta.replace('-', ''), x.itemUnit(x.after('item_id')));
  return [{ label: 'Stock', kind: 'qty', before: null, after: x.row.action === 'OPENING' ? amount : `${amount} ${delta.startsWith('-') ? 'kam' : 'zyada'}` }];
}
const number6 = (x: RowView) => (x.text('adjustment_number') ?? '').padStart(6, '0');
