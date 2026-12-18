import { isNewer } from '../../lib/live';
import type { KdsBoard, KdsDepartment, KdsTicket, Spare } from './types';

/**
 * The department board's state outside React (pos-2-contract 9.5, 11.4;
 * ADR-0021 speed): one record per ticket, newest `live_version` wins, and
 * every card subscribes to its own ticket only — an event re-renders the one
 * card it changed; a new ticket changes the id lists (the grid), not the other
 * cards.
 *
 * Ready / take back are optimistic: a pending action is laid over the
 * server's row until the answer (applied as a newer row) or an error (the
 * overlay is dropped, so the card shows the server's row again).
 */

export type KdsAction = 'READY' | 'RECALL';

export interface CardView {
  ticket: KdsTicket;
  /** A Ready / take back of this ticket is on its way to the server. */
  pending: boolean;
  /** Lines changed by a pending action (drawn in the pending style). */
  pendingLineIds: ReadonlySet<string>;
}

export interface BoardMeta {
  loaded: boolean;
  lateAfterMinutes: number;
  /** server time − this device's time, in ms (timers use the server clock). */
  serverOffsetMs: number;
  department: KdsDepartment | null;
  departments: KdsDepartment[];
  day: KdsBoard['day'];
  truncated: boolean;
}

export interface BoardLists {
  /** Open tickets (NEW, order not Done), oldest first. */
  open: readonly string[];
  /** Ready tickets whose order is not Done, newest Ready first. */
  ready: readonly string[];
}

/**
 * POS-5 (pos-5-contract 14.5): a card stays in the open grid while it has an unseen cancellation (`cancel_alert`),
 * whatever its status, so "Seen" is in reach; a CANCELLED ticket without one has left the board.
 */
export function onBoard(ticket: KdsTicket): boolean {
  return ticket.status !== 'CANCELLED' || ticket.cancel_alert;
}

/**
 * A Done order's tickets leave the screen (POS-2) — except one with an unseen cancellation: a whole cancellation
 * closes the order (Done) and its CANCELLED card stays until "Seen" (pos-5-contract 5.3, 6.8; the server's board
 * keeps it in `open`).
 */
function leaves(ticket: KdsTicket): boolean {
  return (ticket.order_done && !ticket.cancel_alert) || !onBoard(ticket);
}

