import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import {
  billSettingsSchema, expenseHeadCreateSchema, expenseHeadPatchSchema, expenseHeadsQuerySchema, methodCreateSchema, methodPatchSchema, methodsQuerySchema,
} from '../domain/pay-schemas.js';
import type { BillSettings, ReadBillSettings, ExpenseHead, PaymentMethod } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { expenseHeadId, methodId } from './pay-ids.js';
import { requireAnyPermission } from './pos-permissions.js';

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

  /** Mahir 4.4 (contract 6): also pos.report.view, the print header of the day report. The registered name and number: setup only (11.3). */
  get(context: unknown): Promise<ReadBillSettings> {
    return this.repository.billSettings(requireAnyPermission(context, ['pos.order.view', 'pos.report.view']));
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

  /* Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.1, D-3): expense heads, kept by pos.bill.setup. */
  expenseHeads(context: unknown, query: unknown): Promise<ExpenseHead[]> {
    const auth = requireAnyPermission(context, ['pos.cash.inout', 'pos.shift.own', 'pos.shift.manage', 'pos.bill.setup']);
    const all = expenseHeadsQuerySchema.parse(query ?? {}).all === true;
    // Switched-off heads only on the setup screen.
    if (all) requirePermission(auth, 'pos.bill.setup');
    return this.repository.expenseHeads(all, auth);
  }

  createExpenseHead(context: unknown, body: unknown): Promise<ExpenseHead> {
    const auth = requirePermission(context, 'pos.bill.setup');
    return this.repository.createExpenseHead(expenseHeadCreateSchema.parse(body), auth);
  }

  patchExpenseHead(context: unknown, id: unknown, body: unknown): Promise<ExpenseHead> {
    const auth = requirePermission(context, 'pos.bill.setup');
    const head = expenseHeadId(id);
    return this.repository.patchExpenseHead(head, expenseHeadPatchSchema.parse(body), auth);
  }
}
