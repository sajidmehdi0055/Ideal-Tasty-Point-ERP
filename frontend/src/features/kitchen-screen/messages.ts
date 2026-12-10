import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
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
  ready: 'READY',
  undo: 'Undo',
  addedItems: 'Added items',
  truncated: 'More than 500 open tickets: the oldest 500 are shown. Mark some Ready to see the rest.',
  holdToSignOut: 'Hold for 2 seconds to sign out',
  signingOut: 'Keep holding to sign out…',
  loadingLines: 'Loading the items…',
  noDay: 'No business day is open. Tickets appear once the counter starts the day.',
  soundOn: 'Sound on',
  soundOff: 'Sound off',
} as const;

const ORDER_TYPE_LABELS: Record<KdsTicket['order_type'], string> = {
  DINE_IN: 'Dine-in',
  TAKEAWAY: 'Takeaway',
  DELIVERY: 'Delivery',
};

export function orderTypeLabel(type: KdsTicket['order_type']): string {
  return ORDER_TYPE_LABELS[type] ?? type;
}

/**
 * The card's big title (contract 7.3, 11.4): "Token 23" (takeaway),
 * "Delivery 17" (delivery, with its token), "Table T4" (dine-in).
 */
export function ticketTitle(ticket: Pick<KdsTicket, 'order_type' | 'token_no' | 'table_name' | 'order_number'>): string {
  if (ticket.order_type === 'DINE_IN') return ticket.table_name ? `Table ${ticket.table_name}` : 'Dine-in';
  const token = ticket.token_no ?? '—';
  return ticket.order_type === 'DELIVERY' ? `Delivery ${token}` : `Token ${token}`;
}

export function minutesLabel(minutes: number): string {
  return minutes < 1 ? 'now' : `${minutes} min`;
}

function codeSuffix(error: ApiError): string {
  return `(${error.status} · ${error.code})`;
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
    default:
      return `${error.message} ${suffix}`;
  }
}