interface PendingAction {
  id: number;
  action: KdsAction;
  /** null = the whole ticket. */
  lineIds: readonly string[] | null;
  /** When the action started (sorts a pending Ready first in the Ready strip). */
  at: string;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
export const DEFAULT_LATE_AFTER_MINUTES = 15;

type Listener = () => void;

/** The lines a pending action changes (null lines: the action covers the whole ticket). */
function linesChanged(lines: KdsTicket['lines'], action: PendingAction): NonNullable<KdsTicket['lines']> {
  if (!lines) return [];
  const from = action.action === 'READY' ? 'NEW' : 'READY';
  return lines.filter(line => line.status === from && (action.lineIds === null || action.lineIds.includes(line.id)));
}

export function applyPending(ticket: KdsTicket, actions: readonly PendingAction[]): CardView {
  if (actions.length === 0) return { ticket, pending: false, pendingLineIds: EMPTY_SET };
  let lines = ticket.lines;
  let status = ticket.status;
  let readyAt = ticket.ready_at;
  const changed = new Set<string>();
  for (const action of actions) {
    const ids = new Set(linesChanged(lines, action).map(line => line.id));
    for (const id of ids) changed.add(id);
    const to = action.action === 'READY' ? 'READY' : 'NEW';
    if (lines) {
      // Optimistic until the server's card arrives: a fresh Ready may be taken back (20 d); the answer replaces it.
      lines = lines.map(line => (ids.has(line.id) ? { ...line, status: to, takeback_allowed: to === 'READY' } : line));
      const live = lines.filter(line => line.status !== 'CANCELLED');
      status = live.length > 0 && live.every(line => line.status === 'READY') ? 'READY' : 'NEW';
    } else {
      status = action.lineIds === null ? (to === 'READY' ? 'READY' : 'NEW') : status;
    }
    if (status === 'READY' && ticket.status !== 'READY') readyAt = action.at;
    if (status === 'NEW') readyAt = null;
  }
  return { ticket: { ...ticket, lines, status, ready_at: readyAt }, pending: true, pendingLineIds: changed };
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export class KdsBoardStore {
  /** Newest server row per ticket id that is still on a board (open or ready, order not Done). */
  private readonly rows = new Map<string, KdsTicket>();
  /** Newest version of tickets that left for good (order Done), so late events for them are dropped. */
  private readonly gone = new Map<string, string>();
  private readonly pending = new Map<string, PendingAction[]>();
  private readonly views = new Map<string, CardView>();
  /** Every ticket id this screen has shown (board or event): a new id with status NEW makes the sound. */
  private readonly seen = new Set<string>();
  /** Ids changed by events since the last board read started (kept when the answer does not have them yet). */
  private touchedSinceRead: Set<string> | null = null;
  private readonly ticketListeners = new Map<string, Set<Listener>>();
  private readonly listListeners = new Set<Listener>();
  private readonly metaListeners = new Set<Listener>();
  /** Mahir 2.1 (K-2): any ticket change (the "Kul items" panel); `version` is its snapshot. */
  private readonly anyListeners = new Set<Listener>();
  private version = 0;
  private lists: BoardLists = { open: [], ready: [] };
  private meta: BoardMeta = {
    loaded: false,
    lateAfterMinutes: DEFAULT_LATE_AFTER_MINUTES,
    serverOffsetMs: 0,
    department: null,
    departments: [],
    day: null,
    truncated: false,
  };
  private nextActionId = 1;
  /** POS-5 (PKQ-69): this screen's OPEN spares (KDS_SPARE rows and the board's list), oldest first. */
  private spares: readonly Spare[] = [];
  private readonly spareListeners = new Set<Listener>();

  /** Only this department's tickets are listed (null = all departments). */
  constructor(private departmentId: string | null = null) {}

  // --- subscriptions (useSyncExternalStore) --------------------------------

  subscribeTicket = (id: string, listener: Listener): (() => void) => {
    let set = this.ticketListeners.get(id);
    if (!set) {
      set = new Set();
      this.ticketListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.ticketListeners.delete(id);
    };
  };

  subscribeLists = (listener: Listener): (() => void) => {
    this.listListeners.add(listener);
    return () => this.listListeners.delete(listener);
  };

  subscribeAny = (listener: Listener): (() => void) => {
    this.anyListeners.add(listener);
    return () => this.anyListeners.delete(listener);
  };

  getVersion = (): number => this.version;

  subscribeMeta = (listener: Listener): (() => void) => {
    this.metaListeners.add(listener);
    return () => this.metaListeners.delete(listener);
  };

  subscribeSpares = (listener: Listener): (() => void) => {
    this.spareListeners.add(listener);
    return () => this.spareListeners.delete(listener);
  };

  getSpares = (): readonly Spare[] => this.spares;

  /** POS-5: the spares of the board read (OPEN only, this screen's department). */
  loadSpares(spares: readonly Spare[] | undefined): void {
    this.spares = (spares ?? []).filter(spare => spare.status === 'OPEN' && this.fitsDepartment(spare.department_id));
    for (const listener of [...this.spareListeners]) listener();
  }

  /** POS-5: a KDS_SPARE live row (or a "Use spare" answer): an OPEN spare is listed, a USED / WASTED one leaves. */
  applySpare(spare: Spare): void {
    const others = this.spares.filter(entry => entry.id !== spare.id);
    const keep = spare.status === 'OPEN' && this.fitsDepartment(spare.department_id);
    const next = keep ? [...others, spare].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1)) : others;
    if (next.length === this.spares.length && next.every((entry, index) => entry === this.spares[index])) return;
    this.spares = next;
    for (const listener of [...this.spareListeners]) listener();
  }

  private fitsDepartment(departmentId: string): boolean {
    return this.departmentId === null || departmentId === this.departmentId;
  }

  getView = (id: string): CardView | undefined => this.views.get(id);
  getLists = (): BoardLists => this.lists;
  getMeta = (): BoardMeta => this.meta;

