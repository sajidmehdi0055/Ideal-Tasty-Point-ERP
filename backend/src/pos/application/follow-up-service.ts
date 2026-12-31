import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  followUpAnswerSchema, followUpCancelSchema, followUpChangeSchema, followUpHistorySchema, followUpListSchema, followUpMakeSchema, followUpNotFound,
  followUpPersonInvalid, followUpSummarySchema, noContactSchema,
  type FollowUpAnswerInput, type FollowUpCallDetail, type FollowUpCallRow, type FollowUpCancelInput, type FollowUpChangeInput,
  type FollowUpHistoryQuery, type FollowUpHistoryRow, type FollowUpListQuery, type FollowUpMakeInput, type FollowUpSummary, type NoContactMark,
} from '../domain/follow-up-calls.js';
import { idSchema } from '../domain/schemas.js';
import { specialDaysQuerySchema, type SpecialDayRow, type SpecialDaysQuery } from '../domain/special-days.js';
import type { PermissionHolders, Saved } from './feedback-service.js';
import { customerId } from './pay-ids.js';

type RetryKey = { key: string; hash: string };
export interface MadeCalls { calls: { id: string; customer_id: string }[] }

/** Persistence of the follow-up calls: always the caller's branch. `person`: the only user whose calls he sees, null = all (R-3). */
export interface FollowUpRepository {
  list(query: FollowUpListQuery, person: string | null, auth: AuthContext): Promise<Page<FollowUpCallRow>>;
  summary(person: string | null, auth: AuthContext): Promise<FollowUpSummary>;
  /** `answersOnly`: also with a customer no cancelled or stopped calls (R-3). */
  history(query: FollowUpHistoryQuery, person: string | null, answersOnly: boolean, auth: AuthContext): Promise<Page<FollowUpHistoryRow>>;
  get(id: string, person: string | null, auth: AuthContext): Promise<FollowUpCallDetail>;
  findRequest(retry: RetryKey, auth: AuthContext): Promise<MadeCalls | null>;
  make(input: FollowUpMakeInput, retry: RetryKey, auth: AuthContext): Promise<Saved<MadeCalls>>;
  answer(id: string, input: FollowUpAnswerInput, person: string | null, auth: AuthContext): Promise<FollowUpCallDetail>;
  change(id: string, input: FollowUpChangeInput, auth: AuthContext): Promise<FollowUpCallDetail>;
  cancel(id: string, input: FollowUpCancelInput, auth: AuthContext): Promise<FollowUpCallDetail>;
  setNoContact(customerId: string, noContact: boolean, auth: AuthContext): Promise<{ no_contact: NoContactMark | null; stopped_call: boolean }>;
  specialDays(query: SpecialDaysQuery, auth: AuthContext): Promise<Page<SpecialDayRow>>;
  userNames(ids: readonly string[], auth: AuthContext): Promise<{ id: string; name: string }[]>;
}

const VIEW = 'crm.followup.view';
const MANAGE = 'crm.followup.manage';

/** CRM-3 (docs/engineering/crm-3-follow-up-calls-contract.md 2, 4): permission first (403), then the request (400), then the repository. */
export class FollowUpService {
  constructor(private readonly repository: FollowUpRepository, private readonly people: PermissionHolders) {}

  async list(context: unknown, query: unknown): Promise<Page<FollowUpCallRow>> {
    const auth = requirePermission(context, VIEW);
    const input = followUpListSchema.parse(query ?? {});
    const page = await this.repository.list(input, this.personOf(input.person, auth), auth);
    return { ...page, rows: await this.withAvailable(page.rows, auth) };
  }

  async summary(context: unknown, query: unknown): Promise<FollowUpSummary> {
    const auth = requirePermission(context, VIEW);
    return this.repository.summary(this.personOf(followUpSummarySchema.parse(query ?? {}).person, auth), auth);
  }

  async history(context: unknown, query: unknown): Promise<Page<FollowUpHistoryRow>> {
    const auth = requirePermission(context, VIEW);
    const input = followUpHistorySchema.parse(query ?? {});
    return this.repository.history(input, this.personOf(input.person, auth), !hasPermission(auth, MANAGE), auth);
  }

