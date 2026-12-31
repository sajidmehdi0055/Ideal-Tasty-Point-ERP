import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { RequestMeta } from '../../http/request-meta.js';
import type { IdentityTransaction } from '../../identity/application/identity-repository.js';
import type { UserService } from '../../identity/application/user-service.js';
import { BUILT_IN_ROLE_LABELS } from '../../identity/domain/custom-role.js';
import { customRoleOf, type UserRecord } from '../../identity/domain/user.js';
import { assertSameRequest, idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { karachiToday } from '../../platform/text/karachi-date.js';
import { PAGE_MAX_LIMIT } from '../../platform/validation/paging.js';
import { idSchema } from '../../platform/validation/schemas.js';
import type { PosPaymentRepository } from '../../pos/application/payment-repository.js';
import type { PosRepository } from '../../pos/application/pos-repository.js';
import type { PosRiderRepository } from '../../pos/application/rider-repository.js';
import { shiftsQuerySchema } from '../../pos/domain/pay-schemas.js';
import { riderCreateSchema } from '../../pos/domain/rider-schemas.js';
import type { RiderRow } from '../../pos/domain/rider-types.js';
import { setupCreateSchema, setupListQuerySchema } from '../../pos/domain/schemas.js';
import {
  backSchema, DEPARTMENT_WORDS, distinctWords, knownSpelling, leaveSchema, loginLeftOpen, matches, positionCreateSchema, positionPatchSchema, samePerson, STAFF_LEFT_LOGIN_OPEN,
  staffCreateSchema, staffCsv, staffLeftFacts, staffPatchSchema, staffQuerySchema, type FreeEntry, type LinkKind, type StaffDetail, type StaffPatch, type StaffPosition,
  type StaffRow, type StepsDone,
} from '../domain/staff.js';
import {
  findRequest, insertMember, insertPosition, lockMember, lockNewStaff, mapStaffError, readMembers, readPositions, RunAgain, runStaffWrite, STAFF_ERRORS,
  updateMember, updatePosition, type MemberRow, type MemberValues,
} from '../persistence/staff-store.js';

/** What Staff uses of the other modules (contract 1): their own reads and writes; it holds no rule about them. */
export interface StaffPorts {
  pool: Pool;
  pos: Pick<PosRepository, 'listSetup' | 'createSetup' | 'updateSetup'>;
  riders: Pick<PosRiderRepository, 'riders' | 'createRider' | 'patchRider'>;
  shifts: Pick<PosPaymentRepository, 'listShifts'>;
  logins: {
    list(): Promise<UserRecord[]>;
    /** Identity's work inside the shared transaction. */
    on(client: PoolClient): IdentityTransaction;
    updateIn: UserService['updateIn'];
  };
  /** The live copy (ADR-0028) only reads. */
  copy: boolean;
}

interface Entry { id: string; name: string; active: boolean }
interface Entries { logins: Map<string, UserRecord>; riders: Map<string, RiderRow>; waiters: Map<string, Entry> }
const byId = <T extends { id: string }>(rows: readonly T[]) => new Map(rows.map(row => [row.id, row]));
const roleLabelOf = (user: UserRecord) => customRoleOf(user)?.name ?? BUILT_IN_ROLE_LABELS[user.role];

/** A refusal that shows the staff it is about; their view is read after the rollback (contract 5: the record of now). */
class StaffRefusal extends Error {
  constructor(readonly ids: readonly string[], readonly answer: (people: StaffRow[]) => AppError) { super('refused'); }
}
const changedMeanwhile = (id: string) => new StaffRefusal([id], ([staff]) => new AppError(409, 'STAFF_CHANGED', 'Someone else changed this record; look at it again', { staff }));
const linkTaken = (id: string) => new StaffRefusal([id], ([staff]) => new AppError(409, 'STAFF_LINK_TAKEN', 'This entry already belongs to someone in the staff list', { staff }));
const looksSame = (ids: string[]) => new StaffRefusal(ids, staff => new AppError(409, 'STAFF_LOOKS_SAME', 'Someone with this name or phone is already in the staff list', { staff }));
const notFound = () => new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found');
const positionNotFound = () => new AppError(404, 'STAFF_POSITION_NOT_FOUND', 'Position not found');
const invalid = (path: string, message: string) => new z.ZodError([{ code: 'custom', path: [path], message, input: undefined }]);
function idOf(id: unknown, missing: () => AppError): string {
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) throw missing();
  return parsed.data;
}

