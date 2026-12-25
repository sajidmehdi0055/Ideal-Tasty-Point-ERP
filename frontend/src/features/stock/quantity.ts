/**
 * Exact decimal arithmetic for stock quantities (NUMERIC(18,6) on the
 * server, decimal strings on the wire). Values are held as BigInt counts of
 * millionths so a client-side preview never drifts like float maths would
 * (e.g. 0.1 + 0.2). The server stays the final authority on every balance.
 */
export const QUANTITY_DECIMALS = 6;
const SCALE = 10n ** BigInt(QUANTITY_DECIMALS);

/** Same shape the server accepts for an adjustment quantity (before the sign). */
export const QUANTITY_INPUT_PATTERN = /^\d{1,12}(\.\d{1,6})?$/;

const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/;
const GROUPING = new Intl.NumberFormat('en-US');

/** Parses a plain decimal string into millionths; `null` if it is not one or has more than 6 decimals. */
export function parseQuantity(text: string): bigint | null {
  const match = DECIMAL_PATTERN.exec(text.trim());
  if (!match) return null;
  const [, sign, whole = '0', fraction = ''] = match;
  if (fraction.length > QUANTITY_DECIMALS) {
    // The server pads to 6 places; anything longer must only be trailing zeros.
    if (!/^0*$/.test(fraction.slice(QUANTITY_DECIMALS))) return null;
  }
  const paddedFraction = fraction.slice(0, QUANTITY_DECIMALS).padEnd(QUANTITY_DECIMALS, '0');
  const value = BigInt(whole) * SCALE + BigInt(paddedFraction);
  return sign === '-' ? -value : value;
}

/** Plain decimal string without trailing zeros, e.g. 2_500_000n → "2.5". */
export function toDecimalString(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / SCALE;
  const fraction = (absolute % SCALE).toString().padStart(QUANTITY_DECIMALS, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}${fraction ? `.${fraction}` : ''}`;
}

/** Display form: thousands separators, no trailing zeros, true minus sign. */
export function formatQuantityValue(value: bigint, options: { signed?: boolean } = {}): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / SCALE;
  const fraction = (absolute % SCALE).toString().padStart(QUANTITY_DECIMALS, '0').replace(/0+$/, '');
  const body = `${GROUPING.format(whole)}${fraction ? `.${fraction}` : ''}`;
  if (negative) return `−${body}`;
  if (options.signed && value > 0n) return `+${body}`;
  return body;
}

/** Formats a server quantity string at full precision (no rounding, unlike lib/format formatQuantity); shows the raw text if it cannot be parsed. */
export function formatExactQuantity(text: string, options: { signed?: boolean } = {}): string {
  const value = parseQuantity(text);
  return value === null ? text : formatQuantityValue(value, options);
}

export function isZeroQuantity(text: string): boolean {
  return parseQuantity(text) === 0n;
}

export function isPositiveQuantity(text: string): boolean {
  const value = parseQuantity(text);
  return value !== null && value > 0n;
}

/** ADR-0018: a balance below zero (only transfers can cause one). */
export function isNegativeQuantity(text: string): boolean {
  const value = parseQuantity(text);
  return value !== null && value < 0n;
}

/**
 * Whole packs that cover the suggested quantity: ceil(suggested ÷ factor)
 * (Mahir 4.1 contract D-7; also the 4.3 demand → PO prefill). Null when there is no suggestion or no usable factor.
 */
export function packsNeeded(suggested: string | null, factor: string | undefined): bigint | null {
  if (suggested === null || factor === undefined) return null;
  const need = parseQuantity(suggested);
  const perPack = parseQuantity(factor);
  if (need === null || perPack === null || need <= 0n || perPack <= 0n) return null;
  return (need + perPack - 1n) / perPack;
}

/**
 * The balance after an adjustment in the item's base unit: `current − quantity` (kam) or `current + quantity`
 * (zyada), exact. Null while the typed quantity is not a plain positive number. The "Balance after saving" preview
 * of the ledger's Adjust dialog and "Baad mein" of a new adjustment line (Mahir 4.6); the server stays the guard.
 */
export function balanceAfterAdjustment(current: string, quantity: string, direction: 'DOWN' | 'UP' | null): bigint | null {
  const now = parseQuantity(current);
  const typed = quantity.trim();
  const amount = QUANTITY_INPUT_PATTERN.test(typed) ? parseQuantity(typed) : null;
  if (now === null || amount === null || amount <= 0n || !direction) return null;
  return now + (direction === 'UP' ? amount : -amount);
}
