import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  batchIdSchema, normaliseDraft, productionCreateSchema, productionEditSchema, productionItemsQuerySchema, productionListQuerySchema,
  productionPlanQuerySchema, productionRevisionSchema, reasonSchema, reverseBodySchema,
} from '../domain/production.js';
import type { ProductionAccess, ProductionRepository } from './production-repository.js';

const batchNotFound = () => new AppError(404, 'BATCH_NOT_FOUND', 'Production not found');

/**
 * Production (docs/engineering/mahir-5.4-production-contract.md 4; PRD-0 rcp-1-prd-0-contract.md 8.8):
 * login -> permission (403) -> Idempotency-Key and body (400) -> branch / own kitchen (404) -> rules (409 / 403).
 * The role of every rule comes from the caller's user row (8.1, M-1).
 */
export class ProductionService {
  constructor(private readonly repository: ProductionRepository) {}

  private access(auth: AuthContext): ProductionAccess {
    return {
      canRecord: hasPermission(auth, 'production.batch.record'), canSeeStock: hasPermission(auth, 'stock.view'),
      canSeeCost: hasPermission(auth, 'purchase.view'),
    };
  }

  private id(id: unknown): string {
    const parsed = batchIdSchema.safeParse(id);
    if (!parsed.success) throw batchNotFound();
    return parsed.data;
  }

  async create(body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const key = idempotencyKeyOf(keyHeader);
    const input = productionCreateSchema.parse(body);
    normaliseDraft(input.mode, input, input.finalize === true);
    return this.repository.create(input, { key, hash: requestHash('PRODUCTION', body) }, auth, this.access(auth));
  }

  async edit(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const input = productionEditSchema.parse(body);
    return this.repository.edit(this.id(id), input, auth, this.access(auth));
  }

  async finalize(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const key = idempotencyKeyOf(keyHeader);
    const { revision } = productionRevisionSchema.parse(body);
    const batchId = this.id(id);
    return this.repository.finalize(batchId, revision, { key, hash: requestHash(`FINALIZE:${batchId}`, body) }, auth, this.access(auth));
  }

  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const { revision } = productionRevisionSchema.parse(body);
    return this.repository.cancel(this.id(id), revision, auth, this.access(auth));
  }

  async reverse(id: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    const key = idempotencyKeyOf(keyHeader);
    const { reason } = reverseBodySchema.parse(body ?? {});
    if (reason === undefined || reason.trim() === '') throw new AppError(400, 'REASON_REQUIRED', 'Write why this production is taken back');
    const text = reasonSchema.parse(reason);
    const batchId = this.id(id);
    return this.repository.reverse(batchId, text, { key, hash: requestHash(`REVERSE:${batchId}`, body) }, auth, this.access(auth));
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.view');
    return this.repository.list(productionListQuerySchema.parse(query ?? {}), auth, this.access(auth));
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
    return this.repository.items(productionItemsQuerySchema.parse(query ?? {}), auth);
  }

  async plan(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'production.batch.record');
    return this.repository.plan(productionPlanQuerySchema.parse(query ?? {}), auth, this.access(auth));
  }
}
