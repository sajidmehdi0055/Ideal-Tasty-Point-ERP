import { useCallback, useMemo, useState } from 'react';
import { ErrorState, LoadingState } from '../../design-system/components';
import { XIcon } from '../../design-system/icons';
import { ORDER_TYPE_COLOURS, ORDER_TYPE_TEXT_COLOURS } from '../pos/order-types';
import { describeKdsError, KDS_TEXT, orderTypeLabel } from './messages';
import { useMinutesSince } from './clock';
import { fitsTab, fitsToken, itemTotals, KDS_TABS, readViewMode, saveViewMode, type KdsTab, type KdsViewMode } from './kds-view';
import { ReadyItem, TicketCard, URDU_FONT_STACK, type OnAct, type OnSeen, type OnTakeSpare } from './TicketCard';
import type { KdsBoardStore } from './board-store';
import type { KdsTicket, Spare } from './types';
import { useBoardLists, useBoardMeta, useBoardSpares, useBoardVersion, type KdsBoardController } from './use-kds-board';

/** The Ready strip shows the last ten tickets made Ready (contract 11.4). */
export const READY_STRIP_SIZE = 10;

/**
 * The department board (pos-2-contract 11.4; Mahir 2.1, mahir-2.1-kds-cards-contract.md): order-type tabs with
 * counts, Classic / Compact, Recent, the token box (K-1); the "Kul items" panel and the Ready strip with Undo (K-2);
 * open tickets oldest first in a wrapping grid (K-6), or the ready tickets in Recent mode (K-5); the refused-tap
 * message. Used by the STATION app and by `/kds`.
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
  const [tab, setTab] = useState<KdsTab>('ALL');
  const [token, setToken] = useState('');
  const [recent, setRecent] = useState(false);
  const [mode, setMode] = useState<KdsViewMode>(readViewMode);
  // Stable for the memoised cards: a new ticket changes the grid, not the other cards.
  const onAct = useCallback<OnAct>((ticketId, action, lineIds) => act(ticketId, action, lineIds), [act]);
  const onSeen = useCallback<OnSeen>(ticketId => seen(ticketId), [seen]);
  const onTakeSpare = useCallback<OnTakeSpare>((spareId, ticketId, lineId) => takeSpare(spareId, ticketId, lineId), [takeSpare]);

  // Type, token, table and order number never change on a ticket: the id lists are enough to filter.
  const source = recent ? lists.ready : lists.open;
  const shown = useMemo(
    () =>
      source.filter(id => {
        const ticket = store.getView(id)?.ticket;
        return !!ticket && fitsTab(ticket, tab) && fitsToken(ticket, token);
      }),
    [source, store, tab, token],
  );
  const counts = useMemo(() => {
    const result = new Map<KdsTab, number>();
    for (const id of source) {
      const ticket = store.getView(id)?.ticket;
      if (!ticket) continue;
      result.set('ALL', (result.get('ALL') ?? 0) + 1);
      result.set(ticket.order_type, (result.get(ticket.order_type) ?? 0) + 1);
    }
    return result;
  }, [source, store]);

  if (!meta.loaded) {
    if (state.status === 'error') return <ErrorState message={describeKdsError(state.error)} onRetry={reload} />;
    return <LoadingState label="Loading the tickets…" />;
  }
  const ready = lists.ready.slice(0, READY_STRIP_SIZE);
  const filtered = tab !== 'ALL' || token.trim() !== '';
  const pickMode = (next: KdsViewMode) => {
    setMode(next);
    saveViewMode(next);
  };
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pt-3" data-testid="kds-toolbar">
        <div role="group" aria-label="Order type" className="flex flex-wrap overflow-hidden rounded-control">
          {KDS_TABS.map(key => {
            const active = key === tab;
            const colour = key === 'ALL' ? 'bg-action text-on-action' : `${ORDER_TYPE_COLOURS[key]} ${ORDER_TYPE_TEXT_COLOURS[key]}`;
            const label = key === 'ALL' ? KDS_TEXT.allOrders : orderTypeLabel(key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(key)}
                className={`min-h-[48px] min-w-[104px] px-3 text-[17px] font-semibold ${colour} ${
                  active ? 'shadow-[inset_0_-5px_0_rgba(0,0,0,0.35)]' : 'opacity-85'
                }`}
              >
                {label} <span className="tabular-nums">({counts.get(key) ?? 0})</span>
              </button>
            );
          })}
        </div>
        <span className="flex-1" />
        <div role="group" aria-label="Card size" className="flex overflow-hidden rounded-control border border-ink">
          {(['classic', 'compact'] as const).map(key => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => pickMode(key)}
              className={`min-h-[44px] px-3 text-[16px] font-semibold ${mode === key ? 'bg-ink text-canvas' : 'bg-canvas text-ink'}`}
            >
              {key === 'classic' ? KDS_TEXT.classic : KDS_TEXT.compact}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={recent}
          onClick={() => setRecent(on => !on)}
          className={`min-h-[44px] rounded-control px-4 text-[16px] font-semibold ${recent ? 'bg-success-600 text-on-action' : 'bg-ink-secondary text-canvas'}`}
        >
          ⟲ {KDS_TEXT.recent}
        </button>
        <input
          type="search"
          inputMode="numeric"
          aria-label={KDS_TEXT.tokenSearch}
          placeholder={KDS_TEXT.tokenSearchHint}
          value={token}
          onChange={event => setToken(event.target.value)}
          className="h-[44px] w-[240px] max-w-full rounded-control border-2 border-line-strong bg-canvas px-3 text-[17px] text-ink outline-none focus:border-primary-500"
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        <aside className="flex shrink-0 flex-col gap-3 lg:w-[270px]">
          <ItemTotals store={store} openIds={lists.open} />
          <section aria-label="Ready tickets" className="flex flex-col gap-2">
            <h2 className="text-[20px] font-extrabold text-ink">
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
        </aside>
        <section aria-label={recent ? KDS_TEXT.recentTitle : 'Open tickets'} className="min-w-0 flex-1">
          {shown.length === 0 ? (
            <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 text-center">
              <p className="text-[28px] font-bold text-ink">{filtered ? KDS_TEXT.noneInList : recent ? KDS_TEXT.noRecent : KDS_TEXT.noOpen}</p>
              {filtered || recent ? null : <p className="text-[18px] text-ink-secondary">{KDS_TEXT.noOpenHint}</p>}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] items-start gap-3 2xl:grid-cols-5">
              {shown.map(id => (
                <TicketCard
                  key={id}
                  store={store}
                  id={id}
                  canAct={canAct}
                  showDepartment={showDepartment}
                  compact={mode === 'compact'}
                  onAct={onAct}
                  onSeen={onSeen}
                  onTakeSpare={onTakeSpare}
                  busy={busy.has(id)}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** K-2: "Kul items" — what is still to make on this board (every type, not only the chosen tab). */
