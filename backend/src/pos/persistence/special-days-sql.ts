import type { Pool } from 'pg';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import type { FollowUpAnswer } from '../domain/follow-up-calls.js';
import type { CustomerDays } from '../domain/pay-types.js';
import type { SpecialDayRow, SpecialDaysQuery } from '../domain/special-days.js';
import { readFigures, readLevelsOf, STATS_JSON } from './customer-figures-sql.js';
import type { Db } from './order-sql.js';
import { ts } from './sql-time.js';

/** CRM-4 (docs/engineering/crm-4-special-days-contract.md 3): the days of one customer; not in CUSTOMER_SELECT, which the Counter shares. */
export async function readCustomerDays(db: Db, customerId: string): Promise<CustomerDays> {
  const row = (await db.query<{ birthday: string | null; day1: string | null; name1: string; day2: string | null; name2: string }>({
    name: 'crm4-customer-days',
    text: `SELECT birthday, special_day_1 AS day1, special_day_1_name AS name1, special_day_2 AS day2, special_day_2_name AS name2
           FROM pos_customer WHERE id = $1`,
    values: [customerId],
  })).rows[0]!;
  return {
    birthday: row.birthday,
    special_days: [...(row.day1 ? [{ name: row.name1, day: row.day1 }] : []), ...(row.day2 ? [{ name: row.name2, day: row.day2 }] : [])],
  };
}

type DayDb = { id: string; name: string; sort_name: string; phone: string; blacklisted: boolean; date: string; in_days: number; slot: number; day_name: string | null; age: number | null };

/** The Karachi day of the database clock is read once per request. */
export const listSpecialDays = (pool: Pool, branchId: string, query: SpecialDaysQuery): Promise<Page<SpecialDayRow>> =>
  readFigures(pool, async db => {
    const { today } = (await db.query<{ today: string }>(`SELECT (clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date::text AS today`)).rows[0]!;
    return specialDaysFrom(db, branchId, today, query);
  });

/** R-6 to R-10. The days come first, then what is shown beside them, only for the customers of this page. */
export async function specialDaysFrom(db: Db, branchId: string, today: string, query: SpecialDaysQuery): Promise<Page<SpecialDayRow>> {
  const values: unknown[] = [branchId, query.days, query.limit + 1, today];
  if (query.cursor) values.push(...query.cursor);
  const found = (await db.query<DayDb>(
    `WITH n AS MATERIALIZED (SELECT $4::date + i AS day, i AS in_days FROM generate_series(0, $2::int - 1) i),
     -- 29 February shows on 28 February in a year without it.
     w AS MATERIALIZED (SELECT day, in_days, to_char(day, 'MM-DD') AS md FROM n
       UNION ALL SELECT day, in_days, '02-29' FROM n WHERE to_char(day, 'MM-DD') = '02-28' AND to_char(day + 1, 'MM-DD') <> '02-29')
     SELECT c.id, c.name, lower(c.name) AS sort_name, c.phone, c.blacklisted, w.day::text AS date, w.in_days, d.slot, d.day_name,
       CASE WHEN d.slot = 0 THEN (extract(year FROM w.day) - extract(year FROM c.date_of_birth))::int END AS age
     FROM pos_customer c
     CROSS JOIN LATERAL (VALUES (0, COALESCE(c.birthday, to_char(c.date_of_birth, 'MM-DD')), NULL), (1, c.special_day_1, c.special_day_1_name),
       (2, c.special_day_2, c.special_day_2_name)) d(slot, md, day_name)
     JOIN w ON w.md = d.md
     WHERE c.branch_id = $1 AND c.active AND c.no_contact_via IS NULL AND (d.slot <> 0 OR c.date_of_birth IS NULL OR c.date_of_birth < w.day)
       ${query.cursor ? 'AND (w.day, lower(c.name), c.id, d.slot) > ($5::date, $6::text, $7::uuid, $8::int)' : ''}
     ORDER BY w.day, lower(c.name), c.id, d.slot LIMIT $3::int`, values)).rows;
  const page = toPage(found, query.limit, row => [row.date, row.sort_name, row.id, row.slot], row => row);
  if (page.rows.length === 0) return { ...page, rows: [] };

  const ids = [...new Set(page.rows.map(row => row.id))];
  const levels = await readLevelsOf(db, branchId, ids);
  const beside = new Map((await db.query<{ id: string; last_order_at: string | null; open_call: boolean }>(
    `SELECT c.id, ${STATS_JSON} ->> 'last_order_at' AS last_order_at,
       EXISTS (SELECT 1 FROM pos_follow_up_call k WHERE k.branch_id = $1 AND k.customer_id = c.id AND k.status = 'OPEN') AS open_call
     FROM pos_customer c WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])`, [branchId, ids])).rows.map(row => [row.id, row]));
  const answers = new Map((await db.query<{ customer_id: string; date: string; at: string; answer: FollowUpAnswer }>(
    `SELECT DISTINCT ON (k.customer_id, k.special_date) k.customer_id, k.special_date::text AS date, ${ts('e.created_at')} AS at, e.answer
     FROM pos_follow_up_call k JOIN pos_follow_up_event e ON e.call_id = k.id AND e.event_no = k.version AND e.action = 'ANSWERED'
     WHERE k.branch_id = $1 AND k.customer_id = ANY($2::uuid[]) AND k.status = 'DONE' AND k.special_date = ANY($3::date[])
     ORDER BY k.customer_id, k.special_date, e.answer = 'WRONG_NUMBER', e.created_at DESC, e.id DESC`,
    [branchId, ids, [...new Set(page.rows.map(row => row.date))]])).rows.map(({ customer_id, date, ...answer }) => [`${customer_id} ${date}`, answer]));
  return {
    ...page, rows: page.rows.map(row => {
      const level = levels.get(row.id);
      const { last_order_at, open_call } = beside.get(row.id)!;
      return {
        date: row.date, in_days: row.in_days, what: row.slot === 0 ? 'BIRTHDAY' as const : 'NAMED' as const, name: row.day_name, age: row.age,
        customer: {
          id: row.id, name: row.name, phone: row.phone, blacklisted: row.blacklisted,
          level: level ? { id: level.id, name: level.name, colour: level.colour } : null, last_order_at,
        },
        open_call, answered: answers.get(`${row.id} ${row.date}`) ?? null,
      };
    }),
  };
}
