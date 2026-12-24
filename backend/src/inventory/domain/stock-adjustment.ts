import { z } from 'zod';
import { hasVisible, nameText, plainText } from '../../platform/text/plain-text.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from './paging.js';
import { quantitySchema, type Money, type Person, type Qty } from './recipe.js';

/**
 * Mahir parity slice 4.6, stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md): a reason list per
 * branch, the document ADJ-000001 with 1 … 100 lines at one location, written at once by an Owner / Manager holding
 * stock.adjust or for approval by everybody else, decided once and never edited. Every quantity and Rs figure is
 * computed and stored by the database (migration 202612310450); this file only names shapes and validates input.
 */
export const ADJUSTMENT_DIRECTIONS = ['DOWN', 'UP'] as const;
export type AdjustmentDirection = typeof ADJUSTMENT_DIRECTIONS[number];
export const REASON_DIRECTIONS = ['DOWN', 'UP', 'BOTH'] as const;
export type ReasonDirection = typeof REASON_DIRECTIONS[number];
/** Derived (contract 1.2): no decision = PENDING, decision APPROVED = POSTED, REJECTED. */
export const ADJUSTMENT_STATUSES = ['PENDING', 'POSTED', 'REJECTED'] as const;
export type AdjustmentStatus = typeof ADJUSTMENT_STATUSES[number];
export const MAX_ADJUSTMENT_LINES = 100;
/** PKQ-200 / D-4: only these roles make an adjustment count or reject it, whoever holds stock.adjust (the 5.5 rule). */
export const ADJUSTMENT_DECIDER_ROLES: readonly string[] = ['OWNER', 'MANAGER'];
export const isAdjustmentDecider = (role: string) => ADJUSTMENT_DECIDER_ROLES.includes(role);
/** Contract 1.3: the writer's document counts at once. */
export const countsAtOnce = (role: string, holdsAdjust: boolean) => holdsAdjust && isAdjustmentDecider(role);
/** The name shown for ledger rows written before 4.6 (D-8). */
export const OLD_ENTRY_NAME = 'Purani entry';

/** `ADJ-` + at least 6 digits (contract 5). */
export const adjustmentNumber = (value: string | number) => `ADJ-${String(value).padStart(6, '0')}`;

/** The ledger text of a posted line (D-8). */
export const ledgerText = (reasonName: string, note: string | null) => (note === null ? reasonName : `${reasonName}: ${note}`);

/* ---------- reasons ---------- */

const reasonName = nameText(60);
const sortOrder = z.number().int().min(0).max(100000);

export const reasonCreateSchema = z.object({
  name: reasonName, direction: z.enum(REASON_DIRECTIONS), note_required: z.boolean().optional(),
}).strict();
export type ReasonCreate = z.infer<typeof reasonCreateSchema>;

export const reasonUpdateSchema = z.object({
  name: reasonName.optional(), direction: z.enum(REASON_DIRECTIONS).optional(), note_required: z.boolean().optional(),
  active: z.boolean().optional(), sort_order: sortOrder.optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'Send at least one field to change');
export type ReasonUpdate = z.infer<typeof reasonUpdateSchema>;

export const reasonListQuerySchema = z.object({ include_closed: z.enum(['true', 'false']).optional() }).strict();

export interface AdjustmentReason {
  id: string;
  name: string;
  direction: ReasonDirection;
  note_required: boolean;
  active: boolean;
  sort_order: number;
  seeded: boolean;
  /** "Kitni dafa": the number of adjustment lines that use it. */
  used_count: number;
  /** False for "Doosri wajah" (seed OTHER): it can never be closed (409 ADJUSTMENT_REASON_OTHER_FIXED), the old adjustment endpoint writes with it. */
  can_close: boolean;
}

/* ---------- document ---------- */

/** A note: absent, null or without a visible character = none; else plain text 1 … 500. */
const noteSchema = z.string().max(2000).nullable().optional()
  .transform(value => (value === undefined || value === null || !hasVisible(value) ? null : value))
  .pipe(plainText('Note', 1, 500).nullable());

const lineSchema = z.object({
  item_id: idSchema,
  pack_variant_id: idSchema.nullable().optional(),
  direction: z.enum(ADJUSTMENT_DIRECTIONS),
  quantity: quantitySchema(),
  reason_id: idSchema,
  note: noteSchema,
}).strict();

export const adjustmentCreateSchema = z.object({
  location_id: idSchema,
  lines: z.array(lineSchema).min(1).max(MAX_ADJUSTMENT_LINES),
}).strict();
export type AdjustmentCreate = z.infer<typeof adjustmentCreateSchema>;
export type AdjustmentLineInput = AdjustmentCreate['lines'][number];

export const adjustmentApproveSchema = z.object({}).strict();
export const adjustmentRejectSchema = z.object({ reason: plainText('Reason', 3, 200) }).strict();
export interface AdjustmentDecisionInput { decision: 'APPROVED' | 'REJECTED'; reason: string | null }

const filterShape = {
  status: z.enum(ADJUSTMENT_STATUSES).optional(),
  location_id: idSchema.optional(),
  reason_id: idSchema.optional(),
  item_id: idSchema.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
};
const datesInOrder = (value: { date_from?: string | undefined; date_to?: string | undefined }) =>
  !value.date_from || !value.date_to || value.date_from <= value.date_to;
const datesMessage = { message: 'date_from must not be after date_to', path: ['date_from'] };

export const adjustmentFilterSchema = z.object(filterShape).strict().refine(datesInOrder, datesMessage);
export type AdjustmentFilters = z.infer<typeof adjustmentFilterSchema>;

/** Documents, newest first: cursor = (created_at as PostgreSQL text in UTC, id). */
export const adjustmentListQuerySchema = z.object({
  ...filterShape, limit: limitParam.default(PAGE_DEFAULT_LIMIT), cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(datesInOrder, datesMessage);
export type AdjustmentListQuery = z.infer<typeof adjustmentListQuerySchema>;

/** Lines, newest first, a document's lines in line order: cursor = (at, document or movement id, line no). */
export const adjustmentLineQuerySchema = z.object({
  ...filterShape, limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid(), z.number().int().min(0).max(MAX_ADJUSTMENT_LINES)])).optional(),
}).strict().refine(datesInOrder, datesMessage);
export type AdjustmentLineQuery = z.infer<typeof adjustmentLineQuerySchema>;

