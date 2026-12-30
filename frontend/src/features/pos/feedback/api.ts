import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString } from '../../../lib/paging';
import type {
  ComplaintChange, ComplaintDetailData, ComplaintFilters, ComplaintInput, ComplaintRow, ComplaintSummary, ReviewInput, ReviewRow, ReviewSummary, StaffMember,
} from './types';

/** Mahir 9.1: `/api/pos/complaints` and `/api/pos/reviews` (contract 5). */
const COMPLAINTS = '/api/pos/complaints';
const REVIEWS = '/api/pos/reviews';
const idempotent = (key: string) => ({ headers: { 'Idempotency-Key': key } });

export const listComplaints = (filters: ComplaintFilters, cursor: string | null) => getPage<ComplaintRow>(`${COMPLAINTS}${queryString({ ...filters, cursor })}`);
export const getComplaintSummary = (filters: Omit<ComplaintFilters, 'status'>) => apiClient.get<ComplaintSummary>(`${COMPLAINTS}/summary${queryString({ ...filters })}`);
export const downloadComplaintsCsv = (filters: ComplaintFilters) => downloadCsv(`${COMPLAINTS}/export.csv${queryString({ ...filters })}`, 'complaints.csv');
export const listComplaintStaff = () => apiClient.get<{ items: StaffMember[] }>(`${COMPLAINTS}/staff`);
export const getComplaint = (id: string) => apiClient.get<ComplaintDetailData>(`${COMPLAINTS}/${encodeURIComponent(id)}`);
export const createComplaint = (body: ComplaintInput, key: string) => apiClient.post<ComplaintDetailData>(COMPLAINTS, body, idempotent(key));
export const saveComplaintStep = (id: string, expected_version: number, change: ComplaintChange) =>
  apiClient.post<ComplaintDetailData>(`${COMPLAINTS}/${encodeURIComponent(id)}/steps`, { expected_version, ...change });

export interface ReviewPeriod { from: string; to: string }
/** CRM-1: every review of one customer. */
export const listCustomerReviews = (customer_id: string, cursor: string | null) => getPage<ReviewRow>(`${REVIEWS}${queryString({ customer_id, cursor })}`);
export const listReviews = (period: ReviewPeriod, cursor: string | null) => getPage<ReviewRow>(`${REVIEWS}${queryString({ ...period, cursor })}`);
export const getReviewSummary = (period: ReviewPeriod) => apiClient.get<ReviewSummary>(`${REVIEWS}/summary${queryString({ ...period })}`);
export const downloadReviewsCsv = (period: ReviewPeriod) => downloadCsv(`${REVIEWS}/export.csv${queryString({ ...period })}`, 'reviews.csv');
export const createReview = (body: ReviewInput, key: string) => apiClient.post<ReviewRow>(REVIEWS, body, idempotent(key));
