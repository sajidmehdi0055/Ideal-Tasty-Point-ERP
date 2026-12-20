import { hasPermission, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { ifNoneMatchHits } from '../../http/performance-hooks.js';
import type { Page } from '../../inventory/domain/paging.js';
import {
  addonCreateSchema, addonGroupCreateSchema, addonGroupLinksSchema, addonGroupPatchSchema, addonGroupStudioSchema, addonPatchSchema, categoryCreateSchema, categoryOrderSchema,
  categoryPatchSchema, createMenuItemSchema, dealPartsSchema, idSchema, itemListQuerySchema, itemPatchSchema, priceChangesSchema,
  priceHistoryQuerySchema, priceListQuerySchema, setupListQuerySchema, sizeCreateSchema, sizePatchSchema,
} from '../domain/schemas.js';
import type {
  AddonGroupRow, CategoryOrderResult, CategoryRow, MenuItem, MenuItemRow, PriceChangeResult, PriceHistoryRow, PriceRow, Versioned,
} from '../domain/types.js';
import { checkDealPartOptions } from '../domain/deal-rules.js';
import { menuChangesQuerySchema, undoBodySchema, undoParamsSchema, type MenuChangeRow, type UndoResult } from '../domain/menu-changes.js';
import { bulkGridQuerySchema, bulkSaveSchema, type BulkGrid, type BulkSaveResult, type CodeFillPreview, type MenuCheck } from '../domain/bulk-edit.js';
import { MENU_EXPORT_MAX_ROWS, menuExportCsv, menuExportQuerySchema } from '../domain/menu-export.js';
import {
  priceGroupCreateSchema, priceGroupPatchSchema, priceGroupPricesSchema, type PriceGroup, type PriceGroupGrid, type PriceGroupPricesResult,
} from '../domain/price-groups.js';
import type { PosRepository } from './pos-repository.js';
import { requireAllPermissions, requireAnyPermission, undoPermissions } from './pos-permissions.js';

/** `1` = the answer format of GET /api/pos/menu; raise it when the shape changes (contract 5.3). */
const MENU_FORMAT = 1;

export interface SellingMenuAnswer { etag: string; version: string; notModified: boolean; body: string | null }

/** A list page and the menu version read before it (X-Menu-Version, contract 5.1). */
export interface VersionedPage<T> { page: Page<T>; menuVersion: string }

/**
 * The POS menu (contract 5.3 – 5.6): permission first (403), then the
 * request shape (400), then the repository. Holds the selling menu of each
 * branch in process memory with its version (5.3 step 4).
 */
export class MenuService {
  private readonly menus = new Map<string, { version: string; body: string }>();
  private readonly building = new Map<string, { after: string; promise: Promise<{ version: string; body: string }> }>();

  constructor(private readonly repository: PosRepository) {}

  /**
   * GET /api/pos/menu: the version (primary-key lookup) gives the ETag; a
   * matching If-None-Match is a 304; a body of the same version in memory is
   * sent without a menu query; otherwise one statement builds it (and its
   * version, from the same snapshot, gives the ETag).
   */
  async sellingMenu(context: unknown, ifNoneMatch: string | string[] | undefined): Promise<SellingMenuAnswer> {
    const auth = requirePermission(context, 'menu.view');
    const branchId = auth.branchId;
    const version = await this.repository.menuVersion(branchId);
    const etag = menuEtag(branchId, version);
    if (ifNoneMatchHits(ifNoneMatch, etag)) return { etag, version, notModified: true, body: null };
    let menu = this.menus.get(branchId);
    if (!menu || menu.version !== version) {
      menu = await this.build(branchId, version);
      const held = this.menus.get(branchId);
      if (!held || BigInt(menu.version) >= BigInt(held.version)) this.menus.set(branchId, menu);
    }
    const builtEtag = menuEtag(branchId, menu.version);
    if (menu.version !== version && ifNoneMatchHits(ifNoneMatch, builtEtag)) return { etag: builtEtag, version: menu.version, notModified: true, body: null };
    return { etag: builtEtag, version: menu.version, notModified: false, body: menu.body };
  }

  /**
   * Requests that saw the same version share one build. A build started
   * for an older version is never shared (its snapshot may predate the
   * version this request saw), so an answer is never older than its lookup.
   */
  private build(branchId: string, seen: string): Promise<{ version: string; body: string }> {
    const running = this.building.get(branchId);
    if (running && running.after === seen) return running.promise;
    const promise = this.repository.sellingMenu(branchId).finally(() => {
      if (this.building.get(branchId)?.promise === promise) this.building.delete(branchId);
    });
    this.building.set(branchId, { after: seen, promise });
    return promise;
  }

  /* ---------- categories ---------- */

  async listCategories(query: unknown, context: unknown): Promise<VersionedPage<CategoryRow>> {
    const auth = requirePermission(context, 'menu.view');
    const input = setupListQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { page: await this.repository.listCategories(input, auth), menuVersion };
  }

  async createCategory(body: unknown, context: unknown): Promise<Versioned<CategoryRow>> {
    const auth = requirePermission(context, 'menu.manage');
    return this.repository.createCategory(categoryCreateSchema.parse(body), auth);
  }

  async updateCategory(id: unknown, body: unknown, context: unknown): Promise<Versioned<CategoryRow>> {
    const auth = requirePermission(context, 'menu.manage');
    const categoryId = idSchema.parse(id);
    return this.repository.updateCategory(categoryId, categoryPatchSchema.parse(body), auth);
  }

  /** Mahir 3.1 (D-7): the drag order of the Categories list (menu.manage). */
  async reorderCategories(body: unknown, context: unknown): Promise<Versioned<CategoryOrderResult>> {
    const auth = requirePermission(context, 'menu.manage');
    return this.repository.reorderCategories(categoryOrderSchema.parse(body), auth);
  }

  /* ---------- items and deals ---------- */

  async listItems(query: unknown, context: unknown): Promise<VersionedPage<MenuItemRow>> {
    const auth = requirePermission(context, 'menu.view');
    const input = itemListQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { page: await this.repository.listItems(input, auth), menuVersion };
  }

  async getItem(id: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requirePermission(context, 'menu.view');
    const itemId = idSchema.parse(id);
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { value: await this.repository.getItem(itemId, auth), menuVersion };
  }

  /** Every item and deal carries a price: menu.manage AND menu.price (contract 4, O-3). */
  async createItem(body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requireAllPermissions(context, ['menu.manage', 'menu.price']);
    const input = createMenuItemSchema.parse(body);
    if (input.kind === 'ITEM' && !input.department_id) {
      throw new AppError(400, 'DEPARTMENT_REQUIRED', 'An item needs a department (the kitchen screen that makes it)');
    }
    if (input.kind === 'DEAL') checkDealPartOptions(input.parts);
    return this.repository.createItem(input, auth);
  }

  async updateItem(id: unknown, body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requirePermission(context, 'menu.manage');
    const itemId = idSchema.parse(id);
    return this.repository.updateItem(itemId, itemPatchSchema.parse(body), auth);
  }

  async addSize(id: unknown, body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requireAllPermissions(context, ['menu.manage', 'menu.price']);
    const itemId = idSchema.parse(id);
    return this.repository.addSize(itemId, sizeCreateSchema.parse(body), auth);
  }

  async updateSize(id: unknown, sizeId: unknown, body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requirePermission(context, 'menu.manage');
    const itemId = idSchema.parse(id);
    const size = idSchema.parse(sizeId);
    return this.repository.updateSize(itemId, size, sizePatchSchema.parse(body), auth);
  }

  async setAddonGroups(id: unknown, body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requirePermission(context, 'menu.manage');
    const itemId = idSchema.parse(id);
    return this.repository.setAddonGroups(itemId, addonGroupLinksSchema.parse(body).addon_group_ids, auth);
  }

  async setDealParts(id: unknown, body: unknown, context: unknown): Promise<Versioned<MenuItem>> {
    const auth = requirePermission(context, 'menu.manage');
    const dealId = idSchema.parse(id);
    const { parts } = dealPartsSchema.parse(body);
    checkDealPartOptions(parts);
    return this.repository.setDealParts(dealId, parts, auth);
  }

  /* ---------- add-on groups ---------- */

  async listAddonGroups(query: unknown, context: unknown): Promise<VersionedPage<AddonGroupRow>> {
    const auth = requirePermission(context, 'menu.view');
    const input = setupListQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { page: await this.repository.listAddonGroups(input, auth), menuVersion };
  }

  /** menu.manage, and menu.price when the group comes with priced add-ons. */
  async createAddonGroup(body: unknown, context: unknown): Promise<Versioned<AddonGroupRow>> {
    const auth = requirePermission(context, 'menu.manage');
    const input = addonGroupCreateSchema.parse(body);
    if ((input.addons ?? []).length > 0) requirePermission(auth, 'menu.price');
    return this.repository.createAddonGroup(input, auth);
  }

  async updateAddonGroup(id: unknown, body: unknown, context: unknown): Promise<Versioned<AddonGroupRow>> {
    const auth = requirePermission(context, 'menu.manage');
    const groupId = idSchema.parse(id);
    return this.repository.updateAddonGroup(groupId, addonGroupPatchSchema.parse(body), auth);
  }

  /** Mahir 3.3 (D-2): PUT …/addon-groups/:id/studio, the rule and the items that offer the group in one Save (menu.manage). */
  async saveAddonGroupStudio(id: unknown, body: unknown, context: unknown): Promise<Versioned<AddonGroupRow>> {
    const auth = requirePermission(context, 'menu.manage');
    const groupId = idSchema.parse(id);
    return this.repository.saveAddonGroupStudio(groupId, addonGroupStudioSchema.parse(body), auth);
  }

  async addAddon(id: unknown, body: unknown, context: unknown): Promise<Versioned<AddonGroupRow>> {
    const auth = requireAllPermissions(context, ['menu.manage', 'menu.price']);
    const groupId = idSchema.parse(id);
    return this.repository.addAddon(groupId, addonCreateSchema.parse(body), auth);
  }

  async updateAddon(id: unknown, addonId: unknown, body: unknown, context: unknown): Promise<Versioned<AddonGroupRow>> {
    const auth = requirePermission(context, 'menu.manage');
    const groupId = idSchema.parse(id);
    const addon = idSchema.parse(addonId);
    return this.repository.updateAddon(groupId, addon, addonPatchSchema.parse(body), auth);
  }

  /* ---------- prices ---------- */

  /** Who changed a price and when is shown to menu.price holders only (contract O-4); others get null. */
  async listPrices(query: unknown, context: unknown): Promise<VersionedPage<PriceRow>> {
    const auth = requirePermission(context, 'menu.view');
    const input = priceListQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    const page = await this.repository.listPrices(input, auth);
    if (hasPermission(auth, 'menu.price')) return { page, menuVersion };
    return { page: { ...page, rows: page.rows.map(row => ({ ...row, last_changed_at: null, last_changed_by_name: null })) }, menuVersion };
  }

  async changePrices(body: unknown, context: unknown): Promise<PriceChangeResult> {
    const auth = requirePermission(context, 'menu.price');
    return this.repository.changePrices(priceChangesSchema.parse(body), auth);
  }

  /** Who changed which price: menu.price holders only (contract O-4). */
  async priceHistory(query: unknown, context: unknown): Promise<VersionedPage<PriceHistoryRow>> {
    const auth = requirePermission(context, 'menu.price');
    const input = priceHistoryQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { page: await this.repository.priceHistory(input, auth), menuVersion };
  }

  /* ---------- menu changes and undo (Mahir 3.5) ---------- */

  /**
   * D-2: menu.manage or menu.price; price rows only with menu.price (O-4), so `type=PRICE` without it is 403.
   * Permission first (403), then the query (400).
   */
  async listChanges(query: unknown, context: unknown): Promise<VersionedPage<MenuChangeRow>> {
    const auth = requireAnyPermission(context, ['menu.manage', 'menu.price']);
    const input = menuChangesQuerySchema.parse(query ?? {});
    const prices = hasPermission(auth, 'menu.price');
    if (input.type === 'PRICE' && !prices) throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "menu.price"');
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    return { page: await this.repository.listMenuChanges(input, auth, prices), menuVersion };
  }

  /**
   * D-5, D-9: menu.manage or menu.price to start; then the source's right (price: menu.price, audit: menu.manage) before
   * the row is looked up, so an unknown id and a real one answer the same 403; the record type's own rights are
   * checked on the row (undoPermissions).
   */
  async undoChange(source: unknown, id: unknown, body: unknown, context: unknown): Promise<Versioned<UndoResult>> {
    const auth = requireAnyPermission(context, ['menu.manage', 'menu.price']);
    const params = undoParamsSchema.parse({ source, id });
    undoBodySchema.parse(body ?? {});
    const changeSource = params.source === 'price' ? 'PRICE' : 'AUDIT';
    requirePermission(auth, undoPermissions(changeSource, null, [])[0]);
    return this.repository.undoMenuChange(changeSource, params.id, auth);
  }

  /* ---------- export (Mahir 3.7) ---------- */

  /**
   * E-1 – E-8: one part of the menu as CSV (menu.view, then the query). Prices are in it (menu.view, as GET /prices);
   * who changed a price is not (O-4). More than MENU_EXPORT_MAX_ROWS rows -> 400 MENU_EXPORT_TOO_LARGE.
   */
  async exportMenu(query: unknown, context: unknown): Promise<{ filename: string; body: string; menuVersion: string }> {
    const auth = requirePermission(context, 'menu.view');
    const { part } = menuExportQuerySchema.parse(query ?? {});
    const menuVersion = await this.repository.menuVersion(auth.branchId);
    const data = await this.repository.menuExport(part, MENU_EXPORT_MAX_ROWS + 1, auth);
    if (data.rows.length > MENU_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'MENU_EXPORT_TOO_LARGE', `At most ${MENU_EXPORT_MAX_ROWS} rows in one file`, { max_rows: MENU_EXPORT_MAX_ROWS });
    }
    return { filename: `menu-${part}.csv`, body: menuExportCsv(data), menuVersion };
  }
}

