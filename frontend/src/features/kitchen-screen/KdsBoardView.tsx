import { useCallback } from 'react';
import { ErrorState, LoadingState } from '../../design-system/components';
import { XIcon } from '../../design-system/icons';
import { describeKdsError, KDS_TEXT } from './messages';
import { useMinutesSince } from './clock';
import { ReadyItem, TicketCard, type OnAct, type OnSeen, type OnTakeSpare } from './TicketCard';
import type { Spare } from './types';
import { useBoardLists, useBoardMeta, useBoardSpares, type KdsBoardController } from './use-kds-board';

/** The Ready strip shows the last ten tickets made Ready (contract 11.4). */
export const READY_STRIP_SIZE = 10;

/**
 * The department board (pos-2-contract 11.4): open tickets oldest first in a
 * wrapping grid of large cards, the Ready strip (last 10, newest first) with
 * Undo, the refused-tap message. Used by the STATION app and by `/kds`.
 */
export function KdsBoardView({
  controller,
  canAct,
  showDepartment,
}: {
  controller: KdsBoardController;
  canAct: boolean;
  showDepartment: boolean;
}) {
  const { store, state, act, reload, message, dismissMessage, seen, takeSpare, busy } = controller;
  const lists = useBoardLists(store);
  const meta = useBoardMeta(store);
  const spares = useBoardSpares(store);
  // Stable for the memoised cards: a new ticket changes the grid, not the other cards.
  const onAct = useCallback<OnAct>((ticketId, action, lineIds) => act(ticketId, action, lineIds), [act]);
  const onSeen = useCallback<OnSeen>(ticketId => seen(ticketId), [seen]);
  const onTakeSpare = useCallback<OnTakeSpare>((spareId, ticketId, lineId) => takeSpare(spareId, ticketId, lineId), [takeSpare]);

  if (!meta.loaded) {
    if (state.status === 'error') return <ErrorState message={describeKdsError(state.error)} onRetry={reload} />;
    return <LoadingState label="Loading the tickets…" />;
  }
  const ready = lists.ready.slice(0, READY_STRIP_SIZE);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {message ? (
        <div role="alert" className="flex items-center gap-3 bg-danger-50 px-4 py-3 text-[20px] font-bold text-danger-700">
          <span className="flex-1">{message}</span>
          <button
            type="button"
            onClick={dismissMessage}
            aria-label="Close message"
            className="flex h-14 w-14 items-center justify-center rounded-control [&>svg]:h-7 [&>svg]:w-7"
          >
            <XIcon />
          </button>
        </div>
      ) : null}
      {meta.truncated ? <p className="bg-warning-50 px-4 py-2 text-[18px] font-semibold text-warning-700">{KDS_TEXT.truncated}</p> : null}
      {meta.day === null ? <p className="bg-info-50 px-4 py-2 text-[18px] font-semibold text-info-700">{KDS_TEXT.noDay}</p> : null}
      {spares.length > 0 ? <SparesStrip spares={spares} offsetMs={meta.serverOffsetMs} /> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        <section aria-label="Open tickets" className="min-w-0 flex-1">
          {lists.open.length === 0 ? (
            <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 text-center">
              <p className="text-[28px] font-bold text-ink">{KDS_TEXT.noOpen}</p>
              <p className="text-[18px] text-ink-secondary">{KDS_TEXT.noOpenHint}</p>
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] items-start gap-3">
              {lists.open.map(id => (
                <TicketCard
                  key={id}
                  store={store}
                  id={id}
                  canAct={canAct}
                  showDepartment={showDepartment}
                  onAct={onAct}
                  onSeen={onSeen}
                  onTakeSpare={onTakeSpare}
                  busy={busy.has(id)}
                />
              ))}
            </div>
          )}
        </section>
        <section aria-label="Ready tickets" className="flex shrink-0 flex-col gap-2 lg:w-[300px]">
          <h2 className="text-[22px] font-extrabold text-ink">
            {KDS_TEXT.readyStrip} <span className="text-ink-secondary">({lists.ready.length})</span>
          </h2>
          {ready.length === 0 ? (
            <p className="text-[16px] text-ink-secondary">Tickets marked Ready appear here, with Undo.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {ready.map(id => (
                <ReadyItem key={id} store={store} id={id} canAct={canAct} onAct={onAct} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * POS-5 (pos-5-contract 14.5, PKQ-69): the department's open spares — "Spare: 2 × Chicken Biryani (cancelled
 * #45)" with its age. A NEW line of the same size shows "Use spare" on its card; wasting is not done here.
 */
function SparesStrip({ spares, offsetMs }: { spares: readonly Spare[]; offsetMs: number }) {
  return (
    <section aria-label={KDS_TEXT.sparesTitle} className="flex flex-wrap items-center gap-2 border-b-2 border-info-600 bg-info-50 px-4 py-2" data-testid="spares-strip">
      <h2 className="text-[20px] font-extrabold text-info-700">{KDS_TEXT.sparesTitle}</h2>
      {spares.map(spare => (
        <SpareChip key={spare.id} spare={spare} offsetMs={offsetMs} />
      ))}
    </section>
  );
}

function SpareChip({ spare, offsetMs }: { spare: Spare; offsetMs: number }) {
  const minutes = useMinutesSince(spare.created_at, offsetMs);
  const left = spare.quantity - spare.used;
  const size = spare.size_name.trim().toLowerCase() === 'regular' ? '' : ` ${spare.size_name}`;
  return (
    <span className="rounded-control border-2 border-info-600 bg-canvas px-3 py-1.5 text-[18px] font-bold text-ink" data-testid={`spare-${spare.id}`}>
      Spare: {left} × {spare.item_name}
      {size} (cancelled #{spare.order_number}) <span className="text-[15px] font-semibold text-ink-secondary">· {minutes < 1 ? 'now' : `${minutes} min`}</span>
    </span>
  );
}
