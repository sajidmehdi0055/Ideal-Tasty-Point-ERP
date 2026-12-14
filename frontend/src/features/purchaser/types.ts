// PUR-1 — docs/engineering/pur-1-contract.md 8.2 (revision 3). The block below
// is copied byte for byte from the contract: it is the agreement between the
// backend and the frontend. Do not change it here; a change goes into the
// contract first (section 15, checkpoint 2). Frontend-only shapes live in
// ./extra-types.ts.

type Uuid = string;
type Qty = string;     // "10" | "2.5" (≤ 6 decimals), packs unless named otherwise
type Money = string;   // "4600.00"
type IsoDate = string; // "2026-12-13"
type IsoTime = string;
type PurchaseStatus = 'DRAFT' | 'SUBMITTED' | 'RECEIVED' | 'CANCELLED';

export interface AssignedOrderRow {
  purchase_order_id: Uuid; po_number: string; supplier_name: string; order_date: IsoDate;
  status: 'ISSUED' | 'PARTIALLY_RECEIVED'; assigned_at: IsoTime;
  line_count: number; open_line_count: number; my_draft_count: number;
  live_version: string;
}

export interface LinePrices {            // only with purchaser.price.view
  po_rate: Money | null;
  last: { rate: Money; date: IsoDate; supplier_name: string }[]; // 0 … 2, newest first
}
export interface LineStock {             // only with purchaser.stock.view; base unit
  base_uom: string; total: Qty;
  stores: { location_id: Uuid; name: string; quantity: Qty }[];
}
export interface AssignedOrderLine {
  purchase_order_line_id: Uuid; line_no: number;
  item_id: Uuid; item_code: string; item_name: string; item_name_ur: string | null; base_uom: string;   // item_name_ur: O-2
  brand_name: string; pack_variant_id: Uuid; pack_uom_name: string; conversion_factor: string;
  ordered_quantity: Qty; received_quantity: Qty; bought_quantity: Qty; to_buy_quantity: Qty; over_bought: boolean;
  prices?: LinePrices;                   // key ABSENT without the permission
  stock?: LineStock;                     // key ABSENT without the permission
}
export interface AssignedOrder {
  purchase_order_id: Uuid; po_number: string; supplier_id: Uuid; supplier_name: string;
  order_date: IsoDate; status: 'ISSUED' | 'PARTIALLY_RECEIVED'; assigned_at: IsoTime;
  revision: number; live_version: string; read_at: IsoTime;   // server time of this answer (stock "as of")
  lines: AssignedOrderLine[];
  my_purchases: PurchaseRow[];           // mine on this PO, newest first, drafts included, cancelled excluded
}

export interface PhotoRef { id: Uuid; media_type: 'image/jpeg' | 'image/png' | 'image/webp'; size_bytes: number; width: number; height: number; created_at: IsoTime }

export type ShopInput = { supplier_id: Uuid } | { name: string };
export interface PurchaseLineInput { purchase_order_line_id: Uuid; quantity: Qty; rate: Money }
export interface PurchaseCreateInput {
  purchase_order_id: Uuid;
  submit: boolean;
  shop: ShopInput | null;                // required when submit
  bill_no: string | null;                // 1 … 60
  purchased_on: IsoDate;
  payment: 'CASH' | 'CREDIT';
  no_bill: boolean;
  no_bill_reason: string | null;         // 3 … 300; only with no_bill
  note: string | null;                   // 1 … 500
  lines: PurchaseLineInput[];            // 0 … 100 (≥ 1 when submit)
  photo_ids: Uuid[];                     // 0 … 4, order = position
}
export type PurchaseSaveInput = Omit<PurchaseCreateInput, 'purchase_order_id' | 'submit'> & { revision: number };

