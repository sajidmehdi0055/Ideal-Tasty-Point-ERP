// Mirrors backend/src/inventory/domain/requisition.ts (ADR-0019 D-03, design
// docs/engineering/phase4-kitchen-demand-count-design.md 3.3). A "demand" on
// screen is a requisition in the API. Quantities are decimal strings in the
// item's Base UOM; every progress figure is derived by the server.
import type { BadgeTone } from '../../../design-system/components';
import type { StockTransferStatus } from '../types';

export const REQUISITION_STATUSES = ['OPEN', 'PARTLY_SENT', 'SENT', 'CLOSED', 'CANCELLED'] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];
export type ApprovalState = 'NOT_NEEDED' | 'WAITING' | 'APPROVED' | 'REJECTED';

export const MAX_DEMAND_LINES = 100;
export const MAX_DEMAND_NOTE_CHARS = 500;
export const MAX_LINE_NOTE_CHARS = 200;
export const MAX_REASON_CHARS = 500;

export const DEMAND_STATUS_LABELS: Record<RequisitionStatus, string> = {
  OPEN: 'Open',
  PARTLY_SENT: 'Partly sent',
  SENT: 'Sent',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

export const DEMAND_STATUS_TONES: Record<RequisitionStatus, BadgeTone> = {
  OPEN: 'info',
  PARTLY_SENT: 'warning',
  SENT: 'success',
  CLOSED: 'neutral',
  CANCELLED: 'neutral',
};

export const APPROVAL_LABELS: Record<ApprovalState, string> = {
  NOT_NEEDED: 'Not needed',
  WAITING: 'Waiting',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

export const APPROVAL_TONES: Record<ApprovalState, BadgeTone> = {
  NOT_NEEDED: 'neutral',
  WAITING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
};

/** OPEN and PARTLY_SENT are the only statuses in which anything can still happen. */
export function isOpenStatus(status: RequisitionStatus): boolean {
  return status === 'OPEN' || status === 'PARTLY_SENT';
}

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
  /** P1b: the decision came from a notification; LOCK_SCREEN = the Approve button on a phone notification, with the device. Older servers: absent. */
  decided_via?: { channel: string; device_label: string | null } | null;
  allowed_quantity: string;
  sent_quantity: string;
  /** Sum of every closure (Q-047: a cancelled transfer can reopen a closed line; a later closure adds to it). */
  closed_quantity: string;
  /** Something was closed and nothing is open now. */
  closed: boolean;
  /** Reason of the latest closure; null when never closed. */
  close_reason: string | null;
  /** What the Store Keeper may still send now. */
  can_send_quantity: string;
  /** What is still owed (a waiting line counts as owed). */
  open_quantity: string;
}

export interface RequisitionTransferRef {
  id: string;
  transfer_number: string;
  status: StockTransferStatus;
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
  /** Live data (live-data-events design 4.3): bumped on every change of the record; newer wins. Absent from older servers. */
  live_version?: string;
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
  lines_waiting: number;
  lines_ready: number;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  /** Live data (live-data-events design 4.3): bumped on every change of the record; newer wins. Absent from older servers. */
  live_version?: string;
}

export interface RequisitionCreateInput {
  /** Left out by a Kitchen user (their own kitchen is used). */
  kitchen_location_id?: string;
  needed_by?: string;
  note?: string;
  lines: { item_id: string; quantity: string; note?: string }[];
}

export interface RequisitionDecisionInput {
  lines: { line_id: string; decision: 'APPROVE' | 'REJECT'; approved_quantity?: string; reason?: string }[];
}

export interface RequisitionSendInput {
  from_location_id: string;
  to_location_id?: string;
  confirmNegative?: boolean;
  lines: { line_id: string; quantity: string }[];
}

/** `X-Requisition-Summary` (first page with `summary=true`): the tab counts within the caller's scope. */
export interface RequisitionCounts {
  open: number;
  waiting_approval: number;
  can_send: number;
  total: number;
}

/** Server filters of `GET /api/inventory/requisitions` (ADR-0021 batch 2). */
export interface RequisitionListQuery {
  /** Comma-separated statuses, e.g. `OPEN,PARTLY_SENT`. */
  status?: string;
  waiting_approval?: true;
  can_send?: true;
  search?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}
