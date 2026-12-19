import type { AuthContext } from '../../auth/context.js';
import type { SizePatch } from './schemas.js';

/**
 * Mahir parity 3.7 menu import (docs/engineering/mahir-3.7-menu-export-import-contract.md I-1): what POS offers the
 * data-import module. The import reads the snapshot rows below (POS-owned SQL, menu-export-store.ts) and writes only
 * through `MenuImportPort.applyMenuImport`, which uses POS's own writers (one menu write per import).
 */

/** A size of an item or a deal, with the items-part export columns (same names) and its ids. */
export interface MenuImportSize {
  item_id: string; size_id: string; variant_id: string | null;
  code: string | null; kind: 'ITEM' | 'DEAL'; name: string; name_ur: string | null; category: string; department: string | null;
  item_active: boolean; available: boolean; size: string; size_name_ur: string | null; variant: string | null; price: string;
  size_sort_order: number; size_active: boolean;
}

/** An add-on, with the addons-part export columns (same names) and its ids. */
export interface MenuImportAddon {
  group_id: string; addon_id: string;
  group: string; group_name_ur: string | null; min_select: number; max_select: number | null; group_active: boolean;
  addon: string; addon_name_ur: string | null; price: string; addon_active: boolean;
}

export interface MenuImportVariant { id: string; name: string; active: boolean }

/** One size change of a file row (writeSizeUpdate). */
export interface MenuImportSizeChange { row: number; item_id: string; size_id: string; patch: SizePatch }
/** One price change of a file row (writePriceChanges); expected_price = the price the preview read. */
export interface MenuImportPriceChange { row: number; target: 'SIZE' | 'ADDON'; id: string; price: string; expected_price: string }

export interface MenuImportApply {
  batch_id: string;
  kind: 'menu_sizes' | 'menu_prices';
  file_name: string;
  sizes: MenuImportSizeChange[];
  prices: MenuImportPriceChange[];
}

export interface MenuImportPort {
  /**
   * In the caller's (import) transaction: one menu write (version raised once) with every size change, every price
   * change (history source IMPORT + batch id) and one IMPORT audit row. A refused change throws MenuImportRowFailure.
   */
  applyMenuImport(input: MenuImportApply, auth: AuthContext): Promise<void>;
}

/** A writer refused the change of file row `row`; `failure` is the writer's AppError or ZodError. */
export class MenuImportRowFailure extends Error {
  constructor(public readonly row: number, public readonly failure: unknown) {
    super(`Menu import row ${row} was refused`);
  }
}
