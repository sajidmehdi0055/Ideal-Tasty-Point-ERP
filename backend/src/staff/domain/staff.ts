import { z } from 'zod';
import { csvFile, text, type Cell } from '../../platform/text/csv.js';
import { nameText, plainText } from '../../platform/text/plain-text.js';
import { dateParam, searchParam } from '../../platform/validation/paging.js';
import { idSchema } from '../../platform/validation/schemas.js';

/**
 * Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 2, 5; PKQ-385 to 389): the staff record. A record of the
 * person, not a login, rider or waiter; it only names those. Phone and joining date may be unknown (null).
 */
export type LinkKind = 'LOGIN' | 'RIDER' | 'WAITER';
interface Linked { id: string; name: string; active: boolean }
export interface StaffRow {
  id: string;
  name: string;
  phone: string | null;
  position: { id: string; name: string };
  department: string | null;
  joined_on: string | null;
  /** null = at work. */
  left_on: string | null;
  note: string | null;
  version: number;
  /** The name of the login's person, never the username. */
  login: { id: string; name: string; role_label: string; active: boolean } | null;
  rider: Linked | null;
  waiter: Linked | null;
  /** Left, but these are still on (read from the entries themselves). */
  still_open: LinkKind[];
}
/** GET /api/staff/:id: the rider's own phone and what he has out, only with `pos.rider.view`; his open shift with `pos.shift.manage`. */
export interface StaffDetail extends StaffRow {
  /** Told before he is marked as left; it stops nothing. Absent without a login or without the right to see shifts. */
  open_shift?: boolean;
  rider: (Linked & { phone?: string; out_orders?: number; outstanding?: string; debt?: string }) | null;
}
export interface StaffPosition { id: string; name: string; active: boolean; staff_count: number }
/** A rider, waiter or login that no staff record names. */
export interface FreeEntry { kind: LinkKind; id: string; name: string; phone: string | null; role_label: string | null }
export type Step = 'OFF' | 'ON' | 'ALREADY' | 'OWNER_NOTIFIED' | null;
export interface StepsDone { login: Step; rider: Step; waiter: Step }

/* ---------- requests ---------- */

/** The same rule as a rider's phone and the CHECK of migration 202612310900. */
const PHONE = /^[+]?[0-9][0-9 -]{5,18}[0-9]$/;
const phone = z.string().trim().regex(PHONE, 'phone: digits, spaces or "-", 7 … 20 characters, may start with "+"').nullable();
const EARLIEST = '1950-01-01';
const day = dateParam.refine(value => value >= EARLIEST, 'not before 1950');
const link = z.union([z.literal('NEW'), idSchema]).nullable();
const version = z.number().int().positive();
const fields = {
  name: nameText(100),
  phone: phone.optional(),
  position_id: idSchema,
  department: nameText(40).nullable().optional(),
  joined_on: day.nullable().optional(),
  note: plainText('Note', 1, 300).nullable().optional(),
  login_id: idSchema.nullable().optional(),
  rider: link.optional(),
  waiter: link.optional(),
};
export const staffCreateSchema = z.object({ ...fields, confirm_same: z.boolean().optional() }).strict();
export type StaffCreate = z.infer<typeof staffCreateSchema>;
export const staffPatchSchema = z.object({
  ...fields, name: fields.name.optional(), position_id: fields.position_id.optional(), left_on: day.optional(), version,
}).strict();
export type StaffPatch = z.infer<typeof staffPatchSchema>;
export const leaveSchema = z.object({ version, left_on: day }).strict();
export const backSchema = z.object({ version }).strict();
export const staffQuerySchema = z.object({
  state: z.enum(['working', 'left', 'all']).default('working'),
  position_id: idSchema.optional(), department: searchParam.optional(), search: searchParam.optional(),
}).strict();
export type StaffQuery = z.infer<typeof staffQuerySchema>;
export const positionCreateSchema = z.object({ name: nameText(40) }).strict();
export const positionPatchSchema = z.object({ name: nameText(40).optional(), active: z.boolean().optional() }).strict()
  .refine(value => value.name !== undefined || value.active !== undefined, 'At least one editable field is required');

/* ---------- rules ---------- */

/** The words of the approved design that no kitchen department or store carries (contract 2). */
export const DEPARTMENT_WORDS: readonly string[] = ['Counter', 'Delivery', 'Dine-in hall', 'Main store'];
const key = (value: string) => value.trim().toLowerCase();
/** Every word once, in the spelling met first. */
export function distinctWords(words: readonly string[]): string[] {
  return [...new Map([...words].reverse().map(word => [key(word), word])).values()].reverse();
}
/** A word already in use keeps its spelling. */
export const knownSpelling = (word: string, words: readonly string[]) => words.find(known => key(known) === key(word)) ?? word;

/** The digits of a phone with 0092 / +92 as 0: "+92 300-1234567" and "03001234567" are one number. */
export function phoneKey(value: string): string {
  const digits = value.replace(/[^0-9]/g, '');
  if (digits.startsWith('0092')) return `0${digits.slice(4)}`;
  return value.trim().startsWith('+92') ? `0${digits.slice(2)}` : digits;
}
export const samePerson = (a: { name: string; phone: string | null }, b: { name: string; phone: string | null }) =>
  key(a.name) === key(b.name) || (a.phone !== null && b.phone !== null && phoneKey(a.phone) === phoneKey(b.phone));

/** "Working" also shows who left while his login is still open: that is still to be done, and must not wait behind a filter. */
export const loginLeftOpen = (row: StaffRow) => row.still_open.includes('LOGIN');
export function matches(row: StaffRow, query: StaffQuery): boolean {
  if (query.state === 'left' && row.left_on === null) return false;
  if (query.state === 'working' && row.left_on !== null && !loginLeftOpen(row)) return false;
  if (query.position_id !== undefined && row.position.id !== query.position_id) return false;
  if (query.department !== undefined && (row.department === null || key(row.department) !== key(query.department))) return false;
  if (query.search === undefined || key(row.name).includes(key(query.search))) return true;
  const digits = /[0-9]/.test(query.search) ? phoneKey(query.search) : '';
  return digits !== '' && row.phone !== null && phoneKey(row.phone).includes(digits);
}

const COLUMNS = ['Name', 'Phone', 'Position', 'Department', 'Joined', 'Left', 'Login', 'Rider', 'Waiter', 'Still open', 'Note'];
export const staffCsv = (rows: readonly StaffRow[]) => csvFile(COLUMNS, rows.map((row): Cell[] => [
  row.name, row.phone, row.position.name, row.department, row.joined_on, row.left_on, row.login?.role_label, row.rider?.name, row.waiter?.name,
  row.still_open.join(' '), row.note,
].map(text)));

/* ---------- the Owner's notice (contract 6) ---------- */

export const STAFF_LEFT_LOGIN_OPEN = 'staff.left_login_open';
/** No phone: the facts, the texts and the payload carry the name, the date and who wrote it. */
export const staffLeftFacts = z.object({
  staff_id: z.uuid(), name: z.string().min(1).max(100), left_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), by_name: z.string().min(1).max(100),
}).strict();
