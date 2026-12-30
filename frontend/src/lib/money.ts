/**
 * Rupee amounts, shared by every module: decimal strings on the wire ("1250.00"), never JSON numbers, and no
 * floating-point arithmetic: values are held as BigInt paisa (1 rupee = 100 paisa).
 */
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
const GROUPING = new Intl.NumberFormat('en-US');

/** Paisa of a decimal string ("1250.5" → 125050n); null when it is not a plain non-negative decimal with ≤ 2 decimals. */
export function toPaisa(text: string): bigint | null {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  const [, whole = '0', fraction = ''] = match;
  if (fraction.length > 2) return null;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** "1250.00" → "1,250"; "1250.50" → "1,250.50". The raw text is shown when it cannot be read. */
export function formatMoney(value: string): string {
  const paisa = toPaisa(value);
  return paisa === null ? value : amountText(paisa, true);
}

/** An amount as the cashier types it: "1700", or "1700.50" when it has paisa. */
export function formatPlain(paisa: bigint): string {
  return amountText(paisa, false);
}

/** Rupees with paisa only when there are any; the rupees grouped ("1,250") or plain ("1250"). */
function amountText(paisa: bigint, grouped: boolean): string {
  const whole = paisa / 100n;
  const fraction = paisa % 100n;
  const body = grouped ? GROUPING.format(whole) : whole.toString();
  return fraction === 0n ? body : `${body}.${fraction.toString().padStart(2, '0')}`;
}

/** The two-decimal wire form of paisa (125050n → "1250.50"; negative → "-12.00"). */
export function fromPaisa(paisa: bigint): string {
  const sign = paisa < 0n ? '-' : '';
  const value = paisa < 0n ? -paisa : paisa;
  return `${sign}${(value / 100n).toString()}.${(value % 100n).toString().padStart(2, '0')}`;
}

/** Paisa of a signed decimal string ("-300.00" → -30000n); null when unreadable. */
export function toSignedPaisa(text: string): bigint | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('-')) {
    const value = toPaisa(trimmed.slice(1));
    return value === null ? null : -value;
  }
  return toPaisa(trimmed);
}

/** Paisa of a server amount; 0 when unreadable (server amounts always are). */
export function paisaOf(value: string | null | undefined): bigint {
  return (value ? toSignedPaisa(value) : null) ?? 0n;
}

/** Σ of server amounts, as a server amount ("0.00" for none). */
export function sumMoney(values: readonly (string | null | undefined)[]): string {
  return fromPaisa(values.reduce((sum, value) => sum + paisaOf(value), 0n));
}

/** What the API accepts for a payment amount (6.1): up to 12 digits, at most 2 decimals. */
export const PAY_AMOUNT_PATTERN = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;

/** Paisa of a typed amount ("1,700" and " 1700.5 " are read too); null when it is not a valid amount. */
export function parseAmount(input: string): bigint | null {
  const text = input.replace(/,/g, '').trim();
  if (!PAY_AMOUNT_PATTERN.test(text)) return null;
  return toPaisa(text);
}
