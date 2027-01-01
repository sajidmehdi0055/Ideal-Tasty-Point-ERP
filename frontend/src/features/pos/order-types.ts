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

/** The types to offer from a list: Car Service only while switched on, or when it is already chosen (D-8). */
export function offeredOrderTypes(types: readonly OrderType[], carServiceEnabled: boolean, chosen: readonly OrderType[]): OrderType[] {
  return types.filter(type => type !== 'CAR_SERVICE' || carServiceEnabled || chosen.includes('CAR_SERVICE'));
}

/** The design's colours (Takeaway green, Dine-in orange, Delivery red, Market Delivery purple, Car Service teal); tokens in styles/index.css. */
export const ORDER_TYPE_COLOURS: Record<OrderType, string> = {
  TAKEAWAY: 'bg-pos-type-takeaway',
  DINE_IN: 'bg-pos-type-dine-in',
  DELIVERY: 'bg-pos-type-delivery',
  MARKET_DELIVERY: 'bg-pos-type-market',
  CAR_SERVICE: 'bg-pos-type-car',
};

/**
 * The text colour that reads at 4.5:1 or more on the type's colour (same in Light and Dark, as the colours are):
 * white is about 3.5:1 on the Takeaway green, 3:1 on the Dine-in orange, 4.2:1 on the Delivery red and 3.8:1 on the
 * Car Service teal; black is 6.1:1, 7:1, 5:1 and 5.5:1. White on the Market Delivery purple is 5.4:1.
 */
export const ORDER_TYPE_TEXT_COLOURS: Record<OrderType, string> = {
  TAKEAWAY: 'text-black',
  DINE_IN: 'text-black',
  DELIVERY: 'text-black',
  MARKET_DELIVERY: 'text-on-action',
  CAR_SERVICE: 'text-black',
};

/**
 * The ground of a small chip drawn on the type's colour in that text colour (the kitchen card's timer). A darker chip
 * keeps 4.5:1 except under black on the red and the teal (3.8:1 and 4.2:1): there the chip is lighter (6.8:1 and 7.9:1).
 */
export const ORDER_TYPE_CHIP_COLOURS: Record<OrderType, string> = {
  TAKEAWAY: 'bg-black/15',
  DINE_IN: 'bg-black/15',
  DELIVERY: 'bg-white/25',
  MARKET_DELIVERY: 'bg-black/15',
  CAR_SERVICE: 'bg-white/25',
};

/** Delivery and Market Delivery: customer, address, area, charge, rider (D-2). */
export function isDeliveryLike(type: OrderType): boolean {
  return type === 'DELIVERY' || type === 'MARKET_DELIVERY';
}

/** Takeaway and Car Service pay first at the Counter (R-43, contract F-2). */
export function paysFirst(type: OrderType): boolean {
  return type === 'TAKEAWAY' || type === 'CAR_SERVICE';
}

/**
 * Can the order go with a rider now? Paid or unpaid only: not in Due orders, not cancelled, written off, with a rider already or waiting for a
 * credit approval. A Market Delivery order only after its bill is on credit (D-6, F-9, F-10).
 */
export function riderCanTake(type: OrderType, paymentState: string, dueAt?: string | null): boolean {
  return isDeliveryLike(type) && !dueAt && (paymentState === 'PAID' || (paymentState === 'UNPAID' && type !== 'MARKET_DELIVERY'));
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

// ---------------------------------------------------------------------------
// Mahir 1.4 (docs/engineering/mahir-1.4-waiter-covers-contract.md 3, D-2, D-5):
// the order handle (table or token) and the waiter / covers text, one helper
// each for the Counter, slips, receipt and the kitchen screen.
// ---------------------------------------------------------------------------

/** Covers (number of guests) on a dine-in order: an optional whole number 1 … 99 (D-5). */
export const COVERS_MIN = 1;
export const COVERS_MAX = 99;

/** The fields the handle is read from (an order row, detail, receipt, ticket or token slip). */
export interface HandleFields {
  order_type: OrderType;
  token_no: number | null;
  table_name: string | null;
}

/** True when the order shows its table: a dine-in order with a table (D-2; without one it has the day's token). */
export function hasTable(row: HandleFields): boolean {
  return row.order_type === 'DINE_IN' && row.table_name !== null && row.table_name !== '';
}

/** "Table T4" (dine-in with a table), else "Token 23", else "No token" (D-2, contract F-1). */
export function orderHandle(row: HandleFields): string {
  if (hasTable(row)) {
    const name = row.table_name ?? '';
    return /^table\b/i.test(name) ? name : `Table ${name}`; // a table already named "Table 3" is not shown as "Table Table 3"
  }
  return row.token_no === null ? 'No token' : `Token ${row.token_no}`;
}

/** "Waiter: Ali · Covers: 4", "Waiter: Ali", "Covers: 4", or null with neither (D-8). */
export function dineInText(waiterName: string | null | undefined, covers: number | null | undefined): string | null {
  const parts = [waiterName ? `Waiter: ${waiterName}` : null, typeof covers === 'number' ? `Covers: ${covers}` : null].filter(
    (part): part is string => part !== null,
  );
  return parts.length > 0 ? parts.join(' · ') : null;
}
