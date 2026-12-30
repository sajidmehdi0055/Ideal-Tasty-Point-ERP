import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import { IDEMPOTENCY_HEADER } from '../api';
import type { Booking, BookingDetail, BookingInput, BookingPatch, BookingStep, BookingSummary, DateRange, Floor, FreeTable } from './types';

/** Mahir 9.2 (contract 7): `booking.view` reads, `booking.manage` writes. A name or phone never goes into a URL. */
const BASE = '/api/pos/bookings';
const path = (bookingId: string) => `${BASE}/${encodeURIComponent(bookingId)}`;

export const getFloor = () => apiClient.get<Floor>('/api/pos/floor');

export function listBookings(range: DateRange, limit: number, cursor: string | null): Promise<PageResult<Booking>> {
  return getPage<Booking>(`${BASE}${queryString({ ...range, limit, cursor })}`);
}
/** CRM-1: every booking of one customer, the newest start first. */
export const listCustomerBookings = (customer_id: string, cursor: string | null) => getPage<Booking>(`${BASE}${queryString({ customer_id, cursor })}`);
export const getBookingSummary = (range: DateRange) => apiClient.get<BookingSummary>(`${BASE}/summary${queryString({ ...range })}`);
export async function getFreeTables(slot: { date: string; time: string; stay_minutes: number; booking_id?: string | undefined }): Promise<FreeTable[]> {
  return (await apiClient.get<{ tables: FreeTable[] }>(`${BASE}/free-tables${queryString(slot)}`)).tables;
}
export const getBooking = (bookingId: string) => apiClient.get<BookingDetail>(path(bookingId));

export function createBooking(body: BookingInput, idempotencyKey: string): Promise<Booking> {
  return apiClient.post<Booking>(BASE, body, { headers: { [IDEMPOTENCY_HEADER]: idempotencyKey } });
}
export const updateBooking = (bookingId: string, body: BookingPatch) => apiClient.patch<Booking>(path(bookingId), body);
export const stepBooking = (bookingId: string, body: BookingStep) => apiClient.post<Booking>(`${path(bookingId)}/steps`, body);
