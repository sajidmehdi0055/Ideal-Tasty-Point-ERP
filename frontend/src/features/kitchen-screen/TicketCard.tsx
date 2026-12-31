import { memo, useState } from 'react';
import { Modal } from '../../design-system/components';
import { formatDateTime, formatTime } from '../../lib/format';
import { ORDER_TYPE_COLOURS } from '../pos/order-types';
import { CheckIcon } from '../../design-system/icons';
import type { KdsAction, KdsBoardStore } from './board-store';
import { useMinutesSince } from './clock';
import { KDS_TEXT, minutesLabel, orderTypeLabel, ticketDineIn, ticketReference, ticketTitle } from './messages';
import { cardLate, lineLate, lineTimeText } from './kds-view';
import type { KdsTicket } from './types';

type CardLine = NonNullable<KdsTicket['lines']>[number];
import { useBoardMeta, useCardView } from './use-kds-board';

/**
 * One department ticket (pos-2-contract 11.4): token / table very large, the
 * order type, the order number small, "Added items" for a later batch, a
 * timer from `sent_at` on the server clock. An item past its preparation time is
 * red; the whole card once every item still to make is (item-preparation-time-contract.md). Lines:
 * quantity × name — Urdu large when present, English below — size (not
 * "Regular"), deal and part, add-ons, instruction in a yellow box ("Remarks: …",
 * Mahir 1.5; the order's kitchen remark in the same box under the header). No prices,
 * phone or address: the ticket type has none (owner O-5); Mahir 2.1 (PKQ-107): customer and cashier name.
 *
 * Subscribes to its own ticket only: an event for another ticket never
 * re-renders this card.
 */

/** The POS-1 Urdu font stack (no font file). duplicate of `URDU_FONT_STACK` in features/pos/setup/shared.tsx, kept local so the kds chunk does not pull POS setup code. */
export const URDU_FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Nastaliq Urdu', 'Noto Naskh Arabic', 'Jameel Noori Nastaleeq', sans-serif";

export type OnAct = (ticketId: string, action: KdsAction, lineIds: readonly string[] | null) => void;
/** POS-5 (14.5): "Seen" of a ticket's cancellations, and "Use spare" on one of its NEW lines. */
export type OnSeen = (ticketId: string) => void;
export type OnTakeSpare = (spareId: string, ticketId: string, lineId: string) => void;

/**
 * POS-5 (20 d): a Ready line is taken back only when the server says so (`takeback_allowed`: its food never
 * became a spare nor came from one, 5.3); lines that are not Ready have nothing to take back and never block Undo.
 */
export function takeBackAllowed(line: CardLine): boolean {
  return line.status !== 'READY' || line.takeback_allowed;
}

function lineText(line: CardLine): string {
  return `${line.item_name}${isRegular(line.size_name) ? '' : ` ${line.size_name}`}`;
}

/** Test seam: counts renders per ticket id (only the changed card re-renders). */
export const cardRenderCounts = new Map<string, number>();

function Urdu({ children, className }: { children: string; className: string }) {
  return (
    <span dir="rtl" lang="ur" className={className} style={{ fontFamily: URDU_FONT_STACK }}>
      {children}
    </span>
  );
}

function isRegular(size: string): boolean {
  return size.trim().toLowerCase() === 'regular';
}

/** Mahir 1.5 (design): the label of a kitchen remark ("Remarks: Kam mirch"). */
const REMARKS_LABEL = 'Remarks';
/** The yellow box of a kitchen remark (a line's own, and the order's at the top of the card). */
const REMARK_BOX = 'mt-1 rounded-control border-2 border-warning-600 bg-warning-50 px-2 py-1 text-[20px] font-bold text-warning-700';

/**
 * CRM-6 (R-4, board "Kitchen"): the allergy the order kept — a red band above the remarks and the items on every
 * department's card (Classic, Compact) and in Recent; white with red text on a late (red) card, so it stands apart.
 */
const ALLERGY_LABEL = 'ALLERGY';
function AllergyBand({ text, onRed = false, className }: { text: string; onRed?: boolean; className: string }) {
  return (
    <p role="alert" data-testid="ticket-allergy" data-on-red={onRed ? 'true' : 'false'} className={`font-extrabold break-words ${onRed ? 'bg-canvas text-danger-700' : 'bg-danger-solid text-on-action'} ${className}`}>
      {ALLERGY_LABEL}: {text}
    </p>
  );
}

