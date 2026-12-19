import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { BrandService } from '../../inventory/application/brand-service.js';
import type { ItemService } from '../../inventory/application/item-service.js';
import type { PackVariantService } from '../../inventory/application/pack-variant-service.js';
import type { RecipeService } from '../../inventory/application/recipe-service.js';
import type { StockLocationService } from '../../inventory/application/stock-location-service.js';
import type { StockService } from '../../inventory/application/stock-service.js';
import type { SupplierService } from '../../inventory/application/supplier-service.js';
import type { UomService } from '../../inventory/application/uom-service.js';
import { MenuImportRowFailure, type MenuImportPort, type MenuImportPriceChange, type MenuImportSizeChange } from '../../pos/domain/menu-import.js';
import { MAX_DATA_ROWS, readCsvTable } from '../domain/csv.js';
import { evaluateMenuRows, type MenuRight } from '../domain/evaluate-menu.js';
import { evaluateRows, summarise, type EvaluatedRow, type ImportCommand } from '../domain/evaluate.js';
import { IMPORT_KINDS, isMenuImportKind, KIND_COLUMNS, SNAPSHOT_PARTS, type ImportKind, type ImportSnapshot } from '../domain/kinds.js';
import type { ImportBatch, ImportRepository } from './import-repository.js';

/** The screens' services; every imported row is created through them (same rules, same audit rows). */
export interface ImportTargets {
  uoms: Pick<UomService, 'create'>;
  brands: Pick<BrandService, 'create'>;
  suppliers: Pick<SupplierService, 'create'>;
  stockLocations: Pick<StockLocationService, 'create'>;
  items: Pick<ItemService, 'create'>;
  packVariants: Pick<PackVariantService, 'create'>;
  stock: Pick<StockService, 'createOpening'>;
  /** 5.2: recipes are saved through the screen's own save (approval rule included), then given their group. */
  recipes: Pick<RecipeService, 'save' | 'setGroup'>;
  /** Mahir 3.7: menu sizes and prices are changed through POS's own writers, one menu write per import. */
  menu: MenuImportPort;
}

const fileNameSchema = z.string().trim().min(1).max(255)
  .refine(value => !/[\u0000-\u001f\u007f]/.test(value), 'Control characters are not allowed');

export const importPreviewSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  file_name: fileNameSchema,
  csv: z.string(),
}).strict();

export const importCommitSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  file_name: fileNameSchema,
  csv: z.string(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/, 'checksum must be the value returned by the preview'),
  /** Row numbers of POSSIBLE_DUPLICATE rows the Owner confirms as new records. */
  confirmed_rows: z.array(z.number().int().min(2)).max(MAX_DATA_ROWS).optional(),
}).strict();

export interface ImportPreview {
  kind: ImportKind;
  file_name: string;
  file_sha256: string;
  checksum: string;
  columns: string[];
  summary: ReturnType<typeof summarise>;
  rows: Omit<EvaluatedRow, 'command'>[];
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Ties a preview to the file and to the database state it was computed from:
 * any change to the records the kind depends on gives a different checksum.
 */
export function importChecksum(kind: ImportKind, branchId: string, fileSha256: string, snapshot: ImportSnapshot): string {
  const parts = Object.fromEntries(SNAPSHOT_PARTS[kind].map(part => [part, snapshot[part] ?? []]));
  return sha256(JSON.stringify({ version: 1, kind, branch_id: branchId, file_sha256: fileSha256, state: parts }));
}

const rowList = (rows: EvaluatedRow[]) => rows.map(row => row.row);

/** The rows of a file; for menu kinds (3.7) also the rights its changes need (rows needing a right the user lacks are ERROR). */
function evaluate(kind: ImportKind, table: ReturnType<typeof readCsvTable>, snapshot: ImportSnapshot, auth: AuthContext):
  { rows: EvaluatedRow[]; needs: Set<MenuRight> } {
  if (!isMenuImportKind(kind)) return { rows: evaluateRows(kind, table, snapshot), needs: new Set() };
  return evaluateMenuRows(kind, table, snapshot, { price: hasPermission(auth, 'menu.price'), manage: hasPermission(auth, 'menu.manage') });
}

/** A refused write of row `row`: the whole import is rolled back; the answer names the row and the reason. */
function rowFailed(row: number, error: unknown): never {
  if (error instanceof AppError) {
    throw new AppError(422, 'IMPORT_ROW_FAILED', `Row ${row}: ${error.message}; nothing was imported`, { row, reason: error.code });
  }
  if (error instanceof z.ZodError) {
    throw new AppError(422, 'IMPORT_ROW_FAILED', `Row ${row}: invalid values; nothing was imported`, { row, reason: 'VALIDATION_ERROR' });
  }
  throw error;
}
/** The row as the client sees it: without the internal insert command. */
const publicRow = (row: EvaluatedRow): Omit<EvaluatedRow, 'command'> => ({ row: row.row, status: row.status, values: row.values, issues: row.issues });

export class ImportService {
  constructor(private readonly repository: ImportRepository, private readonly targets: ImportTargets) {}