export const ADJUSTMENT_EXPORT_VIEWS = ['documents', 'lines', 'reasons'] as const;
export const adjustmentExportQuerySchema = z.object({ ...filterShape, view: z.enum(ADJUSTMENT_EXPORT_VIEWS) }).strict().refine(datesInOrder, datesMessage);

/** What the caller may see and do, from his effective permissions. */
export interface AdjustmentAccess {
  /** item.cost.view: every Rs figure (D-2). */
  canSeeCost: boolean;
  /** stock.view: balance_after, stock now / after (D-10). */
  canSeeStock: boolean;
  /** stock.adjust (at once and decisions further need an Owner / Manager user row, D-4). */
  holdsAdjust: boolean;
}

export interface AdjustmentDocumentLine {
  line_no: number;
  item: { id: string; code: string; name: string };
  /** The unit the quantity was written in (the pack label, else the base unit). */
  unit: string;
  base_unit: string;
  direction: AdjustmentDirection;
  quantity: Qty;
  quantity_base: Qty;
  reason: { id: string; name: string };
  note: string | null;
  /** item.cost.view. POSTED: stored at posting (null = the item had no cost); PENDING / REJECTED: today's cost, value_estimated true. */
  value?: Money | null;
  value_estimated?: boolean;
  /** stock.view; POSTED only. */
  balance_after?: Qty | null;
  /** stock.view; detail of a PENDING document only: the balance now and after this line (lines of one item add up in line order). */
  stock_now?: Qty;
  stock_after?: Qty;
}

export interface AdjustmentDocument {
  id: string;
  number: string;
  status: AdjustmentStatus;
  location: { id: string; name: string };
  created_at: string;
  business_date: string;
  created_by: Person;
  decision: { decided_by: Person; decided_at: string; reason: string | null } | null;
  /** The caller may approve or reject it now. */
  can_decide: boolean;
  lines: AdjustmentDocumentLine[];
  /** item.cost.view: the sum of the lines' values per direction (null when no line of that direction has one). */
  total_down?: Money | null;
  total_up?: Money | null;
}

/** One row of the per-item view: a document line, or a ledger ADJUSTMENT row written before 4.6 (`document` null, D-8). */
export interface AdjustmentLineRow {
  id: string;
  at: string;
  business_date: string;
  document: { id: string; number: string; status: AdjustmentStatus; line_no: number } | null;
  location: { id: string; name: string };
  item: { id: string; code: string; name: string };
  unit: string;
  base_unit: string;
  direction: AdjustmentDirection;
  quantity: Qty;
  quantity_base: Qty;
  reason: { id: string; name: string } | null;
  /** Old rows: the free text of the ledger row. */
  reason_text: string | null;
  note: string | null;
  value?: Money | null;
  value_estimated?: boolean;
  balance_after?: Qty | null;
}

export interface AdjustmentSummarySide { lines: number; value?: Money | null }
/**
 * The three cards and the rows follow the page's filters (status, location_id, reason_id, item_id, date_from, date_to).
 * Without dates the period is the current month (Asia/Karachi). Status: `pending_count` is of PENDING documents (0 under
 * POSTED / REJECTED); `month` and `by_reason` are of POSTED lines (empty under PENDING / REJECTED).
 */
export interface AdjustmentSummary {
  /** Waiting documents matching the filters (with dates: written in that range; without: every waiting one). */
  pending_count: number;
  /** The period of `month` and `by_reason`, by the document's date; null for a Kitchen login without a kitchen. */
  period: { date_from: string; date_to: string } | null;
  /** Posted lines (and old rows) of the period, down and up. (Named `month` for its default period.) */
  month: { down: AdjustmentSummarySide; up: AdjustmentSummarySide };
  /** Posted lines (and old rows as `reason_id` null, once, named "Purani entry") of the period. */
  by_reason: {
    reason_id: string | null; name: string; direction: AdjustmentDirection; lines: number;
    quantity_by_unit: { unit: string; quantity: Qty }[];
    value?: Money | null;
    /** The same reason and direction in the calendar month before date_from's month. */
    previous_month_value?: Money | null;
  }[];
}

export const ADJUSTMENT_DOCUMENT_CSV: readonly string[] = ['number', 'status', 'business_date', 'created_at', 'location', 'lines', 'created_by',
  'created_role', 'decided_by', 'decided_at', 'decision_reason'];
export const ADJUSTMENT_DOCUMENT_CSV_VALUE: readonly string[] = ['total_down', 'total_up', 'value_estimated'];
export const ADJUSTMENT_LINE_CSV: readonly string[] = ['at', 'business_date', 'number', 'status', 'location', 'item_code', 'item', 'direction',
  'quantity', 'unit', 'quantity_base', 'base_unit', 'reason', 'note'];
export const ADJUSTMENT_LINE_CSV_VALUE: readonly string[] = ['value', 'value_estimated'];
export const ADJUSTMENT_REASON_CSV: readonly string[] = ['reason', 'direction', 'lines', 'quantities'];
export const ADJUSTMENT_REASON_CSV_VALUE: readonly string[] = ['value', 'previous_month_value'];