/** `onRed`: drawn on the red of a late line, so the second-rank texts are white too. */
function LineBody({ line, onRed = false }: { line: CardLine; onRed?: boolean }) {
  const second = onRed ? '' : 'text-ink-secondary';
  const deal = line.kind === 'DEAL_PART' && (line.deal_name || line.part_label)
    ? [line.deal_name, line.part_label].filter(Boolean).join(' · ')
    : null;
  const showSize = !isRegular(line.size_name);
  const urduName = line.item_name_ur
    ? `${line.item_name_ur}${showSize && line.size_name_ur ? ` · ${line.size_name_ur}` : ''}`
    : null;
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
      {urduName ? <Urdu className="block text-[28px] font-bold leading-snug">{urduName}</Urdu> : null}
      <span className={urduName ? `text-[20px] font-medium ${second}` : 'text-[24px] font-bold'}>
        {line.item_name}
        {showSize ? <span className="font-semibold"> · {line.size_name}</span> : null}
      </span>
      {deal ? (
        <span className={`text-[18px] font-medium ${second}`}>
          {deal}
          {line.deal_name_ur ? <Urdu className="ml-3 inline-block">{line.deal_name_ur}</Urdu> : null}
        </span>
      ) : null}
      {line.addons.map((addon, index) => (
        <span key={`${addon.name}-${index}`} className="text-[20px] font-semibold">
          + {addon.name}
          {addon.name_ur ? <Urdu className="ml-3 inline-block">{addon.name_ur}</Urdu> : null}
        </span>
      ))}
      {line.instruction ? (
        // Mahir 1.5 (F-10, design): "Remarks: Kam mirch" under the line.
        <span className={REMARK_BOX} data-testid="line-remark">
          {REMARKS_LABEL}: {line.instruction}
        </span>
      ) : null}
    </span>
  );
}

/** K-3: the item table's columns — Sr# · Food · Qty · Status. */
const LINE_GRID = 'grid grid-cols-[2.2rem_minmax(0,1fr)_auto_6.5rem] items-start gap-2';

