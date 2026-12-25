import { csvFile, num, text } from '../../platform/text/csv.js';
import type { CustomerExportRow } from './pay-types.js';

/** The customer list as a file (Mahir 9.4, contract 6): no address, email, note or credit. */
export const CUSTOMER_CSV_COLUMNS = ['name', 'phone', 'type', 'group', 'level', 'orders', 'spend', 'last_order', 'customer_since', 'active'] as const;

export const customersCsv = (rows: readonly CustomerExportRow[]): string => csvFile(CUSTOMER_CSV_COLUMNS, rows.map(row => [
  text(row.name), text(row.phone), text(row.customer_type), text(row.group_name), text(row.level_name), num(row.order_count), num(row.spend),
  text(row.last_order_at), text(row.created_at), text(String(row.active))]));