/* ---------- bulk edit and menu check (Mahir 3.6a) ---------- */

/** B-1: the grid (menu.manage; then the query). */
export async function bulkGrid(repository: PosRepository, query: unknown, context: unknown): Promise<Versioned<BulkGrid>> {
  const auth = requirePermission(context, 'menu.manage');
  const input = bulkGridQuerySchema.parse(query ?? {});
  const menuVersion = await repository.menuVersion(auth.branchId);
  return { value: await repository.bulkGrid(input, auth), menuVersion };
}

/** B-2: menu.manage first (403), then menu.price when any cell names the price field (403, even if the body is
 * otherwise malformed: review MINOR), then the body (400). */
export async function bulkSave(repository: PosRepository, body: unknown, context: unknown): Promise<Versioned<BulkSaveResult>> {
  const auth = requirePermission(context, 'menu.manage');
  const cells = (body as { cells?: unknown } | null)?.cells;
  if (Array.isArray(cells) && cells.some(cell => (cell as { field?: unknown } | null)?.field === 'price')) requirePermission(auth, 'menu.price');
  const input = bulkSaveSchema.parse(body);
  return repository.bulkSave(input, auth);
}

/** C-1: menu.manage. */
export async function menuCheck(repository: PosRepository, context: unknown): Promise<Versioned<MenuCheck>> {
  const auth = requirePermission(context, 'menu.manage');
  const menuVersion = await repository.menuVersion(auth.branchId);
  return { value: await repository.menuCheck(auth), menuVersion };
}

