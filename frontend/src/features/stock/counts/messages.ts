import { ApiError } from '../../../lib/api-client';
import { codeSuffix, describeStockError } from '../format';

/**
 * Plain messages for the count errors of docs/engineering/stock-count-contract.md.
 * Messages never contain quantities: a counter must not learn book balances (OQ-6).
 */
export function describeCountError(error: unknown): string {
  if (!(error instanceof ApiError)) return describeStockError(error);
  switch (error.code) {
    case 'COUNT_NOT_FOUND':
      return `This count does not exist for your branch. ${codeSuffix(error)}`;
    case 'COUNT_STATUS_CONFLICT':
      return `${error.message}. Someone else changed this count — it has been reloaded. ${codeSuffix(error)}`;
    case 'COUNT_CHANGED':
      return `The count was sent back and counted again after you opened it. Review the new figures, then finalise. ${codeSuffix(error)}`;
    case 'COUNT_INCOMPLETE':
      return `Every line needs a counted quantity (0 is allowed) before the count can be submitted. ${codeSuffix(error)}`;
    case 'NO_ITEMS_TO_COUNT':
      return `No active item has a stock record at this location yet, so there is nothing to count. ${codeSuffix(error)}`;
    case 'NO_STOCK_RECORD':
      return `${error.message}. ${codeSuffix(error)}`;
    case 'ITEM_ALREADY_IN_COUNT':
    case 'ITEM_INACTIVE':
    case 'LOCATION_INACTIVE':
    case 'COUNT_ALREADY_OPEN':
    case 'PENDING_TRANSFERS_TO_LOCATION':
    case 'COUNT_ADJUSTMENT_NEGATIVE':
    case 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY': // Q-046: names the items, not a missing permission
      return `${error.message}. ${codeSuffix(error)}`;
    case 'RECOUNT_LINES_REQUIRED':
      return `Tick at least one line to count again. ${codeSuffix(error)}`;
    case 'VALIDATION_ERROR':
      return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : describeStockError(error);
    default:
      return describeStockError(error);
  }
}
