import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import type { BusinessDay, CounterCustomer, DeliveryArea, PosOrder, PosOrderRow, PosStart, SellingMenu } from '../types';
import { SELLING_MENU } from './fixtures';
import { menuEtag } from './pos-fake-api';

/**
 * Typed fixtures for POS-2 (docs/engineering/pos-2-contract.md 6.2 – 6.8),
 * following the contract's example (8.3): Pizza Medium 1,200 / Large 1,650
 * with "Extra cheese" 150, "Deal 1" 1,500 (Medium pizza FIXED + Drink ×2
 * CHOICE of Pepsi / 7up), Pepsi and 7up 120 each. Ids keep POS-1's fixture ids.
 * The type checker keeps them true to types.ts; nothing here is in the bundle.
 */
export const SERVER_TIME = '2026-12-13T12:00:00.000Z';

/** POS-1's selling menu plus a Drinks category whose items have one size and no add-ons (a tap adds them at once). */
export const POS2_MENU: SellingMenu = {
  ...SELLING_MENU,
  menu_version: '58',
  categories: [
    ...SELLING_MENU.categories,
    {
      id: 'c3', name: 'Drinks', name_ur: 'مشروبات',
      items: [
        { id: 'a2', code: null, kind: 'ITEM', name: 'Pepsi', name_ur: 'پیپسی', department_id: 'd2', sizes: [{ id: 'b3', name: 'Regular', name_ur: null, price: '120.00' }], addon_group_ids: [], deal_parts: null },
        { id: 'a3', code: null, kind: 'ITEM', name: '7up', name_ur: null, department_id: 'd2', sizes: [{ id: 'b4', name: 'Regular', name_ur: null, price: '120.00' }], addon_group_ids: [], deal_parts: null },
      ],
    },
  ],
};

/** The same menu with the pizza's Medium at 1,250 (a price change). */
export const MENU_PRICE_CHANGED: SellingMenu = {
  ...POS2_MENU,
  menu_version: '59',
  categories: POS2_MENU.categories.map(category => ({
    ...category,
    items: category.items.map(item =>
      item.id === 'a1' ? { ...item, sizes: item.sizes.map(size => (size.id === 'b1' ? { ...size, price: '1250.00' } : size)) } : item,
    ),
  })),
};

/** The menu with Pepsi "not available today" (gone from the selling menu, also as a deal option). */
export const MENU_WITHOUT_PEPSI: SellingMenu = {
  ...POS2_MENU,
  menu_version: '60',
  categories: POS2_MENU.categories.map(category => ({
    ...category,
    items: category.items
      .filter(item => item.id !== 'a2')
      .map(item =>
        item.deal_parts
          ? { ...item, deal_parts: item.deal_parts.map(part => ({ ...part, options: part.options.filter(option => option.size_id !== 'b3') })) }
          : item,
      ),
  })),
};

/** POS-4 (pos-4-contract 0, 6.2): delivery areas with their charge and return time (PKQ-09b, PKQ-40). */
export const GULBERG: DeliveryArea = { id: 'ar1', name: 'Gulberg', name_ur: 'گلبرگ', delivery_charge: '150.00', return_minutes: 45, sort_order: 1, active: true };
export const DHA: DeliveryArea = { id: 'ar2', name: 'DHA', name_ur: 'ڈی ایچ اے', delivery_charge: '200.00', return_minutes: 60, sort_order: 2, active: true };

export const DAY: BusinessDay = {
  id: 'day1', business_date: '2026-12-13', status: 'OPEN', last_token: 22,
  opened_by_name: 'Sana Riaz', opened_at: '2026-12-13T05:00:00.000Z', closed_by_name: null, closed_at: null,
  order_count: 3, open_order_count: 2, report_available: true,
};

export function orderRow(overrides: Partial<PosOrderRow> & Pick<PosOrderRow, 'id'>): PosOrderRow {
  return {
    // The bill's amount: the items total unless the test says otherwise (no discount, charge or tax).
    grand_total: overrides.items_total ?? '4450.00',
    order_number: 1040, business_day_id: 'day1', token_no: 20, order_type: 'TAKEAWAY', table_name: null, customer_name: null,
    counter_name: 'POS 1', kitchen_status: 'IN_KITCHEN', tickets_total: 3, tickets_ready: 1, items_total: '4450.00',
    created_at: '2026-12-13T11:48:00.000Z', ready_at: null, done_at: null, live_version: '10', payment_state: 'UNPAID', rider_id: null, pending_approval: null,
    order_reference: null, customer_id: null, waiter_id: null, waiter_name: null, covers: null, ...overrides,
  };
}

export const ROW_KITCHEN = orderRow({ id: 'o1', order_number: 1041, token_no: 21, customer_name: 'Ali' });
export const ROW_TABLE = orderRow({ id: 'o2', order_number: 1042, token_no: null, order_type: 'DINE_IN', table_name: 'T4', tickets_total: 1, tickets_ready: 0, items_total: '1200.00', live_version: '11' });
export const ROW_READY = orderRow({ id: 'o3', order_number: 1039, token_no: 19, kitchen_status: 'READY', tickets_total: 2, tickets_ready: 2, items_total: '240.00', ready_at: '2026-12-13T11:55:00.000Z', live_version: '12' });

