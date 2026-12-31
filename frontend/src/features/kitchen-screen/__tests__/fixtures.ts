import type { CurrentUser } from '../../../lib/auth-types';
import type { LiveEvent } from '../../../lib/live';
import { fakeUser } from '../../../test/auth';
import type { KdsBoard, KdsTicket } from '../types';

/**
 * Typed fixtures of the department screen (pos-2-contract 6.2, 6.11) — they
 * satisfy the contract's types, so a change of shape breaks them at compile
 * time. Test-only: nothing fake is in the bundle (contract 14).
 */

export const SERVER_TIME = '2026-12-13T12:00:00.000Z';
/** The department of the shared `fakeUser('STATION')` (src/test/auth.tsx). */
export const PIZZA = { id: 'd1', name: 'Pizza' };
export const DRINKS = { id: 'dep-drinks', name: 'Cold drinks' };

/** A ticket line with the POS-5 fields (nothing cancelled, no spare). */
export type KdsCardLine = NonNullable<KdsTicket['lines']>[number];

export function kdsLine(overrides: Partial<KdsCardLine> = {}): KdsCardLine {
  return {
    id: 'line-1',
    kind: 'ITEM',
    item_name: 'Chicken Tikka Pizza',
    item_name_ur: 'چکن تکہ پیزا',
    size_name: 'Medium',
    size_name_ur: 'درمیانہ',
    quantity: 2,
    deal_name: null,
    deal_name_ur: null,
    part_label: null,
    addons: [{ name: 'Extra cheese', name_ur: 'اضافی پنیر' }],
    instruction: 'No onion',
    status: 'NEW',
    cancelled_quantity: 0,
    spare_available: null,
    from_spare: false,
    prep_minutes: null,
    // The server's answer (pos-5-contract 20 d): a plain Ready may be taken back; a NEW line has nothing to take back.
    takeback_allowed: (overrides.status ?? 'NEW') === 'READY' && !overrides.from_spare && !((overrides.cancelled_quantity ?? 0) > 0),
    ...overrides,
  };
}

export function kdsTicket(overrides: Partial<KdsTicket> = {}): KdsTicket {
  const id = overrides.id ?? 'ticket-1';
  return {
    id,
    order_id: `order-${id}`,
    order_number: 1043,
    token_no: 23,
    order_type: 'TAKEAWAY',
    table_name: null,
    order_reference: null,
    waiter_name: null,
    covers: null,
    kitchen_remark: null,
    customer_name: null,
    taken_by_name: 'Ayesha',
    customer_allergy: null,
    department_id: PIZZA.id,
    department_name: PIZZA.name,
    batch_no: 1,
    status: 'NEW',
    cancel_alert: false,
    order_done: false,
    sent_at: '2026-12-13T11:55:00.000Z',
    ready_at: null,
    lines: [
      kdsLine({ id: `${id}-l1` }),
      kdsLine({
        id: `${id}-l2`,
        kind: 'DEAL_PART',
        item_name: 'Fajita Pizza',
        item_name_ur: null,
        size_name: 'Regular',
        size_name_ur: null,
        quantity: 1,
        deal_name: 'Deal 1',
        deal_name_ur: 'ڈیل 1',
        part_label: 'Pizza',
        addons: [],
        instruction: null,
      }),
    ],
    live_version: '10',
    ...overrides,
  };
}

export function kdsBoard(overrides: Partial<KdsBoard> = {}): KdsBoard {
  return {
    server_time: SERVER_TIME,
    late_after_minutes: 15,
    department: PIZZA,
    departments: [PIZZA],
    day: { id: 'day-1', business_date: '2026-12-13', status: 'OPEN' },
    open: [kdsTicket()],
    recent_ready: [],
    truncated: false,
    spares: [],
    ...overrides,
  };
}

/** A KDS_TICKET live event as the stream dispatches it. */
export function ticketEvent(ticket: KdsTicket): LiveEvent {
  return { type: 'KDS_TICKET', id: ticket.id, version: ticket.live_version, op: 'UPSERT', fields: ticket as unknown as Record<string, unknown> };
}

/** A department screen login: the shared `fakeUser('STATION')` (role STATION, `pos_department` Pizza d1). */
export function stationUser(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return fakeUser('STATION', overrides);
}

export function loginResult(user: CurrentUser, token = 'token-1') {
  return { access_token: token, expires_in: 900, user };
}

/** SSE text of a STATION hello (no notifications: zeros, contract 9.2). */
export function helloFrame(dataSeq = 100): string {
  return `event: hello\ndata: {"node":"main","last_seq":0,"unread_count":0,"action_count":0,"data_seq":${dataSeq},"topics":["KDS_TICKET"]}\n\n`;
}

export function dataFrame(ticket: KdsTicket, dataSeq: number): string {
  return `id: v2:main:0:${dataSeq}\nevent: data\ndata: ${JSON.stringify(ticketEvent(ticket))}\n\n`;
}

/** A stream response the test writes to: push SSE frames, close it, or cut it. */
export function openSse() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
    cut: () => controller.error(new Error('network cut')),
  };
}
