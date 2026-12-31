import { csvFile, moment, num, text } from '../../platform/text/csv.js';
import type { ComplaintRow, ReviewRow } from './feedback-schemas.js';
import { flag } from './menu-export.js';

/** Mahir 9.1: the CSV files of complaints and reviews: the rows of the filtered list, every cell through platform/text/csv.ts. */
export const COMPLAINT_CSV_COLUMNS = ['complaint_no', 'created_at', 'order_number', 'contact_name', 'contact_phone', 'category', 'subject', 'priority',
  'status', 'overdue', 'assigned_to', 'due_at'] as const;

export function complaintsCsv(rows: readonly ComplaintRow[]): string {
  return csvFile(COMPLAINT_CSV_COLUMNS, rows.map(x => [
    text(x.complaint_no), moment(x.created_at), num(x.order?.order_number), text(x.contact_name), text(x.contact_phone), text(x.category), text(x.subject),
    text(x.priority), text(x.status), flag(x.overdue), text(x.assigned_to?.name), moment(x.due_at)]));
}

export const REVIEW_CSV_COLUMNS = ['created_at', 'order_number', 'contact_name', 'contact_phone', 'food', 'delivery', 'staff', 'low', 'remark',
  'written_by', 'complaint_made', 'complaint_no'] as const;

export function reviewsCsv(rows: readonly ReviewRow[]): string {
  return csvFile(REVIEW_CSV_COLUMNS, rows.map(x => [
    moment(x.created_at), num(x.order?.order_number), text(x.contact_name), text(x.contact_phone), num(x.food), num(x.delivery), num(x.staff), flag(x.low),
    text(x.remark), text(x.created_by_name), flag(x.complaint_made), text(x.complaint?.complaint_no)]));
}