export function posStart(overrides: Partial<PosStart> = {}): PosStart {
  return {
    server_time: SERVER_TIME,
    day: DAY,
    counters: [{ id: 'k1', name: 'POS 1', open_shift: null }, { id: 'k2', name: 'POS 2', open_shift: null }],
    tables: [{ id: 't1', name: 'T1' }, { id: 't4', name: 'T4' }],
    late_after_minutes: 15,
    car_service_enabled: false,
    board: { in_kitchen: [ROW_KITCHEN, ROW_TABLE], ready: [ROW_READY], truncated: false },
    my_shift: null,
    payment_methods: [],
    bill_settings: { tax: null, receipt_header: null, receipt_footer: null },
    unpaid_count: 3,
    delivery_areas: [GULBERG, DHA],
    riders: [],
    pending_approvals: 0,
    can: { discount: 'REQUEST', cancel: 'REQUEST', refund: 'REQUEST' },
    ...overrides,
  };
}

/** The 201 answer of a create (the contract's 8.3 example as one order). */
export function createdOrder(overrides: Partial<PosOrder> = {}): PosOrder {
  return {
    ...orderRow({ id: 'o9', order_number: 1043, token_no: 23, tickets_total: 2, tickets_ready: 0, items_total: '1440.00', created_at: '2026-12-13T12:00:01.000Z', live_version: '20' }),
    pos_table_id: null, pos_counter_id: 'k1', customer_phone: null, delivery_address: null,
    taken_by: 'user-cashier', taken_by_name: 'Sana Riaz', done_by_name: null, last_batch_no: 1, bill: null, credit_request: null,
    delivery_area: null, area_delivery_charge: '0.00', delivery_charge: '0.00', delivery_charge_changes: [], rider_handover: null,
    figures: { items_total: '1440.00', cancelled_total: '0.00', discount_total: '0.00', delivery_charge: '0.00', tax: null, bill_total: '1440.00', refunded_total: '0.00', refundable: '0.00' },
    discounts: [], cancellations: [], refunds: [], approval_request: null, unpaid_bill_printed: null,
    kitchen_remark: null, bill_remark: null, customer_allergy: null,
    lines: [
      {
        id: 'l1', batch_no: 1, line_no: 1, kind: 'ITEM', parent_line_id: null, menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null,
        department_id: 'd1', ticket_id: 'tk1', item_name: 'Chicken Tikka Pizza', item_name_ur: 'چکن تکہ پیزا', size_name: 'Medium', size_name_ur: null, part_label: null,
        quantity: 1, unit_price: '1200.00', addons_unit_total: '150.00', line_total: '1350.00',
        addons: [{ addon_id: 'f2', name: 'Extra cheese', name_ur: null, unit_price: '150.00' }],
        instruction: 'No onion', status: 'NEW', ready_at: null, ready_by_name: null, cancelled_quantity: 0, left_quantity: 1,
      },
      {
        id: 'l2', batch_no: 1, line_no: 2, kind: 'ITEM', parent_line_id: null, menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null,
        department_id: 'd2', ticket_id: 'tk2', item_name: 'Pepsi', item_name_ur: 'پیپسی', size_name: 'Regular', size_name_ur: null, part_label: null,
        quantity: 1, unit_price: '120.00', addons_unit_total: '0.00', line_total: '120.00', addons: [],
        instruction: null, status: 'READY', ready_at: '2026-12-13T12:03:00.000Z', ready_by_name: 'Cold drinks screen', cancelled_quantity: 0, left_quantity: 1,
      },
    ],
    tickets: [
      { id: 'tk1', department_id: 'd1', department_name: 'Pizza', batch_no: 1, status: 'NEW', created_at: '2026-12-13T12:00:01.000Z', ready_at: null, ready_by_name: null, live_version: '21' },
      { id: 'tk2', department_id: 'd2', department_name: 'Cold drinks', batch_no: 1, status: 'READY', created_at: '2026-12-13T12:00:01.000Z', ready_at: '2026-12-13T12:03:00.000Z', ready_by_name: 'Cold drinks screen', live_version: '22' },
    ],
    ...overrides,
  };
}

/** `GET /api/pos/menu` with ETag / 304, answering whichever menu `menuHolder.menu` holds. */
export const menuHolder: { menu: SellingMenu } = { menu: POS2_MENU };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

/** Mahir 1.2 (contract 3): a saved customer as the Counter's lookup (A1) answers it — no addresses, no orders yet. */
export function counterCustomer(overrides: Partial<CounterCustomer> = {}): CounterCustomer {
  return {
    id: 'cu1', name: 'Ali Khan', phone: '0300 1234567', customer_type: 'INDIVIDUAL', alt_phone: null, landline: null, email: null,
    date_of_birth: null, city: null, ntn: null, note: null, blacklisted: false, active: true, addresses: [],
    allergy: null, preference: null,
    stats: { first_order_at: null, last_order_at: null, order_count: 0 },
    ...overrides,
  };
}
export const ALI = counterCustomer();

export function counterRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/start': () => json(posStart()),
    'GET /api/pos/days': () => json([DAY]),
    'GET /api/pos/menu': ({ init }) => {
      const etag = menuEtag(menuHolder.menu.menu_version);
      const sent = (init?.headers as Record<string, string> | undefined)?.['If-None-Match'];
      if (sent === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return json(menuHolder.menu, 200, { ETag: etag, 'X-Menu-Version': menuHolder.menu.menu_version });
    },
    // Mahir 1.2 (A1): "Ali" or "0300" finds Ali Khan; anything else finds nobody.
    'GET /api/pos/customers/lookup': ({ url }) => {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json({ items: 'ali khan'.includes(q) || ALI.phone.replace(/\D/g, '').startsWith(q.replace(/\D/g, '') || '-') ? [ALI] : [] });
    },
    // Mahir 1.6 (contract 5.2): the counter's held orders (none unless a test says so).
    'GET /api/pos/drafts': () => json({ items: [] }),
    ...routes,
  };
}

export function stubCounterApi(routes: Record<string, RouteHandler> = {}) {
  return stubApi(counterRoutes(routes));
}
