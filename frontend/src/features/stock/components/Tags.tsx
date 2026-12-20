import { Badge, type BadgeTone } from '../../../design-system/components';
import { LOCATION_TYPE_LABELS, type LocationType, type MovementType } from '../types';

/** Direction A (UI-REFRESH-001): location type as a shared Badge — Store / Kitchen neutral, Freezer info. */
export function LocationTypeBadge({ type }: { type: LocationType }) {
  return <Badge tone={type === 'FREEZER' ? 'info' : 'neutral'}>{LOCATION_TYPE_LABELS[type] ?? type}</Badge>;
}

export const MOVEMENT_TYPE_LABELS: Record<MovementType, string> = {
  OPENING: 'Opening',
  ADJUSTMENT: 'Adjustment',
  RECEIPT: 'Receipt',
  TRANSFER_OUT: 'Transfer out',
  TRANSFER_IN: 'Transfer in',
  TRANSFER_RETURN: 'Transfer return',
  TRANSFER_EXCESS_OUT: 'Transfer extra out',
  PRODUCTION_OUTPUT: 'Production made',
  PRODUCTION_REVERSAL: 'Production reversed',
  PRODUCTION_INPUT: 'Used in production',
  PRODUCTION_INPUT_REVERSAL: 'Production reversed (input back)',
  SALE: 'Sale',
  SALE_REVERSAL: 'Sale taken back',
  WASTAGE: 'Wastage',
  PURCHASE_RETURN: 'Purchase return',
};

/**
 * Movement type tones (UI-REFRESH-001, owner-approved 2026-10-07): Opening
 * neutral, Receipt success, Transfer in info, Transfer out neutral,
 * Adjustment warning, Transfer return neutral.
 */
export const MOVEMENT_TYPE_TONES: Record<MovementType, BadgeTone> = {
  OPENING: 'neutral',
  ADJUSTMENT: 'warning',
  RECEIPT: 'success',
  TRANSFER_OUT: 'neutral',
  TRANSFER_IN: 'info',
  TRANSFER_RETURN: 'neutral',
  TRANSFER_EXCESS_OUT: 'neutral',
  PRODUCTION_OUTPUT: 'success',
  PRODUCTION_REVERSAL: 'warning',
  // Mahir 5.4: an input used goes out (neutral, like a sale); its return comes back in (info).
  PRODUCTION_INPUT: 'neutral',
  PRODUCTION_INPUT_REVERSAL: 'info',
  // POS-6: a sale goes out like a transfer out (neutral); its take-back comes back in (info, like a transfer in).
  SALE: 'neutral',
  SALE_REVERSAL: 'info',
  // Mahir 5.5 (contract 5): wastage is a loss (danger).
  WASTAGE: 'danger',
  // Mahir 4.3: goods back to the supplier go out like a transfer out (neutral).
  PURCHASE_RETURN: 'neutral',
};

export function MovementTypeTag({ type }: { type: MovementType }) {
  // An unknown future type still renders (raw name, neutral) instead of breaking the row.
  return <Badge tone={MOVEMENT_TYPE_TONES[type] ?? 'neutral'}>{MOVEMENT_TYPE_LABELS[type] ?? type}</Badge>;
}
