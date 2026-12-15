import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { batchBodySchema, batchIdSchema, batchItemsQuerySchema, batchListQuerySchema, reasonSchema, reverseBodySchema } from '../domain/production.js';
import type { BatchAccess, ProductionRepository } from './production-repository.js';

const batchNotFound = () => new AppError(404, 'BATCH_NOT_FOUND', 'Batch not found');

/**
 * PRD-0 batch entry (docs/engineering/rcp-1-prd-0-contract.md 7, 8.8):
 * login -> permission (403) -> Idempotency-Key and body (400) -> branch /
 * own kitchen (404) -> rules (409 / 403). The role of every rule comes from
 * the caller's user row (8.1, M-1).
 */
export class ProductionService {
  constructor(private readonly repository: ProductionRepository) {}

  private access(auth: AuthContext): BatchAccess {
    return { canRecord: hasPermission(auth, 'production.batch.record'), canSeeStock: hasPermission(auth, 'stock.view') };
  }

  async record(body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const key = idempotencyKeyOf(keyHeader);
    const input = batchBodySchema.parse(body);
    return this.repository.record(input, { key, hash: requestHash('BATCH', body) }, auth, this.access(auth));
  }

  async reverse(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const key = idempotencyKeyOf(keyHeader);
    const { reason } = reverseBodySchema.parse(body ?? {});
    if (reason === undefined || reason.trim() === '') throw new AppError(400, 'REASON_REQUIRED', 'Write why this batch is taken back');
    const text = reasonSchema.parse(reason);
    const parsed = batchIdSchema.safeParse(id);
    if (!parsed.success) throw batchNotFound();
    return this.repository.reverse(parsed.data, text, { key, hash: requestHash(`REVERSE:${parsed.data}`, body) }, auth, this.access(auth));
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.view');
    return this.repository.list(batchListQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.view');
    const parsed = batchIdSchema.safeParse(id);
    const row = parsed.success ? await this.repository.get(parsed.data, auth, this.access(auth)) : null;
    if (!row) throw batchNotFound();
    return row;
  }

  async items(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const input = batchItemsQuerySchema.parse(query ?? {});
    return this.repository.items(input.location_id ?? null, auth);
  }
}
