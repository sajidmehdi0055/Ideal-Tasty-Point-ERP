import { requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import {
  idSchema, linkSizesSchema, setupCreateSchema, setupListQuerySchema, setupPatchSchema, tableBulkAddSchema, tableBulkPatchSchema, tableListQuerySchema,
  type SetupKind,
} from '../domain/schemas.js';
import type { DepartmentRow, LinkSizesResult, SetupRow, Versioned } from '../domain/types.js';
import type { PosRepository, SetupResult } from './pos-repository.js';
import { requireAllPermissions, requireAnyPermission, setupEditPermissions } from './pos-permissions.js';

/**
 * Departments, POS counters and tables (contract 5.4). Reads: departments
 * with `menu.view` or `pos.setup`, counters and tables with `pos.setup`;
 * writes with `pos.setup` (a department's `stock_location_id` also with
 * `location.view`). Department answers carry the menu version. Variants
 * (Mahir 3.1 D-2): read with `menu.view`, written with `menu.manage`, answers
 * carry the menu version.
 */
export class SetupService {
  constructor(private readonly repository: PosRepository) {}

  async list(kind: SetupKind, query: unknown, context: unknown): Promise<{ page: Page<SetupRow | DepartmentRow>; menuVersion: string | null }> {
    const auth = kind === 'DEPARTMENT' ? requireAnyPermission(context, ['menu.view', 'pos.setup'])
      : requirePermission(context, kind === 'VARIANT' ? 'menu.view' : 'pos.setup');
    const input = (kind === 'TABLE' ? tableListQuerySchema : setupListQuerySchema).parse(query ?? {});
    // X-Menu-Version of a list: read BEFORE the list query (contract 5.1). Variants are menu records (Mahir 3.1 D-2).
    const menuVersion = kind === 'DEPARTMENT' || kind === 'VARIANT' ? await this.repository.menuVersion(auth.branchId) : null;
    return { page: await this.repository.listSetup(kind, input, auth), menuVersion };
  }

  async create(kind: SetupKind, body: unknown, context: unknown): Promise<SetupResult> {
    const auth = requirePermission(context, setupEditPermissions(kind, [])[0]);
    return this.repository.createSetup(kind, setupCreateSchema(kind).parse(body), auth);
  }

  async update(kind: SetupKind, id: unknown, body: unknown, context: unknown): Promise<SetupResult> {
    // RCP-1 8.6 (build review Nit-2): linking a department to a stock location also needs location.view.
    const auth = requireAllPermissions(context, setupEditPermissions(kind, typeof body === 'object' && body !== null ? Object.keys(body) : []));
    const setupId = idSchema.parse(id);
    return this.repository.updateSetup(kind, setupId, setupPatchSchema(kind).parse(body), auth);
  }

  /** Mahir 9.2 (H-3): many tables at once. */
  async addTables(body: unknown, context: unknown): Promise<{ items: SetupRow[] }> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.addTables(tableBulkAddSchema.parse(body), auth);
  }

  /** Mahir 9.2 (H-4): hall and seats of many tables. */
  async changeTables(body: unknown, context: unknown): Promise<{ items: SetupRow[] }> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.changeTables(tableBulkPatchSchema.parse(body), auth);
  }

  /** Mahir 3.1 (D-4): "Link sizes by name", the count first (menu.manage; nothing written). */
  async previewLinkSizes(context: unknown): Promise<LinkSizesResult> {
    return this.repository.previewLinkSizes(requirePermission(context, 'menu.manage'));
  }

  /** Mahir 3.1 (D-4): "Link sizes by name", the apply (menu.manage; body: none or {}). */
  async linkSizes(body: unknown, context: unknown): Promise<Versioned<LinkSizesResult>> {
    const auth = requirePermission(context, 'menu.manage');
    linkSizesSchema.parse(body ?? {});
    return this.repository.linkSizes(auth);
  }
}