/**
 * Mahir 11.5: the staff record (docs/engineering/mahir-11.5-staff-contract.md). Permission first (403), then the request
 * (400), then one transaction in the lock order of contract 3: staff row, login, waiter, outbox event, and the rider with
 * his live row last. The branch always comes from the AuthContext.
 */
export class StaffService {
  constructor(private readonly ports: StaffPorts) {}

  /* ---------- reads ---------- */

  async list(context: unknown, query: unknown): Promise<StaffRow[]> {
    const auth = requirePermission(context, 'staff.view');
    const filter = staffQuerySchema.parse(query ?? {});
    const rows = (await this.everyone(auth)).filter(row => matches(row, filter));
    // Who left with his login still open stands first.
    return filter.state === 'working' ? [...rows.filter(loginLeftOpen), ...rows.filter(row => !loginLeftOpen(row))] : rows;
  }

  /** `log`: who took the list out, with which filters and how many rows; that there was a search, never its text. */
  async exportCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string; log: Record<string, unknown> }> {
    const auth = requirePermission(context, 'staff.view');
    const rows = await this.list(auth, query);
    const { search, ...filters } = staffQuerySchema.parse(query ?? {});
    return {
      body: staffCsv(rows), filename: `staff-${karachiToday()}.csv`,
      log: { userId: auth.userId, branchId: auth.branchId, rows: rows.length, filters: { ...filters, searched: search !== undefined } },
    };
  }

  async get(context: unknown, id: unknown): Promise<StaffDetail> {
    const auth = requirePermission(context, 'staff.view');
    return this.detail(auth, idOf(id, notFound));
  }

  /** The words of the form and the filters, and the entries no record names (the banner). */
  async choices(context: unknown): Promise<{ positions: StaffPosition[]; closed_positions: StaffPosition[]; departments: string[]; entries: FreeEntry[]; other_logins: FreeEntry[] }> {
    const auth = requirePermission(context, 'staff.view');
    const [members, positions, entries, kitchens] = await Promise.all([
      readMembers(this.ports.pool, auth.branchId), this.positionRows(auth), this.entries(auth), this.setup('DEPARTMENT', auth, true),
    ]);
    const used = new Set(members.flatMap(m => [m.user_id, m.rider_id, m.waiter_id]));
    const free = <T extends Entry>(rows: Map<string, T>, needs: string) =>
      (hasPermission(auth, 'staff.manage') && hasPermission(auth, needs) ? [...rows.values()].filter(row => row.active && !used.has(row.id)) : []);
    const entry = (kind: LinkKind, row: Entry, more: Partial<FreeEntry> = {}): FreeEntry => ({ kind, id: row.id, name: row.name, phone: null, role_label: null, ...more });
    const logins = free(new Map([...entries.logins].map(([id, user]) => [id, { ...user, name: user.display_name }])), 'users.manage').filter(user => user.role !== 'STATION');
    // Contract 8: a kitchen login is often shared and an Owner knows himself: offered in the form only.
    const offered = (user: UserRecord) => user.role !== 'KITCHEN' && user.role !== 'OWNER';
    const login = (user: UserRecord & Entry) => entry('LOGIN', user, { role_label: roleLabelOf(user) });
    return {
      positions: positions.filter(p => p.active),
      // For the filter only: closed, but somebody has it.
      closed_positions: positions.filter(p => !p.active && members.some(m => m.position_id === p.id)),
      departments: distinctWords([...kitchens.map(d => d.name), ...DEPARTMENT_WORDS, ...members.flatMap(m => m.department ?? [])]),
      entries: [
        ...logins.filter(offered).map(login),
        ...free(entries.riders, 'pos.rider.manage').map(rider => entry('RIDER', rider, { phone: rider.phone })),
        ...free(entries.waiters, 'pos.setup').map(waiter => entry('WAITER', waiter)),
      ],
      other_logins: logins.filter(user => !offered(user)).map(login),
    };
  }

  /* ---------- writes ---------- */

  async create(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<{ staff: StaffDetail; replay: boolean }> {
    const auth = requirePermission(context, 'staff.manage');
    const key = idempotencyKeyOf(keyHeader);
    const input = staffCreateSchema.parse(body);
    const hash = requestHash('STAFF_CREATE', body);
    const { id, replay } = await this.write(auth, async client => {
      await lockNewStaff(client, auth.branchId);
      const stored = await findRequest(client, auth.branchId, auth.userId, key);
      if (stored) {
        assertSameRequest(stored.request_hash, hash);
        return { id: stored.id, replay: true };
      }
      const members = await readMembers(client, auth.branchId);
      const wanted = { name: input.name, phone: input.phone ?? null };
      const same = members.filter(member => samePerson(member, wanted));
      if (same.length > 0 && input.confirm_same !== true) throw looksSame(same.map(m => m.id));
      const values = await this.values(client, auth, null, input, members);
      return { id: await insertMember(client, auth.branchId, auth.userId, values, { key, hash }), replay: false };
    });
    return { staff: await this.detail(auth, id), replay };
  }

  async patch(context: unknown, id: unknown, body: unknown): Promise<StaffDetail> {
    const auth = requirePermission(context, 'staff.manage');
    const staffId = idOf(id, notFound);
    const input = staffPatchSchema.parse(body);
    await this.write(auth, async client => {
      const row = await this.locked(client, auth, staffId, input.version);
      if (input.left_on !== undefined && row.left_on === null) throw invalid('left_on', 'Only someone who left has a leaving date');
      const values = { ...await this.values(client, auth, row, input, null), left_on: input.left_on ?? row.left_on };
      if (values.left_on !== row.left_on) await this.checkMark(this.ports.logins.on(client), auth, row);
      checkDates(values);
      if ((Object.keys(values) as (keyof typeof values)[]).some(name => values[name] !== row[name])) await updateMember(client, row.id, auth.userId, values);
    });
    return this.detail(auth, staffId);
  }

  /** "Kaam chhor diya" (contract 3, PKQ-387): the record, the login (Owner) or the Owners' notice (Manager), the waiter, the rider. */
  async leave(context: unknown, id: unknown, body: unknown, meta: RequestMeta): Promise<{ staff: StaffDetail; done: StepsDone }> {
    const auth = requirePermission(context, 'staff.manage');
    const staffId = idOf(id, notFound);
    const input = leaveSchema.parse(body);
    const done = await this.write(auth, async (client, attempt) => {
      const row = await this.locked(client, auth, staffId, null);
      if (row.left_on !== null) return null;
      this.sameVersion(row, input.version);
      const identity = this.ports.logins.on(client);
      const login = await this.checkMark(identity, auth, row);
      const { rider, waiter } = await this.linked(auth, row);
      const next = { ...row, left_on: input.left_on };
      checkDates(next);
      const version = await updateMember(client, row.id, auth.userId, next);
      const steps: StepsDone = { login: null, rider: null, waiter: null };
      const notify = login?.active === true && !hasPermission(auth, 'users.manage');
      if (login) steps.login = !login.active ? 'ALREADY' : notify ? 'OWNER_NOTIFIED' : 'OFF';
      if (steps.login === 'OFF' && !await this.ports.logins.updateIn(identity, auth, login!.id, { active: false }, meta, attempt === 0 ? null : true)) throw new RunAgain();
      if (waiter) {
        await this.ports.pos.updateSetup('WAITER', waiter.id, { active: false }, auth);
        steps.waiter = waiter.active ? 'OFF' : 'ALREADY';
      }
      if (notify) {
        const by = await identity.findUserById(auth.userId);
        await appendOutboxEvent(client, {
          eventType: STAFF_LEFT_LOGIN_OPEN, branchId: auth.branchId, entityType: 'STAFF', entityId: row.id, locationId: null, actorId: auth.userId,
          dedupeKey: `staff-left:${row.id}:${version}`,
          facts: staffLeftFacts.parse({ staff_id: row.id, name: row.name, left_on: input.left_on, by_name: by!.display_name }),
        });
      }
      if (rider) {
        // Also when he is already off: whoever leaves has settled first.
        await this.ports.riders.patchRider(rider.id, { active: false }, auth, { settledOnly: true });
        steps.rider = rider.active ? 'OFF' : 'ALREADY';
      }
      return steps;
    });
    const staff = await this.detail(auth, staffId);
    return { staff, done: done ?? already(staff, false) };
  }

  /** "Wapas kaam par": the rider and the waiter come on; the login stays off until the Owner opens it on the Users screen. */
  async back(context: unknown, id: unknown, body: unknown): Promise<{ staff: StaffDetail; done: StepsDone }> {
    const auth = requirePermission(context, 'staff.manage');
    const staffId = idOf(id, notFound);
    const input = backSchema.parse(body);
    const done = await this.write(auth, async client => {
      const row = await this.locked(client, auth, staffId, null);
      if (row.left_on === null) return null;
      this.sameVersion(row, input.version);
      const login = await this.checkMark(this.ports.logins.on(client), auth, row);
      const { rider, waiter } = await this.linked(auth, row);
      await updateMember(client, row.id, auth.userId, { ...row, left_on: null });
      if (waiter) await this.ports.pos.updateSetup('WAITER', waiter.id, { active: true }, auth);
      if (rider) await this.ports.riders.patchRider(rider.id, { active: true }, auth);
      const on = (entry: Entry | undefined) => (entry ? entry.active ? 'ALREADY' as const : 'ON' as const : null);
      return { login: login?.active ? 'ALREADY' as const : null, rider: on(rider), waiter: on(waiter) };
    });
    const staff = await this.detail(auth, staffId);
    return { staff, done: done ?? already(staff, true) };
  }

  /* ---------- positions ---------- */

  async positions(context: unknown): Promise<StaffPosition[]> {
    return this.positionRows(requirePermission(context, 'staff.view'));
  }
  async createPosition(context: unknown, body: unknown): Promise<StaffPosition> {
    const auth = requirePermission(context, 'staff.manage');
    const { name } = positionCreateSchema.parse(body);
    // The starting names first: a branch with one position of its own would never get them.
    await this.positionRows(auth);
    const id = await mapped(insertPosition(this.ports.pool, auth.branchId, auth.userId, name));
    return (await this.positionRows(auth)).find(p => p.id === id)!;
  }
  async patchPosition(context: unknown, id: unknown, body: unknown): Promise<StaffPosition> {
    const auth = requirePermission(context, 'staff.manage');
    const positionId = idOf(id, positionNotFound);
    const patch = positionPatchSchema.parse(body);
    if (!await mapped(updatePosition(this.ports.pool, auth.branchId, auth.userId, positionId, patch))) throw positionNotFound();
    return (await this.positionRows(auth)).find(p => p.id === positionId)!;
  }

  /* ---------- inside ---------- */

  private positionRows(auth: AuthContext) { return readPositions(this.ports.pool, auth.branchId, !this.ports.copy); }

  private async setup(kind: 'WAITER' | 'DEPARTMENT', auth: AuthContext, active?: boolean): Promise<Entry[]> {
    const rows: Entry[] = [];
    let cursor: string | null | undefined;
    do {
      const query = setupListQuerySchema.parse({ limit: String(PAGE_MAX_LIMIT), ...(active === undefined ? {} : { active: String(active) }), ...(cursor ? { cursor } : {}) });
      const page = await this.ports.pos.listSetup(kind, query, auth);
      rows.push(...page.rows);
      cursor = page.next_cursor;
    } while (cursor);
    return rows;
  }

  private async entries(auth: AuthContext): Promise<Entries> {
    const [users, riders, waiters] = await Promise.all([this.ports.logins.list(), this.ports.riders.riders(undefined, auth), this.setup('WAITER', auth)]);
    return { logins: byId(users.filter(user => user.branch_id === auth.branchId)), riders: byId(riders), waiters: byId(waiters) };
  }

  private async everyone(auth: AuthContext): Promise<StaffRow[]> {
    const [members, entries] = await Promise.all([readMembers(this.ports.pool, auth.branchId), this.entries(auth)]);
    return members.map(member => viewOf(member, entries));
  }

  private async detail(auth: AuthContext, id: string): Promise<StaffDetail> {
    const [members, entries] = await Promise.all([readMembers(this.ports.pool, auth.branchId), this.entries(auth)]);
    const member = members.find(m => m.id === id);
    if (!member) throw notFound();
    const view = viewOf(member, entries);
    const rider = view.rider && hasPermission(auth, 'pos.rider.view') ? entries.riders.get(view.rider.id) : undefined;
    const shift = view.login && hasPermission(auth, 'pos.shift.manage')
      ? { open_shift: (await this.ports.shifts.listShifts(shiftsQuerySchema.parse({ status: 'OPEN', cashier_id: view.login.id, limit: '1' }), auth)).page.rows.length > 0 } : {};
    return { ...view, ...shift, ...(rider ? { rider: { ...view.rider!, phone: rider.phone, out_orders: rider.out_orders, outstanding: rider.outstanding, debt: rider.debt } } : {}) };
  }

  private async write<T>(auth: AuthContext, work: (client: PoolClient, attempt: number) => Promise<T>): Promise<T> {
    try {
      return await runStaffWrite(this.ports.pool, work);
    } catch (error) {
      if (!(error instanceof StaffRefusal)) throw error;
      throw error.answer((await this.everyone(auth)).filter(row => error.ids.includes(row.id)));
    }
  }

  private async locked(client: PoolClient, auth: AuthContext, id: string, version: number | null): Promise<MemberRow> {
    const row = await lockMember(client, auth.branchId, id);
    if (!row) throw notFound();
    if (version !== null) this.sameVersion(row, version);
    return row;
  }
  private sameVersion(row: MemberRow, version: number): void {
    if (row.version !== version) throw changedMeanwhile(row.id);
  }

  /** Who may mark (contract 2, 8): nobody himself, a Manager no Owner. Answers the login as it is. */
  private async checkMark(identity: IdentityTransaction, auth: AuthContext, row: MemberRow): Promise<UserRecord | null> {
    if (row.user_id === null) return null;
    if (row.user_id === auth.userId) throw STAFF_ERRORS.STAFF_SELF();
    const login = await identity.findUserById(row.user_id);
    if (login?.role === 'OWNER' && auth.role !== 'OWNER') throw STAFF_ERRORS.STAFF_OWNER_RECORD();
    return login;
  }

  /** The linked rider and waiter as POS shows them; switching one needs POS's own permission (contract 4: "Left" is no way around). */
  private async linked(auth: AuthContext, row: MemberRow): Promise<{ rider: RiderRow | undefined; waiter: Entry | undefined }> {
    if (row.rider_id) requirePermission(auth, 'pos.rider.manage');
    if (row.waiter_id) requirePermission(auth, 'pos.setup');
    return {
      rider: row.rider_id ? (await this.ports.riders.riders(undefined, auth)).find(r => r.id === row.rider_id) : undefined,
      waiter: row.waiter_id ? (await this.setup('WAITER', auth)).find(w => w.id === row.waiter_id) : undefined,
    };
  }

  /** The row to write: what was sent over what is stored (null: a new record), with the links checked and "NEW" entries made. */
  private async values(
    client: PoolClient, auth: AuthContext, row: MemberRow | null,
    input: Omit<StaffPatch, 'version' | 'left_on'>, known: readonly MemberRow[] | null,
  ): Promise<MemberValues> {
    const keep = <T>(sent: T | undefined, stored: T | null | undefined) => (sent === undefined ? stored ?? null : sent);
    const [name, phone] = [input.name ?? row!.name, keep(input.phone, row?.phone)];
    const positionId = input.position_id ?? row!.position_id;
    const joinedOn = keep(input.joined_on, row?.joined_on);
    checkDates({ joined_on: joinedOn, left_on: null });
    if (positionId !== row?.position_id && !(await readPositions(client, auth.branchId, false)).some(p => p.id === positionId && p.active)) throw STAFF_ERRORS.STAFF_POSITION_CLOSED();

    const changed = (sent: string | null | undefined, stored: string | null | undefined) => sent !== undefined && sent !== (stored ?? null);
    const [loginChanges, riderChanges, waiterChanges] = [changed(input.login_id, row?.user_id), changed(input.rider, row?.rider_id), changed(input.waiter, row?.waiter_id)];
    if (row && row.left_on !== null && (loginChanges || riderChanges || waiterChanges)) throw STAFF_ERRORS.STAFF_LEFT_LINKS();
    if (loginChanges && !hasPermission(auth, 'users.manage')) throw STAFF_ERRORS.STAFF_LOGIN_OWNER_ONLY();
    if (riderChanges) requirePermission(auth, 'pos.rider.manage');
    if (waiterChanges) requirePermission(auth, 'pos.setup');

    const members = known ?? await readMembers(client, auth.branchId);
    const free = (column: 'user_id' | 'rider_id' | 'waiter_id', id: string) => {
      const owner = members.find(m => m[column] === id && m.id !== row?.id);
      if (owner) throw linkTaken(owner.id);
    };
    if (loginChanges && input.login_id) {
      const login = await this.ports.logins.on(client).findUserById(input.login_id);
      if (!login || login.branch_id !== auth.branchId || login.role === 'STATION') throw STAFF_ERRORS.STAFF_LOGIN_INVALID();
      free('user_id', login.id);
    }
    const department = keep(input.department, row?.department);
    const values: MemberValues = {
      name, phone, position_id: positionId, joined_on: joinedOn, note: keep(input.note, row?.note),
      department: department === null || department === row?.department ? department
        : knownSpelling(department, [...(await this.setup('DEPARTMENT', auth, true)).map(d => d.name), ...DEPARTMENT_WORDS, ...members.flatMap(m => m.department ?? [])]),
      user_id: keep(input.login_id, row?.user_id), rider_id: row?.rider_id ?? null, waiter_id: row?.waiter_id ?? null,
    };
    // Taking the rider off the record is no way around the settling (PKQ-387): POS checks it, and holds his row till the end.
    if (riderChanges && row?.rider_id) await this.ports.riders.patchRider(row.rider_id, {}, auth, { settledOnly: true });
    // Links to existing entries are checked before anything is made; the rider, with his live row, is made last.
    if (riderChanges && input.rider !== 'NEW') {
      if (input.rider && !(await this.ports.riders.riders(undefined, auth)).some(r => r.id === input.rider)) throw new AppError(404, 'POS_RIDER_NOT_FOUND', 'Rider not found');
      if (input.rider) free('rider_id', input.rider);
      values.rider_id = input.rider ?? null;
    }
    if (waiterChanges && input.waiter !== 'NEW') {
      if (input.waiter && !(await this.setup('WAITER', auth)).some(w => w.id === input.waiter)) throw new AppError(404, 'POS_WAITER_NOT_FOUND', 'Waiter not found');
      if (input.waiter) free('waiter_id', input.waiter);
      values.waiter_id = input.waiter ?? null;
    }
    if (input.rider === 'NEW' && phone === null) throw invalid('phone', 'A new rider needs a phone number');
    if (input.waiter === 'NEW') values.waiter_id = (await this.ports.pos.createSetup('WAITER', setupCreateSchema('WAITER').parse({ name }), auth)).value.id;
    if (input.rider === 'NEW') values.rider_id = (await this.ports.riders.createRider(riderCreateSchema.parse({ name, phone }), auth)).id;
    return values;
  }
}

