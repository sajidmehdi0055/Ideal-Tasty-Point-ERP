import type { AssignedOrderRow, PurchaseRow } from './types';

/**
 * Frontend-only shapes around the 8.2 types (pur-1-contract 10.1, 9.1). The
 * 8.2 block itself stays untouched in ./types.ts.
 */

export type PurchaseStatusValue = PurchaseRow['status'];
export type PaymentValue = PurchaseRow['payment'];

/** `PURCHASER_PO` live row for the assignee (10.1): exactly these fields, no prices, no stock. */
export interface PurchaserPoLiveAssigned {
  purchase_order_id: string;
  po_number: string;
  supplier_name: string;
  order_date: string;
  status: string;
  assigned: true;
  line_count: number;
  open_line_count: number;
  assigned_at: string;
  live_version: string;
}

/** `PURCHASER_PO` live row for a former assignee: only the PO id ("left your list"). */
export interface PurchaserPoLiveRemoved {
  purchase_order_id: string;
  assigned: false;
  live_version: string;
}

export type PurchaserPoLive = PurchaserPoLiveAssigned | PurchaserPoLiveRemoved;

/** `PURCHASER_PURCHASE` live row (10.1): a submitted purchase without amounts, rates or typed reasons. */
export type PurchaserPurchaseLive = Pick<
  PurchaseRow,
  | 'id' | 'purchase_number' | 'purchase_order_id' | 'po_number' | 'purchaser_id' | 'purchaser_name' | 'shop_name' | 'shop_typed'
  | 'purchased_on' | 'back_dated' | 'status' | 'no_bill' | 'line_count' | 'photo_count' | 'submitted_at' | 'received_at' | 'live_version'
>;

/** The open statuses of an assigned PO (8.2 `AssignedOrderRow.status`). */
export const OPEN_ASSIGNED_STATUSES: readonly AssignedOrderRow['status'][] = ['ISSUED', 'PARTIALLY_RECEIVED'];

/** Query of `GET /api/purchaser/purchases` (8.12). */
export interface PurchaseListQuery {
  scope?: 'mine' | 'all';
  status?: string;
  purchase_order_id?: string;
  purchaser_id?: string;
  no_bill?: boolean;
  typed_shop?: boolean;
  date_from?: string;
  date_to?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
