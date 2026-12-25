/**
 * The day and the difference of a stock count line (Mahir 4.7 D-8, D-12), one definition for Din ka hisaab
 * (closing-day-read.ts) and Daily variance (6.6 V-1, V-2, pg-variance-repository.ts).
 */

/** The day of count `c` (a row of stock_count): its business date, or (count before 4.7) its creation day in Asia/Karachi. */
export const countDaySql = (c: string) => `COALESCE(${c}.business_date, (${c}.created_at AT TIME ZONE 'Asia/Karachi')::date)`;

/**
 * Joins to `c` (a row with the count's `status`), `l` (stock_count_line) and `im` (item_master); gives x.diff, x.value and x.reason_id.
 * FINALISED: the stored difference, value and reason, never recomputed. SUBMITTED: counted − book at count,
 * round(difference × today's cost, 2) and the draft reason (an estimate).
 */
export const COUNT_DIFFERENCE_JOINS = `LEFT JOIN stock_count_result r ON r.stock_count_line_id = l.id
  LEFT JOIN stock_count_line_reason lr ON lr.line_id = l.id
  LEFT JOIN item_cost ic ON ic.item_id = l.item_id
  CROSS JOIN LATERAL (SELECT
      CASE WHEN c.status = 'FINALISED' THEN r.difference_quantity ELSE l.counted_quantity - l.book_at_count END AS diff,
      CASE WHEN c.status = 'FINALISED' THEN r.difference_value
           ELSE round((l.counted_quantity - l.book_at_count) * COALESCE(ic.avg_cost, im.default_price), 2) END AS value,
      CASE WHEN c.status = 'FINALISED' THEN r.reason_id ELSE lr.reason_id END AS reason_id) x`;
