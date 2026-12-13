import type { PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';

/**
 * The receipt link port (docs/engineering/pur-1-contract.md 5.2; accepted by
 * the Master, recorded in MODULE-BOUNDARIES.md, M-1 / M-13). Inventory
 * defines it and calls it; the Purchaser module implements it
 * (purchaser/persistence/receipt-link.ts). Inventory never imports Purchaser
 * code and never reads purchaser_* tables itself.
 */
export interface PoReceiptLinkPort {
  /**
   * Called inside the goods receipt transaction, after the receipt lines and
   * refreshPurchaseOrderAfterReceipt, before the receipt audit and the retry
   * mapping; the PO row is locked FOR UPDATE. Throws AppError to refuse: the
   * whole receipt rolls back.
   */
  linkPurchases(client: PoolClient, auth: AuthContext, input: {
    goodsReceiptId: string; purchaseOrderId: string; purchaseIds: readonly string[];
  }): Promise<void>;
  /**
   * Re-check N-7 (Master decision): true when the PO has a SUBMITTED or
   * RECEIVED purchaser purchase. Called by the PO edit (PATCH) inside its
   * transaction, after the PO row is locked FOR UPDATE, only when the order
   * date changes; true -> 409 PO_DATE_LOCKED. The purchaser trigger
   * purchaser_lock_po_order_date is the database backstop.
   */
  hasSubmittedPurchases(client: PoolClient, branchId: string, purchaseOrderId: string): Promise<boolean>;
}
