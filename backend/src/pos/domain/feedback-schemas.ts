import { z } from 'zod';
import {
  cursorParam, dateParam, enumListParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText,
} from '../../inventory/domain/paging.js';
import { AppError } from '../../errors.js';
import { optionalNote, optionalPhone, requiredNote } from './pay-schemas.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 9.1, customer complaints and reviews (docs/engineering/mahir-9.1-complaints-reviews-contract.md 2, 5): the fixed
 * lists, the request schemas (strict), the answer shapes and the rules that need no database.
 */
export const COMPLAINT_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'CANCELLED'] as const;
export const COMPLAINT_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const COMPLAINT_CATEGORIES = ['WRONG_ITEM', 'FOOD_QUALITY', 'LATE_DELIVERY', 'STAFF_BEHAVIOUR', 'BILLING', 'HYGIENE', 'PACKING', 'OTHER'] as const;
export const COMPLAINT_RECEIVED_VIA = ['PHONE', 'IN_PERSON', 'WHATSAPP', 'RIDER'] as const;
export type ComplaintStatus = typeof COMPLAINT_STATUSES[number];
export type ComplaintPriority = typeof COMPLAINT_PRIORITIES[number];
export type ComplaintCategory = typeof COMPLAINT_CATEGORIES[number];
export type ComplaintReceivedVia = typeof COMPLAINT_RECEIVED_VIA[number];

