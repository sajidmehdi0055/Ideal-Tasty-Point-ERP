import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import type {
  AddonGroupCreate, AddonGroupPatch, AddonGroupStudio, AddonInput, AddonPatch, CategoryCreate, CategoryOrder, CategoryPatch, CreateMenuItem, DealPartInput, ItemListQuery,
  ItemPatch, PriceChanges, PriceHistoryQuery, PriceListQuery, SetupCreate, SetupKind, SetupListQuery, SetupPatch, SizeInput, SizePatch, TableBulkAdd, TableBulkPatch,
} from '../domain/schemas.js';
import type {
  AddonGroupRow, CategoryOrderResult, CategoryRow, DepartmentRow, LinkSizesResult, MenuItem, MenuItemRow, PriceChangeResult, PriceHistoryRow, PriceRow, SetupRow, Versioned,
} from '../domain/types.js';
import type { ChangeSource, MenuChangeRow, MenuChangesQuery, UndoResult } from '../domain/menu-changes.js';
import type { BulkGrid, BulkGridQuery, BulkSave, BulkSaveResult, CodeFillPreview, MenuCheck } from '../domain/bulk-edit.js';
import type { MenuExportPart, MenuExportRows } from '../domain/menu-export.js';
import type { MenuImportPort } from '../domain/menu-import.js';
import type { PriceGroup, PriceGroupCreate, PriceGroupGrid, PriceGroupPatch, PriceGroupPrices, PriceGroupPricesResult } from '../domain/price-groups.js';

/** A setup write's answer; menuVersion is null for counters and tables (no menu version, contract 5.4). */
export interface SetupResult { value: SetupRow | DepartmentRow; menuVersion: string | null }

/**
 * Persistence of POS-1 (docs/engineering/pos-1-contract.md). Every method is
 * scoped to auth.branchId (another branch's id is "not found"); every menu
 * write raises the menu version first, writes its audit (and price history)
 * and the MENU live change in the same transaction. Permissions and request
 * shapes are checked by the services before any call.
 */
export interface PosRepository extends MenuImportPort {
  /** The branch's menu version, "0" before the first menu change (primary-key lookup). */
  menuVersion(branchId: string): Promise<string>;
  /** The selling menu (5.3) built by one statement in a READ ONLY transaction: its version and JSON body. */
  sellingMenu(branchId: string): Promise<{ version: string; body: string }>;

  listSetup(kind: SetupKind, query: SetupListQuery, auth: AuthContext): Promise<Page<SetupRow | DepartmentRow>>;
  createSetup(kind: SetupKind, input: SetupCreate, auth: AuthContext): Promise<SetupResult>;
  updateSetup(kind: SetupKind, id: string, patch: SetupPatch, auth: AuthContext): Promise<SetupResult>;
  /** Mahir 9.2 (H-3, H-4): many tables in one save. */
  addTables(input: TableBulkAdd, auth: AuthContext): Promise<{ items: SetupRow[] }>;
  changeTables(input: TableBulkPatch, auth: AuthContext): Promise<{ items: SetupRow[] }>;

  listCategories(query: SetupListQuery, auth: AuthContext): Promise<Page<CategoryRow>>;
  createCategory(input: CategoryCreate, auth: AuthContext): Promise<Versioned<CategoryRow>>;
  updateCategory(id: string, patch: CategoryPatch, auth: AuthContext): Promise<Versioned<CategoryRow>>;
  /** Mahir 3.1 (D-7): new sort_order of the given categories, one menu write. */
  reorderCategories(input: CategoryOrder, auth: AuthContext): Promise<Versioned<CategoryOrderResult>>;
  /** Mahir 3.1 (D-4): "Link sizes by name": the count first (no write), then the apply (one menu write). */
  previewLinkSizes(auth: AuthContext): Promise<LinkSizesResult>;
  linkSizes(auth: AuthContext): Promise<Versioned<LinkSizesResult>>;

