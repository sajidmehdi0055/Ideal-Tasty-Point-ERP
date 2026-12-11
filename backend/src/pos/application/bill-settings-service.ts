import { requirePermission } from '../../auth/context.js';
import { billSettingsSchema, methodCreateSchema, methodPatchSchema, methodsQuerySchema } from '../domain/pay-schemas.js';
import type { BillSettings, PaymentMethod } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { methodId } from './pay-ids.js';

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
    return this.repository.methods(methodsQuerySchema.parse(query ?? {}).active, auth);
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
