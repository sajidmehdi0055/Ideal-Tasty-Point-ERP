import { Badge, EmptyState } from '../../../design-system/components';
import { formatRs, paisaOf } from '../money';
import type { RiderRow } from '../types';
import { isLate, isOut, minutesPast } from './rider-math';

/** "2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900" (14.4). */
export function outstandingText(row: Pick<RiderRow, 'out_orders' | 'orders_due' | 'change_out' | 'outstanding'>): string {
  const parts = [`${row.out_orders} ${row.out_orders === 1 ? 'order' : 'orders'}`, formatRs(row.orders_due)];
  if (paisaOf(row.change_out) > 0n) parts.push(`change ${formatRs(row.change_out)}`);
  return `${parts.join(' · ')} → ${formatRs(row.outstanding)}`;
}

/**
 * The Counter's "Riders (n out)" tab (docs/engineering/pos-4-contract.md
 * 14.4): live from POS_RIDER rows — each rider's orders out, amount, change
 * and total, "late 12 min" in red once his earliest due time has passed
 * (re-rendered each minute by the caller's clock), oldest first. A tap opens
 * his orders with "Payment received".
 */
export function RidersPanel({ riders, offsetMs, now, onOpen }: { riders: readonly RiderRow[]; offsetMs: number; now: number; onOpen: (rider: RiderRow) => void }) {
  const out = riders.filter(isOut);
  const idle = riders.filter(row => !isOut(row) && row.active);
  if (riders.length === 0) {
    return <EmptyState title="No rider yet" message="An Owner or Manager adds riders under Delivery setup." />;
  }
  return (
    <section aria-label="Riders" className="flex flex-col gap-3" data-testid="riders-panel">
      {out.length === 0 ? <p className="rounded-card border border-line bg-canvas px-4 py-3 text-[13.5px] text-ink-secondary">No rider is out. Every rider has paid.</p> : null}
      <ul className="flex flex-col gap-2" aria-label="Riders out">
        {out.map(row => {
          const late = row.out_orders > 0 && isLate(row.next_due_at, offsetMs, now);
          return (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => onOpen(row)}
                data-testid={`rider-row-${row.id}`}
                data-late={late || undefined}
                className={`flex min-h-16 w-full items-center gap-3 rounded-card border bg-canvas px-4 py-2 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  late ? 'border-danger-600' : 'border-line'
                } hover:bg-canvas-hover`}
                aria-label={`${row.name}: ${outstandingText(row)}${late ? ', late' : ''}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-[18px] font-extrabold text-ink">{row.name}</span>
                    {!row.active ? <Badge tone="neutral">Switched off</Badge> : null}
                    {late ? (
                      <Badge tone="danger" dot>
                        late {minutesPast(row.next_due_at, offsetMs, now)} min
                      </Badge>
                    ) : null}
                  </span>
                  <span className="block text-[13.5px] text-ink-secondary" data-testid="rider-outstanding">
                    {outstandingText(row)}
                  </span>
                </span>
                <span className="shrink-0 text-[20px] font-extrabold tabular-nums text-ink">{formatRs(row.outstanding)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {idle.length > 0 ? (
        <p className="text-[12.5px] text-ink-muted">
          Not out: {idle.map(row => row.name).join(', ')}
        </p>
      ) : null}
    </section>
  );
}