  async preview(body: unknown, context: unknown): Promise<ImportPreview> {
    const auth = requirePermission(context, 'data.import');
    const input = importPreviewSchema.parse(body);
    const table = readCsvTable(input.csv, KIND_COLUMNS[input.kind]);
    const fileSha256 = sha256(input.csv);
    const snapshot = await this.repository.loadSnapshot(input.kind, auth);
    const { rows } = evaluate(input.kind, table, snapshot, auth);
    return {
      kind: input.kind,
      file_name: input.file_name,
      file_sha256: fileSha256,
      checksum: importChecksum(input.kind, auth.branchId, fileSha256, snapshot),
      columns: table.columns,
      summary: summarise(rows),
      rows: rows.map(publicRow),
    };
  }

  /**
   * Re-reads the file and the database under the import lock, refuses a stale
   * preview (409) or a file that still has errors or unconfirmed possible
   * duplicates (422), then creates every NEW and confirmed row through the
   * screens' services and appends the import_batch row, all in one transaction.
   * Menu kinds (3.7): a missing menu.price / menu.manage the file needs is 403; the UPDATE rows are written in one
   * menu write through POS (version raised once), UNCHANGED rows are counted as skipped.
   */
  async commit(body: unknown, context: unknown): Promise<ImportBatch> {
    const auth = requirePermission(context, 'data.import');
    const input = importCommitSchema.parse(body);
    const table = readCsvTable(input.csv, KIND_COLUMNS[input.kind]);
    const fileSha256 = sha256(input.csv);
    const confirmed = new Set(input.confirmed_rows ?? []);

    return this.repository.inImportTransaction(async (tx) => {
      const snapshot = await tx.loadSnapshot(input.kind, auth);
      if (importChecksum(input.kind, auth.branchId, fileSha256, snapshot) !== input.checksum) {
        throw new AppError(409, 'IMPORT_PREVIEW_STALE', 'The file or the data changed since the preview; preview the file again');
      }
      const { rows, needs } = evaluate(input.kind, table, snapshot, auth);
      // 3.7 (contract I-1): a menu file that changes prices needs menu.price (sizes: menu.manage) on top of data.import.
      for (const right of [...needs].sort()) {
        if (!hasPermission(auth, right)) throw new AppError(403, 'FORBIDDEN', `This import needs the permission "${right}"`);
      }
      const errors = rows.filter(row => row.status === 'ERROR');
      if (errors.length > 0) {
        throw new AppError(422, 'IMPORT_HAS_ERRORS', 'Correct the rows with errors and preview again; nothing was imported', { rows: rowList(errors) });
      }
      const possible = rows.filter(row => row.status === 'POSSIBLE_DUPLICATE');
      const possibleRows = new Set(rowList(possible));
      const invalid = [...confirmed].filter(row => !possibleRows.has(row)).sort((a, b) => a - b);
      if (invalid.length > 0) {
        throw new AppError(422, 'IMPORT_CONFIRMATION_INVALID', 'Only rows marked POSSIBLE_DUPLICATE can be confirmed; nothing was imported', { rows: invalid });
      }
      const unconfirmed = possible.filter(row => !confirmed.has(row.row));
      if (unconfirmed.length > 0) {
        throw new AppError(422, 'IMPORT_UNCONFIRMED_DUPLICATES',
          'Confirm each possible duplicate as new, or remove it from the file and preview again; nothing was imported', { rows: rowList(unconfirmed) });
      }

      if (isMenuImportKind(input.kind)) {
        // 3.7: the batch id is chosen first; the price history and audit rows point to it (deferred foreign keys).
        const batchId = randomUUID();
        const updates = rows.filter(row => row.status === 'UPDATE');
        const sizes: MenuImportSizeChange[] = [];
        const prices: MenuImportPriceChange[] = [];
        for (const row of updates) {
          if (row.command?.kind !== input.kind) throw new Error(`Row ${row.row} has no menu change`);
          if (row.command.size) sizes.push({ row: row.row, ...row.command.size });
          if (row.command.price) prices.push({ row: row.row, ...row.command.price });
        }
        if (updates.length > 0) {
          try {
            await this.targets.menu.applyMenuImport({ batch_id: batchId, kind: input.kind, file_name: input.file_name, sizes, prices }, auth);
          } catch (error) {
            if (error instanceof MenuImportRowFailure) rowFailed(error.row, error.failure);
            throw error;
          }
        }
        return tx.insertBatch({
          kind: input.kind, file_name: input.file_name, file_sha256: fileSha256,
          rows_total: rows.length, rows_new: updates.length, rows_skipped: rows.length - updates.length,
        }, auth, batchId);
      }

      const toInsert = rows.filter(row => row.status === 'NEW' || row.status === 'POSSIBLE_DUPLICATE');
      const createdLocations = new Map<number, string>();
      for (const row of toInsert) {
        // 5.2: a recipe's command is on its first row; its other rows (also counted as new) have none.
        if (!row.command) continue;
        try {
          await this.insert(row.command, auth, row.row, createdLocations);
        } catch (error) {
          // The transaction is rolled back; report which row failed and why.
          rowFailed(row.row, error);
        }
      }
      return tx.insertBatch({
        kind: input.kind,
        file_name: input.file_name,
        file_sha256: fileSha256,
        rows_total: rows.length,
        rows_new: toInsert.length,
        rows_skipped: rows.length - toInsert.length,
      }, auth);
    });
  }

