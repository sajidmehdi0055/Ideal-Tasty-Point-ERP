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
  diffCounts, diffLines, isBatchSave, saveModeFor, saveRows, sameBatchHeader, sameLines, type RecipeTargetRef,
  type RecipeChangeRow, type RecipeChangesQuery, type RecipeDecisionInput, type RecipeDetail, type RecipeListQuery, type RecipeListRow,
  type RecipeRate, type RecipeReview, type RecipeSaveInput, type RecipeSaveResult, type RecipeSummary, type RecipeVersion,
  type RecipeVersionSummary, type RecipeVersionsQuery, type SaveLine,
} from '../domain/recipe.js';
import {
  RECIPE_CHANGE_APPROVAL_NEEDED, RECIPE_CHANGE_APPROVAL_RESOLVED, recipeChangeNeededFacts, recipeChangeResolvedFacts,
  type RECIPE_CHANGE_OUTCOMES,
} from '../domain/recipe-events.js';
import { RECIPE_GROUP_ERRORS, recipeGroupInactive, type RecipeGroup, type RecipeGroupRef } from '../domain/recipe-group.js';
import { readActor, type ActorRow } from './actor-row.js';
import { PgBranchNamedList } from './pg-branch-named-list.js';
import { appendRecipeAudit } from './recipe-audit.js';
import {
  HEAD_TARGET, listChanges, listRecipes, listVersions, readCurrentGroup, readDetail, readRates, readRecipeState, readReview, readTarget, readVersions,
  readVersionSummary, recipeSummary, refOfTarget, type Db, type RecipeViewer, type TargetRow,
} from './recipe-sql.js';
import { readerFor, withTransaction } from './transaction.js';

const RAISED = 'P0001';
const FOREIGN_KEY_VIOLATION = '23503';

const targetNotFound = () => new AppError(404, 'RECIPE_TARGET_NOT_FOUND', 'Menu size, add-on or WIP item not found');
const versionNotFound = () => new AppError(404, 'RECIPE_VERSION_NOT_FOUND', 'Recipe version not found');
const notWip = () => new AppError(409, 'BATCH_ITEM_NOT_WIP', 'A batch recipe is for a WIP / semi-finished item');
const outputInactive = () => new AppError(409, 'ITEM_INACTIVE', 'This WIP item is switched off; its batch recipe cannot change');

/**
 * The target a path names (5.3): null when unknown or of another branch
 * (404); a stock item that is not WIP -> 409 BATCH_ITEM_NOT_WIP.
 */
async function readOwnTarget(db: Db, branchId: string, ref: RecipeTargetRef): Promise<TargetRow | null> {
  const target = await readTarget(db, branchId, ref);
  if (target && ref.kind === 'BATCH' && target.stock_item_type !== 'WIP_SEMI_FINISHED') throw notWip();
  return target;
}

/** 5.3 graph lock of the branch's batch recipes (the cycle check; the version trigger takes it again). */
const lockBatchGraph = (client: Db, branchId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended('batch_recipe_graph:' || $1::text, 0))", [branchId]);

/** 5.2: the advisory lock of a recipe's group (the assignment trigger takes it again). */
const lockRecipeGroup = (client: Db, recipeId: string) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended('recipe_group_assignment:' || $1::text, 0))", [recipeId]);

/**
 * The recipe head of a target (one per target), created when missing with no version (a batch head's trigger reads
 * the WIP item FOR SHARE). Used by a save (2.4 step 3) and by a group set (5.2).
 */
async function ensureHead(client: Db, branchId: string, ref: RecipeTargetRef, target: TargetRow): Promise<string> {
  if (ref.kind === 'BATCH') {
    await client.query(
      `INSERT INTO menu_recipe (id, branch_id, target_kind, wip_item_id) VALUES ($1, $2, 'BATCH', $3)
       ON CONFLICT (wip_item_id) WHERE wip_item_id IS NOT NULL DO NOTHING`,
      [randomUUID(), branchId, ref.id],
    );
  } else {
    await client.query(
      `INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (target_id) DO NOTHING`,
      [randomUUID(), branchId, target.target_kind, target.target_kind === 'SIZE' ? ref.id : null, target.target_kind === 'ADDON' ? ref.id : null],
    );
  }
  return (await client.query<{ id: string }>(
    `SELECT id FROM menu_recipe r WHERE ${ref.kind === 'BATCH' ? 'r.wip_item_id' : 'r.target_id'} = $1`, [ref.id],
  )).rows[0]!.id;
}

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
 * clean answer of 8.3. Mahir 5.3: a target is a reference (menu size / add-on
 * or WIP item); a batch save also takes the branch's graph lock after the
 * user row and checks the output item and the cycle (contract 2.2).
 */
