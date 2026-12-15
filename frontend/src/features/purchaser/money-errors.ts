import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { codeSuffix, describeStockError } from '../stock/format';
import { rs } from './cash';
import { EXPENSE_TEXT, MATCH_TEXT, SETTLE_TEXT } from './messages';

/**
 * Plain-English messages for the PUR-2 error codes (pur-2-contract 8.13) and
 * the POS codes an advance from the drawer passes through, with
 * "(status · CODE)" for support. Screen-specific handling (reload, keep the
 * dialog) is done by the caller; this only gives the words.
 */
export function describeMoneyError(error: unknown): string {
  if (!(error instanceof ApiError)) return describeStockError(error);
  const suffix = codeSuffix(error);
  const details = error.details ?? {};
  switch (error.code) {
    case 'NETWORK_ERROR':
    case 'TIMEOUT':
      return error.message;
    case 'PURCHASER_NOT_FOUND':
      return `This purchaser is not a Purchaser of your branch. ${suffix}`;
    case 'PURCHASER_NOT_ACTIVE':
      return `This purchaser is switched off; an advance can only go to an active purchaser. ${suffix}`;
    case 'OWN_ACCOUNT_FORBIDDEN':
      return `Nobody records an advance, settlement or adjustment on his own account. ${suffix}`;
    case 'PURCHASER_ROLE_FORBIDDEN':
      return `A Purchaser cannot record advances, settlements, adjustments or reviews. ${suffix}`;
    case 'ADVANCE_ROLE_FORBIDDEN':
      return `Your role cannot give this kind of advance. ${suffix}`;
    case 'REASON_REQUIRED':
      return `Write the reason (at least 3 characters). ${suffix}`;
    case 'EXPENSE_DATE_INVALID': {
      const earliest = typeof details.earliest === 'string' ? details.earliest : null;
      const latest = typeof details.latest === 'string' ? details.latest : null;
      return earliest && latest ? `${EXPENSE_TEXT.dateOutside(earliest, latest)} ${suffix}` : `The date is outside the allowed days. ${suffix}`;
    }
    case 'BALANCE_CHANGED':
      return `${SETTLE_TEXT.changed(rs(typeof details.balance === 'string' ? details.balance : '0.00'))} ${suffix}`;
    case 'NOTHING_TO_SETTLE':
      return `${SETTLE_TEXT.nothing} ${suffix}`;
    case 'SETTLEMENT_TOO_LARGE':
      return `The amount is more than the balance${typeof details.balance === 'string' ? ` (${rs(details.balance)})` : ''}. ${suffix}`;
    case 'PO_LINE_NOT_FOUND':
      return `${MATCH_TEXT.notFound} ${suffix}`;
    case 'MATCH_CHANGED':
      return `${MATCH_TEXT.changed} ${suffix}`;
    case 'MATCH_NOT_REVIEWABLE':
      return `${MATCH_TEXT.notReviewable} ${suffix}`;
    case 'ADJUSTMENT_PURCHASER_INVALID':
      return `${MATCH_TEXT.purchaserInvalid} ${suffix}`;
    case 'NO_OPEN_SHIFT':
    case 'SHIFT_NOT_OPEN':
      return `Your shift is not open. Open your shift first. ${suffix}`;
    case 'CASH_OUT_EXCEEDS_DRAWER':
      return `Only ${rs(typeof details.expected_cash === 'string' ? details.expected_cash : '0.00')} in your drawer. ${suffix}`;
    case 'IDEMPOTENCY_CONFLICT':
      return `This form already saved an entry with different details (for example before a lost connection). Close it, check the account, then enter it again if needed. ${suffix}`;
    case 'IDEMPOTENCY_KEY_REQUIRED':
    case 'INVALID_IDEMPOTENCY_KEY':
      return `The request was refused (retry key). Close the form and open it again. ${suffix}`;
    case 'FORBIDDEN':
      return NO_PERMISSION_MESSAGE;
    case 'VALIDATION_ERROR':
      return `${error.message} ${suffix}`;
    default:
      return describeStockError(error);
  }
}

/** A failure that may have reached the server (lost answer): Retry with the same key is safe. */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.code === 'NETWORK_ERROR' || error.status === 0 || error.status >= 500;
}
