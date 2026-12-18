import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import type { RecipeAccess, RecipeRepository, RetryIdentity } from '../application/recipe-repository.js';
import { clip } from '../domain/events.js';
import type { Page } from '../domain/paging.js';
import {
  diffCounts, diffLines, saveModeFor, sameLines,
  type RecipeChangeRow, type RecipeChangesQuery, type RecipeDecisionInput, type RecipeDetail, type RecipeListQuery, type RecipeListRow,
  type RecipeRate, type RecipeReview, type RecipeSaveInput, type RecipeSaveResult, type RecipeSummary, type RecipeVersion,
  type RecipeVersionSummary, type RecipeVersionsQuery,
} from '../domain/recipe.js';
import {
  RECIPE_CHANGE_APPROVAL_NEEDED, RECIPE_CHANGE_APPROVAL_RESOLVED, recipeChangeNeededFacts, recipeChangeResolvedFacts,
  type RECIPE_CHANGE_OUTCOMES,
} from '../domain/recipe-events.js';
import { readActor, type ActorRow } from './actor-row.js';
import { appendRecipeAudit } from './recipe-audit.js';
import {
  listChanges, listRecipes, listVersions, readDetail, readRates, readRecipeState, readReview, readTarget, readVersions,
  readVersionSummary, recipeSummary, type Db, type RecipeViewer, type TargetRow,
} from './recipe-sql.js';
import { readerFor, withTransaction } from './transaction.js';

const RAISED = 'P0001';


const targetNotFound = () => new AppError(404, 'RECIPE_TARGET_NOT_FOUND', 'Menu size or add-on not found');
const versionNotFound = () => new AppError(404, 'RECIPE_VERSION_NOT_FOUND', 'Recipe version not found');

/** The advisory lock of one recipe: the same key the version triggers take (2.4). */
const lockRecipe = (client: Db, recipeId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended('menu_recipe:' || $1::text, 0))", [recipeId]);

type Outcome = typeof RECIPE_CHANGE_OUTCOMES[number];

/**
 * RCP-1 recipes on PostgreSQL (docs/engineering/rcp-1-prd-0-contract.md 2.4):
 * every write takes its locks in the one order of 2.4 (retry identity ->
 * recipe -> the acting user's row FOR SHARE -> stock items -> packs) and
 * checks every rule before writing; the triggers repeat each rule (2.2), and
 * a refusal of theirs that slips past the checks (a race) is mapped to the
 * clean answer of 8.3.
 */
export class PgRecipeRepository implements RecipeRepository {
  constructor(private readonly pool: Pool) {}

  private async viewer(db: Db, auth: AuthContext, access: RecipeAccess, lock = false): Promise<RecipeViewer> {
    return { actor: await readActor(db, auth, { lock }), ...access };
  }