export interface PurchaseRow {
  id: Uuid; purchase_number: string; purchase_order_id: Uuid; po_number: string;
  purchaser_id: Uuid; purchaser_name: string;
  shop_name: string | null; shop_typed: boolean;   // supplier name, or the typed name (shop_typed = true)
  purchased_on: IsoDate; status: PurchaseStatus; payment: 'CASH' | 'CREDIT'; no_bill: boolean;
  total: Money; line_count: number; photo_count: number;
  submitted_at: IsoTime | null; received_at: IsoTime | null; updated_at: IsoTime; live_version: string;
  back_dated: boolean;                  // O-3: purchased_on is before the Asia/Karachi date of submitted_at (false for drafts)
}
export interface PurchaseLine {
  id: Uuid; line_no: number; purchase_order_line_id: Uuid; pack_variant_id: Uuid;
  item_code: string; item_name: string; item_name_ur: string | null; brand_name: string; pack_uom_name: string;
  quantity: Qty; rate: Money; amount: Money;
  on_current_po: boolean;                // false: the PO was edited and this pack is no longer on it
}
export interface Purchase extends PurchaseRow {
  revision: number; supplier_id: Uuid | null; bill_no: string | null;
  no_bill_reason: string | null; note: string | null;
  lines: PurchaseLine[]; photos: (PhotoRef & { position: 1 | 2 | 3 | 4 })[];
  received_goods_receipt_id: Uuid | null; received_by_name: string | null; receive_source: 'RECEIPT' | 'MANAGER_LINK' | null;
  cancelled_at: IsoTime | null; cancelled_by_name: string | null; cancel_reason: string | null;
  over_bought_line_ids: Uuid[];          // lines where bought (incl. this purchase) > ordered
  created_at: IsoTime;
}

export interface PoMatchingLine {
  purchase_order_line_id: Uuid; pack_variant_id: Uuid; item_name: string; item_name_ur: string | null; brand_name: string; pack_uom_name: string;
  ordered_quantity: Qty; bought_quantity: Qty; bought_received_quantity: Qty; received_quantity: Qty;
  to_buy_quantity: Qty; difference_quantity: Qty; over_bought: boolean;
}
export interface PoPurchases {
  purchase_order_id: Uuid; po_number: string; po_status: string;
  assigned_purchaser_id: Uuid | null; assigned_purchaser_name: string | null;
  lines: PoMatchingLine[];
  purchases: Purchase[];                 // SUBMITTED, RECEIVED, CANCELLED-after-submit; no drafts
  not_on_po: PurchaseLine[];             // lines whose pack is no longer on the PO
}

export interface ReceivablePurchases {
  purchase_order_id: Uuid;
  purchases: {
    id: Uuid; purchase_number: string; purchaser_name: string; shop_name: string; shop_typed: boolean;
    purchased_on: IsoDate; back_dated: boolean; no_bill: boolean; photo_count: number; submitted_at: IsoTime;
    photos: { id: Uuid; position: 1 | 2 | 3 | 4 }[];   // O-1: the current revision's photos, opened through 8.7 (rule 3 of 7.5)
    lines: { purchase_order_line_id: Uuid; pack_variant_id: Uuid; quantity: Qty; rate: Money }[];
  }[];
}

export interface PurchaserOption { id: Uuid; display_name: string; open_po_count: number }
export interface ShopOption { id: Uuid; name: string }
export interface PurchaseListSummary { submitted: number; no_bill_30d: number; typed_shop_30d: number }

// ---------------------------------------------------------------------------
// PUR-2 — docs/engineering/pur-2-contract.md 8.2 (revision 3). Copied from the
// contract; `type Money = string;` of that block is the declaration above (one
// file, one declaration). Do not change here; a change goes into the contract
// first (section 15, checkpoint 2).
// ---------------------------------------------------------------------------

export type CashEntryKind = 'ADVANCE' | 'PURCHASE' | 'PURCHASE_CANCELLED' | 'EXPENSE' | 'RETURNED' | 'PAID_TO_PURCHASER' | 'ADJUSTMENT';

