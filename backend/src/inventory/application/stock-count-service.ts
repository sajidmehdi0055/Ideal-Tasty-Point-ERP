import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, CSV_EXPORT_MAX_ROWS, karachiDateTime, num, text, type Cell } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { reasonCreateSchema, reasonListQuerySchema, reasonUpdateSchema } from '../domain/stock-adjustment.js';
import {
  CLOSING_DAY_CSV, CLOSING_DAY_CSV_VALUE, CLOSING_DAY_MAX_DAYS, closingDayQuerySchema, COUNT_LIST_CSV, COUNT_LIST_CSV_VALUE, countDateAllowed,
  dailyListQuerySchema, dailyListUpdateSchema, daysInRange, karachiClock,
  stockCountAddLinesSchema, stockCountCancelSchema, stockCountEntriesSchema, stockCountFinaliseSchema, stockCountIdSchema,
  stockCountListQuerySchema, stockCountPendingQuerySchema, stockCountReasonsSchema, stockCountSendBackSchema, stockCountStartSchema,
  stockCountSubmitSchema,
  type ClosingDay, type StockCountRecord,
} from '../domain/stock-count.js';
import { serializeCountSummary, serializeStockCount } from '../domain/stock-count-view.js';
import type { StockCountRepository } from './stock-count-repository.js';

const notFound = () => new AppError(404, 'COUNT_NOT_FOUND', 'Stock count not found');
/** CSV times in Asia/Karachi (karachiDateTime), empty when there is none. */
const karachi = (iso: string | null) => (iso === null ? null : karachiDateTime(iso));
const reasonNotFound = () => new AppError(404, 'COUNT_REASON_NOT_FOUND', 'Count-difference reason not found');
const locationNotFound = () => new AppError(404, 'NOT_FOUND', 'Referenced location not found');

/** Din ka hisaab without item.cost.view: every Rs figure left out (contract 5.3). */
function withoutCost(day: ClosingDay): ClosingDay {
  return {
    from: day.from, to: day.to,
    rows: day.rows.map(row => ({
      business_date: row.business_date, location_id: row.location_id, location_name: row.location_name, status: row.status,
      count_id: row.count_id, count_number: row.count_number, count_type: row.count_type, difference_lines: row.difference_lines,
      top_item: row.top_item === null ? null : {
        item_id: row.top_item.item_id, item_name: row.top_item.item_name, base_uom: row.top_item.base_uom,
        difference_quantity: row.top_item.difference_quantity,
      },
    })),
    by_reason: day.by_reason.map(row => ({ reason_id: row.reason_id, name: row.name, lines: row.lines })),
    totals: { difference_lines: day.totals.difference_lines, not_counted_locations: day.totals.not_counted_locations },
  };
}

/**
 * ADR-0019 D-04 stock count. Permission first (403), then branch / kitchen
 * scope (404). Every response goes through serializeStockCount: book values
 * only for `count.finalise` (blind count, OQ-6).
 */
export class StockCountService {
  /** `clock`: test seam for the 12:00 Asia/Karachi rule (Mahir 4.7 D-3) and "today". */
  constructor(private readonly repository: StockCountRepository, private readonly clock: () => Date = () => new Date()) {}

  private view(record: StockCountRecord | null, auth: AuthContext) {
    if (!record) throw notFound();
    return serializeStockCount(record, hasPermission(auth, 'count.finalise'), hasPermission(auth, 'item.cost.view'));
  }

  async start(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const input = stockCountStartSchema.parse(body);
    const countType = input.count_type ?? 'SURPRISE';
    // D-3: only the start is limited; the database repeats the rule with its own clock (insert trigger).
    if (input.business_date !== undefined && !countDateAllowed(countType, input.business_date, this.clock())) {
      throw new AppError(400, 'COUNT_DATE_NOT_ALLOWED',
        "A surprise count is for today; a daily count for today, or for yesterday until 12:00 today");
    }
    const record = await this.repository.start({ ...input, count_type: countType }, auth);
    if (!record) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return this.view(record, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    const rows = await this.repository.list(stockCountListQuerySchema.parse(query ?? {}), auth);
    const finaliser = hasPermission(auth, 'count.finalise');
    const cost = hasPermission(auth, 'item.cost.view');
    return rows.map(row => serializeCountSummary(row, finaliser, cost));
  }

  /** The count list as CSV (design "Closing Inventory"), same filters; more than CSV_EXPORT_MAX_ROWS rows -> 400 COUNT_EXPORT_TOO_LARGE. */
  async exportListCsv(query: unknown, context: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'count.view');
    const rows = await this.list(query, auth);
    if (rows.length > CSV_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'COUNT_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
        { max_rows: CSV_EXPORT_MAX_ROWS });
    }
    const withValue = hasPermission(auth, 'count.finalise') && hasPermission(auth, 'item.cost.view');
    return { filename: 'stock-counts.csv', body: csvFile(withValue ? [...COUNT_LIST_CSV, ...COUNT_LIST_CSV_VALUE] : COUNT_LIST_CSV, rows.map(row => {
      const cells: Cell[] = [text(row.count_number), text(row.count_type), text(row.business_date), text(row.location_name), text(row.scope),
        text(row.status), num(row.round), num(row.line_count), num(row.counted_line_count), text(row.started_by_name), text(karachi(row.created_at)),
        text(karachi(row.submitted_at)), text(karachi(row.finalised_at))];
      if (withValue) {
        cells.push(num(row.difference_line_count), num(row.short_value), num(row.over_value),
          text(row.value_estimated === null || row.value_estimated === undefined ? null : row.value_estimated ? 'ESTIMATE' : 'STORED'));
      }
      return cells;
    })) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    return this.view(await this.repository.get(stockCountIdSchema.parse(id), auth), auth);
  }

