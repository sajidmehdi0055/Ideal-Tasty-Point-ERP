import type { AuthContext } from '../../auth/context.js';
import type {
  InForceRates, PriceHistory, PriceList, SupplierPriceInForceQuery, SupplierPriceInput, SupplierPriceKey, SupplierPriceListQuery,
} from '../domain/supplier-price.js';
import type { LedgerRetry } from './supplier-ledger-repository.js';

/**
 * Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 3, 4): every method works on the caller's branch
 * (`auth.branchId`); a pack of another branch is as missing. A write under an Idempotency-Key the caller used before
 * answers the key's present history (409 IDEMPOTENCY_CONFLICT for another body).
 */
export interface SupplierPriceRepository {
  /** At most `max + 1` rows (the service refuses more). */
  list(query: SupplierPriceListQuery, max: number, auth: AuthContext): Promise<PriceList>;
  /** Throws 404 SUPPLIER_NOT_FOUND, PACK_VARIANT_NOT_FOUND. */
  history(key: SupplierPriceKey, auth: AuthContext): Promise<PriceHistory>;
  inForce(query: SupplierPriceInForceQuery, auth: AuthContext): Promise<InForceRates>;
  /**
   * Throws 400 INVALID_SUPPLIER_PRICE; 404 SUPPLIER_NOT_FOUND, PACK_VARIANT_NOT_FOUND; 409 SUPPLIER_INACTIVE, PACK_INACTIVE,
   * SUPPLIER_PRICE_CHANGED, SUPPLIER_PRICE_NOT_IN_FORCE.
   */
  save(input: SupplierPriceInput, retry: LedgerRetry, auth: AuthContext): Promise<PriceHistory>;
}
