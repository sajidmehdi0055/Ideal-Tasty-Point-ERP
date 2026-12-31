import type { Pool, PoolClient } from 'pg';
import { namesOf as accountNames, idsFor as accountIds } from '../../accounts/application/activity-read-contract.js';
import { hasPermission, requireAllPermissions, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { namesOf as identityNames, idsFor as identityIds, peopleOf } from '../../identity/application/activity-read-contract.js';
import { namesOf as inventoryNames, idsFor as inventoryIds } from '../../inventory/application/activity-read-contract.js';
import { SEARCH_MAX_IDS, type SearchTerm } from '../../platform/db/name-rows.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { CSV_EXPORT_MAX_ROWS } from '../../platform/text/csv.js';
import { likePattern, toPage, type Page } from '../../platform/validation/paging.js';
import { namesOf as posNames, idsFor as posIds, orderByNumber } from '../../pos/application/activity-read-contract.js';

import { parseBillNo } from '../../pos/domain/bill-tax.js';
import type { OrderHistory, OrderHistoryEvent } from '../../pos/domain/order-history.js';
import type { PosOrder } from '../../pos/domain/order-types.js';
import { accessOf } from '../domain/access.js';
import { type Activity, type ActivityLogRow, type IdsByEntity, type NamesByEntity, type Section } from '../domain/activity-types.js';
import { activityCsv, present } from '../domain/present.js';
import {
  activityFiltersSchema, activityQuerySchema, countsQuerySchema, DAY_MS, NAME_SEARCH_DAYS, noQuerySchema, numberSearch, orderTrailQuerySchema, rangeOf, type ActivityFilters,
} from '../domain/schemas.js';
import { readLogCounts, readLogPage, readOrderEvents, type LogFilter } from '../persistence/activity-store.js';

/** The order reads the trail is made of: the POS order service, with its own checks and hiding rules (contract 8). */
export interface OrderTrailReads {
  getOrder(context: unknown, id: unknown): Promise<PosOrder>;
  orderHistory(context: unknown, id: unknown, query: unknown): Promise<OrderHistory>;
}
export type TrailEvent = OrderHistoryEvent | (Omit<OrderHistoryEvent, 'kind'> & { kind: 'BILL_REPRINTED' | 'READY_BEFORE_TAKE_BACK' | 'READY_TAKEN_BACK' });

const BATCH = 501;
/** Their own screens are limited to one kitchen; this one is not (contract 6). */
const NEVER: ReadonlySet<string> = new Set(['KITCHEN', 'STATION']);

/**
 * Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md): the composer of the activity log and the order trail.
 * It decides who sees which section, turns a search into record ids and gives the rows their names, all through the
 * read contracts of the modules. The branch always comes from the AuthContext. One READ ONLY transaction per request.
 */
export class ActivityService {
  constructor(private readonly pool: Pool | undefined, private readonly orders: OrderTrailReads, private readonly clock: () => Date = () => new Date()) {}

  private read<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('The activity log needs the database pool');
    return inTransaction(this.pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', work, 'Read and rollback failed', true);
  }

  async list(context: unknown, query: unknown): Promise<Page<Activity>> {
    const { auth, sections, hidden, unsearched } = this.caller(context);
    const { limit, cursor, ...filters } = activityQuerySchema.parse(query ?? {});
    const filter = this.filterOf(auth, sections, hidden, filters);
    return this.read(async client => {
      const ids = await searchIds(client, auth.branchId, filters.search, filter, unsearched);
      const rows = await readLogPage(client, {
        ...filter, important: filters.section === 'important', ids, before: cursor ? { at: cursor[0], id: cursor[1] } : null, limit: limit + 1,
      });
      const page = toPage(rows, limit, row => [row.at_text, row.id], row => row);
      return { rows: await this.named(client, auth, page.rows), next_cursor: page.next_cursor };
    });
  }

  async counts(context: unknown, query: unknown) {
    const { auth, sections, hidden } = this.caller(context);
    const filters = countsQuerySchema.parse(query ?? {});
    const counts = await this.read(client => readLogCounts(client, this.filterOf(auth, sections, hidden, { ...filters, section: 'all' })));
    const of = (section: Section) => counts.get(section) ?? { total: 0, important: 0 };
    return {
      important: sections.reduce((sum, section) => sum + of(section).important, 0),
      all: sections.reduce((sum, section) => sum + of(section).total, 0),
      sections: sections.map(section => ({ section, count: of(section).total })),
    };
  }

  async people(context: unknown, query: unknown) {
    const { auth } = this.caller(context);
    noQuerySchema.parse(query ?? {});
    return this.read(client => peopleOf(client, auth.branchId));
  }

  async exportCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const { auth, sections, hidden, unsearched } = this.caller(context);
    const filters = activityFiltersSchema.parse(query ?? {});
    const filter = this.filterOf(auth, sections, hidden, filters);
    const rows = await this.read(async client => {
      const ids = await searchIds(client, auth.branchId, filters.search, filter, unsearched);
      const found: ActivityLogRow[] = [];
      for (;;) {
        const last = found.at(-1);
        const batch = await readLogPage(client, {
          ...filter, important: filters.section === 'important', ids, before: last ? { at: last.at_text, id: last.id } : null, limit: BATCH,
        });
        found.push(...batch);
        if (found.length > CSV_EXPORT_MAX_ROWS) {
          throw new AppError(400, 'ACTIVITY_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`, { max_rows: CSV_EXPORT_MAX_ROWS });
        }
        if (batch.length < BATCH) break;
      }
      const answer: Activity[] = [];
      for (let from = 0; from < found.length; from += BATCH) answer.push(...await this.named(client, auth, found.slice(from, from + BATCH)));
      return answer;
    });
    return { filename: 'activity.csv', body: activityCsv(rows, sections.includes('USERS')) };
  }

  /** Contract 8: one order by its order number, else by its bill number, with everything that happened to it. */
  async orderTrail(context: unknown, query: unknown) {
    const { auth } = this.caller(context);
    requireAllPermissions(context, ['activity.view', 'pos.order.view']);
    const { number } = orderTrailQuerySchema.parse(query ?? {});
    const match = await this.read(async client => {
      const found = await orderByNumber(client, auth.branchId, number);
      const orderId = found.order ?? found.bill?.order_id ?? null;
      if (orderId === null) throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
      const extra = await readOrderEvents(client, auth.branchId, orderId);
      const names = await loadNames(client, auth.branchId, {
        person: extra.map(event => event.actor_id), department: extra.flatMap(event => event.department_id ?? []),
        order_line: extra.flatMap(event => event.line_ids ?? []),
      });
      const events: TrailEvent[] = extra.map(event => ({
        at: event.at, kind: event.kind, by_name: names.person?.get(event.actor_id)?.name ?? null, counter_name: null,
        department_name: event.department_id === null ? null : names.department?.get(event.department_id)?.name ?? null,
        details: event.kind === 'BILL_REPRINTED' ? { copy_no: event.copy_no } : {
          batch_no: event.batch_no,
          lines: (event.line_ids ?? []).map(id => names.order_line?.get(id)).filter(line => line !== undefined)
            .map(line => ({ item_name: line.name ?? null, size_name: null, quantity: Number(line.quantity), kind: line.kind ?? null })),
        },
      }));
      return { found, orderId, events };
    });
    const [order, history] = [await this.orders.getOrder(context, match.orderId), await this.orders.orderHistory(context, match.orderId, {})];
    const events: TrailEvent[] = [...history.events, ...match.events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const byOrder = match.found.order !== null;
    return {
      matched_by: byOrder ? 'ORDER' as const : 'BILL' as const,
      ...(byOrder && match.found.bill && match.found.bill.order_id !== match.orderId ? { bill_match: { order_number: Number(match.found.bill.order_number) } } : {}),
      order: {
        id: order.id, order_number: order.order_number, token_no: order.token_no, order_type: order.order_type, table_name: order.table_name,
        total: order.grand_total, payment_state: order.payment_state,
      },
      events, server_time: history.server_time,
    };
  }

  /** 401 / 403, then the sections the person may see. None: 403. */
  private caller(context: unknown): { auth: AuthContext; sections: Section[]; hidden: string[] | null; unsearched: string[] } {
    const auth = requirePermission(context, 'activity.view');
    const { sections, hidden, unsearched } = accessOf(code => hasPermission(auth, code));
    if (NEVER.has(auth.role) || sections.length === 0) throw new AppError(403, 'FORBIDDEN', 'Your role cannot see the activity log');
    return { auth, sections, hidden, unsearched };
  }

  private filterOf(auth: AuthContext, allowed: Section[], hidden: string[] | null, filters: Pick<ActivityFilters, 'from' | 'to' | 'kind' | 'person' | 'section'>): LogFilter {
    const { section } = filters;
    const one = section !== 'important' && section !== 'all';
    if (one && !allowed.includes(section)) throw new AppError(403, 'FORBIDDEN', 'You may not see this section of the activity log');
    return { branchId: auth.branchId, ...rangeOf(filters, this.clock()), sections: one ? [section] : allowed, hidden, kind: filters.kind ?? null, person: filters.person ?? null };
  }

  private named(client: PoolClient, auth: AuthContext, rows: readonly ActivityLogRow[]): Promise<Activity[]> {
    return present(rows, ids => loadNames(client, auth.branchId, ids));
  }
}

/** Every module names its own records. One after the other: they share the request's one connection. */
async function loadNames(client: PoolClient, branchId: string, ids: IdsByEntity): Promise<NamesByEntity> {
  const names: Record<string, ReadonlyMap<string, Readonly<Record<string, string | null>>>> = {};
  for (const read of [posNames, inventoryNames, accountNames, identityNames]) Object.assign(names, await read(client, branchId, ids));
  return names;
}

/**
 * Contract 7: the typed text becomes record ids here and never reaches an audit row; the newest 50 of all modules. A document
 * number is searched in the whole range, a name in 7 days. Mahir 11.3: a text that could also be a bill number with any mark
 * ("itp41", "K2-41") is a name when no document has it.
 */
async function searchIds(client: PoolClient, branchId: string, typed: string | undefined, range: { from: string; to: string }, unsearched: readonly string[]): Promise<string[] | null> {
  if (typed === undefined) return null;
  const idsOf = async (term: SearchTerm) => {
    const found: { id: string; at: string }[] = [];
    for (const read of [posIds, inventoryIds, accountIds, identityIds]) found.push(...await read(client, branchId, term, unsearched));
    return found.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, SEARCH_MAX_IDS).map(row => row.id);
  };
  const number = numberSearch(typed);
  if (number) return idsOf({ number });
  const marked = parseBillNo(typed);
  const documents = marked ? await idsOf({ number: { prefix: marked.mark, digits: marked.number } }) : [];
  if (documents.length > 0) return documents;
  if (Date.parse(range.to) - Date.parse(range.from) > NAME_SEARCH_DAYS * DAY_MS) {
    throw new AppError(400, 'VALIDATION_ERROR', `Naam se talash ${NAME_SEARCH_DAYS} din tak`);
  }
  return idsOf({ pattern: likePattern(typed) });
}