  /** CRM-4 (crm-4-special-days-contract.md R-6): the special days of the next days, for who makes the calls. */
  async specialDays(context: unknown, query: unknown): Promise<Page<SpecialDayRow>> {
    const auth = requirePermission(context, MANAGE);
    return this.repository.specialDays(specialDaysQuerySchema.parse(query ?? {}), auth);
  }

  async staff(context: unknown): Promise<{ items: { id: string; name: string }[] }> {
    const auth = requirePermission(context, MANAGE);
    return { items: await this.repository.userNames([...await this.holders(auth)], auth) };
  }

  async get(context: unknown, id: unknown): Promise<FollowUpCallDetail> {
    const auth = requirePermission(context, VIEW);
    return this.shown(await this.repository.get(this.callId(id), this.personOf(undefined, auth), auth), auth);
  }

  async make(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<Saved<MadeCalls>> {
    const auth = requirePermission(context, MANAGE);
    const key = idempotencyKeyOf(keyHeader);
    const input = followUpMakeSchema.parse(body);
    const retry = { key, hash: requestHash('POST /api/pos/follow-up-calls', input) };
    // Before the person is checked: a repeated request keeps its answer, also when he has lost the right since.
    const earlier = await this.repository.findRequest(retry, auth);
    if (earlier) return { value: earlier, replay: true };
    await this.checkPerson(input.assigned_to, auth);
    return this.repository.make(input, retry, auth);
  }

  async answer(context: unknown, id: unknown, body: unknown): Promise<FollowUpCallDetail> {
    const auth = requirePermission(context, VIEW);
    const call = this.callId(id);
    return this.shown(await this.repository.answer(call, followUpAnswerSchema.parse(body), this.personOf(undefined, auth), auth), auth);
  }

  async change(context: unknown, id: unknown, body: unknown): Promise<FollowUpCallDetail> {
    const auth = requirePermission(context, MANAGE);
    const call = this.callId(id);
    const input = followUpChangeSchema.parse(body);
    if (input.assigned_to) {
      // R-6: only a new person needs the right. On another version the repository answers 409 under its lock.
      const current = await this.repository.get(call, null, auth);
      if (current.version === input.expected_version && current.assigned_to.id !== input.assigned_to) await this.checkPerson(input.assigned_to, auth);
    }
    return this.shown(await this.repository.change(call, input, auth), auth);
  }

  async cancel(context: unknown, id: unknown, body: unknown): Promise<FollowUpCallDetail> {
    const auth = requirePermission(context, MANAGE);
    const call = this.callId(id);
    return this.shown(await this.repository.cancel(call, followUpCancelSchema.parse(body), auth), auth);
  }

  async setNoContact(context: unknown, id: unknown, body: unknown) {
    const auth = requirePermission(context, MANAGE);
    const customer = customerId(id);
    return this.repository.setNoContact(customer, noContactSchema.parse(body).no_contact, auth);
  }

  /** R-3: without the right to all calls only the caller's own; another person's id then is a 403. */
  private personOf(asked: string | undefined, auth: AuthContext): string | null {
    if (hasPermission(auth, MANAGE)) return asked ?? null;
    if (asked !== undefined && asked !== auth.userId) requirePermission(auth, MANAGE);
    return auth.userId;
  }

  private async holders(auth: AuthContext): Promise<Set<string>> {
    return new Set((await this.people.listUsersWithPermission(auth.branchId, VIEW)).map(holder => holder.userId));
  }

  private async checkPerson(userId: string, auth: AuthContext): Promise<void> {
    if (!(await this.holders(auth)).has(userId)) throw followUpPersonInvalid();
  }

  /** R-15: whoever manages the calls sees that a person can no longer work on them. */
  private async withAvailable<T extends FollowUpCallRow>(rows: T[], auth: AuthContext): Promise<T[]> {
    if (rows.length === 0 || !hasPermission(auth, MANAGE)) return rows;
    const holders = await this.holders(auth);
    return rows.map(row => ({ ...row, assigned_to: { ...row.assigned_to, available: holders.has(row.assigned_to.id) } }));
  }

  private async shown(call: FollowUpCallDetail, auth: AuthContext): Promise<FollowUpCallDetail> {
    return (await this.withAvailable([call], auth))[0]!;
  }

  /** A malformed id is just an unknown call (404, like another branch's). */
  private callId(id: unknown): string {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw followUpNotFound();
    return parsed.data;
  }
}
