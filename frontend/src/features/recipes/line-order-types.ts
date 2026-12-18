import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../pos/order-types';

/**
 * Mahir 5.1 (docs/engineering/mahir-5.1-packing-order-type-contract.md 1):
 * a recipe line may be limited to order types; null = all. The list and the
 * labels are POS's (features/pos/order-types.ts), never a copy.
 */

/** The chosen types in the POS list's order; every type (or none given) = null (all). */
export function normaliseOrderTypes(types: readonly OrderType[] | null | undefined): OrderType[] | null {
  if (!types) return null;
  const chosen = ORDER_TYPES.filter(type => types.includes(type));
  return chosen.length === ORDER_TYPES.length ? null : chosen;
}

/** Same set (null = all). */
export function sameOrderTypes(a: readonly OrderType[] | null | undefined, b: readonly OrderType[] | null | undefined): boolean {
  const left = normaliseOrderTypes(a);
  const right = normaliseOrderTypes(b);
  if (left === null || right === null) return left === right;
  return left.length === right.length && left.every((type, index) => type === right[index]);
}

/** Is the line deducted for this order type? */
export function fitsOrderType(types: readonly OrderType[] | null | undefined, type: OrderType): boolean {
  return !types || types.includes(type);
}

/** "All", "Takeaway, Delivery", or "None chosen" while the editor's "Sirf yeh:" has no tick. */
export function orderTypesText(types: readonly OrderType[] | null | undefined): string {
  const chosen = normaliseOrderTypes(types);
  if (chosen === null) return 'All';
  return chosen.length === 0 ? 'None chosen' : chosen.map(type => ORDER_TYPE_LABELS[type]).join(', ');
}
