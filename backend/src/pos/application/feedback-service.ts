import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { CSV_EXPORT_MAX_ROWS } from '../../platform/text/csv.js';
import { complaintsCsv, reviewsCsv } from '../domain/feedback-csv.js';
import {
  complaintCreateSchema, complaintFiltersSchema, complaintListSchema, complaintNotFound, complaintStepSchema, reviewCreateSchema, reviewFiltersSchema,
  reviewListSchema,
  type ComplaintCreateInput, type ComplaintDetail, type ComplaintFilters, type ComplaintListQuery, type ComplaintRow, type ComplaintStepInput,
  type ComplaintSummary, type ReviewCreateInput, type ReviewFilters, type ReviewListQuery, type ReviewRow, type ReviewSummary,
} from '../domain/feedback-schemas.js';
import { idSchema } from '../domain/schemas.js';

type RetryKey = { key: string; hash: string };
export interface Saved<T> { value: T; replay: boolean }

/** Persistence of complaints and reviews: always the caller's branch; another branch's id does not exist. */
export interface PosFeedbackRepository {
  listComplaints(query: ComplaintListQuery, auth: AuthContext): Promise<Page<ComplaintRow>>;
  complaintSummary(filters: ComplaintFilters, auth: AuthContext): Promise<ComplaintSummary>;
  exportComplaints(filters: ComplaintFilters, limit: number, auth: AuthContext): Promise<ComplaintRow[]>;
  getComplaint(id: string, auth: AuthContext): Promise<ComplaintDetail>;
  /** The complaint an earlier identical request made, or null; 409 IDEMPOTENCY_CONFLICT for another body. */
  findComplaintRequest(retry: RetryKey, auth: AuthContext): Promise<ComplaintDetail | null>;
  createComplaint(input: ComplaintCreateInput, retry: RetryKey, auth: AuthContext): Promise<Saved<ComplaintDetail>>;
  stepComplaint(id: string, input: ComplaintStepInput, auth: AuthContext): Promise<ComplaintDetail>;
  userNames(ids: readonly string[], auth: AuthContext): Promise<{ id: string; name: string }[]>;
  listReviews(query: ReviewListQuery, auth: AuthContext): Promise<Page<ReviewRow>>;
  reviewSummary(filters: ReviewFilters, auth: AuthContext): Promise<ReviewSummary>;
  exportReviews(filters: ReviewFilters, limit: number, auth: AuthContext): Promise<ReviewRow[]>;
  createReview(input: ReviewCreateInput, retry: RetryKey, auth: AuthContext): Promise<Saved<ReviewRow>>;
}

/** R-11: Identity's answer to "who holds this permission now" (active users of the branch, effective rights). */
export interface PermissionHolders {
  listUsersWithPermission(branchId: string, code: string): Promise<{ userId: string }[]>;
}

/**
 * Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 2, 5): permission first (403), then the request
 * (400), then the repository. Nothing here writes money: a refund or discount is made on the order.
 */
export class FeedbackService {
  constructor(private readonly repository: PosFeedbackRepository, private readonly people: PermissionHolders) {}

  complaints(context: unknown, query: unknown): Promise<Page<ComplaintRow>> {
    const auth = requirePermission(context, 'complaint.view');
    return this.repository.listComplaints(complaintListSchema.parse(query ?? {}), auth);
  }

  complaintSummary(context: unknown, query: unknown): Promise<ComplaintSummary> {
    const auth = requirePermission(context, 'complaint.view');
    return this.repository.complaintSummary(complaintFiltersSchema.parse(query ?? {}), auth);
  }