  // --- server data -----------------------------------------------------------

  /** Call when a board read starts: events from now on win over its answer when they are newer. */
  beginRead(): void {
    this.touchedSinceRead = new Set();
  }

  /**
   * Applies a board answer. Returns the ids of open tickets this screen had
   * never shown (for the sound; the caller ignores them on the first load).
   */
  loadBoard(board: KdsBoard, now: number = Date.now()): string[] {
    const answer = new Map<string, KdsTicket>();
    for (const ticket of [...board.open, ...board.recent_ready]) if (onBoard(ticket)) answer.set(ticket.id, ticket);
    const touched = this.touchedSinceRead ?? new Set<string>();
    this.touchedSinceRead = null;
    const changed = new Set<string>([...this.rows.keys(), ...answer.keys()]);
    const next = new Map<string, KdsTicket>();
    for (const [id, row] of answer) {
      const known = this.rows.get(id);
      const goneVersion = this.gone.get(id);
      if (goneVersion !== undefined && !isNewer(row.live_version, goneVersion)) continue;
      next.set(id, known && touched.has(id) && isNewer(known.live_version, row.live_version) ? known : row);
    }
    // Rows an event brought after the read started, not in the answer yet: keep them.
    for (const id of touched) {
      const known = this.rows.get(id);
      if (known && !next.has(id)) next.set(id, known);
    }
    const fresh: string[] = [];
    for (const [id, row] of next) {
      if (!this.seen.has(id) && row.status === 'NEW' && this.fits(row)) fresh.push(id);
      this.seen.add(id);
    }
    this.rows.clear();
    for (const [id, row] of next) this.rows.set(id, row);
    const parsed = Date.parse(board.server_time);
    this.meta = {
      loaded: true,
      lateAfterMinutes: board.late_after_minutes > 0 ? board.late_after_minutes : DEFAULT_LATE_AFTER_MINUTES,
      serverOffsetMs: Number.isFinite(parsed) ? parsed - now : 0,
      department: board.department,
      departments: board.departments,
      day: board.day,
      truncated: board.truncated,
    };
    for (const id of changed) this.refreshView(id);
    this.refreshLists();
    for (const listener of [...this.metaListeners]) listener();
    this.loadSpares(board.spares);
    return fresh;
  }

  /**
   * Applies a ticket row from a live event (or a ticket read). Not newer than
   * the row shown → dropped. Returns what the caller must do next.
   */
  applyRow(row: KdsTicket): { applied: boolean; isNewTicket: boolean; needsLines: boolean; isNewCancel: boolean } {
    const known = this.rows.get(row.id);
    const goneVersion = this.gone.get(row.id);
    const knownVersion = known?.live_version ?? goneVersion;
    // The full read of a ticket whose event came without lines has the same version: take its lines.
    const fillsLines =
      known !== undefined && known.lines_omitted === true && row.lines !== null && row.lines_omitted !== true && row.live_version === known.live_version;
    if (knownVersion !== undefined && !isNewer(row.live_version, knownVersion) && !fillsLines) {
      return { applied: false, isNewTicket: false, needsLines: false, isNewCancel: false };
    }
    // POS-5 (14.5): a cancellation this screen had not seen yet (the cancel sound plays once for it).
    const isNewCancel = row.cancel_alert === true && known?.cancel_alert !== true && this.fits(row);
    this.touchedSinceRead?.add(row.id);
    const isNewTicket = !this.seen.has(row.id) && row.status === 'NEW' && this.fits(row);
    this.seen.add(row.id);
    const omitted = row.lines === null || row.lines_omitted === true;
    if (leaves(row)) {
      // Done orders leave both lists for good (Ready strip included); so does a CANCELLED ticket once "Seen" (POS-5).
      this.rows.delete(row.id);
      this.gone.set(row.id, row.live_version);
      this.pending.delete(row.id);
    } else {
      // Lines omitted (9.4): keep the lines shown (marked lines_omitted) until the ticket read brings the new ones.
      const rest = { ...row };
      delete rest.lines_omitted;
      this.rows.set(row.id, omitted ? { ...rest, lines: known?.lines ?? null, lines_omitted: true } : rest);
    }
    this.refreshView(row.id);
    this.refreshLists();
    return { applied: true, isNewTicket, needsLines: omitted && !leaves(row), isNewCancel };
  }