  private async insert(command: ImportCommand, auth: AuthContext, row: number, createdLocations: Map<number, string>): Promise<void> {
    switch (command.kind) {
      case 'units': await this.targets.uoms.create(command.body, auth); return;
      case 'brands': await this.targets.brands.create(command.body, auth); return;
      case 'suppliers': await this.targets.suppliers.create(command.body, auth); return;
      case 'items': await this.targets.items.create(command.body, auth); return;
      case 'pack_variants': await this.targets.packVariants.create(command.body, auth); return;
      case 'opening_stock': await this.targets.stock.createOpening(command.body, auth); return;
      case 'menu_sizes':
      case 'menu_prices':
        throw new Error('Menu imports are written in one menu write, not row by row');
      case 'menu_recipes':
      case 'batch_recipes': {
        // The import's own retry identity per recipe; base_version_id null: only first recipes are imported (ADR-0017).
        const kind = command.kind === 'batch_recipes' ? 'BATCH' : 'MENU';
        await this.targets.recipes.save(kind, command.target_id, command.body, `import-${randomUUID()}`, auth);
        if (command.group_id !== null) await this.targets.recipes.setGroup(kind, command.target_id, { group_id: command.group_id }, auth);
        return;
      }
      case 'locations': {
        const parentId = command.parent === null ? undefined
          : 'id' in command.parent ? command.parent.id : createdLocations.get(command.parent.row);
        if (command.parent !== null && parentId === undefined) throw new Error('Parent location row was not created before its child');
        const location = await this.targets.stockLocations.create(
          parentId === undefined ? command.body : { ...command.body, parent_id: parentId }, auth);
        createdLocations.set(row, location.id);
      }
    }
  }
}