  async addLines(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.addLines(countId, stockCountAddLinesSchema.parse(body).item_ids, auth), auth);
  }

  async saveEntries(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.saveEntries(countId, stockCountEntriesSchema.parse(body), auth), auth);
  }

  async submit(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const countId = stockCountIdSchema.parse(id);
    stockCountSubmitSchema.parse(body ?? {});
    return this.view(await this.repository.submit(countId, auth), auth);
  }

  async sendBack(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    const input = stockCountSendBackSchema.parse(body);
    const lineIds = [...new Set(input.line_ids ?? [])];
    // Master decision 2: the finaliser ticks the lines; nothing is pre-selected.
    if (lineIds.length === 0) {
      throw new AppError(400, 'RECOUNT_LINES_REQUIRED', 'Choose at least one line to count again');
    }
    return this.view(await this.repository.sendBack(countId, { reason: input.reason, line_ids: lineIds }, auth), auth);
  }

  async finalise(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.finalise(countId, stockCountFinaliseSchema.parse(body), auth), auth);
  }

  /* ---------- Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md 5) ---------- */

  /** PUT /:id/reasons (D-6): the finaliser's reason per line of a SUBMITTED count. */
  async setReasons(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.setReasons(countId, stockCountReasonsSchema.parse(body).lines, auth), auth);
  }

  async listReasons(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    return this.repository.listReasons(reasonListQuerySchema.parse(query ?? {}).include_closed === 'true', auth);
  }

  async createReason(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.reason.manage');
    return this.repository.createReason(reasonCreateSchema.parse(body), auth);
  }

  async updateReason(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.reason.manage');
    const input = reasonUpdateSchema.parse(body);
    const parsed = idSchema.safeParse(id);
    const row = parsed.success ? await this.repository.updateReason(parsed.data, input, auth) : null;
    if (!row) throw reasonNotFound();
    return row;
  }

  async dailyList(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.view');
    const rows = await this.repository.dailyList(dailyListQuerySchema.parse(query ?? {}).location_id, auth);
    if (!rows) throw locationNotFound();
    return rows;
  }

  async updateDailyList(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const rows = await this.repository.updateDailyList(dailyListUpdateSchema.parse(body), auth);
    if (!rows) throw locationNotFound();
    return rows;
  }

  /** Din ka hisaab (5.3): default today (Asia/Karachi); at most 31 days; Rs only with item.cost.view. */
  async day(query: unknown, context: unknown): Promise<ClosingDay> {
    const auth = requirePermission(context, 'count.finalise');
    const input = closingDayQuerySchema.parse(query ?? {});
    const today = karachiClock(this.clock()).today;
    const from = input.date_from ?? input.date_to ?? today;
    const to = input.date_to ?? (input.date_from === undefined ? today : input.date_from);
    if (daysInRange(from, to) > CLOSING_DAY_MAX_DAYS) {
      throw new AppError(400, 'RANGE_TOO_LONG', `At most ${CLOSING_DAY_MAX_DAYS} days at once`, { max_days: CLOSING_DAY_MAX_DAYS });
    }
    const day = await this.repository.closingDay({ from, to, location_id: input.location_id, count_type: input.count_type }, auth);
    return hasPermission(auth, 'item.cost.view') ? day : withoutCost(day);
  }

  async dayCsv(query: unknown, context: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'count.finalise');
    const day = await this.day(query, auth);
    const cost = hasPermission(auth, 'item.cost.view');
    const name = day.from === day.to ? `din-ka-hisaab-${day.from}.csv` : `din-ka-hisaab-${day.from}-${day.to}.csv`;
    return { filename: name, body: csvFile(cost ? [...CLOSING_DAY_CSV, ...CLOSING_DAY_CSV_VALUE] : CLOSING_DAY_CSV, day.rows.map(row => {
      const cells: Cell[] = [text(row.business_date), text(row.location_name), text(row.status), text(row.count_type), text(row.count_number),
        num(row.difference_lines), text(row.top_item?.item_name), num(row.top_item?.difference_quantity), text(row.top_item?.base_uom)];
      if (cost) {
        cells.push(num(row.short_value), num(row.over_value), num(row.net_value),
          text(row.value_estimated === null || row.value_estimated === undefined ? null : row.value_estimated ? 'ESTIMATE' : 'STORED'),
          num(row.top_item?.difference_value));
      }
      return cells;
    })) };
  }

  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const countId = stockCountIdSchema.parse(id);
    return this.view(await this.repository.cancel(countId, stockCountCancelSchema.parse(body).reason, auth), auth);
  }

  async movementsSince(id: unknown, lineId: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.finalise');
    const movements = await this.repository.movementsSince(stockCountIdSchema.parse(id), stockCountIdSchema.parse(lineId), auth);
    if (!movements) throw notFound();
    return movements;
  }

  async pendingTransfersIn(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'count.enter');
    const transfers = await this.repository.pendingTransfersIn(stockCountPendingQuerySchema.parse(query ?? {}).location_id, auth);
    if (!transfers) throw new AppError(404, 'NOT_FOUND', 'Referenced location not found');
    return transfers;
  }
}
