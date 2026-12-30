import type { Json } from './activity-types.js';
import { changed, created, joinNames, NAME_MISSING, qty, qtyText, rowsOf, rs, rsText, scalar, txt, yesNo, named, type ActionEntry, type Field, type ListField, type RowView } from './row-view.js';
import { ORDER_TYPE_WORDS } from './words.js';

/** Mahir 11.1: the section Menu (menu_audit; the prices, bulk and link rows hold a list, not one record). */
const base: Field[] = [txt('name', 'Naam'), txt('name_ur', 'Urdu naam')];
const tail: Field[] = [qty('sort_order', 'Tarteeb'), yesNo('active', 'Chalu')];
const active: Field[] = [yesNo('active', 'Chalu')];

interface Price { line: Json; was: Json | undefined }
/** The price rows: one array before, one after, in the same order. */
function prices(x: RowView): Price[] {
  const [before, after] = [rowsOf(x.row.before_data), rowsOf(x.row.after_data)];
  return after.map(line => ({ line, was: before.find(old => old.target === line.target && old.id === line.id) }));
}
function pricedName(x: RowView, line: Json): string {
  if (line.target === 'ADDON') return x.name('addon', line.id) ?? NAME_MISSING;
  if (line.target === 'DEAL_OPTION') return x.name('deal_option', line.id) ?? NAME_MISSING;
  if (line.target === 'GROUP_PRICE') return (scalar(line.size_id) ? x.name('size', line.size_id) : x.name('addon', line.addon_id)) ?? NAME_MISSING;
  return x.name('size', line.id) ?? NAME_MISSING;
}
/** The label of one price: the price group's name, or "Qeemat"; the item too when a save changed several. */
function priceLabel(x: RowView, line: Json, several: boolean): string {
  const kind = line.target === 'GROUP_PRICE' ? x.name('price_group', line.group_id)! : 'Qeemat';
  return several ? `${pricedName(x, line)} · ${kind}` : kind;
}
const pricedNames = (x: RowView) => [...new Set(prices(x).map(({ line }) => pricedName(x, line)))];

