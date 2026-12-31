import { z } from 'zod';
import { cursorParam, dateParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from '../../inventory/domain/paging.js';
import { AppError } from '../../errors.js';
import { optionalNote, requiredNote } from './pay-schemas.js';
import type { CustomerLevelRef } from './pay-types.js';
import { idSchema } from './schemas.js';

/** CRM-3, follow-up calls (docs/engineering/crm-3-follow-up-calls-contract.md 2, 4): fixed lists, strict requests, answers. */
export const FOLLOW_UP_KINDS = ['WIN_BACK', 'THANK_YOU', 'SPECIAL_DAY', 'OTHER'] as const;
export const FOLLOW_UP_ANSWERS = ['WILL_ORDER', 'NOT_NOW', 'NO_ANSWER', 'WRONG_NUMBER', 'COMPLAINED', 'NO_CONTACT'] as const;
export type FollowUpKind = typeof FOLLOW_UP_KINDS[number];
export type FollowUpAnswer = typeof FOLLOW_UP_ANSWERS[number];
export type FollowUpStatus = 'OPEN' | 'DONE' | 'CANCELLED';
export type FollowUpAction = 'MADE' | 'CHANGED' | 'ANSWERED' | 'CANCELLED' | 'STOPPED';
/** R-7, R-8. */
export const FOLLOW_UP_DAYS_AHEAD = 365;
export const FOLLOW_UP_MAX_CUSTOMERS = 100;

export const followUpNotFound = () => new AppError(404, 'FOLLOW_UP_CALL_NOT_FOUND', 'Follow-up call not found');
export const followUpPersonInvalid = () => new AppError(400, 'FOLLOW_UP_PERSON_INVALID', 'This person cannot make follow-up calls; choose another');

/* ---------- requests ---------- */

const versioned = { expected_version: z.number().int().min(1).max(2147483647) };
export const followUpMakeSchema = z.object({
  customer_ids: z.array(idSchema).min(1).max(FOLLOW_UP_MAX_CUSTOMERS)
    .refine(ids => new Set(ids).size === ids.length, 'customer_ids: each customer once'),
  kind: z.enum(FOLLOW_UP_KINDS),
  assigned_to: idSchema,
  due_date: dateParam,
  subject: optionalNote(1, 200, 'Subject'),
  /** CRM-4 (R-13): the special day this call is for; it stays when `due_date` changes. */
  special_date: dateParam.optional(),
}).strict().refine(value => value.special_date === undefined || (value.kind === 'SPECIAL_DAY' && value.customer_ids.length === 1), {
  message: 'special_date: only with kind SPECIAL_DAY and one customer', path: ['special_date'],
});
export type FollowUpMakeInput = z.infer<typeof followUpMakeSchema>;

export const followUpAnswerSchema = z.object({
  ...versioned, answer: z.enum(FOLLOW_UP_ANSWERS), note: optionalNote(1, 500, 'Note'), next_date: dateParam.optional(),
}).strict().refine(value => (value.answer === 'NO_ANSWER') === (value.next_date !== undefined), {
  message: 'next_date: with NO_ANSWER, and only then', path: ['next_date'],
});
export type FollowUpAnswerInput = z.infer<typeof followUpAnswerSchema>;

export const followUpChangeSchema = z.object({ ...versioned, assigned_to: idSchema.optional(), due_date: dateParam.optional() }).strict()
  .refine(value => value.assigned_to !== undefined || value.due_date !== undefined, { message: 'Send assigned_to or due_date' });
export type FollowUpChangeInput = z.infer<typeof followUpChangeSchema>;
export const followUpCancelSchema = z.object({ ...versioned, reason: requiredNote(1, 500, 'Reason') }).strict();
export type FollowUpCancelInput = z.infer<typeof followUpCancelSchema>;
export const noContactSchema = z.object({ no_contact: z.boolean() }).strict();

/** `person`: of the open calls who has them, of the history who answered. Without the right to all calls the service sets it. */
const person = { person: idSchema.optional() };
export const followUpSummarySchema = z.object(person).strict();
export const followUpListSchema = z.object({
  ...person, view: z.enum(['DUE', 'LATER']).optional(), customer_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT), cursor: cursorParam(z.tuple([dateParam, z.uuid()])).optional(),
}).strict();
export type FollowUpListQuery = z.infer<typeof followUpListSchema>;
export const followUpHistorySchema = z.object({
  ...person, customer_id: idSchema.optional(), from: dateParam.optional(), to: dateParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT), cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(value => (value.from === undefined) === (value.to === undefined) && (value.from === undefined || value.from <= value.to!),
  { message: 'Send both from and to, from not after to', path: ['from'] });
export type FollowUpHistoryQuery = z.infer<typeof followUpHistorySchema>;

/* ---------- answers ---------- */

export interface FollowUpCallRow {
  id: string; version: number; status: FollowUpStatus; kind: FollowUpKind; subject: string | null; due_date: string; overdue: boolean;
  /** How often nobody picked up, and when last. */
  tries: number; last_try_at: string | null;
  /** `available`: false when he can no longer work on calls (R-15); only for who manages them. */
  assigned_to: { id: string; name: string; available?: boolean };
  created_by_name: string; created_at: string;
  customer: {
    id: string; name: string; phone: string; active: boolean; blacklisted: boolean; preference: string | null; level: CustomerLevelRef | null;
    first_order_at: string | null; last_order_at: string | null;
  };
}
export interface FollowUpStep {
  event_no: number; at: string; action: FollowUpAction; answer: FollowUpAnswer | null; note: string | null; by_name: string;
  assigned_to_name: string; due_date: string;
}
export interface FollowUpCallDetail extends FollowUpCallRow { steps: FollowUpStep[] }
export interface FollowUpHistoryRow {
  id: string; call_id: string; at: string; action: FollowUpAction; kind: FollowUpKind; subject: string | null; answer: FollowUpAnswer | null;
  note: string | null; by_name: string; next_date: string | null; customer: { id: string; name: string; phone: string };
}
export interface FollowUpSummary { due_today: number; overdue: number; later: number; done_today: number }
export interface NotCallable { id: string; name: string; reason: 'OPEN_CALL' | 'NO_CONTACT' | 'INACTIVE' }
/** "Do not contact" (R-16): since when, by whom, on a call or on the customer's page. */
export interface NoContactMark { at: string; by_name: string; via: 'CALL' | 'PAGE' }
/** On a row of a customer list, for who manages the calls. */
export interface CustomerFollowUp { open: boolean; no_contact: boolean; last: { at: string; answer: FollowUpAnswer } | null }