export class PgRecipeRepository implements RecipeRepository {
  /** 5.2: the branch's recipe groups, the branch named list of recipe_group (shared code with item categories). */
  readonly groups: PgBranchNamedList<RecipeGroup>;

  constructor(private readonly pool: Pool) {
    this.groups = new PgBranchNamedList<RecipeGroup>(pool, {
      table: 'recipe_group', audit: 'recipe_group_audit', auditKey: 'group_id', countColumn: 'recipe_count',
      // Recipes whose current group (their newest assignment row) is this group.
      count: `SELECT count(*) FROM menu_recipe_group_assignment a WHERE a.group_id = c.id
        AND NOT EXISTS (SELECT 1 FROM menu_recipe_group_assignment n WHERE n.recipe_id = a.recipe_id AND n.id > a.id)`,
      errors: RECIPE_GROUP_ERRORS,
    });
  }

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

  async detail(ref: RecipeTargetRef, auth: AuthContext, access: RecipeAccess): Promise<RecipeDetail | null> {
    const db = readerFor(this.pool);
    const viewer = await this.viewer(db, auth, access);
    const target = await readOwnTarget(db, auth.branchId, ref);
    return target ? readDetail(db, target, viewer) : null;
  }

  async versions(ref: RecipeTargetRef, query: RecipeVersionsQuery, auth: AuthContext): Promise<Page<RecipeVersionSummary> | null> {
    const db = readerFor(this.pool);
    await readActor(db, auth, { lock: false });
    if (!(await readOwnTarget(db, auth.branchId, ref))) return null;
    const state = await readRecipeState(db, ref);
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

  /**
   * 5.2 (contract 2.2 lock order): the head (created when missing; clearing a target without a head writes
   * nothing) -> the recipe's group lock -> the group row FOR SHARE -> the caller's user row FOR SHARE. The recipe
   * version lock is not taken: a group is independent of the versions and of a waiting change.
   */
  async setGroup(ref: RecipeTargetRef, groupId: string | null, auth: AuthContext): Promise<{ group: RecipeGroupRef | null }> {
    let recipeId: string | null = null;
    try {
      return await withTransaction(this.pool, async client => {
        const target = await readOwnTarget(client, auth.branchId, ref);
        if (!target) throw targetNotFound();
        if (groupId === null) {
          recipeId = (await readRecipeState(client, ref)).recipeId;
          if (recipeId === null) {
            await readActor(client, auth, { lock: false });
            return { group: null };
          }
        } else {
          recipeId = await ensureHead(client, auth.branchId, ref, target);
        }
        await lockRecipeGroup(client, recipeId);
        const group = groupId === null ? null : (await client.query<RecipeGroupRef>(
          'SELECT id, name, active FROM recipe_group WHERE id = $1 AND branch_id = $2 FOR SHARE', [groupId, auth.branchId],
        )).rows[0];
        if (group === undefined) throw RECIPE_GROUP_ERRORS.notFound();
        await readActor(client, auth, { lock: true });
        const current = await readCurrentGroup(client, recipeId);
        // The same value: its answer, nothing written (no empty history rows).
        if ((current?.id ?? null) === groupId) return { group: current };
        if (group !== null && !group.active) throw recipeGroupInactive();
        await client.query(
          'INSERT INTO menu_recipe_group_assignment (branch_id, recipe_id, group_id, actor_id) VALUES ($1, $2, $3, $4)',
          [auth.branchId, recipeId, groupId, auth.userId],
        );
        return { group };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      const message = fieldOf(error, 'message') ?? '';
      if (fieldOf(error, 'code') === FOREIGN_KEY_VIOLATION && fieldOf(error, 'constraint') === 'menu_recipe_group_assignment_group') throw RECIPE_GROUP_ERRORS.notFound();
      if (fieldOf(error, 'code') !== RAISED) throw error;
      if (message.startsWith('RECIPE_GROUP_INACTIVE')) throw recipeGroupInactive();
      if (message.startsWith('ACTOR_INVALID')) throw new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
      // A race of two equal sets: the second answers the group as it now is (contract 2.2).
      if (message.startsWith('RECIPE_GROUP_UNCHANGED') && recipeId !== null) return { group: await readCurrentGroup(readerFor(this.pool), recipeId) };
      if (message.startsWith('BATCH_ITEM_NOT_WIP')) throw notWip();
      throw error;
    }
  }

  async save(ref: RecipeTargetRef, input: RecipeSaveInput, retry: RetryIdentity, auth: AuthContext, access: RecipeAccess) {
    if (isBatchSave(input) !== (ref.kind === 'BATCH')) throw new Error('A batch recipe body goes with a WIP item target, a menu body with a menu target');
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withTransaction(this.pool, client => this.saveIn(client, ref, input, retry, auth, access));
      } catch (error) {
        // A lost race on the retry identity: once more, which then replays the stored version.
        if (fieldOf(error, 'code') === UNIQUE_VIOLATION && fieldOf(error, 'constraint') === 'menu_recipe_version_request_unique' && attempt === 0) continue;
        throw await this.mapRace(error, auth, access, ref);
      }
    }
  }

  private async saveIn(client: PoolClient, ref: RecipeTargetRef, input: RecipeSaveInput, retry: RetryIdentity, auth: AuthContext, access: RecipeAccess):
    Promise<{ result: RecipeSaveResult; replay: boolean }> {
    const { lines, batch } = saveRows(input);
    // (1) Retry identity (branch, user, key).
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`recipe-save:${auth.branchId}:${auth.userId}:${retry.key}`]);
    const prior = (await client.query<{ id: string; request_hash: string; needs_approval: boolean; target_kind: TargetRow['target_kind']; target_id: string }>(
      `SELECT v.id, v.request_hash, v.needs_approval, ${HEAD_TARGET} FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id
       WHERE v.branch_id = $1 AND v.proposed_by = $2 AND v.request_key = $3`,
      [auth.branchId, auth.userId, retry.key],
    )).rows[0];
    if (prior) {
      assertSameRequest(prior.request_hash, retry.hash, 'This Idempotency-Key was already used with a different recipe save');
      const viewer = await this.viewer(client, auth, access);
      const target = await readTarget(client, auth.branchId, refOfTarget(prior));
      if (!target) throw targetNotFound();
      const version = (await readVersions(client, auth.branchId, [prior.id], access.withCost)).get(prior.id)!;
      return {
        replay: true,
        result: { outcome: prior.needs_approval ? 'PENDING' : 'ACTIVE', version, recipe: await readDetail(client, target, viewer) },
      };
    }
    // (2) The target, through POS's read contract (a deal size is not in it), or the WIP item (5.3).
    const target = await readOwnTarget(client, auth.branchId, ref);
    if (!target) throw targetNotFound();
    // (3) The recipe head (one per target; a batch head's trigger reads the WIP item FOR SHARE).
    const recipeId = await ensureHead(client, auth.branchId, ref, target);
    // (4) The recipe lock; (5) the caller's user row FOR SHARE and the versions.
    await lockRecipe(client, recipeId);
    const viewer = await this.viewer(client, auth, access, true);
    const actor = viewer.actor;
    if (batch) {
      // (5a) 5.3: the branch's graph lock, then the output item FOR SHARE (active, still WIP).
      await lockBatchGraph(client, auth.branchId);
      const output = (await client.query<{ active: boolean; primary_item_type: string }>(
        'SELECT active, primary_item_type FROM item_master WHERE id = $1 FOR SHARE', [ref.id],
      )).rows[0]!;
      if (output.primary_item_type !== 'WIP_SEMI_FINISHED') throw notWip();
      if (!output.active) throw outputInactive();
    }
    const state = await readRecipeState(client, ref);
    if (state.pendingId) {
      throw new AppError(409, 'RECIPE_CHANGE_PENDING', 'A change of this recipe is waiting for the Owner; it is decided first',
        { waiting: await readVersionSummary(client, state.pendingId) });
    }
    if (input.base_version_id !== state.lastInForceId) {
      throw new AppError(409, 'RECIPE_CHANGED', 'Someone changed this recipe meanwhile', { current: await readDetail(client, target, viewer) });
    }
    if (state.lastInForceId) {
      const base = (await client.query<{ item_id: string; pack_variant_id: string | null; quantity: string; order_types: string[] | null; waste_pct: string | null }>(
        `SELECT item_id, pack_variant_id, quantity::text AS quantity, order_types, waste_pct::text AS waste_pct
         FROM menu_recipe_line WHERE version_id = $1`, [state.lastInForceId],
      )).rows;
      const baseHeader = (await client.query<{ output_quantity: string | null; extra_cost: string | null; instructions: string | null }>(
        'SELECT output_quantity::text AS output_quantity, extra_cost::text AS extra_cost, instructions FROM menu_recipe_version WHERE id = $1',
        [state.lastInForceId],
      )).rows[0]!;
      const sameHeader = batch === null || (baseHeader.output_quantity !== null
        && sameBatchHeader(batch, { output_quantity: baseHeader.output_quantity, extra_cost: baseHeader.extra_cost ?? '0', instructions: baseHeader.instructions }));
      if (sameLines(lines, base) && sameHeader) {
        throw new AppError(409, 'RECIPE_UNCHANGED', 'Nothing changed: the recipe in force has exactly these lines');
      }
      if (!input.change_note) throw new AppError(400, 'CHANGE_NOTE_REQUIRED', 'Write the reason for the change');
    }
    // (6) Stock items, then packs, FOR SHARE in id order.
    await this.checkLines(client, lines, auth);
    // (6a) 5.3: no cycle through the batch recipes in force or waiting (the database checks again at COMMIT).
    if (batch) await this.checkCycle(client, ref.id, lines);
    // (7) Decide (5.3) with the role of the user row.
    const direct = saveModeFor(actor.role, state.lastInForceId !== null) === 'DIRECT';
    if (direct && state.activeId) await client.query("UPDATE menu_recipe_version SET status = 'REPLACED' WHERE id = $1", [state.activeId]);
    const versionId = randomUUID();
    await client.query(
      `INSERT INTO menu_recipe_version (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval,
                                        request_key, request_hash, output_quantity, extra_cost, instructions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [versionId, auth.branchId, recipeId, direct ? 'ACTIVE' : 'PENDING', state.lastInForceId, lines.length,
        input.change_note ?? null, actor.id, !direct, retry.key, retry.hash,
        batch?.output_quantity ?? null, batch?.extra_cost ?? null, batch?.instructions ?? null],
    );
    // (8) The lines in one statement. Order types (5.1, already sorted, all five as null) travel as one comma-joined
    // text per line (unnest cannot carry arrays of different lengths); the values are the validated list (no commas).
    if (lines.length > 0) {
      await client.query(
        `INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity, order_types, waste_pct)
         SELECT u.id, $1, $2, u.line_no, u.item_id, u.pack_variant_id, u.quantity, string_to_array(u.order_types, ','), u.waste_pct
         FROM unnest($3::uuid[], $4::smallint[], $5::uuid[], $6::uuid[], $7::numeric[], $8::text[], $9::numeric[])
           AS u(id, line_no, item_id, pack_variant_id, quantity, order_types, waste_pct)`,
        [auth.branchId, versionId, lines.map(() => randomUUID()), lines.map((_, i) => i + 1), lines.map(l => l.item_id),
          lines.map(l => l.pack_variant_id), lines.map(l => l.quantity), lines.map(l => l.order_types?.join(',') ?? null), lines.map(l => l.waste_pct)],
      );
    }
    const versions = await readVersions(client, auth.branchId, [versionId, state.lastInForceId], access.withCost);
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
        ...(version.batch ? { batch: await this.auditHeader(client, versionId) } : {}),
        lines: version.lines.map(l => ({
          item_id: l.item_id, pack_variant_id: l.pack_variant_id, quantity: l.quantity, quantity_base: l.quantity_base, order_types: l.order_types,
          ...(l.waste_pct === null ? {} : { waste_pct: l.waste_pct }),
        })),
      },
    });
    // (10) The Owners' notification (PENDING only), under the recipe lock.
    if (!direct) await this.emitNeeded(client, auth, target, version, base, actor);
    return { replay: false, result: { outcome: direct ? 'ACTIVE' : 'PENDING', version, recipe: await readDetail(client, target, viewer) } };
  }

  /** 5.3 audit: the stored batch header (output, unit id, extra cost, instructions). */
  private async auditHeader(client: Db, versionId: string) {
    return (await client.query<{ output_quantity: string; output_uom_id: string; extra_cost: string; instructions: string | null }>(
      `SELECT trim_scale(output_quantity)::text AS output_quantity, output_uom_id, extra_cost::text AS extra_cost, instructions
       FROM menu_recipe_version WHERE id = $1`, [versionId],
    )).rows[0]!;
  }

  /**
   * 5.3 cycle pre-check (under the graph lock): the first line whose item is
   * the output item, or reaches it through batch recipes in force or
   * waiting -> 409 RECIPE_CYCLE { line } (index in the body).
   */
  private async checkCycle(client: Db, outputItemId: string, lines: readonly { item_id: string }[]): Promise<void> {
    const found = (await client.query<{ line: number | null }>(
      `WITH RECURSIVE reach(line, item_id) AS (
         SELECT (u.ord - 1)::int, u.item_id FROM unnest($1::uuid[]) WITH ORDINALITY AS u(item_id, ord)
         UNION
         SELECT reach.line, l.item_id FROM reach
         JOIN menu_recipe h ON h.wip_item_id = reach.item_id
         JOIN menu_recipe_version v ON v.recipe_id = h.id AND v.status IN ('ACTIVE', 'PENDING')
         JOIN menu_recipe_line l ON l.version_id = v.id)
       SELECT min(line) AS line FROM reach WHERE item_id = $2`,
      [lines.map(l => l.item_id), outputItemId],
    )).rows[0]?.line ?? null;
    if (found !== null) {
      throw new AppError(409, 'RECIPE_CYCLE', 'A batch recipe cannot contain its own output item, directly or through another batch recipe', { line: found });
    }
  }

  /** 2.4 step (6): every line's stock item (branch, active) and pack (of the item, active), read FOR SHARE in id order. */
  private async checkLines(client: PoolClient, lines: readonly SaveLine[], auth: AuthContext): Promise<void> {
    if (lines.length === 0) return;
    const items = new Map((await client.query<{ id: string; branch_id: string; active: boolean }>(
      'SELECT id, branch_id, active FROM item_master WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE',
      [[...new Set(lines.map(l => l.item_id))].sort()],
    )).rows.map(row => [row.id, row]));
    for (const [line, entry] of lines.entries()) {
      const item = items.get(entry.item_id);
      if (!item || item.branch_id !== auth.branchId) throw new AppError(404, 'ITEM_NOT_FOUND', 'Stock item not found', { line });
      if (!item.active) throw new AppError(409, 'RECIPE_ITEM_INACTIVE', 'An inactive stock item cannot be put in a recipe', { line });
    }
    const packIds = [...new Set(lines.map(l => l.pack_variant_id).filter((id): id is string => id !== null))].sort();
    if (packIds.length === 0) return;
    const packs = new Map((await client.query<{ id: string; item_id: string; active: boolean }>(
      'SELECT id, item_id, active FROM pack_variant WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [packIds],
    )).rows.map(row => [row.id, row]));
    for (const [line, entry] of lines.entries()) {
      if (entry.pack_variant_id === null) continue;
      const pack = packs.get(entry.pack_variant_id);
      if (!pack || pack.item_id !== entry.item_id || !pack.active) {
        throw new AppError(409, 'RECIPE_PACK_INVALID', 'The pack is not an active pack of this stock item', { line });
      }
    }
  }

  private async emitNeeded(client: Db, auth: AuthContext, target: TargetRow, version: RecipeVersion, base: RecipeVersion | null, actor: ActorRow) {
    const facts = recipeChangeNeededFacts.parse({
      version_id: version.id, target_kind: target.target_kind, item_name: clip(target.item_name),
      size_name: target.target_kind === 'BATCH' ? 'Batch recipe' : clip(target.size_name),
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
  private async mapRace(error: unknown, auth: AuthContext, access: RecipeAccess, ref: RecipeTargetRef | null): Promise<unknown> {
    if (error instanceof AppError) return error;
    const code = fieldOf(error, 'code');
    const message = fieldOf(error, 'message') ?? '';
    const constraint = fieldOf(error, 'constraint');
    const current = async () => {
      if (!ref) return {};
      const db = readerFor(this.pool);
      const target = await readTarget(db, auth.branchId, ref);
      return target ? { current: await readDetail(db, target, await this.viewer(db, auth, access)) } : {};
    };
    const waiting = async () => {
      if (!ref) return {};
      const state = await readRecipeState(readerFor(this.pool), ref);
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
    // 5.3: batch recipe refusals of the database (a race past the service checks, e.g. a cycle closed by a concurrent save).
    if (message.startsWith('RECIPE_CYCLE')) {
      return new AppError(409, 'RECIPE_CYCLE', 'A batch recipe cannot contain its own output item, directly or through another batch recipe');
    }
    if (message.startsWith('BATCH_ITEM_NOT_WIP')) return notWip();
    if (message.startsWith('BATCH_ITEM_INACTIVE')) return outputInactive();
    return error;
  }
}
