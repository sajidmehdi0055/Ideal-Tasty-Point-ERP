import { useCallback, useLayoutEffect, useRef } from 'react';
import { useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { decideWastage, getWastage } from './api';
import { describeWastageError } from './messages';
import type { WastageDecision, WastageRow } from './types';

/**
 * Approve / reject (contract 4 `POST /api/inventory/wastage/:id/decision`):
 * one `Idempotency-Key` per decision, kept for a Retry of the same decision.
 * `409 WASTAGE_NOT_PENDING` (someone decided first) reloads the row — from the
 * error's `current` when the server sends it, else by reading the entry — and
 * says so; it resolves like a decision. Other errors are thrown to the caller.
 */
export function useWastageDecision(onDecided: (row: WastageRow) => void) {
  const toast = useToast();
  const keys = useRef(new Map<string, string>());
  const decidedRef = useRef(onDecided);
  useLayoutEffect(() => {
    decidedRef.current = onDecided;
  });

  return useCallback(
    async (row: WastageRow, body: WastageDecision): Promise<void> => {
      const slot = `${row.id}:${body.decision}:${body.note ?? ''}`;
      const key = keys.current.get(slot) ?? newIdempotencyKey();
      keys.current.set(slot, key);
      try {
        const saved = await decideWastage(row.id, body, key);
        keys.current.delete(slot);
        decidedRef.current(saved);
        toast.success({
          title: `${saved.wastage_number ?? 'Wastage'} ${saved.status === 'APPROVED' ? 'approved' : 'rejected'}`,
          detail: saved.status === 'APPROVED' ? 'Stock was reduced.' : 'Stock did not change.',
        });
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'WASTAGE_NOT_PENDING') throw error;
        keys.current.delete(slot);
        const current = error.details?.current;
        if (current && typeof current === 'object' && (current as { id?: unknown }).id === row.id) decidedRef.current(current as WastageRow);
        else void getWastage(row.id).then(fresh => decidedRef.current(fresh), () => {});
        toast.error({ title: 'Already decided', detail: describeWastageError(error) });
      }
    },
    [toast],
  );
}
