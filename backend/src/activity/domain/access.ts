import { SECTION_CODES, SECTIONS, type Codes, type Section } from './activity-types.js';

/**
 * Mahir 11.1 (contract 6): the section codes let a person into a section; a row is shown only when he could also read it
 * on its module's own screen. These are the codes that guard the GET routes there, per entity (or entity and action) of
 * the view `activity_log`. `[]` = the section's own codes are enough. A unit test keeps every entity of the field map here.
 */
const MENU_CHANGES: Codes = [['menu.manage', 'menu.price']];
const RIDERS: Codes = ['pos.rider.view'];
const SETUP: Codes = ['pos.setup'];
const ADJUSTMENTS: Codes = [['stock.adjust', 'stock.adjust.request']];

export const ENTITY_CODES: Readonly<Record<Section, Readonly<Record<string, Codes>>>> = {
  ORDERS: {
    ORDER: [], BILL: [], DISCOUNT: [], CANCELLATION: [], REFUND: [], SPARE: [], DELIVERY_AREA: [], PAYMENT_METHOD: [],
    // The row names the rider.
    'ORDER:DELIVERED': RIDERS, RIDER: RIDERS, RIDER_SLIP: RIDERS, RIDER_RECEIPT: RIDERS, RIDER_WRITEOFF: RIDERS, RIDER_DEBT_PAYMENT: RIDERS,
    // The amount and reason of a request: only who may approve its kind (credit-view.ts, viewApprovalRequest); a row can be of any kind.
    APPROVAL_REQUEST: ['pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve', 'customer.credit.manage'],
    SETTING: SETUP, EXPENSE_HEAD: ['pos.bill.setup'],
  },
  SHIFTS: { SHIFT: [], DAY: [['pos.day.manage', 'pos.report.view']] },
  MENU: {
    CATEGORY: MENU_CHANGES, CATEGORY_ORDER: MENU_CHANGES, ITEM: MENU_CHANGES, SIZE: MENU_CHANGES, SIZE_LINK: MENU_CHANGES, VARIANT: MENU_CHANGES, ADDON_GROUP: MENU_CHANGES,
    ADDON: MENU_CHANGES, DEPARTMENT: MENU_CHANGES, PRICE_GROUP: MENU_CHANGES, BULK_EDIT: MENU_CHANGES, IMPORT: MENU_CHANGES,
    PRICES: ['menu.price'], 'ITEM:DEAL_PRICE': ['menu.price'], COUNTER: SETUP, HALL: SETUP, TABLE: SETUP, WAITER: SETUP, READY_NOTE: SETUP,
  },
  STOCK: {
    STOCK_MOVEMENT: [], STOCK_ADJUSTMENT: ADJUSTMENTS, ADJUSTMENT_REASON: ADJUSTMENTS,
    // Blind count (ADR-0019 OQ-6): the differences, and that there were any, only for a finaliser.
    STOCK_COUNT: ['count.view'], 'STOCK_COUNT:FINALISE': ['count.finalise'], COUNT_REASON: ['count.view'], COUNT_DAILY_ITEM: ['count.view'],
    STOCK_TRANSFER: ['transfer.view'], KITCHEN_DEMAND: ['requisition.view'], WASTAGE: ['wastage.view'], PRODUCTION: ['production.batch.view'],
    RECIPE: ['recipe.view'], RECIPE_GROUP: ['recipe.view'], ITEM: ['item.view'], ITEM_CATEGORY: ['item.view'], UOM: ['uom.view'], BRAND: ['brand.view'], PACK: ['pack_variant.view'],
    LOCATION: ['location.view'], STOCK_SETTING: [['production.batch.view', 'item.edit']],
  },
  PURCHASES: {
    PURCHASE_ORDER: ['po.view'], REPEATING_ORDER: ['po.view'], GOODS_RECEIPT: ['receipt.view'], PURCHASE: [], PURCHASE_RETURN: ['receipt.view'],
    PURCHASE_DEMAND: ['purchase.demand.view'], SUPPLIER: ['supplier.view'], SUPPLIER_PRICE: ['supplier.price.view'], SUPPLIER_LEDGER: [],
    'SUPPLIER_LEDGER:OPENING_SET': ['supplier.balance.view'], 'SUPPLIER_LEDGER:OPENING_CORRECT': ['supplier.balance.view'],
  },
  CUSTOMERS: {
    CUSTOMER: [], CUSTOMER_ADDRESS: [], COLLECTION: [], CUSTOMER_GROUP: [], CUSTOMER_LEVEL: SETUP, CREDIT_REQUEST: ['pos.credit.approve'],
    BOOKING: ['booking.view'], COMPLAINT: ['complaint.view'],
  },
  ACCOUNTING: { ACCOUNTS: [] },
  USERS: { LOGIN: [] },
};

const holds = (codes: Codes, can: (code: string) => boolean) => codes.every(code => (typeof code === 'string' ? can(code) : code.some(can)));

/** The sections of a person, and what is left out inside them ('SECTION:ENTITY' or 'SECTION:ENTITY:ACTION'; null = nothing). */
export function accessOf(can: (code: string) => boolean): { sections: Section[]; hidden: string[] | null } {
  const sections = SECTIONS.filter(section => holds(SECTION_CODES[section], can));
  const hidden = sections.flatMap(section => Object.entries(ENTITY_CODES[section]).filter(([, codes]) => !holds(codes, can)).map(([entity]) => `${section}:${entity}`));
  return { sections, hidden: hidden.length === 0 ? null : hidden };
}
