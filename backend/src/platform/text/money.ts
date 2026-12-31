/**
 * Money as text and as integer paisa (1 rupee = 100 paisa), one definition for every module (health check of
 * 2026-12-24, rows 3, 4, 6; moved from pos/domain/schemas.ts, pos/domain/bill-math.ts, inventory/domain/wastage.ts
 * and inventory/application/stock-report-service.ts, which re-export or import them). Exact: no floating point.
 */

/** A non-negative money string -> integer paisa ("1250.5" -> 125050n); digits after the second decimal are cut. */
export function paisa(value: string): bigint {
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

/** A signed money string as paisa ("-12.50" -> -1250n). */
export function signedPaisa(value: string): bigint {
  return value.startsWith('-') ? -paisa(value.slice(1)) : paisa(value);
}

/** Integer paisa -> "1234.56" (negative values keep their sign: -50n -> "-0.50"). */
export function money(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** "2,550" / "2,550.50" from "2550.00": rupees grouped, paisa only when there are any (moved from pos/persistence/pos5-sql.ts by Mahir 11.1). */
export function groupedRupees(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const paisaDigits = fraction.replace(/0+$/, '');
  return paisaDigits === '' ? grouped : `${grouped}.${paisaDigits.padEnd(2, '0')}`;
}

/** "Rs 1,350", "Rs 1,350.50", "Rs -50", as the screens write it (frontend features/pos/money.ts formatRs). */
export const formatRs = (value: string): string => `Rs ${groupedRupees(value)}`;
