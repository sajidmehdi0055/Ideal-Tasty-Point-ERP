import { Badge, Button, EmptyState } from '../../../design-system/components';
import { formatTime } from '../../../lib/format';
import { formatRs, paisaOf } from '../money';
import type { RiderRow } from '../types';
import { isOut, minutesPast, riderLate } from './rider-math';

/** "2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900" (14.4). */
export function outstandingText(row: Pick<RiderRow, 'out_orders' | 'orders_due' | 'change_out' | 'outstanding'>): string {
  const parts = [`${row.out_orders} ${row.out_orders === 1 ? 'order' : 'orders'}`, formatRs(row.orders_due)];
  if (paisaOf(row.change_out) > 0n) parts.push(`change ${formatRs(row.change_out)}`);
  return `${parts.join(' · ')} → ${formatRs(row.outstanding)}`;
}

/** Late, out, or back with his money still on him (UI Counter 8); only change left: nothing to come back from. */
export function RiderStateBadge({ row, offsetMs, now }: { row: RiderRow; offsetMs: number; now: number }) {
  if (riderLate(row, offsetMs, now)) {
    return (
      <Badge tone="danger" dot>
        late {minutesPast(row.next_due_at, offsetMs, now)} min
      </Badge>
    );
  }
  if (row.away_orders > 0) return <Badge tone="warning">Out</Badge>;
  return row.returned_at ? <Badge tone="info">Wapas {formatTime(row.returned_at)}</Badge> : <Badge tone="neutral">Change baqi</Badge>;
}

/**
 * The Counter's "Riders (n out)" tab (docs/engineering/pos-4-contract.md
 * 14.4; Counter v2 Part 1: rider cards only, the hand-over starts from Order
 * history): live from POS_RIDER rows — each rider out shows his orders out,
 * amount, change and total, "late 12 min" in red once his earliest due time
 * has passed (re-rendered each minute by the caller's clock), oldest first;
 * a tap opens his orders with "Payment received"; "Rider wapas" writes his
 * return without money (UI Counter 8). Riders not out are cards without an
 * action.
 */
export function RidersPanel({ riders, offsetMs, now, onOpen, onReturn }: {
  riders: readonly RiderRow[];
  offsetMs: number;
  now: number;
  onOpen: (rider: RiderRow) => void;
  /** `pos.delivery.handover`. */
  onReturn?: ((rider: RiderRow) => void) | undefined;
}) {
  const out = riders.filter(isOut);
  const idle = riders.filter(row => !isOut(row) && row.active);
  if (riders.length === 0) {
    return <EmptyState title="No rider yet" message="An Owner or Manager adds riders under Delivery setup." />;
  }
  return (
    <section aria-label="Riders" className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-3 shadow-card" data-testid="riders-panel">
      <div>
        <h2 className="text-[16px] font-extrabold text-ink">Riders</h2>
        <p className="text-[12.5px] text-ink-secondary">A delivery order goes to a rider from Orders, Delivery or Dispatcher.</p>
      </div>
      {out.length === 0 ? <p className="rounded-card border border-line bg-canvas px-4 py-3 text-[13.5px] text-ink-secondary">No rider is out. Every rider has paid.</p> : null}
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Riders out">
        {out.map(row => {
          const late = riderLate(row, offsetMs, now);
          return (
            <li key={row.id} className="flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => onOpen(row)}
                data-testid={`rider-row-${row.id}`}
                data-late={late || undefined}
                className={`flex min-h-24 w-full flex-col gap-2 rounded-card border bg-canvas p-3 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${
                  late ? 'border-danger-600' : 'border-line'
                } hover:bg-canvas-hover`}
                aria-label={`${row.name}: ${outstandingText(row)}${late ? ', late' : ''}`}
              >
                <span className="flex w-full flex-wrap items-center gap-2">
                  <RiderInitials name={row.name} />
                  <span className="min-w-0 flex-1 text-[15px] font-extrabold text-ink">{row.name}</span>
                  {!row.active ? <Badge tone="neutral">Switched off</Badge> : null}
                  <RiderStateBadge row={row} offsetMs={offsetMs} now={now} />
                </span>
                <span className="flex w-full items-baseline justify-between gap-2">
                  <span className="block text-[13px] text-ink-secondary" data-testid="rider-outstanding">
                    {outstandingText(row)}
                  </span>
                  <span className="shrink-0 text-[18px] font-extrabold tabular-nums text-ink">{formatRs(row.outstanding)}</span>
                </span>
              </button>
              {onReturn && row.away_orders > 0 ? (
                <Button size="sm" variant="secondary" onClick={() => onReturn(row)} aria-label={`Rider wapas: ${row.name}`}>
                  Rider wapas ✓
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {idle.length > 0 ? (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Riders not out">
          {idle.map(row => (
            <li key={row.id} className="flex items-center gap-2 rounded-card border border-line bg-canvas p-3 shadow-card" data-testid={`rider-idle-${row.id}`}>
              <RiderInitials name={row.name} />
              <span className="min-w-0 flex-1 text-[15px] font-bold text-ink">{row.name}</span>
              <Badge tone="success">Free</Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function RiderInitials({ name }: { name: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(word => word[0]!.toUpperCase())
    .join('');
  return (
    <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-50 text-[13px] font-bold text-primary-700">
      {initials}
    </span>
  );
}