function checkDates({ joined_on: joined, left_on: left }: { joined_on: string | null; left_on: string | null }): void {
  const today = karachiToday();
  if ((joined !== null && joined > today) || (left !== null && left > today)) throw STAFF_ERRORS.STAFF_DATE_FUTURE();
  if (joined !== null && left !== null && left < joined) throw STAFF_ERRORS.STAFF_DATE_ORDER();
}

/** Pressed twice, or by two people: nothing was written; each entry that is as it should be says so. */
function already(staff: StaffRow, active: boolean): StepsDone {
  const step = (entry: { active: boolean } | null) => (entry?.active === active ? 'ALREADY' as const : null);
  return { login: step(staff.login), rider: step(staff.rider), waiter: step(staff.waiter) };
}

async function mapped<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw mapStaffError(error);
  }
}

function viewOf(member: MemberRow, entries: Entries): StaffRow {
  const linked = (rows: Map<string, Entry>, id: string | null) => {
    const row = rows.get(id ?? '');
    return row ? { id: row.id, name: row.name, active: row.active } : null;
  };
  const user = entries.logins.get(member.user_id ?? '');
  const login = user ? { id: user.id, name: user.display_name, role_label: roleLabelOf(user), active: user.active } : null;
  const [rider, waiter] = [linked(entries.riders, member.rider_id), linked(entries.waiters, member.waiter_id)];
  const open = ([['LOGIN', login], ['RIDER', rider], ['WAITER', waiter]] as const).filter(([, entry]) => entry?.active).map(([kind]) => kind);
  return {
    id: member.id, name: member.name, phone: member.phone, position: { id: member.position_id, name: member.position_name }, department: member.department,
    joined_on: member.joined_on, left_on: member.left_on, note: member.note, version: member.version, login, rider, waiter,
    still_open: member.left_on === null ? [] : open,
  };
}
