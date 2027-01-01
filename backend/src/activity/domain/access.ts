import { SECTION_CODES, SECTIONS, type Codes, type Section } from './activity-types.js';

/**
 * Mahir 11.1 (contract 6): the section codes let a person into a section; a row is shown only when he could also read it
 * on its module's own screen. These are the codes that guard the GET routes there, per entity (or entity and action) of
 * the view `activity_log`. `[]` = the section's own codes are enough. A unit test keeps every entity of the field map here.
 */
const MENU_CHANGES: Codes = [['menu.manage', 'menu.price']];
const RIDERS: Codes = ['pos.rider.view'];
const SETUP: Codes = ['pos.setup'];
const FOLLOW_UPS: Codes = ['crm.followup.view', 'crm.followup.manage'];
const ADJUSTMENTS: Codes = [['stock.adjust', 'stock.adjust.request']];

export const ENTITY_CODES: Readonly<Record<Section, Readonly<Record<string, Codes>>>> = {
  ORDERS: {
    ORDER: [], BILL: [], DISCOUNT: [], DUE_ORDER: [], CANCELLATION: [], REFUND: [], SPARE: [], DELIVERY_AREA: [], PAYMENT_METHOD: [],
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
    // Without "manage" a person opens only the calls given to him (CRM-3, R-3); the log cannot tell those apart, so it shows him none.
    FOLLOW_UP_CALL: FOLLOW_UPS,
  },
  ACCOUNTING: { ACCOUNTS: [] },
  // Mahir 11.5: the section is the Owner's; the staff list needs the code of its own screen.
  USERS: { LOGIN: [], STAFF: ['staff.view'], STAFF_POSITION: ['staff.view'] },
};

/**
 * What the search may find (contract 7), by the kinds of the modules' `idsFor`: a record of a kind the person may not see
 * takes none of the 50 places. A menu item is also named by the orders, a purchase
 * order by its receipt, a kitchen demand by its transfer. People are open: "Kis ne" lists them all.
 */
export const SEARCH_CODES: Readonly<Record<string, Codes>> = {
  order: ['pos.order.view'], bill: ['pos.order.view'], approval: ['pos.order.view', ...ENTITY_CODES.ORDERS.APPROVAL_REQUEST!],
  credit_request: ['customer.view', ...ENTITY_CODES.CUSTOMERS.CREDIT_REQUEST!], complaint: ['customer.view', 'complaint.view'], follow_up_call: ['customer.view', ...FOLLOW_UPS],
  menu_item: [['menu.view', 'pos.order.view']], customer: ['customer.view'], rider: ['pos.rider.view'],
  purchase_order: [['po.view', 'receipt.view']], stock_transfer: ['transfer.view'], stock_requisition: [['requisition.view', 'transfer.view']], stock_count: ['count.view'],
  production_batch: ['production.batch.view'], wastage_entry: ['wastage.view'], purchase_bill: ['receipt.view'], purchase_demand: ['purchase.demand.view'],
  purchase_return: ['receipt.view'], stock_adjustment: ADJUSTMENTS, supplier_payment: ['supplier.payment.view'], item_master: ['item.view'], supplier_master: ['supplier.view'],
  acc_entry: ['accounts.ledger.view'],
};

const holds = (codes: Codes, can: (code: string) => boolean) => codes.every(code => (typeof code === 'string' ? can(code) : code.some(can)));

/** The sections of a person, what is left out inside them ('SECTION:ENTITY' or 'SECTION:ENTITY:ACTION'; null = nothing) and what a search skips. */
export function accessOf(can: (code: string) => boolean): { sections: Section[]; hidden: string[] | null; unsearched: string[] } {
  const sections = SECTIONS.filter(section => holds(SECTION_CODES[section], can));
  const hidden = sections.flatMap(section => Object.entries(ENTITY_CODES[section]).filter(([, codes]) => !holds(codes, can)).map(([entity]) => `${section}:${entity}`));
  return {
    sections, hidden: hidden.length === 0 ? null : hidden,
    unsearched: Object.keys(SEARCH_CODES).filter(kind => !holds(SEARCH_CODES[kind]!, can)),
  };
}
