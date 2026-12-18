import { ApiError, codeSuffix } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { dineInText, hasTable, ORDER_TYPE_LABELS, orderHandle, referenceText } from '../pos/order-types';
import type { KdsTicket } from './types';

/**
 * Texts of the department screen (pos-2-contract 11.4, 11.6). Messages are
 * short: a cook reads them from a distance. The "(status · CODE)" suffix is
 * kept for support, as on the other screens.
 */

export const KDS_TEXT = {
  notConnected: 'NOT CONNECTED — new orders will not appear. Check the network.',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  tapToStart: 'Tap to start',
  tapToStartHint: 'Switches the sound on for new orders and fills the screen.',
  neverSleep:
    'Set this device never to sleep and never to lock: on the restaurant network the screen cannot keep itself awake.',
  noOpen: 'No open tickets',
  noOpenHint: 'New orders appear here by themselves.',
  readyStrip: 'Ready',
  undo: 'Undo',
  addedItems: 'Added items',
  truncated: 'More than 500 open tickets: the oldest 500 are shown. Mark some Ready to see the rest.',
  holdToSignOut: 'Hold for 2 seconds to sign out',
  signingOut: 'Keep holding to sign out…',
  loadingLines: 'Loading the items…',
  noDay: 'No business day is open. Tickets appear once the counter starts the day.',
  soundOn: 'Sound on',
  soundOff: 'Sound off',
  // POS-5 (pos-5-contract 14.5).
  seen: 'SEEN',
  cancelled: 'CANCELLED',
  useSpare: 'Use spare',
  fromSpare: 'from spare',
  sparesTitle: 'Spares',
  // Mahir 2.1 (mahir-2.1-kds-cards-contract.md).
  prepared: 'Prepared',
  history: 'History',
  items: 'Items',
  recent: 'Recent',
  classic: 'Classic',
  compact: 'Compact',
  allOrders: 'All orders',
  tokenSearch: 'Token no.',
  tokenSearchHint: 'Token, table or order no.',
  itemTotals: 'Kul items',
  itemTotalsEmpty: 'Nothing left to make.',
  noneInList: 'No tickets in this list.',
  processing: 'Processing',
  lineReady: 'Ready',
  recentTitle: 'Recent (ready)',
  noRecent: 'No ready tickets yet.',
  sentAt: 'OT',
  customer: 'Cust',
  punchedBy: 'Punched',
} as const;

export function orderTypeLabel(type: KdsTicket['order_type']): string {
  return ORDER_TYPE_LABELS[type] ?? type;
}

/**
 * The card's big title (contract 7.3, 11.4): "Token 23" (takeaway),
 * "Delivery 17" (delivery, with its token), "Table T4" (dine-in); Mahir 1.3
 * (F-11): "Market Delivery 23", "Car Service 23"; Mahir 1.4 (F-12): a dine-in
 * order without a table "Dine-in 23" (its token).
 */
export function ticketTitle(ticket: Pick<KdsTicket, 'order_type' | 'token_no' | 'table_name' | 'order_number'>): string {
  if (hasTable(ticket)) return orderHandle(ticket); // the shared handle: a table named "Table 3" is not "Table Table 3"
  const token = ticket.token_no ?? '—';
  return ticket.order_type === 'TAKEAWAY' ? `Token ${token}` : `${orderTypeLabel(ticket.order_type)} ${token}`;
}

/** Mahir 1.4 (D-8, F-12): "Waiter: Ali · Covers: 4" under the title, or null. */
export function ticketDineIn(ticket: Pick<KdsTicket, 'waiter_name' | 'covers'>): string | null {
  return dineInText(ticket.waiter_name, ticket.covers);
}

/** Mahir 1.3 (8.3): the line under the title ("Ref: 45", "Car no.: LEA-1234"), or null. */
export function ticketReference(ticket: Pick<KdsTicket, 'order_type' | 'order_reference'>): string | null {
  return referenceText(ticket.order_type, ticket.order_reference);
}

export function minutesLabel(minutes: number): string {
  return minutes < 1 ? 'now' : `${minutes} min`;
}

/** One message for a failed board read, ticket read, Ready or take back. */
export function describeKdsError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Tap again.';
  const suffix = codeSuffix(error);
  switch (error.code) {
    case 'NETWORK_ERROR':
      return 'No connection to the server: not saved. Tap again when the screen shows Live.';
    case 'ORDER_DONE':
      return `This order was already handed over; it can no longer change. ${suffix}`;
    case 'KDS_TICKET_NOT_FOUND':
      return `This ticket is no longer on this screen. ${suffix}`;
    case 'KDS_RATE_LIMITED':
      return `Too many taps at once. Wait a second, then tap again. ${suffix}`;
    case 'STATION_NOT_ALLOWED':
      return `This screen may only show its own department. ${suffix}`;
    case 'VALIDATION_ERROR':
      return `The screen sent something the server did not accept. Read the board again. ${suffix}`;
    case 'FORBIDDEN':
      return `${NO_PERMISSION_MESSAGE} ${suffix}`;
    // POS-5 (pos-5-contract 6.12, 6.13).
    case 'READY_TAKEBACK_SPARE_EXISTS':
      return `This Ready cannot be taken back: its food became a spare, or came from one. ${suffix}`;
    case 'SPARE_NOT_OPEN':
      return `This spare was already used or wasted (on another screen). ${suffix}`;
    case 'SPARE_NOT_FOUND':
      return `This spare is no longer on this screen. ${suffix}`;
    case 'SPARE_TOO_SMALL':
      return `The spare is smaller than this item${typeof error.details?.left === 'number' ? ` (only ${error.details.left} left)` : ''}. ${suffix}`;
    case 'SPARE_NOT_SUITABLE':
      return `This spare is not the same item and size (or the item is already Ready). ${suffix}`;
    default:
      return `${error.message} ${suffix}`;
  }
}
