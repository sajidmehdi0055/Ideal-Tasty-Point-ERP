import { useState } from 'react';
import { Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { describePosError, HOLD_TEXT } from '../messages';
import { formatRs } from '../money';
import type { PosDraft } from '../types';
import { cartTotal, type MenuIndex } from './cart';
import { draftItems, draftLines, draftTitle } from './drafts';
import { repeatOrder } from './repeat-order';
import { useAllDrafts, type DraftList } from './use-drafts';

/** What to do with a cart that has lines when a held order comes back (D-9; the brief: ask first). */
export type CartFirst = 'HOLD' | 'CLEAR' | null;

/**
 * The "Hold orders" window (docs/engineering/mahir-1.6-hold-drafts-contract.md 7.3; approved Counter design):
 * this counter's held orders, newest first, each with its title (no number, D-11), items, total at today's
 * prices (`repeatOrder` + `cartTotal`: held prices are never an amount, D-13) and who held it, with "Wapas laayen"
 * and "Hatayen" (asked inside the window first). A holder of `pos.shift.manage` may switch to "Sab counters"
 * (D-14): rows of other counters are read only.
 */
export function HoldOrdersDialog({
  own,
  onRetry,
  counterId,
  canSeeAll,
  index,
  tables,
  cartLines,
  busyId,
  onResume,
  onDiscard,
  onClose,
}: {
  own: DraftList;
  onRetry: () => void;
  counterId: string | null;
  canSeeAll: boolean;
  index: MenuIndex | null;
  tables: readonly { id: string; name: string }[];
  /** Lines in the cart now: resuming asks first to hold or clear them. */
  cartLines: number;
  /** The draft being resumed or removed. */
  busyId: string | null;
  onResume: (draft: PosDraft, cartFirst: CartFirst) => void;
  onDiscard: (draft: PosDraft) => Promise<boolean>;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<'OWN' | 'ALL'>('OWN');
  const all = useAllDrafts(canSeeAll && scope === 'ALL');
  const [ask, setAsk] = useState<{ id: string; kind: 'DISCARD' | 'CART' } | null>(null);
  const list = scope === 'ALL' && canSeeAll ? all.list : own;
  const retry = scope === 'ALL' && canSeeAll ? all.reload : onRetry;

  let body;
  if (list.status === 'error') body = <ErrorState title={HOLD_TEXT.loadError} message={describePosError(list.error)} onRetry={retry} safeNote={false} />;
  else if (list.status !== 'live') body = <LoadingState label="Hold orders khul rahe hain…" rows={3} />;
  else if (list.items.length === 0) body = <p className="py-4 text-center text-[14px] text-ink-secondary">{HOLD_TEXT.empty}</p>;
  else
    body = (
      <ul className="flex flex-col gap-2" aria-label={HOLD_TEXT.title}>
        {list.items.map(draft => {
          const mine = draft.pos_counter_id === counterId;
          const busy = busyId === draft.id;
          const total = index ? formatRs(cartTotal(repeatOrder({ lines: draftLines(draft) }, index).entries, index)) : null;
          return (
            <li key={draft.id} data-testid={`draft-${draft.id}`} className="flex flex-col gap-2 rounded-control border border-line px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-bold text-ink">
                    {scope === 'ALL' ? <span className="mr-1.5 text-ink-secondary">{draft.counter_name} ·</span> : null}
                    {draftTitle(draft, tables)}
                  </div>
                  <div className="truncate text-[13px] text-ink-secondary" title={draftItems(draft)}>
                    {draftItems(draft)}
                  </div>
                  <div className="text-[12px] text-ink-muted">{HOLD_TEXT.heldBy(draft.created_by_name)}</div>
                </div>
                {total ? (
                  <div className="text-right">
                    <b className="block text-[15px] text-ink">{total}</b>
                    <span className="text-[11.5px] text-ink-muted">{HOLD_TEXT.todayPrice}</span>
                  </div>
                ) : null}
                {mine ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() => (cartLines > 0 ? setAsk({ id: draft.id, kind: 'CART' }) : onResume(draft, null))}
                      loading={busy && ask === null}
                      disabled={busyId !== null}
                    >
                      {HOLD_TEXT.resume}
                    </Button>
                    <Button size="sm" variant="danger-text" onClick={() => setAsk({ id: draft.id, kind: 'DISCARD' })} disabled={busyId !== null} aria-label={`${HOLD_TEXT.discard}: ${draftTitle(draft, tables)}`}>
                      {HOLD_TEXT.discard}
                    </Button>
                  </div>
                ) : (
                  <span className="text-[12.5px] font-semibold text-ink-muted">{HOLD_TEXT.otherCounter(draft.counter_name)}</span>
                )}
              </div>
              {mine && ask?.id === draft.id && ask.kind === 'DISCARD' ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-semibold text-danger-700">
                  <span className="min-w-0 flex-1">{HOLD_TEXT.discardAsk}</span>
                  <Button size="xs" variant="secondary" onClick={() => setAsk(null)} disabled={busy}>
                    {HOLD_TEXT.discardNo}
                  </Button>
                  <Button
                    size="xs"
                    variant="danger"
                    loading={busy}
                    onClick={() =>
                      void onDiscard(draft).then(done => {
                        if (done) setAsk(null);
                      })
                    }
                  >
                    {HOLD_TEXT.discardYes}
                  </Button>
                </div>
              ) : null}
              {mine && ask?.id === draft.id && ask.kind === 'CART' ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700">
                  <span className="basis-full">{HOLD_TEXT.cartFull(cartLines)}</span>
                  <Button size="xs" onClick={() => onResume(draft, 'HOLD')} loading={busy} disabled={busyId !== null && !busy}>
                    {HOLD_TEXT.cartHoldFirst}
                  </Button>
                  <Button size="xs" variant="secondary" onClick={() => onResume(draft, 'CLEAR')} disabled={busyId !== null}>
                    {HOLD_TEXT.cartClearFirst}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setAsk(null)} disabled={busyId !== null}>
                    {HOLD_TEXT.cancel}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    );

  return (
    <Modal
      open
      size="medium"
      title={HOLD_TEXT.title}
      onClose={onClose}
      dismissible={busyId === null}
      footer={
        <Button variant="secondary" onClick={onClose} disabled={busyId !== null}>
          {HOLD_TEXT.close}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {canSeeAll ? (
          <div role="tablist" aria-label="Hold orders: counters" className="flex gap-1.5">
            {(['OWN', 'ALL'] as const).map(value => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={scope === value}
                onClick={() => {
                  setScope(value);
                  setAsk(null);
                }}
                className={`min-h-9 rounded-control border px-3 text-[13px] font-bold ${scope === value ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink'}`}
              >
                {value === 'OWN' ? HOLD_TEXT.ownCounter : HOLD_TEXT.allCounters}
              </button>
            ))}
          </div>
        ) : null}
        {body}
      </div>
    </Modal>
  );
}