export interface CashEntry {
  id: Uuid; kind: CashEntryKind; amount: Money;            // signed, as stored
  balance_after: Money;                                    // running balance after this entry (derived)
  entry_date: IsoDate; created_at: IsoTime;
  source: 'HAND' | 'POS_DRAWER' | null; pos_counter_name: string | null;
  purchase: { id: Uuid; purchase_number: string; po_number: string } | null;
  settlement_number: string | null;
  purchase_order_line_id: Uuid | null;
  reason: string | null;
  recorded_by_name: string; origin: 'APP' | 'MIGRATION';
}
export interface AccountView {
  purchaser_id: Uuid; purchaser_name: string; active: boolean;
  balance: Money;                                          // SUM; > 0 he holds cash, < 0 the restaurant owes him
  entries: CashEntry[];                                    // newest first, paged (X-Next-Cursor)
}
export interface AccountRow {
  purchaser_id: Uuid; purchaser_name: string; active: boolean; balance: Money;
  last_entry_at: IsoTime | null; last_settlement_at: IsoTime | null; entry_count: number;
}
export interface Settlement {
  id: Uuid; settlement_number: string; purchaser_id: Uuid; balance_before: Money;
  returned_amount: Money; paid_amount: Money; balance_after: Money; note: string | null;
  settled_by_name: string; created_at: IsoTime;
}
// Rev 3: an advance given by a caller without purchaser.account.view_all (a Cashier by
// default). No balance, balance_after or any other balance-like key, anywhere.
export interface GivenAdvance {
  id: Uuid; kind: 'ADVANCE'; amount: Money; entry_date: IsoDate; created_at: IsoTime;
  source: 'HAND' | 'POS_DRAWER'; pos_counter_name: string | null; reason: string | null; recorded_by_name: string;
}
export interface PosDrawerPart { shift_id: Uuid; counter_name: string; drawer_after: Money }   // the giver's own drawer
export type MoneyResult =
  // purchaser.account.view_all holders; the purchaser himself for his expense (8.3)
  | { view: 'FULL'; entry: CashEntry; balance: Money; settlement?: Settlement; pos?: PosDrawerPart }
  // every other giver of an advance (8.6)
  | { view: 'GIVER'; entry: GivenAdvance; pos?: PosDrawerPart };

export type MatchStatus = 'WAITING' | 'MATCHED' | 'NEEDS_REVIEW' | 'REVIEWED';
export interface MatchRow {
  purchase_order_line_id: Uuid; purchase_order_id: Uuid; po_number: string; order_date: IsoDate; supplier_name: string;
  item_name: string; item_name_ur: string | null; item_code: string; brand_name: string; pack_label: string;
  purchasers: { id: Uuid; name: string }[];               // with a SUBMITTED / RECEIVED purchase on this line
  ordered_quantity: Qty; bought_quantity: Qty; waiting_quantity: Qty; received_quantity: Qty; difference_quantity: Qty;
  purchaser_amount?: Money; store_amount?: Money; difference_amount?: Money;   // only with purchase.view (keys absent otherwise)
  status: MatchStatus; state: string;
  last_review: { id: Uuid; outcome: 'ACCEPTED' | 'ADJUSTED'; reviewed_by_name: string; reviewed_at: IsoTime } | null;
}
export interface MatchDetail extends MatchRow {
  purchases: { id: Uuid; purchase_number: string; purchaser_id: Uuid; purchaser_name: string; status: 'SUBMITTED' | 'RECEIVED';
               quantity: Qty; rate?: Money; amount?: Money; goods_receipt_id: Uuid | null }[];  // rate / amount only with purchase.view
  receipts: { goods_receipt_id: Uuid; receipt_number: string; received_at: IsoTime; quantity: Qty; rate?: Money }[];
  reviews: { id: Uuid; outcome: 'ACCEPTED' | 'ADJUSTED'; note: string | null; reviewed_by_name: string; reviewed_at: IsoTime;
             adjustment: { purchaser_name: string; amount?: Money; reason: string } | null }[];
             // adjustment.amount only with purchase.view or purchaser.account.view_all (key absent otherwise)
}
