/** Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 7): the floor and the bookings as the API gives them. */
export type BookingStatus = 'WAITING' | 'BOOKED' | 'SEATED' | 'DONE' | 'CANCELLED' | 'NO_SHOW';
/** The status, or LAPSED (B-6: 15 minutes after the start) / DONE (B-9) as worked out by the server at the read. */
export type BookingState = BookingStatus | 'LAPSED';
export type BookingKind = 'REGULAR' | 'HI_TEA' | 'BUFFET' | 'EVENT';

export interface Booking {
  id: string; state: BookingState; status: BookingStatus;
  starts_at: string; ends_at: string; stay_minutes: number; guests: number;
  guest_name: string; guest_phone: string; customer_id: string | null;
  kind: BookingKind; request: string | null;
  tables: { id: string; name: string; seats: number | null }[];
  version: number; created_at: string;
}
export type BookingAction = 'CREATED' | 'CHANGED' | 'BOOKED' | 'WAITING' | 'SEATED' | 'DONE' | 'CANCELLED' | 'NO_SHOW' | 'RELEASED';
export interface BookingEvent { event_no: number; at: string; by_name: string; action: BookingAction; note: string | null }
export interface BookingDetail extends Booking { history: BookingEvent[] }

export interface BookingInput {
  /** The day the booking starts on and its time, Asia/Karachi (B-11). */
  date: string; time: string; stay_minutes: number; guests: number;
  guest_name: string; guest_phone: string; kind: BookingKind; request?: string | null; table_ids: string[];
}
export type BookingPatch = Partial<BookingInput> & { expected_version: number };
export interface BookingStep { expected_version: number; status: BookingStatus; note?: string; table_ids?: string[]; allow_busy?: boolean }
export interface BookingSummary { guests: number; bookings: number; next_at: string | null; missed: number }
export interface DateRange { from: string; to: string }

export interface FreeTable { id: string; name: string; seats: number | null; state: 'FREE' | 'BOOKED' | 'BUSY' }

export type FloorState = 'FREE' | 'ORDER' | 'SEATED' | 'HELD';
export interface FloorOrder { id: string; order_number: number; guests: number | null; since: string }
export interface FloorTable {
  id: string; name: string; hall_id: string | null; seats: number | null; state: FloorState;
  order: FloorOrder | null;
  /** The booking that gives the state; on an ORDER table the next one of today (F-2). */
  booking: Booking | null;
}
export interface Floor {
  server_time: string;
  counts: { free: number; tables: number; order: number; held: number; upcoming: number };
  halls: { id: string; name: string }[];
  tables: FloorTable[];
}
