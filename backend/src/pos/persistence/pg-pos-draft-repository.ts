import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { appendDraftCountChange } from '../../platform/outbox/data-change-writer.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import type { DraftRetryKey, HoldResult, PosDraftRepository } from '../application/draft-repository.js';
import type { DraftListQuery } from '../domain/draft-schemas.js';
import { DRAFT_LIMIT, draftNotFound, type DraftEnd, type DraftSnapshot, type PosDraft } from '../domain/draft-types.js';
import { noOpenDay, type Db } from './pos5-common.js';
import { ts } from './sql-time.js';

/**
 * The PosDraft shape (contract 5.4) in one select: an OPEN draft of a CLOSED day reads as EXPIRED, ended at the day's
 * close time by its closer (D-4; nothing of it is stored). `stored_status` and `ended_by` stay internal.
 */
const EXPIRED = `(dr.status = 'OPEN' AND d.status = 'CLOSED')`;
const DRAFT_SELECT = `SELECT dr.id, dr.pos_counter_id, c.name AS counter_name,
         CASE WHEN ${EXPIRED} THEN 'EXPIRED' ELSE dr.status END AS status,
         cu.display_name AS created_by_name, ${ts('dr.created_at')} AS created_at,
         CASE WHEN ${EXPIRED} THEN du.display_name ELSE eu.display_name END AS ended_by_name,
         CASE WHEN ${EXPIRED} THEN ${ts('d.closed_at')} ELSE ${ts('dr.ended_at')} END AS ended_at,
         dr.snapshot, dr.status AS stored_status, dr.ended_by
       FROM pos_order_draft dr
       JOIN pos_counter c ON c.id = dr.pos_counter_id
       JOIN pos_business_day d ON d.id = dr.business_day_id
       JOIN app_user cu ON cu.id = dr.created_by
       LEFT JOIN app_user eu ON eu.id = dr.ended_by
       LEFT JOIN app_user du ON du.id = d.closed_by`;

interface DraftDb extends PosDraft { stored_status: 'OPEN' | DraftEnd; ended_by: string | null }

const toDraft = ({ stored_status: _s, ended_by: _e, ...draft }: DraftDb): PosDraft => { void _s; void _e; return draft; };

async function readDraft(db: Db, branchId: string, id: string): Promise<DraftDb | null> {
  return (await db.query<DraftDb>({
    name: 'mahir16-draft-read', text: `${DRAFT_SELECT} WHERE dr.id = $1 AND dr.branch_id = $2`, values: [id, branchId],
  })).rows[0] ?? null;
}

/** The counter row of the branch, locked FOR NO KEY UPDATE (contract 4.5: serialises the open count of one counter). */
async function lockCounter(db: Db, branchId: string, counterId: string): Promise<{ name: string; active: boolean } | null> {
  return (await db.query<{ name: string; active: boolean }>({
    name: 'mahir16-lock-counter',
    text: 'SELECT name, active FROM pos_counter WHERE id = $1 AND branch_id = $2 FOR NO KEY UPDATE',
    values: [counterId, branchId],
  })).rows[0] ?? null;
}

const notOpen = (status: string) => new AppError(409, 'DRAFT_NOT_OPEN', 'This order is no longer on hold', { status });
const HOLD_DAY_GUARD = /A draft is held only in the open business day/;
const END_DAY_GUARD = /This held order ended with its business day/;

