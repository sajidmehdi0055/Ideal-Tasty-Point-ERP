/**
 * Exact decimal helpers for the Purchaser answers (pur-1-contract.md 8.1:
 * decimal strings, never JSON numbers). Quantities are compared and summed as
 * integers of 10^-6 (the PO's numeric(18,6) scale), never as floats.
 */
const SCALE = 6;
const FACTOR = 10n ** BigInt(SCALE);
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** "12.500000" -> 12500000n (micro units). Throws on anything that is not a plain decimal. */
export function toMicro(value: string): bigint {
  const match = DECIMAL.exec(value.trim());
  if (!match) throw new Error(`Not a decimal: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  if (fraction.length > SCALE && /[1-9]/.test(fraction.slice(SCALE))) throw new Error(`More than ${SCALE} decimals: ${value}`);
  const micro = BigInt(whole!) * FACTOR + BigInt(fraction.slice(0, SCALE).padEnd(SCALE, '0'));
  return sign === '-' ? -micro : micro;
}

/** 12500000n -> "12.5", 12000000n -> "12", -3500000n -> "-3.5". */
export function fromMicro(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${negative && abs !== 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** A quantity as the contract writes it: "10", "2.5" (trailing zeros removed). */
export const qty = (value: string): string => fromMicro(toMicro(value));

/** Money with at least two decimals: "4600" -> "4600.00", "12.345600" -> "12.3456". */
export function money(value: string): string {
  const trimmed = qty(value);
  const [whole, fraction = ''] = trimmed.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

export const maxMicro = (a: bigint, b: bigint): bigint => (a > b ? a : b);

/* PUR-2 (pur-2-contract.md 2.1): money as integer paisa (bigint), never floats. */
const PAISA_PER_MICRO = 10_000n;

/** "-300.00" -> -30000n. Throws on more than two significant decimals. */
export function toPaisa(value: string): bigint {
  const micro = toMicro(value);
  if (micro % PAISA_PER_MICRO !== 0n) throw new Error(`More than 2 decimals: ${value}`);
  return micro / PAISA_PER_MICRO;
}

/** -30000n -> "-300.00"; 0n -> "0.00". */
export function paisaText(paisa: bigint): string {
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}
