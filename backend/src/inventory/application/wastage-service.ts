import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { csvFile, CSV_EXPORT_MAX_ROWS, moment, num, text, type Cell } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { hasVisible } from '../../platform/text/plain-text.js';
import {
  createNoteSchema, decisionNoteSchema, WASTAGE_CSV_COLUMNS, WASTAGE_CSV_VALUE_COLUMNS, wastageCreateSchema, wastageDecisionSchema,
  wastageExportQuerySchema, wastageListQuerySchema, wastagePreviewQuerySchema, wastageSummaryQuerySchema,
  type WastageAccess, type WastageRow,
} from '../domain/wastage.js';
import type { WastageRepository } from './wastage-repository.js';

const notFound = () => new AppError(404, 'WASTAGE_NOT_FOUND', 'Wastage entry not found');
const noteRequired = (message: string) => new AppError(400, 'WASTAGE_NOTE_REQUIRED', message);
/** A sent note without any visible character counts as none. */
const given = (note: string | null | undefined) => (note === undefined || note === null || !hasVisible(note) ? null : note);

/** One export row as cells (the order export's cell rules, platform/text/csv.ts); value cells only with purchase.view. */
function exportCells(row: WastageRow, withValue: boolean): Cell[] {
  const cells: Cell[] = [
    moment(row.at), text(row.business_date), text(row.source), text(row.wastage_number), text(row.kind), text(row.status), text(row.location?.name),
    text(row.department_name), text(row.item?.code), text(row.item?.name ?? row.size?.item_name), text(row.size?.size_name), text(row.order_type),
    num(row.quantity), text(row.pack_label ?? row.item?.base_uom ?? (row.size ? 'plate' : null)), num(row.quantity_base), text(row.item?.base_uom),
    text(row.reason), text(row.note), text(row.spare_reason), num(row.order_number), text(row.recorded_by?.name), text(row.decided_by?.name),
    moment(row.decided_at), text(row.decision_note),
  ];
  if (withValue) cells.push(num(row.value), text(row.value === undefined || row.value === null ? null : row.value_is_estimate ? 'ESTIMATE' : 'STORED'));
  return cells;
}

/**
 * Mahir 5.5 wastage (docs/engineering/mahir-5.5-wastage-contract.md 4): login -> permission (403) ->
 * Idempotency-Key and body (400) -> branch / kitchen scope (404) -> rules (409 / 403). The repository reads the
 * caller's role from his user row.
 */
export class WastageService {
  constructor(private readonly repository: WastageRepository) {}

  private access(auth: AuthContext): WastageAccess {
    return { canSeeCost: hasPermission(auth, 'purchase.view'), canSeeStock: hasPermission(auth, 'stock.view'), canApprove: hasPermission(auth, 'wastage.approve') };
  }

  async create(body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'wastage.record');
    const key = idempotencyKeyOf(keyHeader);
    const input = wastageCreateSchema.parse(body);
    const note = given(input.note);
    if (input.reason === 'OTHER' && note === null) throw noteRequired('Write what happened ("Doosri" needs a note)');
    return this.repository.create({ ...input, note: note === null ? null : createNoteSchema.parse(note) },
      { key, hash: requestHash('WASTAGE', body) }, auth, this.access(auth));
  }

  async decide(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'wastage.approve');
    const key = idempotencyKeyOf(keyHeader);
    const input = wastageDecisionSchema.parse(body);
    const note = given(input.note);
    if (input.decision === 'REJECT' && note === null) throw noteRequired('Write why this wastage is rejected');
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw notFound();
    return this.repository.decide(parsed.data, { decision: input.decision, note: note === null ? null : decisionNoteSchema.parse(note) },
      { key, hash: requestHash(`DECIDE:${parsed.data}`, body) }, auth, this.access(auth));
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'wastage.view');
    return this.repository.list(wastageListQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }

  /** The filtered list as CSV; more than CSV_EXPORT_MAX_ROWS rows -> 400 WASTAGE_EXPORT_TOO_LARGE (narrow the filters). */
  async exportCsv(query: unknown, context: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'wastage.view');
    const access = this.access(auth);
    const rows = await this.repository.exportRows(wastageExportQuerySchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS, auth, access);
    if (rows.length > CSV_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'WASTAGE_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
        { max_rows: CSV_EXPORT_MAX_ROWS });
    }
    const columns = access.canSeeCost ? [...WASTAGE_CSV_COLUMNS, ...WASTAGE_CSV_VALUE_COLUMNS] : WASTAGE_CSV_COLUMNS;
    return { filename: 'wastage.csv', body: csvFile(columns, rows.map(row => exportCells(row, access.canSeeCost))) };
  }

  async summary(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'wastage.view');
    return this.repository.summary(wastageSummaryQuerySchema.parse(query ?? {}).date ?? null, auth, this.access(auth));
  }

  /** wastage.record or wastage.approve (contract 4). */
  async preview(query: unknown, context: unknown) {
    const auth = requireAuthenticated(context);
    if (!hasPermission(auth, 'wastage.record') && !hasPermission(auth, 'wastage.approve')) {
      throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "wastage.record" or "wastage.approve"');
    }
    return this.repository.preview(wastagePreviewQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'wastage.view');
    const parsed = idSchema.safeParse(id);
    const row = parsed.success ? await this.repository.get(parsed.data, auth, this.access(auth)) : null;
    if (!row) throw notFound();
    return row;
  }
}
