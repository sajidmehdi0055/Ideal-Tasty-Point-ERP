import { useCallback, useEffect, useMemo, useState } from 'react';
import { listRiderHandovers } from '../api';
import type { Money, RiderRow } from '../types';

/** The most hand-overs read at once (the paging maximum of the API). */
const OUT_LIMIT = 500;

/**
 * QA MINOR-4 (docs/engineering/pos-4-contract.md 22, Master's decision): what a
 * rider collects for each order he has OUT — the slip's amount (bill total
 * with the delivery charge), "0.00" for an order paid before the hand-over —
 * so the board can say "Collect Rs 1,850" instead of the items total.
 * POS_ORDER carries no bill amount (live-data contract), so the amounts come
 * from `GET /api/pos/rider-handovers?status=OUT` (pos.rider.view), read only
 * while some rider has orders out and again whenever a POS_RIDER row with
 * orders out changes (a hand-over or receipt anywhere). Without the view (or
 * a failed read) nothing is known and the rows keep POS-3's items total.
 */
export function useRiderCollect(enabled: boolean, riders: readonly RiderRow[]): (orderId: string) => Money | undefined {
  const key = useMemo(
    () =>
      riders
        .filter(rider => rider.out_orders > 0)
        .map(rider => `${rider.id}:${rider.live_version}`)
        .sort()
        .join(','),
    [riders],
  );
  const [amounts, setAmounts] = useState<ReadonlyMap<string, Money>>(() => new Map());
  useEffect(() => {
    if (!enabled || key === '') return undefined;
    let ignore = false;
    listRiderHandovers({ status: 'OUT', limit: OUT_LIMIT }).then(
      page => {
        if (ignore) return;
        setAmounts(new Map(page.rows.map(handover => [handover.order_id, handover.paid_before ? '0.00' : handover.amount_due])));
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [enabled, key]);
  // Nobody out (or no view): nothing is collected, whatever an earlier read said.
  const active = enabled && key !== '';
  return useCallback((orderId: string) => (active ? amounts.get(orderId) : undefined), [active, amounts]);
}
