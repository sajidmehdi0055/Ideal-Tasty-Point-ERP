import { z } from 'zod';
import { PAYMENT_METHODS_SHOWN } from './payment-parts.js';

/**
 * Mahir 4.4 events for the transactional outbox (docs/engineering/mahir-4.4-supplier-ledger-contract.md 5, PKQ-155): a
 * supplier payment, or the reversal of one, written by somebody other than an Owner waits for the Owner, and its
 * resolve on the decision — the Mahir 5.5 wastage pattern. Privacy rule of events.ts (2.3): no balance, no note and no
 * reason; the amount is for the in-app payload only. Strict: an unknown key fails the business call.
 */
const id = z.uuid();
const name = z.string().min(1).max(120);

export const SUPPLIER_PAYMENT_APPROVAL_NEEDED = 'supplier.payment_approval_needed';
export const SUPPLIER_PAYMENT_APPROVAL_RESOLVED = 'supplier.payment_approval_resolved';

export const supplierPaymentNeededFacts = z.object({
  /** The payment to open (the event's entity is the reversal when `kind` is REVERSAL). */
  payment_id: id,
  kind: z.enum(['PAYMENT', 'REVERSAL']),
  payment_number: z.string().regex(/^SP-\d{6,}$/),
  supplier_name: name,
  direction: z.enum(['TO_SUPPLIER', 'FROM_SUPPLIER']),
  /** PARTS: paid in several parts (Mahir 10.4a). */
  method: z.enum(PAYMENT_METHODS_SHOWN),
  amount: z.string().regex(/^\d{1,16}\.\d{2}$/),
  written_by_name: name,
  written_role: z.string().min(1).max(40),
}).strict();
export type SupplierPaymentNeededFacts = z.infer<typeof supplierPaymentNeededFacts>;

export const supplierPaymentResolvedFacts = z.object({
  payment_id: id,
  outcome: z.enum(['APPROVED', 'REJECTED']),
  by_name: name.nullable(),
  at: z.iso.datetime({ offset: true }),
}).strict();
export type SupplierPaymentResolvedFacts = z.infer<typeof supplierPaymentResolvedFacts>;
