/**
 * Moved to lib/idempotency.ts (one helper for receiving and POS). Kept as a re-export so existing imports
 * keep working unchanged.
 */
export { IDEMPOTENCY_KEY_PATTERN, newIdempotencyKey } from '../../../lib/idempotency';