function TicketLine({
  line,
  index,
  pending,
  late,
  onRedCard,
  timeText,
  canAct,
  onTap,
  onTakeSpare,
  busy = false,
}: {
  line: CardLine;
  /** Sr# (from 1). */
  index: number;
  pending: boolean;
  /** The line is still to make and past its time: red. */
  late: boolean;
  /** The whole card is red: a line that is not late keeps the normal ground. */
  onRedCard: boolean;
  /** R-5: "Waqt 5 min", "5 min tha · 3 min upar", "Tayyar". */
  timeText: string | null;
  canAct: boolean;
  onTap: () => void;
  /** POS-5: "Use spare" on a NEW line with an OPEN spare of its size. */
  onTakeSpare?: (() => void) | undefined;
  busy?: boolean;
}) {
  const ready = line.status === 'READY';
  const cancelled = line.status === 'CANCELLED';
  // POS-5 (14.5): a partial cancel reads "2 → 1"; a line fully cancelled is struck with "CANCELLED".
  const left = line.quantity - (line.cancelled_quantity ?? 0);
  const quantity =
    !cancelled && line.cancelled_quantity > 0 ? (
      <span className="text-[24px] font-extrabold tabular-nums leading-tight" data-testid="line-quantity">
        <span className={`${late ? '' : 'text-danger-700'} line-through`}>{line.quantity}</span> → {left} ×
      </span>
    ) : (
      <span className="text-[24px] font-extrabold tabular-nums leading-tight" data-testid="line-quantity">
        {line.quantity} ×
      </span>
    );
  // K-3: the status pill — Processing (blue) / Ready (green); a cancelled line shows CANCELLED.
  const pill = cancelled ? (
    <span className="rounded-full bg-danger-solid px-2 py-1 text-center text-[13px] font-bold text-on-action">{KDS_TEXT.cancelled}</span>
  ) : (
    <span
      className={`flex items-center justify-center gap-1 rounded-full px-2 py-1 text-center text-[13px] font-bold ${
        late ? 'bg-canvas text-danger-700' : ready ? 'bg-success-600 text-on-action' : 'bg-info-600 text-on-action'
      } [&>svg]:h-4 [&>svg]:w-4`}
      data-testid="line-status"
    >
      {ready ? <CheckIcon /> : null}
      {ready ? KDS_TEXT.lineReady : KDS_TEXT.processing}
    </span>
  );
  const content = (
    <span className={`${LINE_GRID} w-full`}>
      <span className={`pt-1 text-[15px] font-semibold tabular-nums ${late ? '' : 'text-ink-secondary'}`}>{index}</span>
      <span className={`flex min-w-0 flex-col ${ready ? 'line-through decoration-2' : ''}`}>
        <LineBody line={line} onRed={late} />
        {cancelled ? <span className="text-[16px] font-extrabold text-danger-700 no-underline">{KDS_TEXT.cancelled}</span> : null}
        {line.from_spare ? <span className="text-[15px] font-bold text-info-700">{KDS_TEXT.fromSpare}</span> : null}
      </span>
      {quantity}
      {pill}
      {timeText ? (
        // Its own row over the whole card: the Food column is too narrow for it on five cards in a row.
        <span className="col-span-full whitespace-nowrap text-[15px] font-bold leading-tight tabular-nums" data-testid="line-time">
          {timeText}
        </span>
      ) : null}
    </span>
  );
  const tone = `${ready ? 'opacity-60' : ''} ${cancelled ? 'line-through opacity-50' : ''} ${pending ? 'animate-pulse motion-reduce:animate-none' : ''}`;
  // POS-5 (5.3): no "Take back" of a Ready whose food became a spare or came from one.
  const tappable = canAct && !cancelled && !(ready && !takeBackAllowed(line));
  const spareButton =
    canAct && onTakeSpare && line.status === 'NEW' && line.spare_available ? (
      <button
        type="button"
        onClick={onTakeSpare}
        disabled={busy}
        className="mx-2 mb-2 min-h-[48px] rounded-control border-2 border-info-600 bg-info-50 px-3 text-[17px] font-extrabold text-info-700 active:opacity-80 disabled:opacity-50"
        aria-label={`${KDS_TEXT.useSpare}: ${lineText(line)}`}
      >
        {KDS_TEXT.useSpare}
      </button>
    ) : null;
  return (
    <li
      data-line-id={line.id}
      data-status={line.status}
      data-late={late ? 'true' : 'false'}
      className={`flex flex-col ${late ? 'bg-danger-solid text-on-action' : onRedCard ? 'bg-canvas text-ink' : ''}`}
    >
      {tappable ? (
        // The whole row is the button (a large target for the cook); the pill shows its state.
        <button
          type="button"
          aria-pressed={ready}
          onClick={onTap}
          className={`flex min-h-[52px] w-full px-2 py-2 text-start outline-none ${
            late ? 'focus-visible:bg-danger-solid-hover' : 'text-ink focus-visible:bg-canvas-hover'
          } ${tone}`}
        >
          {content}
        </button>
      ) : (
        <span className={`flex min-h-[52px] px-2 py-2 ${tone}`}>{content}</span>
      )}
      {spareButton}
    </li>
  );
}

function hhmm(iso: string | null): string {
  return iso ? formatTime(iso) : '—';
}