function ItemTotals({ store, openIds }: { store: KdsBoardStore; openIds: readonly string[] }) {
  const version = useBoardVersion(store);
  const totals = useMemo(() => {
    const tickets: KdsTicket[] = [];
    for (const id of openIds) {
      const ticket = store.getView(id)?.ticket;
      if (ticket) tickets.push(ticket);
    }
    return itemTotals(tickets);
    // `version` changes with every ticket change (a line made Ready, a cancellation).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openIds, store, version]);
  return (
    <section aria-label={KDS_TEXT.itemTotals} className="overflow-hidden rounded-card border border-line bg-canvas" data-testid="item-totals">
      <h2 className="bg-ink px-3 py-2 text-center text-[18px] font-bold text-canvas">{KDS_TEXT.itemTotals}</h2>
      {totals.length === 0 ? (
        <p className="px-3 py-2 text-[16px] text-ink-secondary">{KDS_TEXT.itemTotalsEmpty}</p>
      ) : (
        <ul className="divide-y divide-line">
          {totals.map(total => (
            <li key={total.key} className="flex items-center justify-between gap-2 px-3 py-1.5" data-testid="item-total">
              <span className="flex min-w-0 flex-col">
                {total.name_ur ? (
                  <span dir="rtl" lang="ur" className="text-[18px] font-semibold" style={{ fontFamily: URDU_FONT_STACK }}>
                    {total.name_ur}
                  </span>
                ) : null}
                <span className={total.name_ur ? 'text-[14px] text-ink-secondary' : 'text-[17px] font-semibold'}>{total.name}</span>
              </span>
              <b className="shrink-0 text-[20px] tabular-nums">× {total.quantity}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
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