  // Build review Nit-1: every read checks the caller's user row (active, branch, not a screen) like the writes.
  async list(query: RecipeListQuery, auth: AuthContext): Promise<Page<RecipeListRow>> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    return listRecipes(db, auth.branchId, query);
  }

  async summary(auth: AuthContext): Promise<RecipeSummary> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    return recipeSummary(db, auth.branchId);
  }

  async detail(targetId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeDetail | null> {
    const db = readerFor(this.pool);
    const viewer = await this.viewer(db, auth, access);
    const target = await readTarget(db, auth.branchId, targetId);
    return target ? readDetail(db, target, viewer) : null;
  }

  async versions(targetId: string, query: RecipeVersionsQuery, auth: AuthContext): Promise<Page<RecipeVersionSummary> | null> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    const target = await readTarget(db, auth.branchId, targetId);
    if (!target) return null;
    const state = await readRecipeState(db, targetId);
    return state.recipeId ? listVersions(db, state.recipeId, query) : { rows: [], next_cursor: null };
  }

  async review(versionId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview | null> {
    const db = readerFor(this.pool);
    return readReview(db, auth.branchId, versionId, await this.viewer(db, auth, access));
  }

  async changes(query: RecipeChangesQuery, onlyOf: string | null, auth: AuthContext): Promise<Page<RecipeChangeRow>> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    return listChanges(db, auth.branchId, query, onlyOf);
  }

  async rates(itemIds: string[], auth: AuthContext): Promise<RecipeRate[]> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    return readRates(db, auth.branchId, itemIds);
  }

  /* ---------- writes ---------- */

  async save(targetId: string, input: RecipeSaveInput, retry: RetryIdentity, auth: AuthContext, access: RecipeAccess) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withTransaction(this.pool, client => this.saveIn(client, targetId, input, retry, auth, access));
      } catch (error) {
        // A lost race on the retry identity: once more, which then replays the stored version.
        if (fieldOf(error, 'code') === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === 'menu_recipe_version_request_unique' && attempt === 0) continue;
        throw await this.mapRace(error, auth, access, targetId);
      }
    }
  }

  private async saveIn(client: PoolClient, targetId: string, input: RecipeSaveInput, retry: RetryIdentity, auth: AuthContext, access: RecipeAccess):
    Promise<{ result: RecipeSaveResult; replay: boolean }> {
    // (1) Retry identity (branch, user, key).
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`recipe-save:${auth.branchId}:${auth.userId}:${retry.key}`]);
    const prior = (await client.query<{ id: string; request_hash: string; needs_approval: boolean; target_id: string }>(
      `SELECT v.id, v.request_hash, v.needs_approval, r.target_id FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id
       WHERE v.branch_id = $1 AND v.proposed_by = $2 AND v.request_key = $3`,
      [auth.branchId, auth.userId, retry.key],
    )).rows[0];
    if (prior) {
      assertSameRequest(prior.request_hash, retry.hash, 'This Idempotency-Key was already used with a different recipe save');
      const viewer = await this.viewer(client, auth, access);
      const target = await readTarget(client, auth.branchId, prior.target_id);
      if (!target) throw targetNotFound();
      const version = (await readVersions(client, [prior.id], access.withCost)).get(prior.id)!;
      return {
        replay: true,
        result: { outcome: prior.needs_approval ? 'PENDING' : 'ACTIVE', version, recipe: await readDetail(client, target, viewer) },
      };
    }
    // (2) The target, through POS's read contract (a deal size is not in it).
    const target = await readTarget(client, auth.branchId, targetId);
    if (!target) throw targetNotFound();
    // (3) The recipe head (one per target).
    await client.query(
      `INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (target_id) DO NOTHING`,
      [randomUUID(), auth.branchId, target.target_kind, target.target_kind === 'SIZE' ? targetId : null, target.target_kind === 'ADDON' ? targetId : null],
    );
    const recipeId = (await client.query<{ id: string }>('SELECT id FROM menu_recipe WHERE target_id = $1', [targetId])).rows[0]!.id;
    // (4) The recipe lock; (5) the caller's user row FOR SHARE and the versions.
    await lockRecipe(client, recipeId);
    const viewer = await this.viewer(client, auth, access, true);
    const actor = viewer.actor;
    const state = await readRecipeState(client, targetId);
    if (state.pendingId) {
      throw new AppError(409, 'RECIPE_CHANGE_PENDING', 'A change of this recipe is waiting for the Owner; it is decided first',
        { waiting: await readVersionSummary(client, state.pendingId) });
    }
    if (input.base_version_id !== state.lastInForceId) {
      throw new AppError(409, 'RECIPE_CHANGED', 'Someone changed this recipe meanwhile', { current: await readDetail(client, target, viewer) });
    }
    if (state.lastInForceId) {
      const base = (await client.query<{ item_id: string; pack_variant_id: string | null; quantity: string; order_types: string[] | null }>(
        'SELECT item_id, pack_variant_id, quantity::text AS quantity, order_types FROM menu_recipe_line WHERE version_id = $1', [state.lastInForceId],
      )).rows;
      if (sameLines(input.lines, base)) throw new AppError(409, 'RECIPE_UNCHANGED', 'Nothing changed: the recipe in force has exactly these lines');
      if (!input.change_note) throw new AppError(400, 'CHANGE_NOTE_REQUIRED', 'Write the reason for the change');
    }
    // (6) Stock items, then packs, FOR SHARE in id order.
    await this.checkLines(client, input, auth);
    // (7) Decide (5.3) with the role of the user row.
    const direct = saveModeFor(actor.role, state.lastInForceId !== null) === 'DIRECT';
    if (direct && state.activeId) await client.query("UPDATE menu_recipe_version SET status = 'REPLACED' WHERE id = $1", [state.activeId]);
    const versionId = randomUUID();
    await client.query(
      `INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval,
                                        request_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [versionId, auth.branchId, recipeId, direct ? 'ACTIVE' : 'PENDING', state.lastInForceId, input.lines.length,
        input.change_note ?? null, actor.id, !direct, retry.key, retry.hash],
    );
    // (8) The lines in one statement. Order types (5.1, already sorted, all five as null) travel as one comma-joined
    // text per line (unnest cannot carry arrays of different lengths); the values are the validated list (no commas).
    if (input.lines.length > 0) {
      await client.query(
        `INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity, order_types)
         SELECT u.id, $1, $2, u.line_no, u.item_id, u.pack_variant_id, u.quantity, string_to_array(u.order_types, ',')
         FROM unnest($3::uuid[], $4::smallint[], $5::uuid[], $6::uuid[], $7::numeric[], $8::text[])
           AS u(id, line_no, item_id, pack_variant_id, quantity, order_types)`,
        [auth.branchId, versionId, input.lines.map(() => randomUUID()), input.lines.map((_, i) => i + 1), input.lines.map(l => l.item_id),
          input.lines.map(l => l.pack_variant_id), input.lines.map(l => l.quantity), input.lines.map(l => l.order_types?.join(',') ?? null)],
      );
    }
    const versions = await readVersions(client, [versionId, state.lastInForceId], access.withCost);
    const version = versions.get(versionId)!;
    const base = state.lastInForceId ? versions.get(state.lastInForceId) ?? null : null;
    // (9) Audit (lines, base, note; no cost).
    await appendRecipeAudit(client, auth, {
      versionId, recipeId, action: direct ? 'ACTIVATE' : 'PROPOSE',
      before: base ? { version_id: base.id, version_no: base.version_no } : null,
      after: {
        version_no: version.version_no, base_version_id: version.base_version_id, needs_approval: version.needs_approval,
        proposed_role: version.proposed_by.role, change_note: version.change_note,
        replaced_version_id: direct ? state.activeId : null,
        lines: version.lines.map(l => ({
          item_id: l.item_id, pack_variant_id: l.pack_variant_id, quantity: l.quantity, quantity_base: l.quantity_base, order_types: l.order_types,
        })),
      },
    });
    // (10) The Owners' notification (PENDING only), under the recipe lock.
    if (!direct) await this.emitNeeded(client, auth, target, version, base, actor);
    return { replay: false, result: { outcome: direct ? 'ACTIVE' : 'PENDING', version, recipe: await readDetail(client, target, viewer) } };
  }

  /** 2.4 step (6): every line's stock item (branch, active) and pack (of the item, active), read FOR SHARE in id order. */
  private async checkLines(client: PoolClient, input: RecipeSaveInput, auth: AuthContext): Promise<void> {
    if (input.lines.length === 0) return;
    const items = new Map((await client.query<{ id: string; branch_id: string; active: boolean }>(
      'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
      [[...new Set(input.lines.map(l => l.item_id))].sort()],
    )).rows.map(row => [row.id, row]));
    for (const [line, entry] of input.lines.entries()) {
      const item = items.get(entry.item_id);
      if (!item || item.branch_id !== auth.branchId) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found', { line });
      if (!item.active) throw new AppError(409, 'RECIPE_ITEM_INACTIVE', 'An inactive stock item cannot be put in a recipe', { line });
    }
    const packIds = [...new Set(input.lines.map(l => l.pack_variant_id).filter((id): id is string => id !== null))].sort();
    if (packIds.length === 0) return;
    const packs = new Map((await client.query<{ id: string; item_id: string; active: boolean }>(
      'SELECT id, item_id, active FROM pack_variant WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [packIds],
    )).rows.map(row => [row.id, row]));
    for (const [line, entry] of input.lines.entries()) {
      if (entry.pack_variant_id === null) continue;
      const pack = packs.get(entry.pack_variant_id);
      if (!pack || pack.item_id !== entry.item_id || !pack.active) {
        throw new AppError(409, 'RECIPE_PACK_INVALID', 'The pack is not an active pack of this stock item', { line });
      }
    }
  }

  private async emitNeeded(client: Db, auth: AuthContext, target: TargetRow, version: RecipeVersion, base: RecipeVersion | null, actor: ActorRow) {
    const facts = recipeChangeNeededFacts.parse({
      version_id: version.id, target_kind: target.target_kind, item_name: clip(target.item_name), size_name: clip(target.size_name),
      version_no: version.version_no, proposed_by_name: clip(actor.display_name), proposed_role: version.proposed_by.role,
      ...diffCounts(diffLines(version.lines, base?.lines ?? [])), change_note: version.change_note,
    });
    await appendOutboxEvent(client, {
      eventType: RECIPE_CHANGE_APPROVAL_NEEDED, branchId: auth.branchId, entityType: 'RECIPE_CHANGE', entityId: version.id, locationId: null,
      facts, dedupeKey: `${RECIPE_CHANGE_APPROVAL_NEEDED}:${version.id}`, actorId: actor.id,
    });
  }

  private async emitResolved(client: Db, auth: AuthContext, versionId: string, outcome: Outcome, actor: ActorRow, at: Date) {
    const facts = recipeChangeResolvedFacts.parse({ version_id: versionId, outcome, by_name: clip(actor.display_name), at: at.toISOString() });
    await appendOutboxEvent(client, {
      eventType: RECIPE_CHANGE_APPROVAL_RESOLVED, branchId: auth.branchId, entityType: 'RECIPE_CHANGE', entityId: versionId, locationId: null,
      facts, dedupeKey: `${RECIPE_CHANGE_APPROVAL_RESOLVED}:${versionId}`, actorId: actor.id,
    });
  }

  /**
   * 2.4 "Decide" / "Withdraw", steps (1) – (4): the version of the branch,
   * the recipe lock, the caller's row FOR SHARE, the version FOR UPDATE;
   * ALREADY_DECIDED when it is no longer waiting.
   */
  private async lockPending(client: PoolClient, versionId: string, auth: AuthContext, access: RecipeAccess, ownerOnly: boolean) {
    const head = (await client.query<{ recipe_id: string }>(
      'SELECT recipe_id FROM menu_recipe_version WHERE id = $1 AND branch_id = $2', [versionId, auth.branchId],
    )).rows[0];
    if (!head) throw versionNotFound();
    await lockRecipe(client, head.recipe_id);
    const viewer = await this.viewer(client, auth, access, true);
    if (ownerOnly && viewer.actor.role !== 'OWNER') {
      throw new AppError(403, 'RECIPE_DECIDER_NOT_OWNER', 'Only an active Owner of the branch approves or rejects a recipe change');
    }
    const version = (await client.query<{ id: string; recipe_id: string; status: string; base_version_id: string | null; proposed_by: string }>(
      'SELECT id, recipe_id, status, base_version_id, proposed_by FROM menu_recipe_version WHERE id = $1 FOR UPDATE', [versionId],
    )).rows[0]!;
    if (version.status !== 'PENDING') {
      throw new AppError(409, 'ALREADY_DECIDED', 'This recipe change was already decided', { version: await readVersionSummary(client, versionId) });
    }
    return { viewer, version };
  }

  async decide(versionId: string, input: RecipeDecisionInput, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview> {
    try {
      return await withTransaction(this.pool, async client => {
        const { viewer, version } = await this.lockPending(client, versionId, auth, access, true);
        if (version.proposed_by === viewer.actor.id) throw new AppError(403, 'FORBIDDEN', 'An Owner does not decide his own recipe change');
        let replaced: string | null = null;
        if (input.decision === 'APPROVE') {
          const last = (await client.query<{ id: string }>(
            `SELECT id FROM menu_recipe_version WHERE recipe_id = $1 AND effective_from IS NOT NULL
             ORDER BY effective_from DESC, version_no DESC LIMIT 1`, [version.recipe_id],
          )).rows[0]?.id ?? null;
          if (last !== version.base_version_id) throw new AppError(409, 'RECIPE_CHANGED', 'The recipe changed after this change was proposed');
          const inactive = (await client.query<{ id: string; active: boolean }>(
            `SELECT id, active FROM item_master WHERE id IN (SELECT item_id FROM menu_recipe_line WHERE version_id = $1) ORDER BY id FOR SHARE`,
            [versionId],
          )).rows.find(row => !row.active);
          if (inactive) throw new AppError(409, 'RECIPE_ITEM_INACTIVE', 'A stock item of this change was switched off', { item_id: inactive.id });
          replaced = (await client.query<{ id: string }>(
            "UPDATE menu_recipe_version SET status = 'REPLACED' WHERE recipe_id = $1 AND status = 'ACTIVE' RETURNING id", [version.recipe_id],
          )).rows[0]?.id ?? null;
        }
        const decided = (await client.query<{ decided_at: Date }>(
          'UPDATE menu_recipe_version SET status = $2, decided_by = $3, decision_note = $4 WHERE id = $1 RETURNING decided_at',
          [versionId, input.decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', viewer.actor.id, input.note ?? null],
        )).rows[0]!;
        await appendRecipeAudit(client, auth, {
          versionId, recipeId: version.recipe_id, action: input.decision === 'APPROVE' ? 'APPROVE' : 'REJECT',
          before: { status: 'PENDING' },
          after: { status: input.decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', decision_note: input.note ?? null, replaced_version_id: replaced },
        });
        await this.emitResolved(client, auth, versionId, input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', viewer.actor, decided.decided_at);
        return (await readReview(client, auth.branchId, versionId, viewer))!;
      });
    } catch (error) {
      throw await this.mapRace(error, auth, access, null);
    }
  }

  async withdraw(versionId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview> {
    try {
      return await withTransaction(this.pool, async client => {
        const { viewer, version } = await this.lockPending(client, versionId, auth, access, false);
        if (version.proposed_by !== viewer.actor.id) throw new AppError(403, 'NOT_YOUR_CHANGE', 'Only the person who proposed this change withdraws it');
        const decided = (await client.query<{ decided_at: Date }>(
          "UPDATE menu_recipe_version SET status = 'WITHDRAWN', decided_by = $2 WHERE id = $1 RETURNING decided_at", [versionId, viewer.actor.id],
        )).rows[0]!;
        await appendRecipeAudit(client, auth, {
          versionId, recipeId: version.recipe_id, action: 'WITHDRAW', before: { status: 'PENDING' }, after: { status: 'WITHDRAWN' },
        });
        await this.emitResolved(client, auth, versionId, 'WITHDRAWN', viewer.actor, decided.decided_at);
        return (await readReview(client, auth.branchId, versionId, viewer))!;
      });
    } catch (error) {
      throw await this.mapRace(error, auth, access, null);
    }
  }

  /**
   * 8.3 mapping of database refusals that slipped past the service checks
   * (races): stale base / approval rule / no successor -> RECIPE_CHANGED;
   * a change waiting -> RECIPE_CHANGE_PENDING; the user switched off or
   * moved -> 403 FORBIDDEN; the decider not an Owner -> 403; anything else
   * stays as it is (a 500 for an unexpected database error).
   */
  private async mapRace(error: unknown, auth: AuthContext, access: RecipeAccess, targetId: string | null): Promise<unknown> {
    if (error instanceof AppError) return error;
    const code = fieldOf(error, 'code');
    const message = fieldOf(error, 'message') ?? '';
    const constraint = fieldOf(error, 'constraint');
    const current = async () => {
      if (!targetId) return {};
      const db = readerFor(this.pool);
      const target = await readTarget(db, auth.branchId, targetId);
      return target ? { current: await readDetail(db, target, await this.viewer(db, auth, access)) } : {};
    };
    const waiting = async () => {
      if (!targetId) return {};
      const state = await readRecipeState(readerFor(this.pool), targetId);
      return { waiting: state.pendingId ? await readVersionSummary(readerFor(this.pool), state.pendingId) : null };
    };
    if (code === UNIQUE_VIOLATION && constraint === 'menu_recipe_version_one_pending') {
      return new AppError(409, 'RECIPE_CHANGE_PENDING', 'A change of this recipe is waiting for the Owner; it is decided first', await waiting());
    }
    if (code === UNIQUE_VIOLATION && constraint === 'menu_recipe_version_one_active') {
      return new AppError(409, 'RECIPE_CHANGED', 'Someone changed this recipe meanwhile', await current());
    }
    if (code !== RAISED) return error;
    if (/^(RECIPE_BASE_STALE|RECIPE_APPROVAL_RULE|RECIPE_NO_SUCCESSOR)/.test(message)) {
      return new AppError(409, 'RECIPE_CHANGED', 'Someone changed this recipe meanwhile', await current());
    }
    if (message.startsWith('RECIPE_CHANGE_PENDING')) {
      return new AppError(409, 'RECIPE_CHANGE_PENDING', 'A change of this recipe is waiting for the Owner; it is decided first', await waiting());
    }
    if (message.startsWith('ACTOR_INVALID')) return new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
    if (message.startsWith('RECIPE_DECIDER_NOT_OWNER')) {
      return new AppError(403, 'RECIPE_DECIDER_NOT_OWNER', 'Only an active Owner of the branch approves or rejects a recipe change');
    }
    if (message.startsWith('RECIPE_NOT_YOUR_CHANGE')) return new AppError(403, 'NOT_YOUR_CHANGE', 'Only the person who proposed this change withdraws it');
    if (message.startsWith('RECIPE_ITEM_INACTIVE')) return new AppError(409, 'RECIPE_ITEM_INACTIVE', 'An inactive stock item cannot be put in a recipe');
    if (/^RECIPE_PACK_(INACTIVE|NOT_OF_ITEM)/.test(message)) {
      return new AppError(409, 'RECIPE_PACK_INVALID', 'The pack is not an active pack of this stock item');
    }
    return error;
  }
}