function TicketCardImpl({
  store,
  id,
  canAct,
  showDepartment,
  compact = false,
  onAct,
  onSeen,
  onTakeSpare,
  busy = false,
}: {
  store: KdsBoardStore;
  id: string;
  canAct: boolean;
  showDepartment: boolean;
  /** K-1: Compact cards are only as tall as their items; Classic cards have a minimum height. */
  compact?: boolean;
  onAct: OnAct;
  onSeen?: OnSeen | undefined;
  onTakeSpare?: OnTakeSpare | undefined;
  busy?: boolean;
}) {
  cardRenderCounts.set(id, (cardRenderCounts.get(id) ?? 0) + 1);
  const view = useCardView(store, id);
  const meta = useBoardMeta(store);
  const minutes = useMinutesSince(view?.ticket.sent_at ?? '', meta.serverOffsetMs);
  const [popup, setPopup] = useState<'history' | 'items' | null>(null);
  if (!view) return null;
  const { ticket, pending, pendingLineIds } = view;
  const cancelledTicket = ticket.status === 'CANCELLED';
  const late = cardLate(ticket, minutes, meta.lateAfterMinutes);
  const title = ticketTitle(ticket);
  const reference = ticketReference(ticket);
  const dineIn = ticketDineIn(ticket);
  const lines = ticket.lines ?? [];
  const readyCount = lines.filter(line => line.status === 'READY').length;
  // POS-5 (14.5): the red band "Cancelled: 1 × Pizza Large" until "Seen".
  const cancelledLines = lines.filter(line => line.cancelled_quantity > 0 || line.status === 'CANCELLED');
  const typeText = `${orderTypeLabel(ticket.order_type)}${ticket.table_name && !title.startsWith('Table') ? ` · ${ticket.table_name}` : ''}`;
  return (
    <article
      aria-label={`${title}, ${orderTypeLabel(ticket.order_type)}, order ${ticket.order_number}${cancelledTicket ? ', cancelled' : ''}`}
      data-ticket-id={ticket.id}
      data-late={late ? 'true' : 'false'}
      data-pending={pending ? 'true' : 'false'}
      data-cancel-alert={ticket.cancel_alert ? 'true' : 'false'}
      data-status={ticket.status}
      className={`flex flex-col overflow-hidden rounded-card shadow-card ${late ? 'border-[3px] bg-danger-solid' : 'border-2 bg-canvas'} ${
        ticket.cancel_alert || late ? 'border-danger-solid' : 'border-line-strong'
      } ${compact ? '' : 'min-h-[300px]'} ${pending ? 'opacity-80' : ''} ${cancelledTicket ? 'bg-canvas-sunken' : ''}`}
    >
      {/* K-3: the header in the order type's colour; on a late card it is red and the timer white. */}
      <header className={`flex items-center gap-2 px-3 py-1.5 text-on-action ${late ? 'bg-danger-solid' : ORDER_TYPE_COLOURS[ticket.order_type]}`}>
        <h3 className="min-w-0 flex-1 truncate text-[30px] font-extrabold leading-tight tracking-tight">{title}</h3>
        <span
          className={`shrink-0 rounded-control px-2 text-[20px] font-bold tabular-nums ${late ? 'bg-canvas text-danger-700' : 'bg-black/15'}`}
          aria-label={`Waiting ${minutesLabel(minutes)}`}
        >
          {minutesLabel(minutes)}
        </span>
      </header>
      <div className="flex flex-col gap-0.5 bg-canvas-sunken px-3 py-1.5 text-[15px] text-ink">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <span className="font-semibold">{typeText}</span>
          <span className="text-ink-secondary">#{ticket.order_number}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3">
          <span>
            {KDS_TEXT.sentAt}: <span className="font-semibold tabular-nums">{hhmm(ticket.sent_at)}</span>
          </span>
          {ticket.batch_no > 1 ? <span className="rounded-control bg-info-50 px-2 text-[14px] font-bold text-info-700">{KDS_TEXT.addedItems}</span> : null}
          {showDepartment ? <span className="text-ink-secondary">{ticket.department_name}</span> : null}
        </div>
        {/* Mahir 2.1 (PKQ-107): the customer and the cashier who took the order. */}
        <div className="flex flex-wrap items-center gap-x-3" data-testid="ticket-names">
          {ticket.customer_name ? (
            <span className="min-w-0 truncate">
              <b>{KDS_TEXT.customer}:</b> {ticket.customer_name}
            </span>
          ) : null}
          <span className="min-w-0 truncate">
            <b>{KDS_TEXT.punchedBy}:</b> {ticket.taken_by_name}
          </span>
        </div>
        {reference ? (
          <p className={`text-[17px] leading-tight ${ticket.order_type === 'CAR_SERVICE' ? 'font-extrabold' : 'font-semibold'}`} data-testid="ticket-reference">
            {reference}
          </p>
        ) : null}
        {dineIn ? (
          // Mahir 1.4 (D-8, F-12): the waiter and covers.
          <p className="text-[17px] font-semibold leading-tight" data-testid="ticket-dine-in">
            {dineIn}
          </p>
        ) : null}
      </div>
      {ticket.customer_allergy ? <AllergyBand text={ticket.customer_allergy} onRed={late} className="px-3 py-1.5 text-[22px] leading-tight" /> : null}
      {ticket.kitchen_remark ? (
        // Mahir 1.5 (D-6, F-10): the order's kitchen remark on every ticket of the order (never the bill remark).
        <p className={`${REMARK_BOX} mx-2`} data-testid="ticket-kitchen-remark">
          {REMARKS_LABEL}: {ticket.kitchen_remark}
        </p>
      ) : null}
      {ticket.cancel_alert ? (
        <div role="alert" className="flex items-center gap-2 bg-danger-solid px-3 py-2 text-on-action" data-testid="cancel-band">
          <span className="min-w-0 flex-1 text-[20px] font-extrabold leading-tight">
            {cancelledTicket ? 'ORDER CANCELLED' : 'Cancelled'}: {cancelledLines.map(line => `${line.status === 'CANCELLED' ? line.quantity : line.cancelled_quantity} × ${lineText(line)}`).join(', ')}
          </span>
          {canAct && onSeen ? (
            <button
              type="button"
              onClick={() => onSeen(ticket.id)}
              disabled={busy}
              aria-label={`${KDS_TEXT.seen}: ${title}`}
              className="min-h-[56px] min-w-[96px] shrink-0 rounded-control bg-canvas px-3 text-[24px] font-extrabold text-danger-700 active:opacity-80 disabled:opacity-60"
            >
              {KDS_TEXT.seen}
            </button>
          ) : null}
        </div>
      ) : null}
      {ticket.lines ? (
        <>
          <div aria-hidden="true" className={`${LINE_GRID} border-b border-line bg-canvas-muted px-2 py-1 text-[13px] font-bold text-ink-secondary`}>
            <span>Sr#</span>
            <span>Food</span>
            <span>Qty</span>
            <span className="text-center">Status</span>
          </div>
          <ul className={`flex flex-col divide-y divide-line ${cancelledTicket ? 'opacity-60 grayscale' : ''}`} data-testid="ticket-lines">
            {ticket.lines.map((line, index) => (
              <TicketLine
                key={line.id}
                line={line}
                index={index + 1}
                pending={pendingLineIds.has(line.id)}
                late={lineLate(line, minutes, meta.lateAfterMinutes)}
                onRedCard={late}
                timeText={lineTimeText(line, minutes, meta.lateAfterMinutes)}
                canAct={canAct && !cancelledTicket}
                busy={busy}
                onTakeSpare={line.spare_available && onTakeSpare ? () => onTakeSpare(line.spare_available!, ticket.id, line.id) : undefined}
                onTap={() => {
                  // A line whose own action is still on its way ignores taps: a double tap never sends Ready and then take back.
                  if (pendingLineIds.has(line.id)) return;
                  onAct(ticket.id, line.status === 'READY' ? 'RECALL' : 'READY', [line.id]);
                }}
              />
            ))}
          </ul>
        </>
      ) : (
        <p className={`px-3 py-4 text-[20px] ${late ? 'text-on-action' : 'text-ink-secondary'}`}>{KDS_TEXT.loadingLines}</p>
      )}
      <span className="flex-1" />
      {/* K-4: Prepared (whole-ticket Ready) · History · Items. */}
      <div className="flex items-center gap-2 border-t border-line p-2">
        {canAct && !cancelledTicket && ticket.status !== 'READY' ? (
          <button
            type="button"
            onClick={() => onAct(ticket.id, 'READY', null)}
            aria-label={`${KDS_TEXT.prepared}: ${title}`}
            className={`min-h-[56px] flex-1 rounded-full bg-danger-solid px-3 text-[20px] font-extrabold text-on-action active:opacity-80 ${late ? 'border-2 border-on-action' : ''}`}
          >
            {KDS_TEXT.prepared} <span className="tabular-nums">🔔 {readyCount}</span>
          </button>
        ) : (
          <span className="flex-1" />
        )}
        <button
          type="button"
          onClick={() => setPopup('history')}
          aria-label={`${KDS_TEXT.history}: ${title}`}
          className={`min-h-[48px] px-2 text-[16px] font-semibold ${late ? 'text-on-action' : 'text-info-700'}`}
        >
          {KDS_TEXT.history}
        </button>
        <button
          type="button"
          onClick={() => setPopup('items')}
          aria-label={`${KDS_TEXT.items}: ${title}`}
          className={`min-h-[48px] px-2 text-[16px] font-semibold ${late ? 'text-on-action' : 'text-info-700'}`}
        >
          {KDS_TEXT.items}
        </button>
      </div>
      {popup === 'history' ? <HistoryPopup ticket={ticket} title={title} onClose={() => setPopup(null)} /> : null}
      {popup === 'items' ? <ItemsPopup ticket={ticket} title={title} onClose={() => setPopup(null)} /> : null}
    </article>
  );
}

