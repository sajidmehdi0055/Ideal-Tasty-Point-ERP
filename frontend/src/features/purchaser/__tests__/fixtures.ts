import { vi } from 'vitest';
import { jsonResponse } from '../../../test/auth';
import type { AssignedOrder, AssignedOrderLine, AssignedOrderRow, Purchase, PurchaseRow, ReceivablePurchases } from '../types';

/** 13 Dec 2026, 15:00 in Karachi. */
export const NOW = new Date('2026-12-13T10:00:00Z');
export const TODAY = '2026-12-13';

export const PO_ID = '11111111-1111-4111-8111-111111111111';
export const PO_2_ID = '22222222-2222-4222-8222-222222222222';

export const ROW_1: AssignedOrderRow = {
  purchase_order_id: PO_ID,
  po_number: 'PO-000045',
  supplier_name: 'Hafeez Traders',
  order_date: '2026-12-10',
  status: 'ISSUED',
  assigned_at: '2026-12-13T05:20:00Z',
  line_count: 6,
  open_line_count: 4,
  my_draft_count: 1,
  live_version: '3',
};

export const ROW_2: AssignedOrderRow = {
  purchase_order_id: PO_2_ID,
  po_number: 'PO-000046',
  supplier_name: 'Chacha Kiryana',
  order_date: '2026-12-12',
  status: 'PARTIALLY_RECEIVED',
  assigned_at: '2026-12-13T06:00:00Z',
  line_count: 2,
  open_line_count: 1,
  my_draft_count: 0,
  live_version: '1',
};

export function line(overrides: Partial<AssignedOrderLine> = {}): AssignedOrderLine {
  return {
    purchase_order_line_id: 'pol-rice',
    line_no: 1,
    item_id: 'item-rice',
    item_code: 'ITM-000004',
    item_name: 'Basmati Rice',
    item_name_ur: 'باسمتی چاول',
    base_uom: 'KG',
    brand_name: 'Guard',
    pack_variant_id: 'pack-rice-bag',
    pack_uom_name: 'Bag',
    conversion_factor: '20.000000',
    ordered_quantity: '10.000000',
    received_quantity: '0.000000',
    bought_quantity: '4.000000',
    to_buy_quantity: '6.000000',
    over_bought: false,
    ...overrides,
  };
}

export const RICE_LINE = line({
  prices: { po_rate: '4500.00', last: [{ rate: '4600.00', date: '2026-12-12', supplier_name: 'Hafeez' }, { rate: '4450.00', date: '2026-12-02', supplier_name: 'Bazaar' }] },
  stock: { base_uom: 'KG', total: '80.000000', stores: [{ location_id: 'loc-main', name: 'Main Store', quantity: '80.000000' }] },
});
export const GHEE_LINE = line({
  purchase_order_line_id: 'pol-ghee',
  line_no: 2,
  item_id: 'item-ghee',
  item_code: 'ITM-000002',
  item_name: 'Ghee',
  item_name_ur: null,
  brand_name: 'Dalda',
  pack_variant_id: 'pack-ghee-tin',
  pack_uom_name: 'Tin',
  conversion_factor: '16.000000',
  ordered_quantity: '4.000000',
  bought_quantity: '0.000000',
  to_buy_quantity: '4.000000',
});

export function order(overrides: Partial<AssignedOrder> = {}): AssignedOrder {
  return {
    purchase_order_id: PO_ID,
    po_number: 'PO-000045',
    supplier_id: 'sup-hafeez',
    supplier_name: 'Hafeez Traders',
    order_date: '2026-12-10',
    status: 'ISSUED',
    assigned_at: '2026-12-13T05:20:00Z',
    revision: 1,
    live_version: '3',
    read_at: '2026-12-13T10:00:00Z',
    lines: [RICE_LINE, GHEE_LINE],
    my_purchases: [],
    ...overrides,
  };
}

export function purchaseRow(overrides: Partial<PurchaseRow> = {}): PurchaseRow {
  return {
    id: 'pur-1',
    purchase_number: 'PUR-000123',
    purchase_order_id: PO_ID,
    po_number: 'PO-000045',
    purchaser_id: 'user-purchaser',
    purchaser_name: 'Aslam Purchaser',
    shop_name: 'Chacha Kiryana',
    shop_typed: false,
    purchased_on: '2026-12-13',
    status: 'SUBMITTED',
    payment: 'CASH',
    no_bill: false,
    total: '18400.00',
    line_count: 1,
    photo_count: 1,
    submitted_at: '2026-12-13T09:00:00Z',
    received_at: null,
    updated_at: '2026-12-13T09:00:00Z',
    live_version: '2',
    back_dated: false,
    ...overrides,
  };
}

