import { useEffect, useEffectEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 8): "open the Counter with this table". It travels in
 * the navigation state, never in the URL (the note holds a guest's name); PosPage reads it once and clears it.
 */
export interface DineInHandoff {
  tableId: string;
  /** Covers, when 1 … 99. */
  guests?: number | undefined;
  /** Shown as a notice in the Counter; never part of the order. */
  note?: string | undefined;
}

export const counterState = (dineIn: DineInHandoff) => ({ dineIn });

function readDineInHandoff(state: unknown): DineInHandoff | null {
  const dineIn = (state as { dineIn?: Partial<DineInHandoff> } | null)?.dineIn;
  return typeof dineIn?.tableId === 'string' ? (dineIn as DineInHandoff) : null;
}

/** Shown by the Counter once its start data is here: hands the table over once and clears it from the history entry. */
export function DineInHandoffReader({ onOpen }: { onOpen: (dineIn: DineInHandoff) => void }) {
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const open = useEffectEvent(onOpen);
  useEffect(() => {
    const dineIn = readDineInHandoff(state);
    if (!dineIn) return;
    void navigate(pathname, { replace: true, state: null });
    open(dineIn);
  }, [state, pathname, navigate]);
  return null;
}
