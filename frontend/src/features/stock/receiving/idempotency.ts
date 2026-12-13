/**
 * Moved to lib/idempotency.ts (PUR-1 contract 13.4: one helper for receiving,
 * POS and the purchaser screens). Kept as a re-export so existing imports
 * keep working unchanged.
 */
export { IDEMPOTENCY_KEY_PATTERN, newIdempotencyKey } from '../../../lib/idempotency';