  async exportComplaints(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'complaint.view');
    const rows = await this.repository.exportComplaints(complaintFiltersSchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS + 1, auth);
    if (rows.length > CSV_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'COMPLAINT_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} complaints in one file; narrow the dates or filters`,
        { max_rows: CSV_EXPORT_MAX_ROWS });
    }
    return { filename: 'complaints.csv', body: complaintsCsv(rows) };
  }

  async staff(context: unknown): Promise<{ items: { id: string; name: string }[] }> {
    const auth = requirePermission(context, 'complaint.view');
    const holders = await this.people.listUsersWithPermission(auth.branchId, 'complaint.manage');
    return { items: await this.repository.userNames(holders.map(holder => holder.userId), auth) };
  }

  complaint(context: unknown, id: unknown): Promise<ComplaintDetail> {
    const auth = requirePermission(context, 'complaint.view');
    return this.repository.getComplaint(this.complaintId(id), auth);
  }

  async createComplaint(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<Saved<ComplaintDetail>> {
    const auth = requirePermission(context, 'complaint.manage');
    const key = idempotencyKeyOf(keyHeader);
    const input = complaintCreateSchema.parse(body);
    if (input.review_id) requirePermission(auth, 'review.view');
    const retry = { key, hash: requestHash('POST /api/pos/complaints', input) };
    // Before the person is checked: a repeated request keeps its answer, also when he has lost the right since.
    const earlier = await this.repository.findComplaintRequest(retry, auth);
    if (earlier) return { value: earlier, replay: true };
    if (input.assigned_to) await this.checkAssignee(input.assigned_to, auth);
    return this.repository.createComplaint(input, retry, auth);
  }

  async step(context: unknown, id: unknown, body: unknown): Promise<ComplaintDetail> {
    const auth = requirePermission(context, 'complaint.manage');
    const complaintId = this.complaintId(id);
    const input = complaintStepSchema.parse(body);
    if (input.assigned_to) {
      // R-11: only a new person needs the right. On another version the repository answers 409 under its lock.
      const current = await this.repository.getComplaint(complaintId, auth);
      if (current.version === input.expected_version && current.assigned_to?.id !== input.assigned_to) await this.checkAssignee(input.assigned_to, auth);
    }
    return this.repository.stepComplaint(complaintId, input, auth);
  }

  async reviews(context: unknown, query: unknown): Promise<Page<ReviewRow>> {
    const auth = requirePermission(context, 'review.view');
    const page = await this.repository.listReviews(reviewListSchema.parse(query ?? {}), auth);
    return { ...page, rows: page.rows.map(row => this.viewReview(row, auth)) };
  }

  reviewSummary(context: unknown, query: unknown): Promise<ReviewSummary> {
    const auth = requirePermission(context, 'review.view');
    return this.repository.reviewSummary(reviewFiltersSchema.parse(query ?? {}), auth);
  }

  async exportReviews(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'review.view');
    const rows = await this.repository.exportReviews(reviewFiltersSchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS + 1, auth);
    if (rows.length > CSV_EXPORT_MAX_ROWS) {
      throw new AppError(400, 'REVIEW_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} reviews in one file; narrow the dates`,
        { max_rows: CSV_EXPORT_MAX_ROWS });
    }
    return { filename: 'reviews.csv', body: reviewsCsv(rows.map(row => this.viewReview(row, auth))) };
  }

  async createReview(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<Saved<ReviewRow>> {
    const auth = requirePermission(context, 'review.manage');
    const key = idempotencyKeyOf(keyHeader);
    const input = reviewCreateSchema.parse(body);
    const { value, replay } = await this.repository.createReview(input, { key, hash: requestHash('POST /api/pos/reviews', input) }, auth);
    return { value: this.viewReview(value, auth), replay };
  }

  /** A malformed id is just an unknown complaint (404, like another branch's). */
  private complaintId(id: unknown): string {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw complaintNotFound();
    return parsed.data;
  }

  private async checkAssignee(userId: string, auth: AuthContext): Promise<void> {
    const holders = await this.people.listUsersWithPermission(auth.branchId, 'complaint.manage');
    if (!holders.some(holder => holder.userId === userId)) {
      throw new AppError(400, 'COMPLAINT_ASSIGNEE_INVALID', 'This person cannot work on complaints; choose another');
    }
  }

  private viewReview(row: ReviewRow, auth: AuthContext): ReviewRow {
    return hasPermission(auth, 'complaint.view') ? row : { ...row, complaint: null };
  }
}
