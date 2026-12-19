import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { billSettingsSchema, methodCreateSchema, methodPatchSchema, methodsQuerySchema } from '../domain/pay-schemas.js';
import type { BillSettings, PaymentMethod } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { methodId } from './pay-ids.js';

/**
 * Mahir 1.9 (mahir-1.9-pay-in-bank-contract.md 6, D-7): a bank's full account number is shown only to a holder of
 * pos.bill.setup; everyone else sees account_last4 only (the key account_no is absent).
 */
export function forCaller(method: PaymentMethod, auth: AuthContext): PaymentMethod {
  if (hasPermission(auth, 'pos.bill.setup')) return method;
  const { account_no: _hidden, ...rest } = method; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

/** Bill settings and payment methods (docs/engineering/pos-3-contract.md 6.9; O-1: pos.bill.setup). */
export class BillSettingsService {
  constructor(private readonly repository: PosPaymentRepository) {}

  get(context: unknown): Promise<BillSettings> {
    return this.repository.billSettings(requirePermission(context, 'pos.order.view'));
  }

  put(context: unknown, body: unknown): Promise<BillSettings> {
    const auth = requirePermission(context, 'pos.bill.setup');
    return this.repository.putBillSettings(billSettingsSchema.parse(body), auth);
  }

  methods(context: unknown, query: unknown): Promise<PaymentMethod[]> {
    const auth = requirePermission(context, 'pos.order.view');
    const active = methodsQuerySchema.parse(query ?? {}).active;
    return this.repository.methods(active, auth).then(methods => methods.map(method => forCaller(method, auth)));
  }

  createMethod(context: unknown, body: unknown): Promise<PaymentMethod> {
    const auth = requirePermission(context, 'pos.bill.setup');
    return this.repository.createMethod(methodCreateSchema.parse(body), auth);
  }

  patchMethod(context: unknown, id: unknown, body: unknown): Promise<PaymentMethod> {
    const auth = requirePermission(context, 'pos.bill.setup');
    const method = methodId(id);
    return this.repository.patchMethod(method, methodPatchSchema.parse(body), auth);
  }
}
