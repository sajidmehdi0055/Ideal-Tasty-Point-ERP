import { useCallback } from 'react';
import { ErrorState, LoadingState } from '../../design-system/components';
import { XIcon } from '../../design-system/icons';
import { describeKdsError, KDS_TEXT } from './messages';
import { ReadyItem, TicketCard, type OnAct } from './TicketCard';
import { useBoardLists, useBoardMeta, type KdsBoardController } from './use-kds-board';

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
  const { store, state, act, reload, message, dismissMessage } = controller;
  const lists = useBoardLists(store);
  const meta = useBoardMeta(store);
  // Stable for the memoised cards: a new ticket changes the grid, not the other cards.
  const onAct = useCallback<OnAct>((ticketId, action, lineIds) => act(ticketId, action, lineIds), [act]);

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
                <TicketCard key={id} store={store} id={id} canAct={canAct} showDepartment={showDepartment} onAct={onAct} />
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
