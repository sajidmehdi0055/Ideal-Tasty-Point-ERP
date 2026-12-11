import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import { creditRequestsQuerySchema, decisionSchema, emptyBodySchema } from '../domain/pay-schemas.js';
import type { Bill, CreditRequest, Receipt } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { creditRequestId } from './pay-ids.js';

/** Approvers see all requests; a pos.payment.credit holder only his own (6.10). */
function approverOrRequester(context: unknown): AuthContext {
  const auth = requireAuthenticated(context);
  if (!hasPermission(auth, 'pos.credit.approve') && !hasPermission(auth, 'pos.payment.credit')) {
    throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "pos.credit.approve"');
  }
  return auth;
}

/** Over-limit credit approvals (docs/engineering/pos-3-contract.md 6.10, 9.2; PKQ-32). */
export class CreditRequestService {
  constructor(private readonly repository: PosPaymentRepository) {}

  list(context: unknown, query: unknown): Promise<Page<CreditRequest>> {
    const auth = approverOrRequester(context);
    return this.repository.listCreditRequests(creditRequestsQuerySchema.parse(query ?? {}), auth);
  }

  get(context: unknown, id: unknown): Promise<CreditRequest> {
    const auth = approverOrRequester(context);
    return this.repository.creditRequest(creditRequestId(id), auth);
  }

  decide(context: unknown, id: unknown, body: unknown): Promise<{ credit_request: CreditRequest; bill?: Bill; receipt?: Receipt }> {
    const auth = requirePermission(context, 'pos.credit.approve');
    const request = creditRequestId(id);
    const input = decisionSchema.parse(body);
    return this.repository.decide(request, input.decision, input.note ?? null, auth);
  }

  withdraw(context: unknown, id: unknown, body: unknown): Promise<CreditRequest> {
    const auth = requirePermission(context, 'pos.payment.credit');
    const request = creditRequestId(id);
    emptyBodySchema.parse(body ?? {});
    return this.repository.withdraw(request, auth);
  }
}
