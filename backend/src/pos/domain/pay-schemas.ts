import { z } from 'zod';
import { boolParam } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';
import { CUSTOMER_LISTS } from './customer-lists.js';
import { approverSchema, createOrderSchema, freeText, requireDeliveryCustomer } from './order-schemas.js';
import { BILL_MARK } from './bill-tax.js';
import { idSchema, nameText, noRefused, normaliseMoney, refusedMessage } from './schemas.js';
import { karachiToday } from '../../platform/text/karachi-date.js';
import { codePoints } from '../../platform/text/plain-text.js';

/**
 * Request schemas of POS-3 (docs/engineering/pos-3-contract.md 6.1 – 6.10).
 * Every object is strict (unknown property -> 400 VALIDATION_ERROR). Money is
 * a decimal string with at most 2 decimals, normalised to 2 decimals.
 */

const MONEY = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;
const MONEY_MESSAGE = 'must be an amount such as "1250" or "1250.50"';
/** 0 … 999 999 999 999.99 */
export const moneyZero = z.string().regex(MONEY, MONEY_MESSAGE).transform(normaliseMoney).transform(value => value.replace(/^0+(?=[0-9])/, ''));
/** > 0 */
export const moneyPositive = moneyZero.refine(value => value !== '0.00', 'must be more than 0');

/**
 * The largest amount a person may type for an opening balance, a credit limit,
 * a collection or a cash in / out (security review N-3): numeric(14,2) sums
 * (balances, the drawer) can never overflow into a 500.
 */
export const MONEY_INPUT_MAX = '99999999.99';
const withinInputMax = (value: string) => value.split('.')[0]!.length <= 8;
const cappedMessage = (field: string) => `${field} can be at most Rs 99,999,999.99`;
/** moneyZero / moneyPositive at most MONEY_INPUT_MAX, with a plain message naming the field. */
export const moneyZeroCapped = (field: string) => moneyZero.refine(withinInputMax, cappedMessage(field));
export const moneyPositiveCapped = (field: string) => moneyPositive.refine(withinInputMax, cappedMessage(field));

/** A free text (6.1): POS-2 order text rules (U+FE0E / U+FE0F stripped), trimmed; empty -> null; min … max characters. */
export const optionalNote = (min: number, max: number, field: string) => freeText(max, field)
  .refine(value => value === null || (codePoints(value) >= min && codePoints(value) <= max), `${field}: ${min} … ${max} characters`)
  .nullable().optional();
export const requiredNote = (min: number, max: number, field: string) => freeText(max, field)
  .refine(value => value !== null && codePoints(value) >= min && codePoints(value) <= max, `${field}: ${min} … ${max} characters`)
  .transform(value => value as string);

/** A payment reference: trimmed, 1 … 40 characters, no hidden characters; empty -> null. */
const referenceText = z.string().trim().max(40).refine(noRefused, refusedMessage('Reference'))
  .transform(value => (value === '' ? null : value)).nullable().optional();

/* ---------- payments (5.2, 6.4, 6.5) ---------- */

export const paymentPartSchema = z.object({
  method_id: idSchema,
  amount: moneyPositive,
  tendered: moneyPositive.optional(),
  reference: referenceText,
  customer_id: idSchema.optional(),
}).strict();
export type PaymentPartInput = z.infer<typeof paymentPartSchema>;

export const paymentSchema = z.object({
  expected_bill_total: moneyZero,
  parts: z.array(paymentPartSchema).max(5),
  credit_over_limit: z.enum(['REFUSE', 'REQUEST_APPROVAL']).default('REFUSE'),
  credit_note: optionalNote(3, 200, 'Note'),
}).strict();
export type PaymentInput = z.infer<typeof paymentSchema>;

const payAndSendEnvelope = z.object({ payment: paymentSchema }).catchall(z.unknown());

/** Pay & Send (6.4): POS-2's CreateOrderBody plus `payment`. */
export function parsePayAndSend(body: unknown) {
  const envelope = payAndSendEnvelope.parse(body);
  const { payment, ...order } = envelope;
  return { order: requireDeliveryCustomer(createOrderSchema.parse(order)), payment };
}

/* ---------- shifts (6.7) ---------- */