/** ITEM UPDATE rows are of one kind each: the item, its availability, its add-on groups or the parts of a deal. */
function itemText(x: RowView): string {
  const name = x.self('menu_item');
  if ('available' in x.a) return x.a.available === false ? `ne ${name} aaj ke liye band kiya` : `ne ${name} phir se chalu kiya`;
  if ('addon_group_ids' in x.a) return `ne ${name} ke add-on badle`;
  if ('deal_parts' in x.a) return `ne deal ${name} ke hisse badle`;
  return `ne ${name} badla`;
}
const idNames = (key: string, label: string, entity: string): Field => ({
  derive: x => {
    const names = (value: unknown) => (Array.isArray(value) ? value.map(id => x.name(entity, id)).join(', ') || 'Koi nahi' : null);
    const [before, after] = [names(x.b[key]), names(x.a[key])];
    return after === null || before === after ? [] : [{ label, kind: 'name', before, after }];
  },
});
const timing: Field = {
  derive: x => (JSON.stringify(x.before('timing') ?? null) === JSON.stringify(x.after('timing') ?? null) ? [] : [{ label: 'Waqt', kind: 'text', before: null, after: 'Badla gaya' }]),
};
const optionName = (option: Json) => [scalar(option.item_name), scalar(option.size_name)].filter(Boolean).join(' ');
const optionNames = (part: Json) => rowsOf(part.options).map(optionName);
const dealParts: ListField = {
  list: 'deal_parts', kind: 'text', by: part => scalar(part.id), label: part => scalar(part.label) ?? 'Hissa',
  value: part => `${qtyText(part.quantity) ?? '?'} × ${joinNames(optionNames(part))}`,
  whole: part => JSON.stringify([part.quantity, optionNames(part)]),
};
/** What the view found about the extras (activity_deal_extras); a choice that comes or goes without an extra needs no line. */
const extraPrices: Field = {
  derive: x => rowsOf(x.after('extra_changes')).filter(extra => extra.kind === 'CHANGED' || !/^0*(\.0*)?$/.test(scalar(extra.now) ?? scalar(extra.was) ?? '0')).map(extra => ({
    label: extraLabel(extra.part, scalar(extra.name)), kind: 'rs' as const, before: rsText(extra.was), after: extra.kind === 'REMOVED' ? 'Nikal diya' : rsText(extra.now),
  })),
};
const extraLabel = (part: unknown, name: string | null) => `${scalar(part) ?? 'Hissa'}: ${name ?? NAME_MISSING} · Extra`;
/** The same on a new deal. */
const firstExtras: Field = {
  derive: x => rowsOf(x.after('deal_parts')).flatMap(part => rowsOf(part.options).filter(option => !/^0*(\.0*)?$/.test(scalar(option.extra_price) ?? '0')).map(option => ({
    label: extraLabel(part.label, optionName(option)), kind: 'rs' as const, before: null, after: rsText(option.extra_price),
  }))),
};
const orderTypes: Field = {
  derive: x => {
    const types = (value: unknown) => (Array.isArray(value) ? value.map(type => ORDER_TYPE_WORDS[String(type)] ?? String(type)).join(', ') || 'Koi nahi' : null);
    const [before, after] = [types(x.b.order_types), types(x.a.order_types)];
    return before === after ? [] : [{ label: 'Order type', kind: 'text', before, after }];
  },
};
const hallNames: Field = {
  derive: x => {
    const names = (value: unknown) => (Array.isArray(value) ? rowsOf(value).map(hall => scalar(hall.name)).join(', ') || 'Koi nahi' : null);
    const [before, after] = [names(x.b.halls), names(x.a.halls)];
    return before === after ? [] : [{ label: 'Hall', kind: 'text', before, after }];
  },
};
const PREP_LABEL = 'Tayyari ka waqt (minute)';
const prepTime = qty('prep_minutes', PREP_LABEL);
const CELL_LABELS: Readonly<Record<string, string>> = {
  price: 'Qeemat', name: 'Naam', name_ur: 'Urdu naam', code: 'Code', category_id: 'Category', department_id: 'Department', active: 'Chalu', sort_order: 'Tarteeb',
  prep_minutes: PREP_LABEL,
};
function cellValue(x: RowView, cell: Json): string | null {
  const { field, value } = cell;
  if (field === 'price') return rsText(value);
  if (field === 'category_id') return x.name('category', value);
  if (field === 'department_id') return x.name('department', value);
  return typeof value === 'boolean' ? (value ? 'Haan' : 'Nahi') : scalar(value);
}
const cellKey = (cell: Json) => `${String(cell.target)}:${String(cell.id)}:${String(cell.field)}`;
const notPrice = (cell: Json) => cell.field !== 'price';
const bulkCells: ListField = {
  // A changed price is its own row (PRICES), written by the same save.
  list: 'cells', kind: 'text', keep: cell => notPrice(cell) && typeof cell.field === 'string' && cell.field in CELL_LABELS, by: cellKey,
  label: (cell, x) => `${x.name(cell.target === 'SIZE' ? 'size' : 'menu_item', cell.id)} · ${CELL_LABELS[String(cell.field)]}`, value: (cell, x) => cellValue(x, cell),
};
const table: Field[] = [txt('name', 'Naam'), txt('hall_name', 'Hall'), qty('seats', 'Kursiyan'), ...tail];

