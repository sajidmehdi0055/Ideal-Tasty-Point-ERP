import { ApiError } from './api-client';

/**
 * ADR-0016 D-02: no new record may use an inactive item, supplier, brand,
 * pack variant, unit or location. The server answers 409 with one of these
 * codes; every new-record form shows the same plain sentence for it.
 */
export const INACTIVE_MASTER_MESSAGES = {
  ITEM_INACTIVE: 'This item is inactive and cannot be used for new records.',
  SUPPLIER_INACTIVE: 'This supplier is inactive and cannot be used for new records.',
  BRAND_INACTIVE: 'This brand is inactive and cannot be used for new records.',
  PACK_VARIANT_INACTIVE: 'This pack variant is inactive and cannot be used for new records.',
  UOM_INACTIVE: 'This unit is inactive and cannot be used for new records.',
  LOCATION_INACTIVE: 'This location is inactive and cannot be used for new records.',
} as const;

/** The sentence for an inactive-master 409, or undefined for any other error. */
export function inactiveMasterMessage(error: unknown): string | undefined {
  return error instanceof ApiError ? (INACTIVE_MASTER_MESSAGES as Record<string, string | undefined>)[error.code] : undefined;
}
