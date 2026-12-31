import { useSyncExternalStore } from 'react';
import { createTicker } from '../../../lib/ticker';
import type { DeliveryListRow } from '../types';

/** UI Counter 5: the running times of the Delivery orders table, on one second ticker; a time that has ended does not tick. */
const ticker = createTicker(1000);
const idle = () => () => undefined;

/** Seconds from `from` to `to`, or to the server's now while `to` is null; re-read every second only while running. */
function useSeconds(from: string, to: string | null, offsetMs: number, unit: number): number {
  const read = () => {
    const end = to === null ? ticker.now() + offsetMs : Date.parse(to);
    return Math.max(0, Math.floor((end - Date.parse(from)) / 1000 / unit));
  };
  return useSyncExternalStore(to === null ? ticker.subscribe : idle, read, read);
}

/** "14 min". */
export function Minutes({ from, to, offsetMs }: { from: string; to: string | null; offsetMs: number }) {
  return <>{useSeconds(from, to, offsetMs, 60)} min</>;
}

/** Green, yellow from three quarters of the target, red from the target on (no target: green). */
export function clockTone(seconds: number, target: number | null): 'green' | 'yellow' | 'red' {
  if (target === null || seconds < target * 45) return 'green';
  return seconds < target * 60 ? 'yellow' : 'red';
}
const TONE = { green: 'bg-[#2b7a3b] text-white', yellow: 'bg-[#ffd43b] text-[#212529]', red: 'bg-danger-solid text-white' } as const;

/** "16:20" (or "1:05:09") on the colour of the target. */
export function Clock({ from, to, target, offsetMs }: { from: string; to: string | null; target: number | null; offsetMs: number }) {
  const seconds = useSeconds(from, to, offsetMs, 1);
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const tone = clockTone(seconds, target);
  return (
    <span className={`rounded-full px-2 py-px text-[11px] font-extrabold tabular-nums ${TONE[tone]}`} data-tone={tone} data-testid="delivery-clock">
      {hours > 0 ? `${hours}:` : ''}
      {two(Math.floor((seconds % 3600) / 60))}:{two(seconds % 60)}
    </span>
  );
}

/**
 * `known`: the hand-over's times may be shown (without pos.rider.view an order out with a rider has none). `end`: when
 * the delivery ended: Delivered, else the rider's return for an order nobody marked delivered, else Done for a paid
 * order that never went out with a rider (the customer took it) or waits in Due orders; for an order that left its rider
 * for Due orders, that moment (the payment once paid); null while it runs.
 */
export function timesOf(row: DeliveryListRow): { known: boolean; end: string | null } {
  const taken = row.handover_status === 'DUE' ? (row.in_due_since ?? row.paid_at) : row.rider_id === null && (row.payment_state === 'PAID' || row.in_due_since) ? row.done_at : null;
  return { known: row.rider_id === null || row.handover_id !== null, end: row.delivered_at ?? row.back_at ?? taken };
}
