import { requirePermission } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idSchema, setupCreateSchema, setupListQuerySchema, setupPatchSchema, type SetupKind } from '../domain/schemas.js';
import type { DepartmentRow, SetupRow } from '../domain/types.js';
import type { PosRepository, SetupResult } from './pos-repository.js';
import { requireAnyPermission } from './pos-permissions.js';

/**
 * Departments, POS counters and tables (contract 5.4). Reads: departments
 * with `menu.view` or `pos.setup`, counters and tables with `pos.setup`;
 * writes with `pos.setup` (a department's `stock_location_id` also with
 * `location.view`). Department answers carry the menu version.
 */
export class SetupService {
  constructor(private readonly repository: PosRepository) {}

  async list(kind: SetupKind, query: unknown, context: unknown): Promise<{ page: Page<SetupRow | DepartmentRow>; menuVersion: string | null }> {
    const auth = kind === 'DEPARTMENT' ? requireAnyPermission(context, ['menu.view', 'pos.setup']) : requirePermission(context, 'pos.setup');
    const input = setupListQuerySchema.parse(query ?? {});
    // X-Menu-Version of a list: read BEFORE the list query (contract 5.1).
    const menuVersion = kind === 'DEPARTMENT' ? await this.repository.menuVersion(auth.branchId) : null;
    return { page: await this.repository.listSetup(kind, input, auth), menuVersion };
  }

  async create(kind: SetupKind, body: unknown, context: unknown): Promise<SetupResult> {
    const auth = requirePermission(context, 'pos.setup');
    return this.repository.createSetup(kind, setupCreateSchema(kind).parse(body), auth);
  }

  async update(kind: SetupKind, id: unknown, body: unknown, context: unknown): Promise<SetupResult> {
    let auth = requirePermission(context, 'pos.setup');
    // RCP-1 8.6 (build review Nit-2): linking a department to a stock location also needs location.view.
    if (kind === 'DEPARTMENT' && typeof body === 'object' && body !== null && 'stock_location_id' in body) auth = requirePermission(auth, 'location.view');
    const setupId = idSchema.parse(id);
    return this.repository.updateSetup(kind, setupId, setupPatchSchema(kind).parse(body), auth);
  }
}
