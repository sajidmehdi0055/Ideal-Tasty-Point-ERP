import type { Pool } from 'pg';
import { z } from 'zod';
import { requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, karachiDateTime, num, text, type Cell } from '../../platform/text/csv.js';
import { karachiToday } from '../../platform/text/karachi-date.js';
import { CLOSING_DAY_MAX_DAYS, daysInRange } from '../domain/stock-count.js';
import { STOCK_REPORT_MAX_ROWS } from '../domain/stock-reports.js';
import {
  dailyVarianceQuerySchema, itemVarianceQuerySchema, type DailyVarianceReport, type ItemVarianceReport, type VarianceRow,
} from '../domain/variance.js';
import { PgVarianceRepository } from '../persistence/pg-variance-repository.js';
import { tooLarge } from './stock-report-service.js';

const VARIANCE_HEADERS = ['day', 'item_code', 'item_name', 'category', 'place', 'unit', 'status', 'count_number', 'count_type', 'last_counted_at',
  'counted_at', 'first_count', 'opening', 'came_in', 'went_out', 'wasted', 'recipe', 'used', 'should_be', 'counted', 'difference', 'difference_pct',
  'difference_rs', 'estimated', 'reason'] as const;
const when = (iso: string | null) => text(iso === null ? null : karachiDateTime(iso));
const yesNo = (value: boolean) => text(value ? 'yes' : 'no');
const varianceCells = (row: VarianceRow): Cell[] => [
  text(row.day), text(row.item.item_code), text(row.item.item_name), text(row.item.category_name), text(row.place.name), text(row.item.base_uom),
  text(row.status), text(row.count?.number), text(row.count?.type), when(row.last_counted_at), when(row.counted_at), yesNo(row.first_count),
  num(row.opening), num(row.came_in), num(row.went_out), num(row.wasted), num(row.recipe), num(row.used), num(row.book), num(row.counted),
  num(row.difference), num(row.difference_pct), num(row.difference_value), yesNo(row.estimated), text(row.reason),
];

/** Mahir 6.6 (docs/engineering/mahir-6.6-daily-variance-contract.md 3, 4): permission, then query, then read. */
export class VarianceService {
  constructor(private readonly pool: Pool | undefined, private readonly now: () => Date = () => new Date()) {}

  private repository(): PgVarianceRepository {
    if (!this.pool) throw new Error('The variance reports need the database pool of the notifications module');
    return new PgVarianceRepository(this.pool);
  }

  /** V-10: as Din ka hisaab with Rs. */
  private allowed(context: unknown): AuthContext {
    const auth = requirePermission(context, 'count.finalise');
    requirePermission(auth, 'item.cost.view');
    return auth;
  }

  private notAfterToday(field: string, day: string): void {
    if (day > karachiToday(this.now())) throw new z.ZodError([{ code: 'custom', path: [field], message: `${field} must not be in the future`, input: day }]);
  }

  async daily(context: unknown, rawQuery: unknown): Promise<DailyVarianceReport> {
    const auth = this.allowed(context);
    const query = dailyVarianceQuerySchema.parse(rawQuery ?? {});
    this.notAfterToday('day', query.day);
    const asAt = this.now().toISOString();
    const result = await this.repository().daily(query, STOCK_REPORT_MAX_ROWS, auth);
    if (result.rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    return { as_at: asAt, day: query.day, location_id: query.location_id ?? null, ...result };
  }

  async dailyCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.daily(context, rawQuery);
    return { filename: `daily-variance-${report.day}.csv`, body: csvFile(VARIANCE_HEADERS, report.rows.map(varianceCells)) };
  }

  /** V-11: one item at one place, at most 31 days. */
  async item(context: unknown, rawQuery: unknown): Promise<ItemVarianceReport> {
    const auth = this.allowed(context);
    const query = itemVarianceQuerySchema.parse(rawQuery ?? {});
    this.notAfterToday('date_to', query.date_to);
    if (daysInRange(query.date_from, query.date_to) > CLOSING_DAY_MAX_DAYS) {
      throw new AppError(400, 'RANGE_TOO_LONG', `At most ${CLOSING_DAY_MAX_DAYS} days at once`, { max_days: CLOSING_DAY_MAX_DAYS });
    }
    const asAt = this.now().toISOString();
    const { totals, rows, ...rest } = await this.repository().item(query, auth);
    // Every row starts from the row before it: then the first opening and the last count belong to the sums.
    const follows = rows.length > 0 && rows.every((row, i) => i === 0 || row.last_counted_at === rows[i - 1]!.counted_at);
    return {
      as_at: asAt, date_from: query.date_from, date_to: query.date_to, ...rest, rows,
      totals: { ...totals, opening: follows ? rows[0]!.opening : null, counted: follows ? rows.at(-1)!.counted : null },
    };
  }

  async itemCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.item(context, rawQuery);
    return { filename: `item-variance-${report.date_from}-${report.date_to}.csv`, body: csvFile(VARIANCE_HEADERS, report.rows.map(varianceCells)) };
  }
}
