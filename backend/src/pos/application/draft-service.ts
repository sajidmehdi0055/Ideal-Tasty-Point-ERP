import { requirePermission } from '../../auth/context.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { draftEndSchema, draftHoldSchema, draftListQuerySchema, draftSnapshotOf } from '../domain/draft-schemas.js';
import { draftNotFound, draftTooLarge, MAX_DRAFT_SNAPSHOT_BYTES, snapshotTextBytes, type DraftEnd, type PosDraft } from '../domain/draft-types.js';
import { idSchema } from '../domain/schemas.js';
import type { HoldResult, PosDraftRepository } from './draft-repository.js';

/**
 * Mahir parity slice 1.6, Hold / Draft orders (docs/engineering/mahir-1.6-hold-drafts-contract.md 5): permission
 * first (403), then the request (400, a snapshot over the CHECK's 256 KB included), then the repository. Hold, resume and discard need pos.order.create; the list of
 * every counter needs pos.shift.manage (D-14, read only).
 */
export class DraftService {
  constructor(private readonly repository: PosDraftRepository) {}

  /** 5.1: Idempotency-Key required; hash over DRAFT_HOLD and the body as sent. */
  hold(context: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<HoldResult> {
    const auth = requirePermission(context, 'pos.order.create');
    const key = idempotencyKeyOf(keyHeader);
    const input = draftHoldSchema.parse(body);
    const snapshot = draftSnapshotOf(input);
    const bytes = snapshotTextBytes(snapshot);
    if (bytes > MAX_DRAFT_SNAPSHOT_BYTES) throw draftTooLarge(bytes);
    return this.repository.hold(input.pos_counter_id, snapshot, { key, hash: requestHash('DRAFT_HOLD', body) }, auth);
  }

  /** 5.2: one counter's open held orders (pos.order.create), or every counter's with all=true (pos.shift.manage). */
  list(context: unknown, query: unknown): Promise<PosDraft[]> {
    const raw = (query ?? {}) as Record<string, unknown>;
    const auth = requirePermission(context, raw.all !== undefined ? 'pos.shift.manage' : 'pos.order.create');
    const parsed = draftListQuerySchema.parse(raw);
    return this.repository.list(parsed.pos_counter_id !== undefined ? { counterId: parsed.pos_counter_id } : { all: true }, auth);
  }

  resume(context: unknown, id: unknown, body: unknown): Promise<PosDraft> {
    return this.end(context, id, body, 'RESUMED');
  }

  discard(context: unknown, id: unknown, body: unknown): Promise<PosDraft> {
    return this.end(context, id, body, 'DISCARDED');
  }

  /** 5.3: a malformed id is just an unknown held order (404, like another branch's). */
  private end(context: unknown, id: unknown, body: unknown, to: DraftEnd): Promise<PosDraft> {
    const auth = requirePermission(context, 'pos.order.create');
    const parsedId = idSchema.safeParse(id);
    if (!parsedId.success) throw draftNotFound();
    const input = draftEndSchema.parse(body);
    return this.repository.end(parsedId.data, input.pos_counter_id, to, auth);
  }
}