export const MENU_ENTRIES: Readonly<Record<string, ActionEntry>> = {
  'PRICES PRICE_CHANGE': {
    text: x => {
      const names = pricedNames(x);
      return names.length === 1 ? `ne ${names[0]} ki qeemat badli` : `ne ${names.length} cheezon ki qeemat badli`;
    },
    fields: [{
      derive: x => {
        const several = pricedNames(x).length > 1;
        return prices(x).map(({ line, was }) => ({
          label: priceLabel(x, line, several), kind: 'rs' as const, before: rsText(was?.price), after: rsText(line.price) ?? 'Koi nahi',
        }));
      },
    }],
  },
  'IMPORT IMPORT': {
    text: () => 'ne menu ki file import ki', where: x => x.text('file_name'),
    fields: [qty('sizes', 'Kitne size'), qty('prices', 'Kitni qeemat')],
  },
  'BULK_EDIT UPDATE': { text: x => `ne menu mein ${rowsOf(x.after('cells')).filter(notPrice).length} cheezein ek saath badli`, fields: [bulkCells] },
  'SIZE_LINK UPDATE': {
    text: x => `ne ${rowsOf(x.row.after_data).length} size variant se jore`,
    fields: [{ derive: x => rowsOf(x.row.after_data).map(link => ({ label: x.name('size', link.size_id)!, kind: 'name' as const, before: null, after: x.name('variant', link.variant_id) })) }],
  },
  'CATEGORY_ORDER UPDATE': { text: () => 'ne categories ki tarteeb badli', fields: [] },
  'ITEM CREATE': {
    text: x => `ne ${x.after('kind') === 'DEAL' ? 'nayi deal' : 'naya item'} ${x.text('name')} ${x.after('kind') === 'DEAL' ? 'banayi' : 'banaya'}`,
    fields: [
      txt('category_name', 'Category'), txt('department_name', 'Department'), txt('code', 'Code'),
      { list: 'sizes', kind: 'rs', label: size => scalar(size.name) ?? 'Qeemat', value: size => rsText(size.price) }, dealParts, firstExtras, prepTime, ...active,
    ],
  },
  'ITEM UPDATE': {
    text: itemText,
    fields: [
      txt('code', 'Code'), ...base, named('category_id', 'Category', 'category'), named('department_id', 'Department', 'department'), timing,
      yesNo('available', 'Mil raha hai'), idNames('addon_group_ids', 'Add-on groups', 'addon_group'), extraPrices, dealParts, prepTime, ...tail,
    ],
  },
  // The view gives this action to a save of the parts that changed the extra price of what a choice sells.
  'ITEM DEAL_PRICE': { text: x => `ne deal ${x.self('menu_item')} ke extra ki qeemat badli`, fields: [extraPrices, dealParts] },
  'SIZE CREATE': { text: x => `ne naya size ${x.self('size')} banaya`, fields: [rs('price', 'Qeemat'), ...active] },
  'SIZE UPDATE': { text: x => `ne size ${x.self('size')} badla`, fields: [...base, named('variant_id', 'Variant', 'variant'), ...tail] },
  'CATEGORY CREATE': created('category', [...active], 'nayi'),
  'CATEGORY UPDATE': changed('category', [...base, timing, ...tail], 'badli'),
  'ADDON_GROUP CREATE': created('add-on group', [
    qty('min_select', 'Kam se kam'), qty('max_select', 'Zyada se zyada'), { list: 'addons', kind: 'rs', label: addon => scalar(addon.name) ?? 'Add-on', value: addon => rsText(addon.price) }, ...active,
  ]),
  'ADDON_GROUP UPDATE': changed('add-on group', [...base, qty('min_select', 'Kam se kam'), qty('max_select', 'Zyada se zyada'), ...tail]),
  'ADDON CREATE': created('add-on', [rs('price', 'Qeemat'), ...active]),
  'ADDON UPDATE': changed('add-on', [...base, ...tail]),
  'VARIANT CREATE': created('variant', [txt('letter', 'Harf'), ...active]),
  'VARIANT UPDATE': changed('variant', [...base, txt('letter', 'Harf'), ...tail]),
  'PRICE_GROUP CREATE': created('price group', [orderTypes, ...active]),
  'PRICE_GROUP UPDATE': changed('price group', [...base, orderTypes, ...tail]),
  'DEPARTMENT CREATE': created('department', [named('stock_location_id', 'Stock ki jagah', 'location'), ...active]),
  'DEPARTMENT UPDATE': changed('department', [txt('name', 'Naam'), named('stock_location_id', 'Stock ki jagah', 'location'), ...tail]),
  'COUNTER CREATE': created('counter', [...active]),
  'COUNTER UPDATE': changed('counter', [txt('name', 'Naam'), ...tail]),
  'HALL CREATE': created('hall', [...active]),
  'HALL UPDATE': changed('hall', [txt('name', 'Naam'), ...tail]),
  'TABLE CREATE': created('table', [txt('hall_name', 'Hall'), qty('seats', 'Kursiyan'), ...active], 'nayi'),
  'TABLE UPDATE': changed('table', table, 'badli'),
  'WAITER CREATE': created('waiter', [hallNames, ...active]),
  'WAITER UPDATE': changed('waiter', [txt('name', 'Naam'), hallNames, ...tail]),
  'READY_NOTE CREATE': created('tayyar note', [txt('name_ur', 'Urdu naam'), ...active]),
  'READY_NOTE UPDATE': changed('tayyar note', [...base, ...tail]),
  // Customers (contract 3): written to the same table.
  'CUSTOMER_GROUP CREATE': created('customer group', [...active]),
  'CUSTOMER_GROUP UPDATE': changed('customer group', [txt('name', 'Naam'), ...tail]),
  'CUSTOMER_LEVEL CREATE': created('customer level', levelFields()),
  'CUSTOMER_LEVEL UPDATE': changed('customer level', [txt('name', 'Naam'), ...levelFields()]),
};

function levelFields(): Field[] {
  return [
    rs('min_spend', 'Kam se kam kharidari'), qty('min_orders', 'Kam se kam orders'), qty('window_days', 'Kitne din ka hisaab'), qty('hold_days', 'Kitne din rahega'),
    txt('colour', 'Rang'), qty('rank', 'Darja'), yesNo('active', 'Chalu'),
  ];
}
