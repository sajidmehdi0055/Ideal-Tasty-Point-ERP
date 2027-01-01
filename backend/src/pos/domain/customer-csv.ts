import { csvFile, moment, num, text } from '../../platform/text/csv.js';
import type { CustomerExportRow } from './pay-types.js';

/** The customer list as a file (Mahir 9.4, contract 6): no address, email, note or credit. */
export const CUSTOMER_CSV_COLUMNS = ['name', 'phone', 'type', 'group', 'level', 'orders', 'spend', 'last_order', 'customer_since', 'active'] as const;

/** `spend_in_period` after `spend` for the top buyers (CRM-2). */
export function customersCsv(rows: readonly CustomerExportRow[], withPeriod = false): string {
  const columns = withPeriod ? CUSTOMER_CSV_COLUMNS.flatMap(column => (column === 'spend' ? [column, 'spend_in_period'] : [column])) : CUSTOMER_CSV_COLUMNS;
  return csvFile(columns, rows.map(row => [
    text(row.name), text(row.phone), text(row.customer_type), text(row.group_name), text(row.level_name), num(row.order_count), num(row.spend),
    ...(withPeriod ? [num(row.spend_in_period ?? null)] : []),
    moment(row.last_order_at), moment(row.created_at), text(String(row.active))]));
}
