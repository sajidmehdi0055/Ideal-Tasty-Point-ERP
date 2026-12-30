import type { OrderType } from '../types';

/** Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 5): the answers and bodies of the API. */
export type ComplaintStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'CANCELLED';
export type ComplaintPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ComplaintCategory = 'WRONG_ITEM' | 'FOOD_QUALITY' | 'LATE_DELIVERY' | 'STAFF_BEHAVIOUR' | 'BILLING' | 'HYGIENE' | 'PACKING' | 'OTHER';
export type ReceivedVia = 'PHONE' | 'IN_PERSON' | 'WHATSAPP' | 'RIDER';

export interface StaffMember { id: string; name: string }
export interface OrderRef { id: string; order_number: number }

export interface ComplaintRow {
  id: string; complaint_no: string; created_at: string; order: OrderRef | null;
  contact_name: string | null; contact_phone: string | null;
  category: ComplaintCategory; subject: string; priority: ComplaintPriority; status: ComplaintStatus;
  overdue: boolean; assigned_to: StaffMember | null; due_at: string | null; version: number;
}
export interface ComplaintLine { order_line_id: string; item_name: string; size_name: string; quantity: number }
export interface ComplaintEvent {
  event_no: number; at: string; by_name: string; note: string | null;
  status: ComplaintStatus; priority: ComplaintPriority; assigned_to_name: string | null; due_at: string | null;
}
export interface ComplaintDetailData extends Omit<ComplaintRow, 'order'> {
  description: string | null; received_via: ReceivedVia; created_by_name: string; review_id: string | null;
  order: (OrderRef & { order_type: OrderType; created_at: string }) | null;
  lines: ComplaintLine[]; events: ComplaintEvent[]; // oldest first
}
export interface ComplaintSummary { open: number; in_progress: number; overdue: number; resolved: number; closed: number; cancelled: number }

/** The summary takes the same filters without `status`. */
export interface ComplaintFilters {
  status?: ComplaintStatus | 'OVERDUE' | undefined;
  category?: ComplaintCategory | undefined;
  priority?: ComplaintPriority | undefined;
  /** A person's id, or `none`. */
  assigned_to?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  search?: string | undefined;
  /** Only from the customer's page (CRM-1). */
  customer_id?: string | undefined;
}
export interface ComplaintInput {
  order_id?: string | undefined; review_id?: string | undefined;
  contact_name?: string | undefined; contact_phone?: string | undefined;
  category: ComplaintCategory; priority: ComplaintPriority; received_via: ReceivedVia;
  subject: string; description?: string | undefined; order_line_ids?: string[] | undefined;
  assigned_to?: string | undefined; due_at?: string | undefined;
}
/** What a step changes; `null` clears. */
export interface ComplaintChange {
  status?: ComplaintStatus | undefined; note?: string | undefined; priority?: ComplaintPriority | undefined;
  assigned_to?: string | null | undefined; due_at?: string | null | undefined;
}

export interface ReviewRow {
  id: string; created_at: string; order: OrderRef | null; contact_name: string | null; contact_phone: string | null;
  food: number | null; delivery: number | null; staff: number | null; remark: string | null; low: boolean; created_by_name: string;
  complaint: { id: string; complaint_no: string } | null;
  /** Still says that there is one when the caller, without `complaint.view`, gets `complaint: null`. */
  complaint_made: boolean;
}
export interface ReviewSummary { average: number | null; count: number; low: number; complaints: number }
export interface ReviewInput {
  order_id?: string | undefined; contact_name?: string | undefined; contact_phone?: string | undefined;
  food?: number | undefined; delivery?: number | undefined; staff?: number | undefined; remark?: string | undefined;
}
