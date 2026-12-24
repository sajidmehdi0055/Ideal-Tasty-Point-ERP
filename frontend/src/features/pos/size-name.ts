/**
 * The size to show beside an item's name: null for "Regular", the name of the one size of an item with a single price, so it reads
 * "Zinger burger", not "Zinger burger Regular". A leaf module (no imports), so any screen may use it.
 */
export function shownSizeName(sizeName: string | null | undefined): string | null {
  return sizeName && sizeName !== 'Regular' ? sizeName : null;
}
