import { z } from 'zod';
import { cursorParam, limitParam, searchParam, timestampText } from './paging.js';
import type { StockTransfer } from './stock-transfer.js';

// ADR-0019 D-03 (kitchen demand = requisition) and the design
// docs/engineering/phase4-kitchen-demand-count-design.md 1.4 / 3.3.
// Quantities are in the item's Base UOM and travel as decimal strings, like transfers.
const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;
const positiveQuantity = (field: string) => z.string()
  .regex(DECIMAL, `${field} must be a plain decimal string, e.g. "10" or "10.5"`)
  .refine(value => Number(value) > 0, `${field} must be greater than 0`);
// The approved quantity is range-checked by the service (400 APPROVED_QUANTITY_INVALID), so 0 passes here.
const decimalQuantity = (field: string) => z.string().regex(DECIMAL, `${field} must be a plain decimal string, e.g. "10" or "10.5"`);

const idSchema = z.uuid().transform(value => value.toLowerCase());
const text = (max: number, field: string) => z.string().trim().min(1, `${field} is required`).max(max)
  .refine(value => !value.includes('\u0000'), 'NUL characters are invalid');

export const MAX_REQUISITION_LINES = 100;
export const REQUISITION_STATUSES = ['OPEN', 'PARTLY_SENT', 'SENT', 'CLOSED', 'CANCELLED'] as const;
export type RequisitionStatus = typeof REQUISITION_STATUSES[number];
export const APPROVAL_STATES = ['NOT_NEEDED', 'WAITING', 'APPROVED', 'REJECTED'] as const;
export type ApprovalState = typeof APPROVAL_STATES[number];

function uniqueBy<T>(key: (value: T) => string, message: string, path: string) {
  return (lines: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    lines.forEach((line, i) => {
      const value = key(line);
      if (seen.has(value)) ctx.addIssue({ code: 'custom', path: [i, path], message });
      seen.add(value);
    });
  };
}

export const requisitionCreateSchema = z.object({
  kitchen_location_id: idSchema.optional(),
  needed_by: z.iso.datetime({ offset: true }).optional(),
  note: text(500, 'note').optional(),
  lines: z.array(z.object({
    item_id: idSchema,
    quantity: positiveQuantity('quantity'),
    note: text(200, 'note').optional(),
  }).strict())
    .min(1, 'A demand needs at least one line')
    .max(MAX_REQUISITION_LINES)
    .superRefine(uniqueBy(l => l.item_id, 'The same item appears more than once; combine the quantities into one line', 'item_id')),
}).strict();

export const requisitionDecisionSchema = z.object({
  lines: z.array(z.object({
    line_id: idSchema,
    decision: z.enum(['APPROVE', 'REJECT']),
    approved_quantity: decimalQuantity('approved_quantity').optional(),
    reason: text(500, 'reason').optional(),
  }).strict().refine(line => !(line.decision === 'REJECT' && line.approved_quantity !== undefined), {
    path: ['approved_quantity'], message: 'approved_quantity is only allowed when approving',
  }))
    .min(1).max(MAX_REQUISITION_LINES)
    .superRefine(uniqueBy(l => l.line_id, 'Each demand line may appear only once', 'line_id')),
}).strict();

export const requisitionSendSchema = z.object({
  from_location_id: idSchema,
  to_location_id: idSchema.optional(),
  confirmNegative: z.boolean().optional(),
  lines: z.array(z.object({ line_id: idSchema, quantity: positiveQuantity('quantity') }).strict())
    .min(1, 'Send at least one line').max(MAX_REQUISITION_LINES)
    .superRefine(uniqueBy(l => l.line_id, 'Each demand line may appear only once', 'line_id')),
}).strict();

export const requisitionCloseLinesSchema = z.object({
  lines: z.array(z.object({ line_id: idSchema, reason: text(500, 'reason') }).strict())
    .min(1).max(MAX_REQUISITION_LINES)
    .superRefine(uniqueBy(l => l.line_id, 'Each demand line may appear only once', 'line_id')),
}).strict();

export const requisitionCancelSchema = z.object({ reason: text(500, 'reason') }).strict();

/** `status` takes one status or a comma-separated list (the "Open" tab asks for OPEN,PARTLY_SENT). */
export const requisitionListQuerySchema = z.object({
  status: z.string().transform(value => value.split(',').map(s => s.trim()).filter(Boolean))
    .pipe(z.array(z.enum(REQUISITION_STATUSES)).min(1)).optional(),
  kitchen_location_id: idSchema.optional(),
  waiting_approval: z.literal('true').transform(() => true).optional(),
  can_send: z.literal('true').transform(() => true).optional(),
  /** ADR-0021 (A7): demand number or kitchen name (case-insensitive substring). */
  search: searchParam.optional(),
  /** Paging (`limit` / `cursor` -> X-Next-Cursor), newest first; without them every match, as before. */
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
  /** `true`: the counts of the screen's tabs in X-Requisition-Summary. */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict();

export const REQUISITION_SUMMARY_HEADER = 'x-requisition-summary';
/**
 * `X-Requisition-Summary` (JSON), within the caller's scope: demands still open
 * (OPEN / PARTLY_SENT), those with a line waiting for a decision, those with
 * something ready to send, and all demands.
 */
export interface RequisitionCounts {
  open: number;
  waiting_approval: number;
  can_send: number;
  total: number;
}

export const requisitionIdSchema = idSchema;

export type RequisitionCreateInput = z.infer<typeof requisitionCreateSchema>;
export type RequisitionDecisionInput = z.infer<typeof requisitionDecisionSchema>;
export type RequisitionSendInput = z.infer<typeof requisitionSendSchema>;
export type RequisitionCloseLinesInput = z.infer<typeof requisitionCloseLinesSchema>;
export type RequisitionListQuery = z.infer<typeof requisitionListQuerySchema>;

export interface RequisitionLine {
  id: string;
  line_no: number;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  requested_quantity: string;
  note: string | null;
  approval_state: ApprovalState;
  approved_quantity: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  /** Where the decision came from (P1b): `LOCK_SCREEN` with the device, or an in-app channel; null for normal screens. */
  decided_via: { channel: string; device_label: string | null } | null;
  allowed_quantity: string;
  sent_quantity: string;
  /** Sum of every closure of the line (Q-047: a cancelled transfer can reopen a closed line; a later closure adds to it). */
  closed_quantity: string;
  /** True when something was closed and nothing is open now (closing or deciding is then refused). */
  closed: boolean;
  /** Reason of the latest closure; null when the line was never closed. */
  close_reason: string | null;
  can_send_quantity: string;
  open_quantity: string;
}

export interface RequisitionTransferRef {
  id: string;
  transfer_number: string;
  status: StockTransfer['status'];
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  created_at: string;
}

export interface Requisition {
  id: string;
  requisition_number: string;
  branch_id: string;
  kitchen_location_id: string;
  kitchen_location_name: string;
  needed_by: string | null;
  note: string | null;
  status: RequisitionStatus;
  status_reason: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  /** ADR-0021 D-02 (live data L1): grows with every change; a screen drops an event or answer that is not newer. */
  live_version: string;
  lines: RequisitionLine[];
  transfers: RequisitionTransferRef[];
}

export interface RequisitionSummary {
  id: string;
  requisition_number: string;
  kitchen_location_id: string;
  kitchen_location_name: string;
  needed_by: string | null;
  status: RequisitionStatus;
  line_count: number;
  /** Lines whose approval_state is WAITING. */
  lines_waiting: number;
  /** Lines with something the Store Keeper may send now (can_send_quantity > 0). */
  lines_ready: number;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  live_version: string;
}