export const shiftOpenSchema = z.object({
  pos_counter_id: idSchema,
  opening_float: moneyZero.refine(value => Number(value) <= 10_000_000, 'at most 10000000'),
}).strict();

/**
 * A cash in / out (POS-3 6.7) and, Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.2), an expense
 * (CASH_OUT + expense_head_id), a cash handover (CASH_OUT + receiver, the 1.8 approver fields; reason
 * optional) or the correction of an expense (CASH_IN + corrects_entry_id). A body of today is unchanged.
 */
export const cashEntrySchema = z.object({
  kind: z.enum(['CASH_IN', 'CASH_OUT']),
  amount: moneyPositiveCapped('Amount'),
  reason: optionalNote(3, 200, 'Reason'),
  expense_head_id: idSchema.optional(),
  receiver: approverSchema.optional(),
  corrects_entry_id: idSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.expense_head_id !== undefined && value.receiver !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['receiver'], message: 'An entry is an expense or a cash handover, not both' });
  }
  if (value.kind !== 'CASH_OUT' && value.expense_head_id !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['expense_head_id'], message: 'Only a cash out is an expense' });
  }
  if (value.kind !== 'CASH_OUT' && value.receiver !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['receiver'], message: 'Only a cash out is a cash handover' });
  }
  if (value.kind !== 'CASH_IN' && value.corrects_entry_id !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['corrects_entry_id'], message: 'Only a cash in corrects an expense' });
  }
  if ((value.reason === null || value.reason === undefined) && value.receiver === undefined) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Reason: 3 … 200 characters' });
  }
});
export type CashEntryInput = z.infer<typeof cashEntrySchema>;
/** A cash entry body without the receiver (its password goes no further than the 1.8 check). */
export type CashEntryWrite = Omit<CashEntryInput, 'receiver'>;

export const shiftCloseSchema = z.object({
  counted_cash: moneyZero,
  expected_cash: moneyZero,
  note: optionalNote(1, 300, 'Note'),
}).strict();

export const shiftReviewSchema = z.object({ note: optionalNote(1, 300, 'Note') }).strict();


