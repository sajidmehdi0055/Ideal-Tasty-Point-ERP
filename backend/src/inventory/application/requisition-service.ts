import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  requisitionCancelSchema, requisitionCloseLinesSchema, requisitionCreateSchema, requisitionDecisionSchema, requisitionIdSchema,
  requisitionListQuerySchema, requisitionSendSchema,
} from '../domain/requisition.js';
import type { RequisitionRepository } from './requisition-repository.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';

/**
 * P1b: the name of the phone an approval came from is shown only to people who manage users (Owner);
 * everyone else sees that it came from a phone notification, without the device.
 */
function forViewer<T extends { lines: { decided_via: { channel: string; device_label: string | null } | null }[] }>(requisition: T, auth: AuthContext): T {
  if (hasPermission(auth, 'users.manage')) return requisition;
  return { ...requisition, lines: requisition.lines.map(line => (line.decided_via ? { ...line, decided_via: { ...line.decided_via, device_label: null } } : line)) };
}

const notFound = () => new AppError(404, 'REQUISITION_NOT_FOUND', 'Demand not found');

/** ADR-0019 D-03: permission first (403), then branch / kitchen scope (404), then the rules (409 / 400). */
export class RequisitionService {
  constructor(private readonly repository: RequisitionRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'requisition.create');
    const requisition = await this.repository.create(requisitionCreateSchema.parse(body), auth);
    if (!requisition) throw new AppError(404, 'NOT_FOUND', 'Referenced kitchen or item not found');
    return forViewer(requisition, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'requisition.view');
    const { summary: wantSummary, ...parsed } = requisitionListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.counts) throw new Error('Demand counts are not available in this repository');
    return { page, summary: await this.repository.counts(auth) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'requisition.view');
    const requisition = await this.repository.get(requisitionIdSchema.parse(id), auth);
    if (!requisition) throw notFound();
    return forViewer(requisition, auth);
  }

  /** `via` (P1 notifications design 4.4): where the decision came from, kept in the demand's audit row (`after_data.via`). */
  async decide(id: unknown, body: unknown, context: unknown, via?: Record<string, unknown>) {
    const auth = requirePermission(context, 'requisition.approve');
    const requisitionId = requisitionIdSchema.parse(id);
    const requisition = await this.repository.decide(requisitionId, requisitionDecisionSchema.parse(body), auth, via);
    if (!requisition) throw notFound();
    return forViewer(requisition, auth);
  }

  async send(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'requisition.fulfil');
    const requisitionId = requisitionIdSchema.parse(id);
    const result = await this.repository.send(requisitionId, requisitionSendSchema.parse(body), auth);
    if (!result) throw notFound();
    return { ...result, requisition: forViewer(result.requisition, auth) };
  }

  async closeLines(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'requisition.fulfil');
    const requisitionId = requisitionIdSchema.parse(id);
    const requisition = await this.repository.closeLines(requisitionId, requisitionCloseLinesSchema.parse(body), auth);
    if (!requisition) throw notFound();
    return forViewer(requisition, auth);
  }

  /** The creator with requisition.create, or anyone with requisition.cancel (design 3.3). */
  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requireAuthenticated(context);
    const anyDemand = hasPermission(auth, 'requisition.cancel');
    if (!anyDemand) requirePermission(auth, 'requisition.create');
    const requisitionId = requisitionIdSchema.parse(id);
    const requisition = await this.repository.cancel(requisitionId, requisitionCancelSchema.parse(body).reason, auth, anyDemand);
    if (!requisition) throw notFound();
    return forViewer(requisition, auth);
  }
}