function lineStatusText(line: CardLine): string {
  return line.status === 'READY' ? KDS_TEXT.lineReady : line.status === 'CANCELLED' ? KDS_TEXT.cancelled : KDS_TEXT.processing;
}

/** K-4: the ticket's times (no new data: sent, batch, Ready, each line's state). */
function HistoryPopup({ ticket, title, onClose }: { ticket: KdsTicket; title: string; onClose: () => void }) {
  return (
    <Modal open title={`${KDS_TEXT.history}: ${title}`} onClose={onClose} size="medium">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[17px]" data-testid="ticket-history">
        <dt className="font-semibold">Order</dt>
        <dd>#{ticket.order_number}</dd>
        <dt className="font-semibold">Sent</dt>
        <dd className="tabular-nums">{formatDateTime(ticket.sent_at)}</dd>
        <dt className="font-semibold">Batch</dt>
        <dd>{ticket.batch_no > 1 ? `${ticket.batch_no} (${KDS_TEXT.addedItems})` : '1'}</dd>
        <dt className="font-semibold">Ready</dt>
        <dd className="tabular-nums">{ticket.ready_at ? formatDateTime(ticket.ready_at) : '—'}</dd>
      </dl>
      <ul className="mt-3 flex flex-col gap-1 text-[16px]">
        {(ticket.lines ?? []).map(line => (
          <li key={line.id} className="flex justify-between gap-3">
            <span>
              {line.quantity} × {lineText(line)}
            </span>
            <span className="font-semibold">{lineStatusText(line)}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** K-4: the ticket's items in large text, for reading at the pass (read-only; no printing). */
function ItemsPopup({ ticket, title, onClose }: { ticket: KdsTicket; title: string; onClose: () => void }) {
  return (
    <Modal open title={`${KDS_TEXT.items}: ${title}`} onClose={onClose} size="medium">
      <ul className="flex flex-col divide-y divide-line" data-testid="ticket-items">
        {(ticket.lines ?? []).map(line => (
          <li key={line.id} className={`flex items-start gap-3 py-2 ${line.status === 'CANCELLED' ? 'line-through opacity-50' : ''}`}>
            <span className="text-[26px] font-extrabold tabular-nums">{line.quantity - (line.cancelled_quantity ?? 0)} ×</span>
            <LineBody line={line} />
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export const TicketCard = memo(TicketCardImpl);

function ReadyItemImpl({ store, id, canAct, onAct }: { store: KdsBoardStore; id: string; canAct: boolean; onAct: OnAct }) {
  const view = useCardView(store, id);
  if (!view) return null;
  const { ticket, pending } = view;
  const title = ticketTitle(ticket);
  const count = ticket.lines?.filter(line => line.status !== 'CANCELLED').length ?? null;
  // POS-5 (5.3): no Undo when a Ready of the ticket is tied to a spare (the server refuses it).
  const undo = canAct && (ticket.lines ?? []).every(takeBackAllowed);
  return (
    <li
      data-ticket-id={ticket.id}
      data-pending={pending ? 'true' : 'false'}
      className={`flex items-center gap-2 rounded-card border border-line bg-canvas px-3 py-2 ${pending ? 'opacity-70' : ''}`}
    >
      <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-600 text-on-action [&>svg]:h-5 [&>svg]:w-5">
        <CheckIcon />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[22px] font-extrabold leading-tight">{title}</span>
        <span className="text-[15px] text-ink-secondary">
          #{ticket.order_number}
          {count !== null ? ` · ${count} ${count === 1 ? 'item' : 'items'}` : ''}
        </span>
        {ticket.customer_allergy ? <AllergyBand text={ticket.customer_allergy} className="mt-0.5 self-start rounded-control px-2 text-[15px]" /> : null}
      </span>
      {undo ? (
        <button
          type="button"
          onClick={() => onAct(ticket.id, 'RECALL', null)}
          aria-label={`${KDS_TEXT.undo}: ${title}`}
          className="min-h-[56px] min-w-[88px] rounded-control border-2 border-line-strong bg-canvas px-3 text-[20px] font-bold text-ink active:bg-canvas-hover"
        >
          {KDS_TEXT.undo}
        </button>
      ) : null}
    </li>
  );
}

export const ReadyItem = memo(ReadyItemImpl);
