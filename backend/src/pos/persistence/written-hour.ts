/**
 * Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md, H-1): when an order was written, in Asia/Karachi
 * whatever the time zone of the server or the session (`created_at` is a timestamptz). `order` and `day` are the
 * aliases of pos_order and of a row with the business date. Fixed texts only.
 */
const written = (order: string) => `(${order}.created_at AT TIME ZONE 'Asia/Karachi')`;
/** The clock hour, 0 to 23. */
export const writtenHourSql = (order: string) => `EXTRACT(HOUR FROM ${written(order)})::int`;
/** Written on the date of its own business day: not after its midnight (H-2). */
export const ownDateSql = (order: string, day: string) => `${written(order)}::date = ${day}.business_date`;
