import { hasPermission, requireAnyPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { csvFile, CSV_EXPORT_MAX_ROWS, moment, num, text, type Cell } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import {
  ADJUSTMENT_DOCUMENT_CSV, ADJUSTMENT_DOCUMENT_CSV_VALUE, ADJUSTMENT_LINE_CSV, ADJUSTMENT_LINE_CSV_VALUE, ADJUSTMENT_REASON_CSV,
  ADJUSTMENT_REASON_CSV_VALUE, adjustmentApproveSchema, adjustmentCreateSchema, adjustmentExportQuerySchema, adjustmentFilterSchema,
  adjustmentLineQuerySchema, adjustmentListQuerySchema, adjustmentRejectSchema, reasonCreateSchema, reasonListQuerySchema, reasonUpdateSchema,
  type AdjustmentAccess,
} from '../domain/stock-adjustment.js';
import { isReservedCountReason } from '../domain/stock-count.js';
import type { StockAdjustmentRepository } from './stock-adjustment-repository.js';

const notFound = () => new AppError(404, 'ADJUSTMENT_NOT_FOUND', 'Stock adjustment not found');
const reasonNotFound = () => new AppError(404, 'ADJUSTMENT_REASON_NOT_FOUND', 'Adjustment reason not found');
const READ_CODES = ['stock.adjust', 'stock.adjust.request'] as const;

/**
 * Mahir 4.6 stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md 5, 6): login -> permission (403) ->
 * Idempotency-Key and body (400) -> branch / place (404) -> rules (409 / 403). Reading and writing: stock.adjust
 * or stock.adjust.request; deciding: stock.adjust (and an Owner / Manager user row, checked by the repository and
 * the database); reasons setup: stock.adjust.reason.manage (Owner only).
 */
export class StockAdjustmentService {
  constructor(private readonly repository: StockAdjustmentRepository) {}

  private access(auth: AuthContext): AdjustmentAccess {
    return { canSeeCost: hasPermission(auth, 'item.cost.view'), canSeeStock: hasPermission(auth, 'stock.view'), holdsAdjust: hasPermission(auth, 'stock.adjust') };
  }

  async listReasons(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    return this.repository.listReasons(reasonListQuerySchema.parse(query ?? {}).include_closed === 'true', auth);
  }

  private static refuseReserved(name: string | undefined) {
    if (name !== undefined && isReservedCountReason(name)) {
      throw new AppError(400, 'RESERVED_REASON', 'Names starting with "Stock count CNT-" are kept for the stock count');
    }
  }

  async createReason(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.adjust.reason.manage');
    const input = reasonCreateSchema.parse(body);
    StockAdjustmentService.refuseReserved(input.name);
    return this.repository.createReason(input, auth);
  }

  async updateReason(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'stock.adjust.reason.manage');
    const input = reasonUpdateSchema.parse(body);
    StockAdjustmentService.refuseReserved(input.name);
    const parsed = idSchema.safeParse(id);
    const row = parsed.success ? await this.repository.updateReason(parsed.data, input, auth) : null;
    if (!row) throw reasonNotFound();
    return row;
  }

  async create(body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    const key = idempotencyKeyOf(keyHeader);
    return this.repository.create(adjustmentCreateSchema.parse(body), { key, hash: requestHash('STOCK_ADJUSTMENT', body) }, auth, this.access(auth));
  }

  private async decide(id: unknown, decision: 'APPROVED' | 'REJECTED', reason: string | null, body: unknown, keyHeader: string | string[] | undefined,
    auth: AuthContext) {
    const key = idempotencyKeyOf(keyHeader);
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw notFound();
    return this.repository.decide(parsed.data, { decision, reason }, { key, hash: requestHash(`STOCK_ADJUSTMENT_${decision}:${parsed.data}`, body ?? {}) },
      auth, this.access(auth));
  }

  async approve(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'stock.adjust');
    adjustmentApproveSchema.parse(body ?? {});
    return this.decide(id, 'APPROVED', null, body, keyHeader, auth);
  }

  async reject(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'stock.adjust');
    return this.decide(id, 'REJECTED', adjustmentRejectSchema.parse(body).reason, body, keyHeader, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    return this.repository.list(adjustmentListQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }

  async get(id: unknown, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    const parsed = idSchema.safeParse(id);
    const row = parsed.success ? await this.repository.get(parsed.data, auth, this.access(auth)) : null;
    if (!row) throw notFound();
    return row;
  }

  async listLines(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    return this.repository.listLines(adjustmentLineQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }

  async summary(query: unknown, context: unknown) {
    const auth = requireAnyPermission(context, READ_CODES);
    return this.repository.summary(adjustmentFilterSchema.parse(query ?? {}), auth, this.access(auth));
  }

  /** One of the three list views as CSV, same filters; more than CSV_EXPORT_MAX_ROWS rows -> 400 ADJUSTMENT_EXPORT_TOO_LARGE. */
  async exportCsv(query: unknown, context: unknown): Promise<{ filename: string; body: string }> {
    const auth = requireAnyPermission(context, READ_CODES);
    const access = this.access(auth);
    const { view, ...filters } = adjustmentExportQuerySchema.parse(query ?? {});
    const tooLarge = () => new AppError(400, 'ADJUSTMENT_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
      { max_rows: CSV_EXPORT_MAX_ROWS });
    const withValue = (columns: readonly string[], value: readonly string[]) => (access.canSeeCost ? [...columns, ...value] : columns);
    if (view === 'documents') {
      const page = await this.repository.list({ ...filters, limit: CSV_EXPORT_MAX_ROWS }, auth, access);
      if (page.next_cursor !== null) throw tooLarge();
      return { filename: 'stock-adjustments.csv', body: csvFile(withValue(ADJUSTMENT_DOCUMENT_CSV, ADJUSTMENT_DOCUMENT_CSV_VALUE), page.rows.map(row => {
        const cells: Cell[] = [text(row.number), text(row.status), text(row.business_date), moment(row.created_at), text(row.location.name),
          num(row.lines.length), text(row.created_by.name), text(row.created_by.role), text(row.decision?.decided_by.name), moment(row.decision?.decided_at),
          text(row.decision?.reason)];
        // POSTED: the stored totals; PENDING / REJECTED: today's cost (D-2), marked as the lines view marks it.
        if (access.canSeeCost) {
          cells.push(num(row.total_down), num(row.total_up),
            text((row.total_down ?? row.total_up ?? null) === null ? null : row.status === 'POSTED' ? 'STORED' : 'ESTIMATE'));
        }
        return cells;
      })) };
    }
    if (view === 'lines') {
      const page = await this.repository.listLines({ ...filters, limit: CSV_EXPORT_MAX_ROWS }, auth, access);
      if (page.next_cursor !== null) throw tooLarge();
      return { filename: 'stock-adjustment-lines.csv', body: csvFile(withValue(ADJUSTMENT_LINE_CSV, ADJUSTMENT_LINE_CSV_VALUE), page.rows.map(row => {
        const cells: Cell[] = [moment(row.at), text(row.business_date), text(row.document?.number), text(row.document?.status ?? 'POSTED'),
          text(row.location.name), text(row.item.code), text(row.item.name), text(row.direction), num(row.quantity), text(row.unit),
          num(row.quantity_base), text(row.base_unit), text(row.reason?.name ?? row.reason_text), text(row.note)];
        if (access.canSeeCost) cells.push(num(row.value), text(row.value === undefined || row.value === null ? null : row.value_estimated ? 'ESTIMATE' : 'STORED'));
        return cells;
      })) };
    }
    const summary = await this.repository.summary(filters, auth, access);
    return { filename: 'stock-adjustment-reasons.csv', body: csvFile(withValue(ADJUSTMENT_REASON_CSV, ADJUSTMENT_REASON_CSV_VALUE), summary.by_reason.map(row => {
      const cells: Cell[] = [text(row.name), text(row.direction), num(row.lines), text(row.quantity_by_unit.map(part => `${part.quantity} ${part.unit}`).join('; '))];
      if (access.canSeeCost) cells.push(num(row.value), num(row.previous_month_value));
      return cells;
    })) };
  }
}
