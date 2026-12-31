import { z } from 'zod';

/**
 * Moved unchanged from pos/domain/order-schemas.ts by Mahir 11.1, which reads the same ranges (POS re-exports it).
 * Mahir parity 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): a time range of the order lists is at most
 * 31 days (the POS-6 sales-usage range).
 */
export const ORDER_LIST_MAX_RANGE_DAYS = 31;
const MAX_RANGE_MS = ORDER_LIST_MAX_RANGE_DAYS * 24 * 60 * 60 * 1000;
export const instant = z.iso.datetime({ offset: true });

/** from / to: both or neither; from before to; at most 31 days apart (else 400 VALIDATION_ERROR). */
export function checkRange(value: { from?: string | undefined; to?: string | undefined }, ctx: z.RefinementCtx) {
  if ((value.from === undefined) !== (value.to === undefined)) {
    ctx.addIssue({ code: 'custom', path: [value.from === undefined ? 'from' : 'to'], message: 'Send from and to together' });
    return;
  }
  if (value.from === undefined || value.to === undefined) return;
  const span = new Date(value.to).getTime() - new Date(value.from).getTime();
  if (!(span > 0) || span > MAX_RANGE_MS) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: `from must be before to, at most ${ORDER_LIST_MAX_RANGE_DAYS} days apart` });
  }
}