  /** The lines shown for this ticket are not its newest (an event with lines_omitted came last). */
  needsLines(id: string): boolean {
    return this.rows.get(id)?.lines_omitted === true;
  }

  /** The server says this ticket is not (any more) on this screen. */
  remove(id: string): void {
    const row = this.rows.get(id);
    this.rows.delete(id);
    if (row) this.gone.set(id, row.live_version);
    this.pending.delete(id);
    this.refreshView(id);
    this.refreshLists();
  }

  // --- optimistic actions ---------------------------------------------------------

  startAction(ticketId: string, action: KdsAction, lineIds: readonly string[] | null, now: number = Date.now()): number {
    const id = this.nextActionId++;
    const list = this.pending.get(ticketId) ?? [];
    this.pending.set(ticketId, [...list, { id, action, lineIds, at: new Date(now + this.meta.serverOffsetMs).toISOString() }]);
    this.refreshView(ticketId);
    this.refreshLists();
    return id;
  }

  /** The server answered: drop the overlay and apply its row (when newer). */
  finishAction(ticketId: string, actionId: number, row?: KdsTicket): void {
    this.dropAction(ticketId, actionId);
    if (row) this.applyRow(row);
    this.refreshView(ticketId);
    this.refreshLists();
  }

  /** The server refused: the card shows the server's row again. */
  failAction(ticketId: string, actionId: number): void {
    this.dropAction(ticketId, actionId);
    this.refreshView(ticketId);
    this.refreshLists();
  }

  private dropAction(ticketId: string, actionId: number): void {
    const left = (this.pending.get(ticketId) ?? []).filter(action => action.id !== actionId);
    if (left.length > 0) this.pending.set(ticketId, left);
    else this.pending.delete(ticketId);
  }

  // --- derived state ------------------------------------------------------------

  private refreshView(id: string): void {
    const row = this.rows.get(id);
    const before = this.views.get(id);
    if (!row) {
      if (before) {
        this.views.delete(id);
        this.notifyTicket(id);
      }
      return;
    }
    const view = applyPending(row, this.pending.get(id) ?? []);
    // No overlay and the same server row: the card keeps its view object (no re-render).
    if (before && !before.pending && !view.pending && before.ticket === view.ticket) return;
    this.views.set(id, view);
    this.notifyTicket(id);
  }

  private fits(ticket: KdsTicket): boolean {
    return (!ticket.order_done || ticket.cancel_alert) && (this.departmentId === null || ticket.department_id === this.departmentId);
  }

  private refreshLists(): void {
    const open: CardView[] = [];
    const ready: CardView[] = [];
    for (const view of this.views.values()) {
      if (!this.fits(view.ticket)) continue;
      // POS-5 (14.5): an unseen cancellation keeps the card in the open grid (with "Seen"), even when Ready or CANCELLED.
      (view.ticket.status === 'READY' && !view.ticket.cancel_alert ? ready : open).push(view);
    }
    open.sort((a, b) => (a.ticket.sent_at === b.ticket.sent_at ? (a.ticket.id < b.ticket.id ? -1 : 1) : a.ticket.sent_at < b.ticket.sent_at ? -1 : 1));
    ready.sort((a, b) => {
      const x = a.ticket.ready_at ?? '';
      const y = b.ticket.ready_at ?? '';
      return x === y ? (a.ticket.id < b.ticket.id ? 1 : -1) : x < y ? 1 : -1;
    });
    const next = { open: open.map(view => view.ticket.id), ready: ready.map(view => view.ticket.id) };
    if (sameIds(next.open, this.lists.open) && sameIds(next.ready, this.lists.ready)) return;
    this.lists = next;
    for (const listener of [...this.listListeners]) listener();
  }

  private notifyTicket(id: string): void {
    for (const listener of [...(this.ticketListeners.get(id) ?? [])]) listener();
    this.version += 1;
    for (const listener of [...this.anyListeners]) listener();
  }
}