/** C-4 (PKQ-134): the "Code bharo" preview (menu.manage, as the save of its codes). */
export async function codeFillPreview(repository: PosRepository, context: unknown): Promise<Versioned<CodeFillPreview>> {
  const auth = requirePermission(context, 'menu.manage');
  const menuVersion = await repository.menuVersion(auth.branchId);
  return { value: await repository.codeFillPreview(auth), menuVersion };
}

/* ---------- selling price groups (Mahir 3.6b) ---------- */

/**
 * P-2 / P-3 / P-5: Owner only (PKQ-109 design: "Price group sirf Owner
 * banayega"). `menu.price` first (403 before 400), then the role read from
 * the database on every request, as the Owner-only health details
 * (platform/health/health-routes.ts).
 */
function requirePriceGroupOwner(context: unknown) {
  const auth = requirePermission(context, 'menu.price');
  if (auth.role !== 'OWNER') throw new AppError(403, 'FORBIDDEN', 'Only an Owner can make, change or price price groups');
  return auth;
}

/** P-1: the groups (menu.view). */
export async function priceGroups(repository: PosRepository, context: unknown): Promise<Versioned<{ rows: PriceGroup[] }>> {
  const auth = requirePermission(context, 'menu.view');
  const menuVersion = await repository.menuVersion(auth.branchId);
  return { value: { rows: await repository.listPriceGroups(auth) }, menuVersion };
}