/** PostgreSQL implementation of slice 1.6 (the same pool as every POS repository: live data). */
export class PgPosDraftRepository implements PosDraftRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * 5.1, one transaction: counter of the branch (404) and active (409), locked; the retry identity (same hash: the
   * stored draft, replay; another: 409); the OPEN day (plain read, 409 NO_OPEN_DAY); fewer than 20 open at the counter
   * in that day (409 DRAFT_LIMIT_REACHED); insert; the counter's POS_DRAFT row (last write).
   */
  async hold(counterId: string, snapshot: DraftSnapshot, retry: DraftRetryKey, auth: AuthContext): Promise<HoldResult> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        const counter = await lockCounter(client, auth.branchId, counterId);
        if (!counter) throw new AppError(404, 'POS_COUNTER_NOT_FOUND', 'POS counter not found');
        if (!counter.active) throw new AppError(409, 'COUNTER_INACTIVE', `${counter.name} is switched off`);
        const stored = await this.replayOf(client, auth, retry);
        if (stored) return stored;
        const day = (await client.query<{ id: string }>({
          name: 'mahir16-open-day', text: `SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN'`, values: [auth.branchId],
        })).rows[0];
        if (!day) throw noOpenDay();
        const open = (await client.query<{ n: number }>({
          name: 'mahir16-open-count',
          text: `SELECT count(*)::int AS n FROM pos_order_draft WHERE branch_id = $1 AND pos_counter_id = $2 AND business_day_id = $3 AND status = 'OPEN'`,
          values: [auth.branchId, counterId, day.id],
        })).rows[0]!.n;
        if (open >= DRAFT_LIMIT) {
          throw new AppError(409, 'DRAFT_LIMIT_REACHED', `${DRAFT_LIMIT} orders are already on hold at this counter; resume or remove one first`,
            { limit: DRAFT_LIMIT });
        }
        const id = randomUUID();
        await client.query({
          name: 'mahir16-insert-draft',
          text: `INSERT INTO pos_order_draft (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash)
                 VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
          values: [id, auth.branchId, day.id, counterId, JSON.stringify(snapshot), auth.userId, retry.key, retry.hash],
        });
        await appendDraftCountChange(client, auth.branchId, counterId);
        return { draft: toDraft((await readDraft(client, auth.branchId, id))!), replay: false };
      });
    } catch (error) {
      // The same key sent at the same moment against another counter: the first one's draft decides (no second row).
      if (isUniqueViolation(error) && fieldOf(error, 'constraint') === 'pos_order_draft_request') {
        const stored = await this.replayOf(readerFor(this.pool), auth, retry);
        if (stored) return stored;
      }
      // A day close committed between the day read and the insert (the guard re-checks).
      if (HOLD_DAY_GUARD.test(fieldOf(error, 'message') ?? '')) throw noOpenDay();
      throw error;
    }
  }

  private async replayOf(db: Db, auth: AuthContext, retry: DraftRetryKey): Promise<HoldResult | null> {
    const stored = (await db.query<{ id: string; request_hash: string }>({
      name: 'mahir16-draft-retry',
      text: 'SELECT id, request_hash FROM pos_order_draft WHERE branch_id = $1 AND created_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (!stored) return null;
    assertSameRequest(stored.request_hash, retry.hash);
    return { draft: toDraft((await readDraft(db, auth.branchId, stored.id))!), replay: true };
  }

  /** 5.2: OPEN drafts of an OPEN day; one counter newest first, or every counter in counter order then newest first. */
  async list(query: DraftListQuery, auth: AuthContext): Promise<PosDraft[]> {
    const counterId = 'counterId' in query ? query.counterId : null;
    const rows = (await readerFor(this.pool).query<DraftDb>({
      name: 'mahir16-draft-list',
      text: `${DRAFT_SELECT}
             WHERE dr.branch_id = $1 AND dr.status = 'OPEN' AND d.status = 'OPEN' AND ($2::uuid IS NULL OR dr.pos_counter_id = $2)
             ORDER BY c.sort_order, lower(c.name), c.id, dr.created_at DESC, dr.id DESC`,
      values: [auth.branchId, counterId],
    })).rows;
    return rows.map(toDraft);
  }

  /**
   * 5.3: the draft of the branch (404); of the asked counter (409 DRAFT_OTHER_COUNTER); the counter locked; OPEN ->
   * the asked end state and the counter's POS_DRAFT row. Already in that state by the same caller: the draft, no write.
   * Otherwise not OPEN (someone else, or EXPIRED): 409 DRAFT_NOT_OPEN with the status.
   */
  async end(id: string, counterId: string, to: DraftEnd, auth: AuthContext): Promise<PosDraft> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        const known = await readDraft(client, auth.branchId, id);
        if (!known) throw draftNotFound();
        if (known.pos_counter_id !== counterId) {
          throw new AppError(409, 'DRAFT_OTHER_COUNTER', `This held order belongs to ${known.counter_name}; resume it there`,
            { counter_name: known.counter_name });
        }
        await lockCounter(client, auth.branchId, known.pos_counter_id);
        const draft = (await readDraft(client, auth.branchId, id))!;
        if (draft.status !== 'OPEN') {
          if (draft.stored_status === to && draft.ended_by === auth.userId) return toDraft(draft);
          throw notOpen(draft.status);
        }
        await client.query({
          name: 'mahir16-end-draft',
          text: `UPDATE pos_order_draft SET status = $3, ended_by = $4 WHERE id = $1 AND branch_id = $2 AND status = 'OPEN'`,
          values: [id, auth.branchId, to, auth.userId],
        });
        await appendDraftCountChange(client, auth.branchId, known.pos_counter_id);
        return toDraft((await readDraft(client, auth.branchId, id))!);
      });
    } catch (error) {
      // The day was closed between the read and the update (the guard re-checks): the draft has ended with it.
      if (END_DAY_GUARD.test(fieldOf(error, 'message') ?? '')) throw notOpen('EXPIRED');
      throw error;
    }
  }
}
