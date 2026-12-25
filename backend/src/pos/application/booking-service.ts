import { requirePermission, type AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  bookingCreateSchema, bookingListSchema, bookingNotFound, bookingPatchSchema, bookingStepSchema, bookingSummarySchema, freeTablesSchema,
  type BookingCreateInput, type BookingDetail, type BookingListQuery, type BookingPatchInput, type BookingPeriod, type BookingRow, type BookingStepInput,
  type BookingSummary, type Floor, type FreeTable, type FreeTablesQuery,
} from '../domain/booking-schemas.js';
import { idSchema } from '../domain/schemas.js';

type RetryKey = { key: string; hash: string };
export interface SavedBooking { value: BookingDetail; replay: boolean }

/** Persistence of the floor and the bookings: always the caller's branch; another branch's id does not exist. */
export interface PosBookingRepository {
  floor(auth: AuthContext): Promise<Floor>;
  list(query: BookingListQuery, auth: AuthContext): Promise<Page<BookingRow>>;
  summary(period: BookingPeriod, auth: AuthContext): Promise<BookingSummary>;
  freeTables(query: FreeTablesQuery, auth: AuthContext): Promise<{ tables: FreeTable[] }>;
  get(id: string, auth: AuthContext): Promise<BookingDetail>;
  create(input: BookingCreateInput, retry: RetryKey, auth: AuthContext): Promise<SavedBooking>;
  change(id: string, input: BookingPatchInput, auth: AuthContext): Promise<BookingDetail>;
  step(id: string, input: BookingStepInput, auth: AuthContext): Promise<BookingDetail>;
}

/** Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 6, 7): permission first (403), then the request (400). */
export class BookingService {
  constructor(private readonly repository: PosBookingRepository) {}

  floor(context: unknown): Promise<Floor> {
    return this.repository.floor(requirePermission(context, 'booking.view'));
  }

  async list(context: unknown, query: unknown): Promise<Page<BookingRow>> {
    const auth = requirePermission(context, 'booking.view');
    return this.repository.list(bookingListSchema.parse(query ?? {}), auth);
  }

  async summary(context: unknown, query: unknown): Promise<BookingSummary> {
    const auth = requirePermission(context, 'booking.view');
    return this.repository.summary(bookingSummarySchema.parse(query ?? {}), auth);
  }

  async freeTables(context: unknown, query: unknown): Promise<{ tables: FreeTable[] }> {
    const auth = requirePermission(context, 'booking.view');
    return this.repository.freeTables(freeTablesSchema.parse(query ?? {}), auth);
  }

  async get(context: unknown, id: unknown): Promise<BookingDetail> {
    const auth = requirePermission(context, 'booking.view');
    return this.repository.get(this.bookingId(id), auth);
  }

  async create(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<SavedBooking> {
    const auth = requirePermission(context, 'booking.manage');
    const key = idempotencyKeyOf(keyHeader);
    const input = bookingCreateSchema.parse(body);
    return this.repository.create(input, { key, hash: requestHash('POST /api/pos/bookings', input) }, auth);
  }

  async change(context: unknown, id: unknown, body: unknown): Promise<BookingDetail> {
    const auth = requirePermission(context, 'booking.manage');
    return this.repository.change(this.bookingId(id), bookingPatchSchema.parse(body), auth);
  }

  async step(context: unknown, id: unknown, body: unknown): Promise<BookingDetail> {
    const auth = requirePermission(context, 'booking.manage');
    return this.repository.step(this.bookingId(id), bookingStepSchema.parse(body), auth);
  }

  /** A malformed id is just an unknown booking (404, like another branch's). */
  private bookingId(id: unknown): string {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw bookingNotFound();
    return parsed.data;
  }
}