/** P-2: a new group (Owner only; 403 before 400). */
export async function createPriceGroup(repository: PosRepository, body: unknown, context: unknown): Promise<Versioned<PriceGroup>> {
  const auth = requirePriceGroupOwner(context);
  return repository.createPriceGroup(priceGroupCreateSchema.parse(body), auth);
}

/** P-3: change a group (Owner only). */
export async function updatePriceGroup(repository: PosRepository, id: unknown, body: unknown, context: unknown): Promise<Versioned<PriceGroup>> {
  const auth = requirePriceGroupOwner(context);
  const groupId = idSchema.parse(id);
  return repository.updatePriceGroup(groupId, priceGroupPatchSchema.parse(body), auth);
}

/** P-4: the grid of sizes with their group prices (menu.view; the 3.6a grid filters). */
export async function priceGroupGrid(repository: PosRepository, query: unknown, context: unknown): Promise<Versioned<PriceGroupGrid>> {
  const auth = requirePermission(context, 'menu.view');
  const input = bulkGridQuerySchema.parse(query ?? {});
  const menuVersion = await repository.menuVersion(auth.branchId);
  return { value: await repository.priceGroupGrid(input, auth), menuVersion };
}

/** P-5: one save of group prices (Owner only). */
export async function savePriceGroupPrices(repository: PosRepository, body: unknown, context: unknown): Promise<Versioned<PriceGroupPricesResult>> {
  const auth = requirePriceGroupOwner(context);
  const result = await repository.savePriceGroupPrices(priceGroupPricesSchema.parse(body), auth);
  return { value: { ...result.value, menu_version: result.menuVersion }, menuVersion: result.menuVersion };
}

/** `W/"pos-menu-1-<branch>-<version>"`; the branch id is URI-encoded so the tag stays a valid header value. */
export function menuEtag(branchId: string, version: string): string {
  return `W/"pos-menu-${MENU_FORMAT}-${encodeURIComponent(branchId)}-${version}"`;
}
