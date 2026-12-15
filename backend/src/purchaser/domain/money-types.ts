/**
 * PUR-2 API shapes: docs/engineering/pur-2-contract.md 8.2, copied unchanged
 * (the agreement with the frontend, src/features/purchaser/types.ts). Do not
 * change a shape here without changing the contract first.
 */
import type { IsoDate, IsoTime, Money, Qty, Uuid } from './types.js';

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

/** 8.6a: the picker of the advance dialogs (no balance). */
export interface AdvanceRecipient { purchaser_id: Uuid; name: string }
