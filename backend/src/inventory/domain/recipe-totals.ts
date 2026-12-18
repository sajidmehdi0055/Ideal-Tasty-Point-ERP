/**
 * What a recipe takes from stock (extracted from POS-6's pg-stock-from-sales.ts
 * by Mahir 5.5, docs/engineering/mahir-5.5-wastage-contract.md 4; one rule for
 * a sale at Ready and for food wastage): the Mahir 5.1 filter (a line limited
 * to order types counts only for those; NULL = every type) and exact per-item
 * sums of numeric(18,6) base quantities as integer millionths, never floating
 * point (pos-6-contract.md 5.2 step 3).
 */
const SCALE = 1_000_000n;

/** "0.15" -> 150000n (a numeric(18,6) decimal string as millionths). */
export function toMicro(text: string): bigint {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole) * SCALE + BigInt((fraction + '000000').slice(0, 6));
  return negative ? -value : value;
}

/** 150000n -> "0.150000". */
export function fromMicro(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / SCALE}.${(abs % SCALE).toString().padStart(6, '0')}`;
}

/** One line of a recipe in force: the stock item, its base quantity per one, the order types it is limited to (null = all). */
export interface RecipeQuantityLine { itemId: string; quantityBase: string; orderTypes: readonly string[] | null }

/** The lines of one recipe and how many times it is taken (size × plates, add-on × its quantity × plates). */
export interface RecipePart { lines: readonly RecipeQuantityLine[]; multiplier: number }

/**
 * Per stock item, the millionths the parts take for this order type: lines
 * that do not fit the order type are skipped, the rest summed per item ×
 * their part's multiplier; items that sum to 0 are dropped (no movement).
 */
export function recipeTotals(parts: readonly RecipePart[], orderType: string): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const part of parts) {
    for (const line of part.lines) {
      if (line.orderTypes !== null && !line.orderTypes.includes(orderType)) continue;
      totals.set(line.itemId, (totals.get(line.itemId) ?? 0n) + toMicro(line.quantityBase) * BigInt(part.multiplier));
    }
  }
  for (const [itemId, total] of totals) if (total === 0n) totals.delete(itemId);
  return totals;
}
