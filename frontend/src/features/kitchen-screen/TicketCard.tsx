import { memo } from 'react';
import { CheckIcon } from '../../design-system/icons';
import type { KdsAction, KdsBoardStore } from './board-store';
import { useMinutesSince } from './clock';
import { KDS_TEXT, minutesLabel, orderTypeLabel, ticketDineIn, ticketReference, ticketTitle } from './messages';
import type { KdsTicket } from './types';

type CardLine = NonNullable<KdsTicket['lines']>[number];
import { useBoardMeta, useCardView } from './use-kds-board';

/**
 * One department ticket (pos-2-contract 11.4): token / table very large, the
 * order type, the order number small, "Added items" for a later batch, a
 * timer from `sent_at` on the server clock, red header once late. Lines:
 * quantity × name — Urdu large when present, English below — size (not
 * "Regular"), deal and part, add-ons, instruction in a yellow box ("Remarks: …",
 * Mahir 1.5; the order's kitchen remark in the same box under the header). No prices
 * and no customer data: the ticket type has none (owner O-5).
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

function LineBody({ line }: { line: CardLine }) {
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
      <span className={urduName ? 'text-[20px] font-medium text-ink-secondary' : 'text-[24px] font-bold'}>
        {line.item_name}
        {showSize ? <span className="font-semibold"> · {line.size_name}</span> : null}
      </span>
      {deal ? (
        <span className="text-[18px] font-medium text-ink-secondary">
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

function TicketLine({
  line,
  pending,
  canAct,
  onTap,
  onTakeSpare,
  busy = false,
}: {
  line: CardLine;
  pending: boolean;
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
      <span className="min-w-[3ch] text-[28px] font-extrabold tabular-nums leading-tight" data-testid="line-quantity">
        <span className="text-danger-700 line-through">{line.quantity}</span> → {left} ×
      </span>
    ) : (
      <span className="min-w-[3ch] text-[28px] font-extrabold tabular-nums leading-tight" data-testid="line-quantity">
        {line.quantity} ×
      </span>
    );
  const content = (
    <>
      {quantity}
      <span className="flex min-w-0 flex-1 flex-col">
        <LineBody line={line} />
        {cancelled ? <span className="text-[18px] font-extrabold text-danger-700 no-underline">{KDS_TEXT.cancelled}</span> : null}
        {line.from_spare ? <span className="text-[16px] font-bold text-info-700">{KDS_TEXT.fromSpare}</span> : null}
      </span>
      <span
        aria-hidden="true"
        className={`mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 ${
          ready ? 'border-success-600 bg-success-600 text-on-action' : 'border-line-strong'
        } [&>svg]:h-6 [&>svg]:w-6`}
      >
        {ready ? <CheckIcon /> : null}
      </span>
    </>
  );
  const tone = `${ready ? 'opacity-55' : ''} ${cancelled ? 'line-through opacity-50' : ''} ${pending ? 'animate-pulse motion-reduce:animate-none' : ''}`;
  // POS-5 (5.3): no "Take back" of a Ready whose food became a spare or came from one.
  const tappable = canAct && !cancelled && !(ready && !takeBackAllowed(line));
  const spareButton =
    canAct && onTakeSpare && line.status === 'NEW' && line.spare_available ? (
      <button
        type="button"
        onClick={onTakeSpare}
        disabled={busy}
        className="m-2 min-h-[56px] shrink-0 rounded-control border-2 border-info-600 bg-info-50 px-3 text-[18px] font-extrabold text-info-700 active:opacity-80 disabled:opacity-50"
        aria-label={`${KDS_TEXT.useSpare}: ${lineText(line)}`}
      >
        {KDS_TEXT.useSpare}
      </button>
    ) : null;
  if (!tappable) {
    return (
      <li data-line-id={line.id} data-status={line.status} className="flex items-start">
        <span className={`flex min-h-[56px] flex-1 items-start gap-3 px-3 py-2 ${tone}`}>{content}</span>
        {spareButton}
      </li>
    );
  }
  return (
    <li data-line-id={line.id} data-status={line.status} className="flex items-start">
      <button
        type="button"
        aria-pressed={ready}
        onClick={onTap}
        className={`flex min-h-[56px] min-w-0 flex-1 items-start gap-3 px-3 py-2 text-ink outline-none focus-visible:bg-canvas-hover ${tone}`}
      >
        {content}
      </button>
      {spareButton}
    </li>
  );
}

function TicketCardImpl({
  store,
  id,
  canAct,
  showDepartment,
  onAct,
  onSeen,
  onTakeSpare,
  busy = false,
}: {
  store: KdsBoardStore;
  id: string;
  canAct: boolean;
  showDepartment: boolean;
  onAct: OnAct;
  onSeen?: OnSeen | undefined;
  onTakeSpare?: OnTakeSpare | undefined;
  busy?: boolean;
}) {
  cardRenderCounts.set(id, (cardRenderCounts.get(id) ?? 0) + 1);
  const view = useCardView(store, id);
  const meta = useBoardMeta(store);
  const minutes = useMinutesSince(view?.ticket.sent_at ?? '', meta.serverOffsetMs);
  if (!view) return null;
  const { ticket, pending, pendingLineIds } = view;
  const cancelledTicket = ticket.status === 'CANCELLED';
  const late = minutes >= meta.lateAfterMinutes && !cancelledTicket;
  const title = ticketTitle(ticket);
  const reference = ticketReference(ticket);
  const dineIn = ticketDineIn(ticket);
  // POS-5 (14.5): the red band "Cancelled: 1 × Pizza Large" until "Seen".
  const cancelledLines = (ticket.lines ?? []).filter(line => line.cancelled_quantity > 0 || line.status === 'CANCELLED');
  return (
    <article
      aria-label={`${title}, ${orderTypeLabel(ticket.order_type)}, order ${ticket.order_number}${cancelledTicket ? ', cancelled' : ''}`}
      data-ticket-id={ticket.id}
      data-late={late ? 'true' : 'false'}
      data-pending={pending ? 'true' : 'false'}
      data-cancel-alert={ticket.cancel_alert ? 'true' : 'false'}
      data-status={ticket.status}
      className={`flex flex-col overflow-hidden rounded-card border-2 bg-canvas shadow-card ${
        ticket.cancel_alert ? 'border-danger-solid' : late ? 'border-danger-solid' : 'border-line-strong'
      } ${pending ? 'opacity-80' : ''} ${cancelledTicket ? 'bg-canvas-sunken' : ''}`}
    >
      <header className={`flex flex-col gap-1 px-3 py-2 ${late ? 'bg-danger-solid text-on-action' : 'bg-canvas-sunken text-ink'}`}>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[40px] font-extrabold leading-none tracking-tight">{title}</h3>
          <span className="shrink-0 text-[24px] font-bold tabular-nums" aria-label={`Waiting ${minutesLabel(minutes)}`}>
            {minutesLabel(minutes)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[18px] font-semibold">
          <span>{orderTypeLabel(ticket.order_type)}</span>
          <span className={late ? '' : 'text-ink-secondary'}>#{ticket.order_number}</span>
          {ticket.batch_no > 1 ? (
            <span className={`rounded-control px-2 py-0.5 text-[16px] font-bold ${late ? 'bg-canvas text-danger-700' : 'bg-info-50 text-info-700'}`}>
              {KDS_TEXT.addedItems}
            </span>
          ) : null}
          {showDepartment ? <span className={late ? '' : 'text-ink-secondary'}>{ticket.department_name}</span> : null}
        </div>
        {reference ? (
          <p className={`text-[20px] leading-tight ${ticket.order_type === 'CAR_SERVICE' ? 'font-extrabold' : 'font-semibold'}`} data-testid="ticket-reference">
            {reference}
          </p>
        ) : null}
        {dineIn ? (
          // Mahir 1.4 (D-8, F-12): the waiter and covers.
          <p className="text-[20px] font-semibold leading-tight" data-testid="ticket-dine-in">
            {dineIn}
          </p>
        ) : null}
      </header>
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
        <ul className={`flex flex-1 flex-col divide-y divide-line ${cancelledTicket ? 'opacity-60 grayscale' : ''}`} data-testid="ticket-lines">
          {ticket.lines.map(line => (
            <TicketLine
              key={line.id}
              line={line}
              pending={pendingLineIds.has(line.id)}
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
      ) : (
        <p className="flex-1 px-3 py-4 text-[20px] text-ink-secondary">{KDS_TEXT.loadingLines}</p>
      )}
      {canAct && !cancelledTicket && ticket.status !== 'READY' ? (
        <div className="border-t border-line p-2">
          <button
            type="button"
            onClick={() => onAct(ticket.id, 'READY', null)}
            aria-label={`${KDS_TEXT.ready}: ${title}`}
            className="min-h-[64px] w-full rounded-control bg-success-600 text-[28px] font-extrabold tracking-wide text-on-action active:opacity-80"
          >
            {KDS_TEXT.ready}
          </button>
        </div>
      ) : null}
    </article>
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