export function purchase(overrides: Partial<Purchase> = {}): Purchase {
  return {
    ...purchaseRow(),
    revision: 1,
    supplier_id: 'sup-chacha',
    bill_no: 'B-77',
    no_bill_reason: null,
    note: null,
    lines: [
      {
        id: 'pl-1',
        line_no: 1,
        purchase_order_line_id: 'pol-rice',
        pack_variant_id: 'pack-rice-bag',
        item_code: 'ITM-000004',
        item_name: 'Basmati Rice',
        item_name_ur: 'باسمتی چاول',
        brand_name: 'Guard',
        pack_uom_name: 'Bag',
        quantity: '4.000000',
        rate: '4600.00',
        amount: '18400.00',
        on_current_po: true,
      },
    ],
    photos: [{ id: 'photo-1', media_type: 'image/jpeg', size_bytes: 400000, width: 1200, height: 1600, created_at: '2026-12-13T08:59:00Z', position: 1 }],
    received_goods_receipt_id: null,
    received_by_name: null,
    receive_source: null,
    cancelled_at: null,
    cancelled_by_name: null,
    cancel_reason: null,
    over_bought_line_ids: [],
    created_at: '2026-12-13T08:50:00Z',
    ...overrides,
  };
}

export const RECEIVABLE: ReceivablePurchases = {
  purchase_order_id: 'po-12',
  purchases: [
    {
      id: 'pur-a',
      purchase_number: 'PUR-000123',
      purchaser_name: 'Aslam',
      shop_name: 'Chacha Kiryana',
      shop_typed: true,
      purchased_on: '2026-12-12',
      back_dated: true,
      no_bill: false,
      photo_count: 2,
      submitted_at: '2026-12-13T08:00:00Z',
      photos: [
        { id: 'photo-a1', position: 1 },
        { id: 'photo-a2', position: 2 },
      ],
      lines: [{ purchase_order_line_id: 'pol-rice', pack_variant_id: 'pack-rice-bag', quantity: '10.000000', rate: '450.00' }],
    },
    {
      id: 'pur-b',
      purchase_number: 'PUR-000124',
      purchaser_name: 'Aslam',
      shop_name: 'Hafeez Traders',
      shop_typed: false,
      purchased_on: '2026-12-13',
      back_dated: false,
      no_bill: true,
      photo_count: 0,
      submitted_at: '2026-12-13T09:00:00Z',
      photos: [],
      lines: [{ purchase_order_line_id: 'pol-ghee', pack_variant_id: 'pack-ghee-tin', quantity: '2.000000', rate: '5400.00' }],
    },
  ],
};

// ---------------------------------------------------------------------------
// A fetch stub routing by method and path (the API client calls fetch).
// ---------------------------------------------------------------------------

export interface SeenRequest {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export type Handler = (request: SeenRequest) => Response | Promise<Response>;

/** Routes "GET /api/purchaser/orders" (path without query) or a RegExp to handlers; records every request. */
export function stubServer(routes: Record<string, Handler | unknown>, regexRoutes: [RegExp, Handler][] = []) {
  const seen: SeenRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.split('?')[0] ?? url;
    let body: unknown = init.body;
    if (typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const request: SeenRequest = { method, path: url, headers: new Headers(init.headers), body };
    seen.push(request);
    const key = `${method} ${path}`;
    if (key in routes) {
      const route = routes[key];
      return typeof route === 'function' ? (route as Handler)(request) : jsonResponse(route);
    }
    for (const [pattern, handler] of regexRoutes) if (pattern.test(`${method} ${url}`)) return handler(request);
    return new Response(JSON.stringify({ error: 'NOT_FOUND', message: `No stub for ${key}` }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { seen, fetchMock, requests: (method: string, start: string) => seen.filter(entry => entry.method === method && entry.path.startsWith(start)) };
}

/** jsdom has no object URLs: a counter stands in. */
export function stubObjectUrls() {
  let next = 0;
  const create = vi.fn(() => `blob:test/${++next}`);
  const revoke = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { value: create, configurable: true, writable: true });
  Object.defineProperty(URL, 'revokeObjectURL', { value: revoke, configurable: true, writable: true });
  return { create, revoke };
}