/** R-4: the only moves. The guard of pos_complaint repeats them. */
export const COMPLAINT_MOVES: Readonly<Record<ComplaintStatus, readonly ComplaintStatus[]>> = {
  OPEN: ['IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  IN_PROGRESS: ['RESOLVED', 'CANCELLED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: ['IN_PROGRESS'],
  CANCELLED: ['IN_PROGRESS'],
};
/** R-9: a review with any given rating below this is low. */
export const LOW_RATING_BELOW = 3;

/** The number people see: SH- and at least 4 digits. */
export const complaintNo = (number: number): string => `SH-${String(number).padStart(4, '0')}`;

export const complaintNotFound = () => new AppError(404, 'COMPLAINT_NOT_FOUND', 'Complaint not found');

/* ---------- answers ---------- */

interface Person { id: string; name: string }
export interface ComplaintRow {
  id: string; complaint_no: string; created_at: string; order: { id: string; order_number: number } | null;
  contact_name: string | null; contact_phone: string | null; category: ComplaintCategory; subject: string; priority: ComplaintPriority;
  status: ComplaintStatus; overdue: boolean; assigned_to: Person | null; due_at: string | null; version: number;
}
export interface ComplaintDetail extends Omit<ComplaintRow, 'order'> {
  description: string | null; received_via: ComplaintReceivedVia; created_by_name: string; review_id: string | null;
  order: { id: string; order_number: number; order_type: string; created_at: string } | null;
  lines: { order_line_id: string; item_name: string; size_name: string; quantity: number }[];
  events: {
    event_no: number; at: string; by_name: string; note: string | null; status: ComplaintStatus; priority: ComplaintPriority;
    assigned_to_name: string | null; due_at: string | null;
  }[];
}
export interface ComplaintSummary { open: number; in_progress: number; overdue: number; resolved: number; closed: number; cancelled: number }
export interface ReviewRow {
  id: string; created_at: string; order: { id: string; order_number: number } | null; contact_name: string | null; contact_phone: string | null;
  food: number | null; delivery: number | null; staff: number | null; remark: string | null; low: boolean; created_by_name: string;
  /** Null without complaint.view; `complaint_made` then still says that there is one. */
  complaint: { id: string; complaint_no: string } | null; complaint_made: boolean;
}
/** `average`: of every rating given, one decimal; null without any. */
export interface ReviewSummary { average: number | null; count: number; low: number; complaints: number }

/* ---------- queries ---------- */

const period = { from: dateParam.optional(), to: dateParam.optional() };
const wholePeriod = (value: { from?: string | undefined; to?: string | undefined }) =>
  (value.from === undefined) === (value.to === undefined) && (value.from === undefined || value.from <= value.to!);
const PERIOD_MESSAGE = { message: 'Send both from and to, from not after to', path: ['from'] };
const page = {
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
};
const complaintFilters = {
  status: enumListParam([...COMPLAINT_STATUSES, 'OVERDUE']).optional(),
  category: enumListParam(COMPLAINT_CATEGORIES).optional(),
  priority: enumListParam(COMPLAINT_PRIORITIES).optional(),
  assigned_to: z.union([z.literal('none'), idSchema]).optional(),
  search: searchParam.optional(),
  customer_id: idSchema.optional(),
  ...period,
};
export const complaintFiltersSchema = z.object(complaintFilters).strict().refine(wholePeriod, PERIOD_MESSAGE);
export const complaintListSchema = z.object({ ...complaintFilters, ...page }).strict().refine(wholePeriod, PERIOD_MESSAGE);
export type ComplaintFilters = z.infer<typeof complaintFiltersSchema>;
export type ComplaintListQuery = z.infer<typeof complaintListSchema>;

/** `customer_id` (complaints and reviews): the customer page, CRM-1. */
const reviewFilters = { customer_id: idSchema.optional(), ...period };
export const reviewFiltersSchema = z.object(reviewFilters).strict().refine(wholePeriod, PERIOD_MESSAGE);
export const reviewListSchema = z.object({ ...reviewFilters, ...page }).strict().refine(wholePeriod, PERIOD_MESSAGE);
export type ReviewFilters = z.infer<typeof reviewFiltersSchema>;
export type ReviewListQuery = z.infer<typeof reviewListSchema>;

/**
 * What a search can mean: "SH-12" only complaint 12; "12" also order 12 and phones with these digits (3 or more); any
 * text also a part of the name.
 */
export function complaintSearch(search: string): { number: number | null; only_complaint: boolean; phone: string | null } {
  const own = /^sh-?0*([0-9]{1,15})$/i.exec(search);
  if (own) return { number: Number(own[1]), only_complaint: true, phone: null };
  const digits = /^[0-9+ -]+$/.test(search) ? search.replace(/[^0-9]/g, '') : '';
  return { number: /^[0-9]{1,15}$/.test(search) ? Number(search) : null, only_complaint: false, phone: digits.length >= 3 ? digits : null };
}

/* ---------- writes ---------- */

/** A moment with its offset; the years are only a guard against a typing slip the database could not store. */
const dueAt = z.iso.datetime({ offset: true }).refine(value => {
  const year = new Date(value).getUTCFullYear();
  return year >= 2000 && year < 2200;
}, 'due_at: a year from 2000 to 2199').transform(value => new Date(value).toISOString()).nullable().optional();
const contact = { contact_name: optionalNote(1, 60, 'Name'), contact_phone: optionalPhone };

export const complaintCreateSchema = z.object({
  order_id: idSchema.nullable().optional(),
  review_id: idSchema.nullable().optional(),
  ...contact,
  category: z.enum(COMPLAINT_CATEGORIES),
  priority: z.enum(COMPLAINT_PRIORITIES),
  received_via: z.enum(COMPLAINT_RECEIVED_VIA),
  subject: requiredNote(3, 120, 'Subject'),
  description: optionalNote(1, 1000, 'Description'),
  order_line_ids: z.array(idSchema).max(60).refine(ids => new Set(ids).size === ids.length, 'an item only once').optional(),
  assigned_to: idSchema.nullable().optional(),
  due_at: dueAt,
}).strict()
  .refine(value => !value.review_id || !value.order_id, { message: 'With review_id the order is the review\'s', path: ['order_id'] })
  .refine(value => !value.order_line_ids?.length || value.order_id || value.review_id, { message: 'Items only with an order', path: ['order_line_ids'] });
export type ComplaintCreateInput = z.infer<typeof complaintCreateSchema>;

export const complaintStepSchema = z.object({
  expected_version: z.number().int().min(1).max(2147483647),
  status: z.enum(COMPLAINT_STATUSES).optional(),
  note: optionalNote(1, 1000, 'Note'),
  priority: z.enum(COMPLAINT_PRIORITIES).optional(),
  assigned_to: idSchema.nullable().optional(),
  due_at: dueAt,
}).strict();
export type ComplaintStepInput = z.infer<typeof complaintStepSchema>;

const rating = z.number().int().min(1).max(5).nullable().optional();
export const reviewCreateSchema = z.object({
  order_id: idSchema.nullable().optional(), ...contact, food: rating, delivery: rating, staff: rating, remark: optionalNote(1, 500, 'Remark'),
}).strict()
  .refine(value => [value.food, value.delivery, value.staff].some(given => given != null), { message: 'Give at least one rating', path: ['food'] })
  .refine(value => value.order_id || value.contact_name || value.contact_phone, { message: 'Give an order, a name or a phone', path: ['order_id'] });
export type ReviewCreateInput = z.infer<typeof reviewCreateSchema>;

/* ---------- one step (R-4) ---------- */

/** `due_at` as the API writes it (ISO). */
export interface ComplaintState { status: ComplaintStatus; priority: ComplaintPriority; assigned_to: string | null; due_at: string | null }

const statusInvalid = (message: string, status: ComplaintStatus) => new AppError(409, 'COMPLAINT_STATUS_INVALID', message, { status });
const sameMoment = (a: string | null, b: string | null) => a === b || (a !== null && b !== null && Date.parse(a) === Date.parse(b));

/** The state after a step on `now`, or the error of contract 5. A status sent again is not a move of R-4. */
export function nextComplaintState(now: ComplaintState, step: Omit<ComplaintStepInput, 'expected_version'>): ComplaintState {
  if (step.status !== undefined && !COMPLAINT_MOVES[now.status].includes(step.status)) {
    throw statusInvalid(`A complaint cannot go from ${now.status} to ${step.status}`, now.status);
  }
  const status = step.status ?? now.status;
  if (step.status === undefined && (status === 'CLOSED' || status === 'CANCELLED')) {
    throw statusInvalid('This complaint is finished; reopen it first', now.status);
  }
  const next: ComplaintState = {
    status,
    priority: step.priority ?? now.priority,
    assigned_to: step.assigned_to === undefined ? now.assigned_to : step.assigned_to,
    due_at: step.due_at === undefined || sameMoment(step.due_at, now.due_at) ? now.due_at : step.due_at,
  };
  const changed = next.priority !== now.priority || next.assigned_to !== now.assigned_to || next.due_at !== now.due_at;
  if (changed && now.status === 'RESOLVED' && status !== 'IN_PROGRESS') {
    throw statusInvalid('Person, due time and priority of a resolved complaint do not change; reopen it first', now.status);
  }
  const reopened = status === 'IN_PROGRESS' && now.status !== 'OPEN' && now.status !== 'IN_PROGRESS';
  if (!step.note && (status === 'CANCELLED' || reopened)) {
    throw new AppError(400, 'COMPLAINT_NOTE_REQUIRED', 'Write a note to cancel or reopen a complaint');
  }
  if (!step.note && step.status === undefined && !changed) {
    throw new AppError(400, 'COMPLAINT_NOTHING_TO_SAVE', 'Write a note or change something');
  }
  return next;
}
