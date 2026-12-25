import { byName } from '../../catalog-settings/shared';
import type { DemandPrefillLine } from '../purchase-demands/NewPurchaseDemandDialog';
import { packsNeeded, parseQuantity, toDecimalString } from '../quantity';
import type { ReorderLastPurchase, ReorderRow } from './types';

/** Shared by the Reorder list (Mahir 4.1, 4.3) and the Purchase demand sheet (Mahir 6.9): supplier groups and "Make demand". */
const SCALE = 1_000_000n;

export interface SupplierGroupOf<Row> {
  /** '' = no previous supplier (listed last). */
  supplierId: string;
  name: string;
  active: boolean;
  rows: Row[];
}

interface WithSupplier {
  last_purchase: Pick<ReorderLastPurchase, 'supplier_id' | 'supplier_name' | 'supplier_active'> | null;
}

export function groupBySupplier<Row extends WithSupplier>(rows: Row[]): SupplierGroupOf<Row>[] {
  const groups = new Map<string, SupplierGroupOf<Row>>();
  for (const row of rows) {
    const last = row.last_purchase;
    const key = last?.supplier_id ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { supplierId: key, name: last?.supplier_name ?? 'No previous supplier', active: last?.supplier_active ?? true, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.supplierId) return 1;
    if (!b.supplierId) return -1;
    return byName(a, b);
  });
}

/** What the prefill needs of a row; the demand sheet has no rate, brand or category for it. */
export type DemandPrefillRow = Pick<ReorderRow, 'item_id' | 'item_code' | 'item_name' | 'base_uom' | 'store_stock' | 'reorder_qty' | 'suggested_qty'> & {
  last_purchase: Pick<ReorderLastPurchase, 'pack_variant_id' | 'conversion_factor' | 'pack_active'> | null;
};

/**
 * Mahir 4.3 "Make demand": the same selection and suggested quantity as Make
 * PO — the last pack (when still active) in whole packs, otherwise the
 * suggested quantity in the base unit. No rate and no supplier on a demand.
 */
export function demandPrefill(rows: DemandPrefillRow[], ticked: Set<string>): DemandPrefillLine[] {
  return rows
    .filter(row => ticked.has(row.item_id))
    .map(row => {
      const last = row.last_purchase;
      const pack = last?.pack_active ? last : null;
      const packs = pack ? packsNeeded(row.suggested_qty, pack.conversion_factor) : null;
      const suggested = row.suggested_qty === null ? null : parseQuantity(row.suggested_qty);
      return {
        item: { id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom },
        pack_variant_id: pack && packs !== null ? pack.pack_variant_id : null,
        quantity: pack && packs !== null ? toDecimalString(packs * SCALE) : suggested !== null && suggested > 0n ? toDecimalString(suggested) : '',
        levels: { store_stock: row.store_stock, reorder_qty: row.reorder_qty, suggested_qty: row.suggested_qty },
      };
    });
}
