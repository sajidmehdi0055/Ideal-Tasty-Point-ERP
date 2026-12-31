import { csvFile, moment, num, text } from '../../platform/text/csv.js';
import type { CallsReport, FeedbackReport, ListsReport, ReturningReport, TopReport } from './crm-reports.js';

/** CRM-5: the five reports as files; the figures of the screen, times in the restaurant's time. A report with parts names the part in `section`. */
export const returningCsv = ({ months }: ReturningReport) => csvFile(['month', 'new', 'returned', 'total', 'lost', 'running'],
  months.map(row => [text(row.month), num(row.new), num(row.returned), num(row.total), num(row.lost), text(String(row.running))]));

export function topCsv({ rows }: TopReport): string {
  const money = rows.some(row => row.spend !== undefined);
  return csvFile(['rank', 'name', 'phone', 'level', 'orders', ...(money ? ['spend', 'average_bill'] : []), 'last_order', 'active'], rows.map((row, index) => [
    num(index + 1), text(row.name), text(row.phone), text(row.level?.name), num(row.order_count), ...(money ? [num(row.spend), num(row.average)] : []),
    moment(row.last_order_at), text(String(row.active))]));
}

export const callsCsv = ({ answers, people }: CallsReport) => csvFile(['section', 'name', 'answers', 'talked', 'no_answer', 'ordered_in_7_days'], [
  ...answers.map(row => [text('answer'), text(row.answer), num(row.count), num(null), num(null), num(row.ordered)]),
  ...people.map(row => [text('person'), text(row.name), num(row.count), num(row.talked), num(row.no_answer), num(row.ordered)])]);

export function feedbackCsv({ complaints, reviews }: FeedbackReport): string {
  const stars = reviews ? (['food', 'delivery', 'staff'] as const).map(part => [text('review'), text(part), text(null), num(reviews[part].count), num(null), num(null), num(null), num(reviews[part].average), moment(null)]) : [];
  return csvFile(['section', 'name', 'phone', 'count', 'solved', 'open', 'average_minutes', 'average_stars', 'last_at'], [
    ...(complaints?.categories ?? []).map(row => [text('complaint'), text(row.category), text(null), num(row.count), num(row.solved), num(row.open), num(row.minutes), num(null), moment(null)]),
    ...(complaints?.repeated ?? []).map(row => [text('repeated'), text(row.name), text(row.phone), num(row.count), num(null), num(null), num(null), num(null), moment(row.last_at)]),
    ...stars]);
}

export const listsCsv = ({ weeks }: ListsReport) => csvFile(['week_end', 'new', 'regular', 'not_seen', 'lost'],
  weeks.map(row => [text(row.day), num(row.new), num(row.regular), num(row.not_seen), num(row.lost)]));
