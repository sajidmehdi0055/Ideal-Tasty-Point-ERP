/**
 * The one frontend list of POS order types (Mahir slice 1.3,
 * docs/engineering/mahir-1.3-order-types-contract.md 4): types, labels,
 * colour classes and the "is this a delivery?" helper. A leaf module — no
 * React and no imports — so the kitchen-screen chunk may import it without
 * pulling in the Counter. Every screen asks these helpers instead of
 * comparing with 'DELIVERY' itself (owner: no duplicate code).
 */

export const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  TAKEAWAY: 'Takeaway',
  DINE_IN: 'Dine-in',
  DELIVERY: 'Delivery',
  MARKET_DELIVERY: 'Market Delivery',
  CAR_SERVICE: 'Car Service',
};

/** The Counter's order type select, in the approved design's order (Car Service only while switched on, D-8). */
export const COUNTER_ORDER_TYPES: readonly OrderType[] = ['TAKEAWAY', 'DINE_IN', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'];

/** The design's colours (Takeaway green, Dine-in orange, Delivery red, Market Delivery purple, Car Service teal); tokens in styles/index.css. */
export const ORDER_TYPE_COLOURS: Record<OrderType, string> = {
  TAKEAWAY: 'bg-pos-type-takeaway',
  DINE_IN: 'bg-pos-type-dine-in',
  DELIVERY: 'bg-pos-type-delivery',
  MARKET_DELIVERY: 'bg-pos-type-market',
  CAR_SERVICE: 'bg-pos-type-car',
};

/** Delivery and Market Delivery: customer, address, area, charge, rider (D-2). */
export function isDeliveryLike(type: OrderType): boolean {
  return type === 'DELIVERY' || type === 'MARKET_DELIVERY';
}

/** Takeaway and Car Service pay first at the Counter (R-43, contract F-2). */
export function paysFirst(type: OrderType): boolean {
  return type === 'TAKEAWAY' || type === 'CAR_SERVICE';
}

/** Can the order go with a rider now? A Market Delivery order only after its bill is on credit (D-6, F-9, F-10). */
export function riderCanTake(type: OrderType, paymentState: string): boolean {
  return isDeliveryLike(type) && (type !== 'MARKET_DELIVERY' || paymentState === 'PAID');
}

/** The Reference / Token / Car no. box (D-9): 1 to 30 characters, one line. */
export const ORDER_REFERENCE_MAX = 30;

/** "Car no." for Car Service, "Ref" otherwise (receipt, slips, lists). */
export function referenceLabel(type: OrderType): string {
  return type === 'CAR_SERVICE' ? 'Car no.' : 'Ref';
}

/** "Car no.: LEA-1234" / "Ref: 45", or null without a reference. */
export function referenceText(type: OrderType, reference: string | null | undefined): string | null {
  return reference ? `${referenceLabel(type)}: ${reference}` : null;
}
