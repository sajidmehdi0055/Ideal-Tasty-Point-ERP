import { z } from 'zod';

/**
 * Fields of the Inventory live data changes (ADR-0021 D-02; design 5.3): the
 * list row of the screen, strict (unknown keys refused). Only what every
 * holder of the view permission, in scope, may always see: never a balance,
 * a price or a typed reason.
 */
const id = z.uuid();
const at = z.iso.datetime({ offset: true });
const version = z.string().regex(/^\d{1,19}$/);

export const transferLiveFields = z.object({
  id, transfer_number: z.string(), status: z.enum(['SENT', 'RECEIVED', 'CANCELLED']),
  from_location_id: id, from_location_name: z.string(), to_location_id: id, to_location_name: z.string(),
  requisition_number: z.string().nullable(), line_count: z.number().int().min(0),
  created_at: at, updated_at: at, live_version: version,
}).strict();

export const requisitionLiveFields = z.object({
  id, requisition_number: z.string(), status: z.enum(['OPEN', 'PARTLY_SENT', 'SENT', 'CLOSED', 'CANCELLED']),
  kitchen_location_id: id, kitchen_location_name: z.string(), needed_by: at.nullable(),
  line_count: z.number().int().min(0), lines_waiting: z.number().int().min(0), lines_ready: z.number().int().min(0),
  created_by: z.string(), created_by_name: z.string().nullable(), created_at: at, updated_at: at, live_version: version,
}).strict();
