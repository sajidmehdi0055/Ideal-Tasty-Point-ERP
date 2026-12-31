import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import {
  crmCallsSchema, crmMonthCustomersSchema, crmRangeSchema, crmTopSchema,
  type CallsReport, type CrmCallsQuery, type CrmMonthCustomer, type CrmMonthCustomersQuery, type CrmRange, type CrmTopQuery, type FeedbackReport, type ListsReport,
  type ReturningReport, type TopReport,
} from '../domain/crm-reports.js';
import { callsCsv, feedbackCsv, listsCsv, returningCsv, topCsv } from '../domain/crm-reports-csv.js';

/** Reads only, always the caller's branch. */
export interface CrmReportRepository {
  returning(range: CrmRange, auth: AuthContext): Promise<ReturningReport>;
  monthCustomers(query: CrmMonthCustomersQuery, auth: AuthContext): Promise<Page<CrmMonthCustomer>>;
  top(query: CrmTopQuery, withSpend: boolean, auth: AuthContext): Promise<TopReport>;
  calls(query: CrmCallsQuery, auth: AuthContext): Promise<CallsReport>;
  feedback(range: CrmRange, rights: { complaints: boolean; reviews: boolean }, auth: AuthContext): Promise<FeedbackReport>;
  lists(range: CrmRange, auth: AuthContext): Promise<ListsReport>;
}
export interface CrmFile { filename: string; body: string; log: Record<string, unknown> }

/** Only Owner and Manager can hold it (CRM-3). */
const REPORTS = 'crm.followup.manage';
const SPEND = 'customer.credit.manage';

/** CRM-5 (docs/engineering/crm-5-reports-contract.md 2, 3): permission first (403), then the request (400), then the repository. */
export class CrmReportService {
  constructor(private readonly repository: CrmReportRepository) {}

  async returning(context: unknown, query: unknown): Promise<ReturningReport> {
    const auth = requirePermission(context, REPORTS);
    return this.repository.returning(crmRangeSchema.parse(query ?? {}), auth);
  }

  async monthCustomers(context: unknown, query: unknown): Promise<Page<CrmMonthCustomer>> {
    const auth = requirePermission(context, REPORTS);
    return this.repository.monthCustomers(crmMonthCustomersSchema.parse(query ?? {}), auth);
  }

  async top(context: unknown, query: unknown): Promise<TopReport> {
    const auth = requirePermission(context, REPORTS);
    const input = crmTopSchema.parse(query ?? {});
    // The order by Rs would tell who spent more.
    if (input.sort === 'spend') requirePermission(auth, SPEND);
    return this.repository.top(input, hasPermission(auth, SPEND), auth);
  }

  async calls(context: unknown, query: unknown): Promise<CallsReport> {
    const auth = requirePermission(context, REPORTS);
    return this.repository.calls(crmCallsSchema.parse(query ?? {}), auth);
  }

  async feedback(context: unknown, query: unknown): Promise<FeedbackReport> {
    const auth = requirePermission(context, REPORTS);
    return this.repository.feedback(crmRangeSchema.parse(query ?? {}), {
      complaints: hasPermission(auth, 'complaint.view'), reviews: hasPermission(auth, 'review.view'),
    }, auth);
  }

  async lists(context: unknown, query: unknown): Promise<ListsReport> {
    const auth = requirePermission(context, REPORTS);
    return this.repository.lists(crmRangeSchema.parse(query ?? {}), auth);
  }

  /* ---------- the files (R-1, R-11) ---------- */

  returningCsv(context: unknown, query: unknown): Promise<CrmFile> { return this.file(context, query, 'returning', auth => this.returning(auth, query), returningCsv); }
  topCsv(context: unknown, query: unknown): Promise<CrmFile> { return this.file(context, query, 'top', auth => this.top(auth, query), topCsv); }
  callsCsv(context: unknown, query: unknown): Promise<CrmFile> { return this.file(context, query, 'calls', auth => this.calls(auth, query), callsCsv); }
  feedbackCsv(context: unknown, query: unknown): Promise<CrmFile> { return this.file(context, query, 'feedback', auth => this.feedback(auth, query), feedbackCsv); }
  listsCsv(context: unknown, query: unknown): Promise<CrmFile> { return this.file(context, query, 'lists', auth => this.lists(auth, query), listsCsv); }

  private async file<T>(context: unknown, query: unknown, report: string, read: (auth: AuthContext) => Promise<T>, write: (report: T) => string): Promise<CrmFile> {
    const auth = requirePermission(context, 'customer.export');
    const body = write(await read(auth));
    const { from, to } = query as CrmRange;
    return { filename: `crm-${report}.csv`, body, log: { userId: auth.userId, branchId: auth.branchId, report, from, to, rows: body.split('\r\n').length - 2 } };
  }
}