export const shiftsQuerySchema = z.object({
  day_id: idSchema.optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  reviewed: boolParam.optional(),
  cashier_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type ShiftsQuery = z.infer<typeof shiftsQuerySchema>;

/* ---------- customers (6.8) ---------- */

const PHONE = /^[+]?[0-9][0-9 -]{5,18}[0-9]$/;
export const phoneText = z.string().trim().regex(PHONE, 'phone: digits, spaces or "-", 7 … 20 characters, may start with "+"');
const customerName = z.string().trim().min(1).max(60).refine(noRefused, refusedMessage('Name'))
  .refine(value => codePoints(value) <= 60, 'at most 60 characters');

/* Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 4): the profile fields of a customer, all optional. */
export const CUSTOMER_TYPES = ['INDIVIDUAL', 'BUSINESS'] as const;
/** An optional phone: trimmed; empty or null -> null (clears the field on a PATCH). */
export const optionalPhone = z.string().trim().transform(value => (value === '' ? null : value)).pipe(phoneText.nullable()).nullable().optional();
const optionalEmail = z.string().trim().transform(value => (value === '' ? null : value))
  .pipe(z.string().min(3).max(120).regex(/^[^@\s]+@[^@\s]+$/, 'email: one "@" and no spaces').refine(noRefused, refusedMessage('Email')).nullable())
  .nullable().optional();
const dateOfBirth = dateParam.refine(value => value >= '1900-01-01', 'date_of_birth: from 1900-01-01')
  .refine(value => value <= karachiToday(), 'date_of_birth cannot be in the future').nullable().optional();
const ntnText = z.string().trim().transform(value => (value === '' ? null : value))
  .pipe(z.string().regex(/^[0-9A-Za-z-]{1,20}$/, 'ntn: 1 … 20 letters, digits or "-"').nullable()).nullable().optional();

/**
 * CRM-2 (crm-2-customer-lists-contract.md R-1, R-2): the Customers form. Not in `profileFields`; CRM-6 (R-6, R-7): also in the
 * Counter's new-customer form and, alone, in a Cashier's PATCH of the two texts.
 */
const crmTexts = { allergy: optionalNote(1, 100, 'Allergy'), preference: optionalNote(1, 200, 'Preference') };

/**
 * CRM-4 (crm-4-special-days-contract.md R-1 to R-4): a birthday without its year and up to two named days, each MM-DD. Only in
 * the Customers form too; `special_days` replaces both.
 */
const monthDay = z.string().regex(/^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$/, 'a day is MM-DD, a day that exists');
const dayFields = {
  birthday: monthDay.nullable().optional(),
  special_days: z.array(z.object({ name: requiredNote(1, 60, 'Name of the day'), day: monthDay }).strict()).max(2).optional(),
};
function oneBirthdayRule(value: { birthday?: string | null | undefined; date_of_birth?: string | null | undefined }, ctx: z.RefinementCtx) {
  if (value.birthday && value.date_of_birth) ctx.addIssue({ code: 'custom', path: ['birthday'], message: 'Send birthday (no year) or date_of_birth, not both' });
}

/** The profile fields (no default here, so a PATCH leaves an absent field unchanged). */
const profileFields = {
  customer_type: z.enum(CUSTOMER_TYPES).optional(),
  alt_phone: optionalPhone,
  landline: optionalPhone,
  email: optionalEmail,
  date_of_birth: dateOfBirth,
  city: optionalNote(1, 60, 'City'),
  ntn: ntnText,
  note: optionalNote(3, 200, 'Note'),
  blacklisted: z.boolean().optional(),
  /** Mahir 1.11 (D-5, PKQ-150 (b)): the reason, required with `blacklisted: true` (blacklistReasonRule). */
  blacklist_reason: optionalNote(3, 200, 'Blacklist reason'),
};
/**
 * Mahir 1.11 (contract 5 A2 / A7 / A8): `blacklisted: true` needs `blacklist_reason`; a reason goes only with
 * `blacklisted: true`. The write itself goes through setBlacklist (customer-store.ts).
 */
function blacklistReasonRule(value: { blacklisted?: boolean | undefined; blacklist_reason?: string | null | undefined }, ctx: z.RefinementCtx) {
  const hasReason = value.blacklist_reason !== undefined && value.blacklist_reason !== null;
  if (value.blacklisted === true && !hasReason) {
    ctx.addIssue({ code: 'custom', path: ['blacklist_reason'], message: 'Blacklist reason: 3 … 200 characters (required to blacklist)' });
  }
  if (value.blacklisted !== true && hasReason) {
    ctx.addIssue({ code: 'custom', path: ['blacklist_reason'], message: 'A blacklist reason goes only with blacklisted: true' });
  }
}
export type CustomerProfileInput = {
  customer_type?: 'INDIVIDUAL' | 'BUSINESS' | undefined; alt_phone?: string | null | undefined; landline?: string | null | undefined;
  email?: string | null | undefined; date_of_birth?: string | null | undefined; city?: string | null | undefined; ntn?: string | null | undefined;
  note?: string | null | undefined; blacklisted?: boolean | undefined; blacklist_reason?: string | null | undefined;
};

export const customerCreateSchema = z.object({
  name: customerName,
  phone: phoneText,
  credit_allowed: z.boolean(),
  credit_limit: moneyZeroCapped('Credit limit'),
  ...profileFields,
  ...crmTexts,
  ...dayFields,
}).strict().superRefine(blacklistReasonRule).superRefine(oneBirthdayRule);
export type CustomerCreateInput = z.infer<typeof customerCreateSchema>;

export const customerPatchSchema = z.object({
  name: customerName.optional(),
  phone: phoneText.optional(),
  credit_allowed: z.boolean().optional(),
  credit_limit: moneyZeroCapped('Credit limit').optional(),
  active: z.boolean().optional(),
  ...profileFields,
  ...crmTexts,
  ...dayFields,
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required')
  .superRefine(blacklistReasonRule).superRefine(oneBirthdayRule);
export type CustomerPatchInput = z.infer<typeof customerPatchSchema>;

/* ---------- Counter address book (Mahir parity 1.2, contract 3 – 4) ---------- */

export const ADDRESS_LABELS = ['GHAR', 'DAFTAR', 'DOOSRA'] as const;
export const addressCreateSchema = z.object({
  label: z.enum(ADDRESS_LABELS),
  address_text: requiredNote(1, 200, 'Address'),
  landmark: optionalNote(1, 80, 'Landmark'),
  delivery_area_id: idSchema.nullable().optional(),
}).strict();
export type AddressCreateInput = z.infer<typeof addressCreateSchema>;

export const addressPatchSchema = z.object({
  label: z.enum(ADDRESS_LABELS).optional(),
  address_text: requiredNote(1, 200, 'Address').optional(),
  landmark: optionalNote(1, 80, 'Landmark'),
  delivery_area_id: idSchema.nullable().optional(),
  active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');
export type AddressPatchInput = z.infer<typeof addressPatchSchema>;

/** A2: a customer added at the Counter. No credit fields and no `active` (strict: such a key is a 400). CRM-6 (R-6): + allergy and preference. */
export const counterCustomerSchema = z.object({
  name: customerName,
  phone: phoneText,
  ...profileFields,
  ...crmTexts,
  address: addressCreateSchema.optional(),
}).strict().superRefine(blacklistReasonRule);
export type CounterCustomerInput = z.infer<typeof counterCustomerSchema>;

/**
 * CRM-6 (crm-6-counter-kitchen-contract.md 4, R-7, PKQ-369): the only two fields of an existing customer a Cashier writes
 * from the Counter; null clears; any other key is a 400.
 */
export const allergyPreferenceSchema = z.object(crmTexts).strict()
  .refine(value => value.allergy !== undefined || value.preference !== undefined, 'Send allergy, preference or both');
export type AllergyPreferenceInput = z.infer<typeof allergyPreferenceSchema>;

/** A1: the Counter search by phone or name. */
export const customerLookupSchema = z.object({
  q: z.string().trim().min(2).max(60).refine(noRefused, refusedMessage('Search')),
  limit: z.string().regex(/^[0-9]+$/, 'limit must be a positive integer').transform(Number).pipe(z.number().int().min(1).max(10)).default(8),
}).strict();
export type CustomerLookupQuery = z.infer<typeof customerLookupSchema>;

/**
 * Mahir 1.11 (B2, PKQ-150): set (with a reason) or remove the blacklist of one customer. Amendment 1 (contract 13.4):
 * a Cashier's set may name a Manager / Owner who types his password at the counter (`approver`, the 1.8 ApproverInput).
 */
export const blacklistSchema = z.discriminatedUnion('blacklisted', [
  z.object({ blacklisted: z.literal(true), reason: requiredNote(3, 200, 'Reason'), approver: approverSchema.optional() }).strict(),
  z.object({ blacklisted: z.literal(false) }).strict(),
]);
export type BlacklistInput = z.infer<typeof blacklistSchema>;
/** The target state of a customer's blacklist (B2, A2, A7, A8), without the approver. */
export type BlacklistTarget = { blacklisted: true; reason: string } | { blacklisted: false };

export const openingBalanceSchema = z.object({ amount: moneyPositiveCapped('Opening balance'), note: requiredNote(3, 200, 'Note') }).strict();

export const collectionSchema = z.object({
  method_id: idSchema,
  amount: moneyPositiveCapped('Amount'),
  tendered: moneyPositive.optional(),
  reference: referenceText,
  note: optionalNote(3, 200, 'Note'),
}).strict();
export type CollectionInput = z.infer<typeof collectionSchema>;

const labelFilter = z.union([z.literal('none'), idSchema]);
const customerFilters = {
  search: searchParam.optional(),
  credit_allowed: boolParam.optional(),
  active: boolParam.optional(),
  /** Mahir 1.11 (B1, D-8): the blacklist list (`true`) or the others (`false`). */
  blacklisted: boolParam.optional(),
  /** Mahir 9.4 (mahir-9.4-groups-levels-contract.md 6): group, level, who, and the figures of each row. */
  group: labelFilter.optional(),
  level: labelFilter.optional(),
  who: z.enum(['NOT_SEEN_30', 'NEW_THIS_MONTH']).optional(),
  /** CRM-2 (crm-2-customer-lists-contract.md 4): one automatic list; `list_spend` sorts the top buyers by their list's spend. */
  list: z.enum(CUSTOMER_LISTS).optional(),
  sort: z.enum(['name', 'spend', 'orders', 'last_order', 'list_spend']).default('name'),
  figures: boolParam.optional(),
};
/** By name: lower(name), id. By spend or orders the cursor names its sort: a cursor of another sort is refused. */
const customersCursor = z.union([
  z.tuple([z.string().max(400), z.uuid()]),
  z.tuple([z.literal('spend'), z.string().regex(/^-?[0-9]{1,20}(\.[0-9]{1,2})?$/), z.uuid()]),
  z.tuple([z.literal('orders'), z.string().regex(/^[0-9]{1,18}$/), z.uuid()]),
  z.tuple([z.literal('last_order'), z.string().regex(/^[0-9]{1,12}(\.[0-9]{1,6})?$/), z.uuid()]),
  z.tuple([z.literal('list_spend'), z.string().regex(/^[0-9]{1,20}(\.[0-9]{1,2})?$/), z.uuid()]),
]);
/** `list_spend` is the order of the top buyers only. */
function listSpendRule(value: { sort: string; list?: string | undefined }, ctx: z.RefinementCtx) {
  if (value.sort === 'list_spend' && value.list !== 'TOP') ctx.addIssue({ code: 'custom', path: ['sort'], message: 'list_spend goes only with list=TOP' });
}
export const customersQuerySchema = z.object({
  ...customerFilters,
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(customersCursor).optional(),
}).strict().superRefine(listSpendRule).superRefine((value, ctx) => {
  if (value.cursor && (value.cursor.length === 2 ? 'name' : value.cursor[0]) !== value.sort) {
    ctx.addIssue({ code: 'custom', path: ['cursor'], message: 'cursor is of another sort; start again from the first page' });
  }
});
export type CustomersQuery = z.infer<typeof customersQuerySchema>;
/** The CSV: the filters and sort of the list, every row (`figures` is accepted and always on). */
export const customersExportSchema = z.object(customerFilters).strict().superRefine(listSpendRule);
export type CustomersFilter = z.infer<typeof customersExportSchema>;

export const ledgerQuerySchema = z.object({
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  // entry_no is a PostgreSQL integer: a forged cursor above its range is a 400, not a cast error (security review MINOR-2).
  cursor: cursorParam(z.tuple([z.number().int().min(1).max(2147483647)])).optional(),
}).strict();
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;

/* ---------- bill settings and payment methods (6.9) ---------- */

/** Receipt header / footer lines (security review N-4): a receipt cannot be padded with many lines. */
export const RECEIPT_TEXT_MAX_LINES = 8;
/**
 * A receipt text: several lines; each line trimmed at its end, the whole trimmed, a run of
 * blank lines collapsed to one; at most 8 lines; no hidden characters except line breaks.
 */
const receiptText = (max: number, field: string) => z.string().max(4 * max)
  .transform(value => value.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[︎️]/gu, '').trimEnd()).join('\n').trim()
    .replace(/\n{3,}/g, '\n\n'))
  .refine(value => value.split('\n').every(noRefusedLine), refusedMessage(field))
  .refine(value => codePoints(value) <= max, `${field}: at most ${max} characters`)
  .refine(value => value.split('\n').length <= RECEIPT_TEXT_MAX_LINES, `${field}: at most ${RECEIPT_TEXT_MAX_LINES} lines`)
  .transform(value => (value === '' ? null : value)).nullable();
const noRefusedLine = (line: string) => noRefused(line);

const RATE = /^[0-9]{1,2}(\.[0-9]{1,2})?$/;
const taxRate = z.string().regex(RATE, 'rate: 0.01 … 99.99').transform(normaliseMoney).transform(value => value.replace(/^0(?=[0-9])/, ''))
  .refine(value => value !== '0.00', 'rate: 0.01 … 99.99');
/** Empty -> null. */
const emptyIsNull = z.string().trim().transform(value => (value === '' ? null : value));
const invoiceText = (max: number) => emptyIsNull.pipe(nameText(max).nullable()).nullable().optional();
/** Mahir 11.3 (contract 5): the keys that slice added are optional; one that is missing keeps what is stored. */
export const billSettingsSchema = z.object({
  tax: z.object({ mode: z.enum(['EXCLUSIVE', 'INCLUSIVE']), rate: taxRate, digital_rate: taxRate.optional(), label: nameText(20) }).strict().nullable(),
  receipt_header: receiptText(300, 'Receipt header'),
  receipt_footer: receiptText(200, 'Receipt footer'),
  bill_mark: emptyIsNull.transform(value => value?.toUpperCase() ?? null)
    .refine(value => value === null || BILL_MARK.test(value), 'bill_mark: 1 … 8 letters or digits, starting with a letter').nullable().optional(),
  tax_invoice: z.object({ on: z.boolean().optional(), authority: invoiceText(20), registered_name: invoiceText(100), registration_no: invoiceText(30) }).strict().optional(),
  method_groups: z.array(z.object({ method_id: idSchema, tax_group: z.enum(['CASH', 'DIGITAL']) }).strict()).max(200)
    .refine(list => new Set(list.map(x => x.method_id)).size === list.length, 'each payment method once').optional(),
}).strict();
export type BillSettingsInput = z.infer<typeof billSettingsSchema>;

/**
 * Mahir 1.9 D-7: a bank's account number as typed, trimmed: 4 – 34 characters (34 = the longest IBAN) of letters,
 * digits, spaces and hyphens, starting and ending with a letter / digit, at least 4 letters / digits. Same rule as
 * the CHECK pos_payment_method_account (migration 202612310150).
 */
const ACCOUNT_NO = /^[A-Za-z0-9]([A-Za-z0-9 -]*[A-Za-z0-9])?$/;
export const accountNoText = z.string().trim().min(4, 'Account number: 4 to 34 characters').max(34, 'Account number: 4 to 34 characters')
  .regex(ACCOUNT_NO, 'Account number: letters, digits, spaces and hyphens only')
  .refine(value => value.replace(/[^A-Za-z0-9]/g, '').length >= 4, 'Account number: at least 4 letters or digits');

export const methodCreateSchema = z.object({
  name: nameText(40),
  kind: z.enum(['CASH', 'CARD', 'ONLINE', 'CREDIT', 'BANK']).refine(kind => kind === 'CARD' || kind === 'ONLINE' || kind === 'BANK',
    'Cash and Credit exist once; a new method is CARD, ONLINE or BANK'),
  reference_required: z.boolean(),
  sort_order: z.number().int().min(0).max(9999).optional(),
  account_no: accountNoText.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'BANK' && value.account_no === undefined) ctx.addIssue({ code: 'custom', path: ['account_no'], message: 'A bank needs its account number' });
  if (value.kind !== 'BANK' && value.account_no !== undefined) ctx.addIssue({ code: 'custom', path: ['account_no'], message: 'Only a bank has an account number' });
});
export type MethodCreateInput = z.infer<typeof methodCreateSchema>;

export const methodPatchSchema = z.object({
  name: nameText(40).optional(),
  account_no: accountNoText.optional(),
  reference_required: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');
export type MethodPatchInput = z.infer<typeof methodPatchSchema>;

export const methodsQuerySchema = z.object({ active: boolParam.optional() }).strict();

/* ---------- Mahir 1.10 expense heads and the expense list (mahir-1.10-top-bar-contract.md 6.1, 6.3) ---------- */

export const expenseHeadCreateSchema = z.object({
  name: nameText(40),
  sort_order: z.number().int().min(0).max(9999).optional(),
}).strict();
export type ExpenseHeadCreateInput = z.infer<typeof expenseHeadCreateSchema>;

export const expenseHeadPatchSchema = z.object({
  name: nameText(40).optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
  active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');
export type ExpenseHeadPatchInput = z.infer<typeof expenseHeadPatchSchema>;

export const expenseHeadsQuerySchema = z.object({ all: boolParam.optional() }).strict();

export const expensesQuerySchema = z.object({
  day_id: idSchema.optional(),
  head_id: idSchema.optional(),
  cashier_id: idSchema.optional(),
  shift_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type ExpensesQuery = z.infer<typeof expensesQuerySchema>;

/* ---------- credit requests (6.10) and bills (6.6) ---------- */

export const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: optionalNote(3, 200, 'Note'),
}).strict();

export const creditRequestsQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).default('PENDING'),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type CreditRequestsQuery = z.infer<typeof creditRequestsQuerySchema>;

export const unpaidQuerySchema = z.object({
  day_id: idSchema.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type UnpaidQuery = z.infer<typeof unpaidQuerySchema>;

export const emptyBodySchema = z.object({}).strict();
