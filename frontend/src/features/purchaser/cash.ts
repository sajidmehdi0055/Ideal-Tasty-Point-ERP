/**
 * Money of the purchaser cash account (pur-2-contract 2.1, 8.1): decimal
 * strings with two decimals on the wire ("20000.00", "-300.00"), integer paisa
 * (BigInt) on the screen, never floats. One entry is 0.01 … 99 999 999.99.
 */

const SIGNED = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;
const GROUPING = new Intl.NumberFormat('en-US');

/** The largest single entry (contract 2.1): 99 999 999.99. */
export const MAX_ENTRY_PAISA = 9_999_999_999n;

/** Paisa of a server amount ("-300.00" → -30000n); null when unreadable. */
export function paisa(value: string | null | undefined): bigint | null {
  if (typeof value !== 'string') return null;
  const match = SIGNED.exec(value.trim());
  if (!match) return null;
  const amount = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -amount : amount;
}

/** Paisa of a server amount, 0 when unreadable (server amounts always are). */
export function paisaOr0(value: string | null | undefined): bigint {
  return paisa(value) ?? 0n;
}

/** The wire form ("20000.00", "-300.00"). */
export function toMoney(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${(absolute / 100n).toString()}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

/** "16,500.00" (no sign). */
function grouped(absolute: bigint): string {
  return `${GROUPING.format(absolute / 100n)}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

/** "Rs 16,500.00" of the absolute value. */
export function rs(value: bigint | string): string {
  const amount = typeof value === 'bigint' ? value : paisaOr0(value);
  return `Rs ${grouped(amount < 0n ? -amount : amount)}`;
}

/** "+20,000.00" / "−3,500.00" / "0.00": an entry's signed amount. */
export function signedRs(value: bigint | string): string {
  const amount = typeof value === 'bigint' ? value : paisaOr0(value);
  if (amount === 0n) return grouped(0n);
  return `${amount > 0n ? '+' : '−'}${grouped(amount < 0n ? -amount : amount)}`;
}

/** "Rs −300.00" for a balance (a negative balance = the restaurant owes him). */
export function balanceRs(value: bigint | string): string {
  const amount = typeof value === 'bigint' ? value : paisaOr0(value);
  return amount < 0n ? `Rs −${grouped(-amount)}` : `Rs ${grouped(amount)}`;
}

export type AmountCheck = { paisa: bigint } | { error: string } | null;

/** A typed amount above zero ("20000", "20,000.50"); null while empty. */
export function checkAmount(text: string, max: bigint = MAX_ENTRY_PAISA): AmountCheck {
  const trimmed = text.replace(/,/g, '').trim();
  if (trimmed === '') return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(trimmed)) return { error: 'Type rupees with up to 2 decimals, like 500 or 450.50.' };
  const value = paisa(trimmed);
  if (value === null || value <= 0n) return { error: 'Type an amount above 0.' };
  if (value > MAX_ENTRY_PAISA) return { error: `At most ${rs(MAX_ENTRY_PAISA)}.` };
  if (value > max) return { error: `At most ${rs(max)}.` };
  return { paisa: value };
}
