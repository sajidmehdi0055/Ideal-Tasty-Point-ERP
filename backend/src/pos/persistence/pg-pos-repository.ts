import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { PosRepository } from '../application/pos-repository.js';
import type {
  AddonGroupCreate, AddonGroupPatch, AddonGroupStudio, AddonInput, AddonPatch, CategoryCreate, CategoryOrder, CategoryPatch, CreateMenuItem, DealPartInput, ItemListQuery,
  ItemPatch, PriceChanges, PriceHistoryQuery, PriceListQuery, SetupCreate, SetupKind, SetupListQuery, SetupPatch, SizeInput, SizePatch, TableBulkAdd, TableBulkPatch,
} from '../domain/schemas.js';
import { AddonStore } from './addon-store.js';
import type { BulkGridQuery, BulkSave } from '../domain/bulk-edit.js';
import { BulkStore } from './bulk-store.js';
import type { ChangeSource, MenuChangesQuery } from '../domain/menu-changes.js';
import { ItemStore } from './item-store.js';
import { MenuChangeStore } from './menu-change-store.js';
import { readMenuExport } from './menu-export-store.js';
import type { MenuExportPart } from '../domain/menu-export.js';
import type { MenuImportApply } from '../domain/menu-import.js';
import { applyMenuImport } from './menu-import-store.js';
import { currentMenuVersion } from './menu-version.js';
import { PriceStore } from './price-store.js';
import type { PriceGroupCreate, PriceGroupPatch, PriceGroupPrices } from '../domain/price-groups.js';
import { PriceGroupStore } from './price-group-store.js';
import { readSellingMenu } from './selling-menu-sql.js';
import { SetupStore } from './setup-store.js';

/** PostgreSQL implementation of POS-1 (one pool; menu writes use inventory's withTransaction). */
export class PgPosRepository implements PosRepository {
  private readonly setup: SetupStore;
  private readonly items: ItemStore;
  private readonly addons: AddonStore;
  private readonly prices: PriceStore;
  private readonly changes: MenuChangeStore;
  private readonly bulk: BulkStore;
  private readonly priceGroups: PriceGroupStore;

  constructor(private readonly pool: Pool) {
    this.setup = new SetupStore(pool);
    this.items = new ItemStore(pool);
    this.addons = new AddonStore(pool);
    this.prices = new PriceStore(pool);
    this.changes = new MenuChangeStore(pool);
    this.bulk = new BulkStore(pool);
    this.priceGroups = new PriceGroupStore(pool);
  }

  menuVersion(branchId: string) { return currentMenuVersion(this.pool, branchId); }
  sellingMenu(branchId: string) { return readSellingMenu(this.pool, branchId); }

  listSetup(kind: SetupKind, query: SetupListQuery, auth: AuthContext) { return this.setup.list(kind, query, auth); }
  createSetup(kind: SetupKind, input: SetupCreate, auth: AuthContext) { return this.setup.create(kind, input, auth); }
  updateSetup(kind: SetupKind, id: string, patch: SetupPatch, auth: AuthContext) { return this.setup.update(kind, id, patch, auth); }
  addTables(input: TableBulkAdd, auth: AuthContext) { return this.setup.addTables(input, auth); }
  changeTables(input: TableBulkPatch, auth: AuthContext) { return this.setup.changeTables(input, auth); }

  listCategories(query: SetupListQuery, auth: AuthContext) { return this.setup.listCategories(query, auth); }
  createCategory(input: CategoryCreate, auth: AuthContext) { return this.setup.createCategory(input, auth); }
  updateCategory(id: string, patch: CategoryPatch, auth: AuthContext) { return this.setup.updateCategory(id, patch, auth); }
  reorderCategories(input: CategoryOrder, auth: AuthContext) { return this.setup.reorderCategories(input, auth); }
  previewLinkSizes(auth: AuthContext) { return this.setup.previewLinkSizes(auth); }
  linkSizes(auth: AuthContext) { return this.setup.linkSizes(auth); }

  listItems(query: ItemListQuery, auth: AuthContext) { return this.items.list(query, auth); }
  getItem(id: string, auth: AuthContext) { return this.items.get(id, auth); }
  createItem(input: CreateMenuItem, auth: AuthContext) { return this.items.create(input, auth); }
  updateItem(id: string, patch: ItemPatch, auth: AuthContext) { return this.items.update(id, patch, auth); }
  addSize(itemId: string, input: SizeInput, auth: AuthContext) { return this.items.addSize(itemId, input, auth); }
  updateSize(itemId: string, sizeId: string, patch: SizePatch, auth: AuthContext) { return this.items.updateSize(itemId, sizeId, patch, auth); }
  setAddonGroups(itemId: string, groupIds: string[], auth: AuthContext) { return this.items.setAddonGroups(itemId, groupIds, auth); }
  setDealParts(dealId: string, parts: DealPartInput[], auth: AuthContext) { return this.items.setDealParts(dealId, parts, auth); }

  listAddonGroups(query: SetupListQuery, auth: AuthContext) { return this.addons.list(query, auth); }
  createAddonGroup(input: AddonGroupCreate, auth: AuthContext) { return this.addons.create(input, auth); }
  updateAddonGroup(id: string, patch: AddonGroupPatch, auth: AuthContext) { return this.addons.update(id, patch, auth); }
  saveAddonGroupStudio(id: string, input: AddonGroupStudio, auth: AuthContext) { return this.addons.saveStudio(id, input, auth); }
  addAddon(groupId: string, input: AddonInput, auth: AuthContext) { return this.addons.addAddon(groupId, input, auth); }
  updateAddon(groupId: string, addonId: string, patch: AddonPatch, auth: AuthContext) { return this.addons.updateAddon(groupId, addonId, patch, auth); }

  listPrices(query: PriceListQuery, auth: AuthContext) { return this.prices.list(query, auth); }
  changePrices(input: PriceChanges, auth: AuthContext) { return this.prices.change(input, auth); }
  priceHistory(query: PriceHistoryQuery, auth: AuthContext) { return this.prices.history(query, auth); }

  listMenuChanges(query: MenuChangesQuery, auth: AuthContext, prices: boolean) { return this.changes.list(query, auth, prices); }
  undoMenuChange(source: ChangeSource, id: string, auth: AuthContext) { return this.changes.undo(source, id, auth); }
  bulkGrid(query: BulkGridQuery, auth: AuthContext) { return this.bulk.grid(query, auth); }
  bulkSave(input: BulkSave, auth: AuthContext) { return this.bulk.save(input, auth); }
  menuCheck(auth: AuthContext) { return this.bulk.check(auth); }
  codeFillPreview(auth: AuthContext) { return this.bulk.codeFillPreview(auth); }
  listPriceGroups(auth: AuthContext) { return this.priceGroups.list(auth); }
  createPriceGroup(input: PriceGroupCreate, auth: AuthContext) { return this.priceGroups.create(input, auth); }
  updatePriceGroup(id: string, patch: PriceGroupPatch, auth: AuthContext) { return this.priceGroups.update(id, patch, auth); }
  priceGroupGrid(query: BulkGridQuery, auth: AuthContext) { return this.priceGroups.grid(query, auth); }
  savePriceGroupPrices(input: PriceGroupPrices, auth: AuthContext) { return this.priceGroups.savePrices(input, auth); }

  menuExport(part: MenuExportPart, limit: number, auth: AuthContext) { return readMenuExport(this.pool, auth.branchId, part, limit); }
  /** Mahir 3.7 (contract I-1): the menu import's one menu write. */
  applyMenuImport(input: MenuImportApply, auth: AuthContext) { return applyMenuImport(this.pool, input, auth); }
}
