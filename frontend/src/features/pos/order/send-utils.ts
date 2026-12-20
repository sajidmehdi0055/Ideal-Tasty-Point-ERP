import { ApiError } from '../../../lib/api-client';
import { CUSTOMER_DELIVERY_TEXT } from '../messages';
import type { CounterCustomer, OrderType } from '../types';

/**
 * Shared by Send, Pay & Send and pay later (pos-2-contract 11.7, pos-3-contract
 * 13.4): an answer that does not come in this time shows "Retry" (the same key
 * and body get the first result, never a second order or payment).
 */
export const SEND_TIMEOUT_MS = 20_000;

/** Network error, timeout or 5xx: the request may or may not have arrived — retry with the same key and body. */
export function retryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.status === 0 || error.status >= 500;
}

export function withTimeout<T>(promise: Promise<T>, ms: number = SEND_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ApiError(0, 'TIMEOUT', 'The server did not answer in time. Retry sends the same request again safely.')),
      ms,
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Mahir 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6 F-7, D-2 … D-4; PENDING PKQ-62 (b)): what a
 * blacklisted customer's new order may not do, as the text shown on the disabled control (null = allowed). Takeaway and
 * every non-credit payment stay open; the server answers 409 CUSTOMER_BLACKLISTED anyway.
 */
export interface BlacklistRule {
  /** The Market Delivery order type (credit only, PKQ-104). */
  marketDelivery: string | null;
  /** Quick Order / Send & Print unpaid: a DELIVERY goes only with Pay & Send. */
  unpaidSend: string | null;
  /** The Credit method in the Pay dialog. */
  credit: string | null;
}

export const NO_BLACKLIST_RULE: BlacklistRule = { marketDelivery: null, unpaidSend: null, credit: null };

export function blacklistRule(customer: Pick<CounterCustomer, 'blacklisted'> | null | undefined, orderType: OrderType): BlacklistRule {
  if (!customer?.blacklisted) return NO_BLACKLIST_RULE;
  return {
    marketDelivery: CUSTOMER_DELIVERY_TEXT.marketBlocked,
    unpaidSend: orderType === 'DELIVERY' ? CUSTOMER_DELIVERY_TEXT.payFirst : null,
    credit: CUSTOMER_DELIVERY_TEXT.noCredit,
  };
}
