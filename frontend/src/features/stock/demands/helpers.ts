import type { StockLocation } from '../types';

/** The kitchen of a location: itself for a KITCHEN, the parent for a FREEZER under a KITCHEN (ADR-0019 OQ-1). */
export function kitchenOf(location: StockLocation | undefined, byId: ReadonlyMap<string, StockLocation>): string | null {
  if (!location) return null;
  if (location.location_type === 'KITCHEN') return location.id;
  if (location.location_type === 'FREEZER' && location.parent_id) {
    return byId.get(location.parent_id)?.location_type === 'KITCHEN' ? location.parent_id : null;
  }
  return null;
}

/** "Into a kitchen" exactly as the server decides it: the destination has a kitchen the source is not in. */
export function isIntoKitchen(fromId: string, toId: string, byId: ReadonlyMap<string, StockLocation>): boolean {
  const toKitchen = kitchenOf(byId.get(toId), byId);
  return toKitchen !== null && kitchenOf(byId.get(fromId), byId) !== toKitchen;
}

/**
 * A `datetime-local` value ("2026-12-10T06:00") read as restaurant time
 * (Asia/Karachi, UTC+05:00, no daylight saving) → ISO string for the API.
 */
export function karachiLocalToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value}:00+05:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