  listItems(query: ItemListQuery, auth: AuthContext): Promise<Page<MenuItemRow>>;
  getItem(id: string, auth: AuthContext): Promise<MenuItem>;
  createItem(input: CreateMenuItem, auth: AuthContext): Promise<Versioned<MenuItem>>;
  updateItem(id: string, patch: ItemPatch, auth: AuthContext): Promise<Versioned<MenuItem>>;
  addSize(itemId: string, input: SizeInput, auth: AuthContext): Promise<Versioned<MenuItem>>;
  updateSize(itemId: string, sizeId: string, patch: SizePatch, auth: AuthContext): Promise<Versioned<MenuItem>>;
  setAddonGroups(itemId: string, groupIds: string[], auth: AuthContext): Promise<Versioned<MenuItem>>;
  setDealParts(dealId: string, parts: DealPartInput[], auth: AuthContext): Promise<Versioned<MenuItem>>;

  listAddonGroups(query: SetupListQuery, auth: AuthContext): Promise<Page<AddonGroupRow>>;
  createAddonGroup(input: AddonGroupCreate, auth: AuthContext): Promise<Versioned<AddonGroupRow>>;
  updateAddonGroup(id: string, patch: AddonGroupPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>>;
  /** Mahir 3.3 (D-2): the add-on studio's Save (rule + the items that offer the group, one write). */
  saveAddonGroupStudio(id: string, input: AddonGroupStudio, auth: AuthContext): Promise<Versioned<AddonGroupRow>>;
  addAddon(groupId: string, input: AddonInput, auth: AuthContext): Promise<Versioned<AddonGroupRow>>;
  updateAddon(groupId: string, addonId: string, patch: AddonPatch, auth: AuthContext): Promise<Versioned<AddonGroupRow>>;

  listPrices(query: PriceListQuery, auth: AuthContext): Promise<Page<PriceRow>>;
  changePrices(input: PriceChanges, auth: AuthContext): Promise<PriceChangeResult>;
  priceHistory(query: PriceHistoryQuery, auth: AuthContext): Promise<Page<PriceHistoryRow>>;

  /** Mahir 3.5 (D-1 – D-4): the menu changes of the branch; price rows only when `prices` (the caller holds menu.price). */
  listMenuChanges(query: MenuChangesQuery, auth: AuthContext, prices: boolean): Promise<Page<MenuChangeRow>>;
  /** Mahir 3.5 (D-5 – D-11): undo one change through the record's own write path (one menu write). */
  undoMenuChange(source: ChangeSource, id: string, auth: AuthContext): Promise<Versioned<UndoResult>>;

  /** Mahir 3.6a (B-1): the bulk edit grid (items and deals with every size). */
  bulkGrid(query: BulkGridQuery, auth: AuthContext): Promise<BulkGrid>;
  /** Mahir 3.6a (B-2 – B-5): one bulk save through the menu writers (one menu write, one BULK_EDIT audit row). */
  bulkSave(input: BulkSave, auth: AuthContext): Promise<Versioned<BulkSaveResult>>;
  /** Mahir 3.6a (C-1): the menu check findings. */
  menuCheck(auth: AuthContext): Promise<MenuCheck>;
  /** Mahir 3.6a (C-4, PKQ-134): the codes "Code bharo" would give to the items / deals without a code. */
  codeFillPreview(auth: AuthContext): Promise<CodeFillPreview>;
  /** Mahir 3.6b (P-1 – P-5): price groups, the grid of sizes with group prices and one save of group prices. */
  listPriceGroups(auth: AuthContext): Promise<PriceGroup[]>;
  createPriceGroup(input: PriceGroupCreate, auth: AuthContext): Promise<Versioned<PriceGroup>>;
  updatePriceGroup(id: string, patch: PriceGroupPatch, auth: AuthContext): Promise<Versioned<PriceGroup>>;
  priceGroupGrid(query: BulkGridQuery, auth: AuthContext): Promise<PriceGroupGrid>;
  savePriceGroupPrices(input: PriceGroupPrices, auth: AuthContext): Promise<Versioned<PriceGroupPricesResult>>;
  /** Mahir 3.7 (E-5 – E-7): one part of the menu export, auth's branch, at most `limit` rows (one statement). */
  menuExport(part: MenuExportPart, limit: number, auth: AuthContext): Promise<MenuExportRows>;
}
