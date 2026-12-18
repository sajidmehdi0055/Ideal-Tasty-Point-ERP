import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError } from '../../lib/api-client';
import { LIVE_RESET_DEBOUNCE_MS, subscribeLive, type LiveEvent, type LiveType } from '../../lib/live';
import { ackCancel, getKdsBoard, getKdsTicket, markTicketReady, recallTicket, takeSpare } from './api';
import { KdsBoardStore, type BoardLists, type BoardMeta, type CardView, type KdsAction } from './board-store';
import { describeKdsError } from './messages';
import { beepForCancel, beepForNewTickets } from './sound';
import type { KdsTicket, Spare } from './types';

/**
 * Board controller of a department screen (pos-2-contract 9.5, 11.4, 12.1):
 * one board read, then only KDS_TICKET events (newer `live_version` wins);
 * `data_reset` → one board read (debounced); `lines_omitted` → one read of
 * that ticket; a ticket never shown before with status NEW → one beep per
 * burst (not for the first board); Ready / take back optimistic, reverted
 * with a message when the server refuses; `429 KDS_RATE_LIMITED` → one retry
 * after its `Retry-After: 1`.
 */

/** Wait before the one automatic retry of a `429 KDS_RATE_LIMITED` (the server's Retry-After: 1). */
export const RATE_LIMIT_RETRY_MS = 1000;
/** A refused tap's message stays this long. */
export const MESSAGE_MS = 8000;

export type BoardState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; error: unknown };

export interface KdsBoardController {
  store: KdsBoardStore;
  state: BoardState;
  /** Reads the board again (first load, `data_reset`, a fresh stream). */
  reload: () => void;
  act: (ticketId: string, action: KdsAction, lineIds: readonly string[] | null) => void;
  /** POS-5 (6.8): "Seen" of a ticket's cancellations; a CANCELLED card then leaves. */
  seen: (ticketId: string) => void;
  /** POS-5 (6.13): "Use spare" — the line goes Ready from the spare. */
  takeSpare: (spareId: string, ticketId: string, lineId: string) => void;
  /** Ids of tickets whose "Seen" or "Use spare" is on its way (the button shows busy). */
  busy: ReadonlySet<string>;
  message: string | null;
  dismissMessage: () => void;
}

function isKdsTicket(fields: unknown): fields is KdsTicket {
  const row = fields as Partial<KdsTicket> | null;
  return !!row && typeof row.id === 'string' && typeof row.live_version === 'string' && typeof row.status === 'string';
}

/** The department screen's live type (lib/live.ts LIVE_TOPICS, contract 9.1). */
export const KDS_TICKET_TOPIC: LiveType = 'KDS_TICKET';
/** POS-5 (pos-5-contract 10.4): the department's spares. */
export const KDS_SPARE_TOPIC: LiveType = 'KDS_SPARE';

function isSpare(fields: unknown): fields is Spare {
  const row = fields as Partial<Spare> | null;
  return !!row && typeof row.id === 'string' && typeof row.status === 'string' && typeof row.department_id === 'string';
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function useKdsBoard({
  departmentId,
  autoLoad,
  askDepartment = true,
}: {
  /** Only this department's tickets are listed (null = all). */
  departmentId: string | null;
  /** Read the board on mount (`/kds`); the STATION app reads it after the stream's hello. */
  autoLoad: boolean;
  /** Send `department_id` with the board read. A STATION sends none: the server scopes it to its own (6.11). */
  askDepartment?: boolean;
}): KdsBoardController {
  const [store] = useState(() => new KdsBoardStore(departmentId));
  const [state, setState] = useState<BoardState>({ status: 'loading' });
  const [message, setMessage] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  const readSeq = useRef(0);
  const linesInFlight = useRef(new Map<string, boolean>());
  const mounted = useRef(true);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showMessage = useCallback((text: string) => {
    if (!mounted.current) return;
    setMessage(text);
    if (messageTimer.current) clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage(null), MESSAGE_MS);
  }, []);

  const reload = useCallback(() => {
    const seq = ++readSeq.current;
    store.beginRead();
    getKdsBoard(askDepartment ? departmentId : null).then(
      board => {
        if (!mounted.current || seq !== readSeq.current) return;
        const fresh = store.loadBoard(board);
        // Not for the first board (9.5); a re-read after a reset finds tickets sent meanwhile.
        if (loadedOnce.current && fresh.length > 0) beepForNewTickets();
        loadedOnce.current = true;
        setState({ status: 'ready' });
      },
      (error: unknown) => {
        if (!mounted.current || seq !== readSeq.current) return;
        // A board already on screen stays; the message says the re-read failed.
        if (loadedOnce.current) showMessage(describeKdsError(error));
        else setState({ status: 'error', error });
      },
    );
  }, [askDepartment, departmentId, store, showMessage]);

  /** One read of a ticket whose event came without lines (9.4); a second event meanwhile reads once more. */
  const readLines = useCallback((first: string) => {
    const read = (id: string) => {
      if (linesInFlight.current.has(id)) {
        linesInFlight.current.set(id, true);
        return;
      }
      linesInFlight.current.set(id, false);
      getKdsTicket(id).then(
        row => {
          if (mounted.current) store.applyRow(row);
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.code === 'KDS_TICKET_NOT_FOUND') store.remove(id);
        },
      ).finally(() => {
        const again = linesInFlight.current.get(id) === true;
        linesInFlight.current.delete(id);
        if (again && mounted.current && store.needsLines(id)) read(id);
      });
    };
    read(first);
  }, [store]);

  // Live events: subscribed before the first read (the stream is open already), applied by version.
  useEffect(() => {
    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    const readSoon = () => {
      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        resetTimer = null;
        reload();
      }, LIVE_RESET_DEBOUNCE_MS);
    };
    const off = subscribeLive(KDS_TICKET_TOPIC, {
      onData: (event: LiveEvent) => {
        if (event.op !== 'UPSERT' || !isKdsTicket(event.fields)) return;
        const result = store.applyRow(event.fields);
        if (!result.applied) return;
        if (result.isNewTicket && loadedOnce.current) beepForNewTickets();
        // POS-5 (14.5): a cancellation reached this screen — its own sound, once per burst.
        if (result.isNewCancel && loadedOnce.current) beepForCancel();
        if (result.needsLines) readLines(event.fields.id);
        // A new ticket while the board was read with no open day (the counter started the day since):
        // KDS_TICKET rows carry no day, so read the board once to drop the "No business day" line (19).
        const meta = store.getMeta();
        if (result.isNewTicket && meta.loaded && meta.day?.status !== 'OPEN') readSoon();
      },
      onReset: readSoon,
    });
    // POS-5 (10.4): KDS_SPARE rows keep the spares strip current; a reset reads the board (spares included).
    const offSpares = subscribeLive(KDS_SPARE_TOPIC, {
      onData: (event: LiveEvent) => {
        if (event.op !== 'UPSERT' || !isSpare(event.fields)) return;
        // pos-5-contract.md 21.1: a row over 1 KB comes without its reason / closer and with shortened names
        // (`names_omitted`). A spare already listed keeps the names it has (they never change); a new OPEN one is
        // listed as it came and the board (spares included) is read for its full names.
        const { names_omitted: namesOmitted, ...spare } = event.fields as Spare & { names_omitted?: true };
        if (!namesOmitted) {
          store.applySpare(spare);
          return;
        }
        const known = store.getSpares().find(entry => entry.id === spare.id);
        store.applySpare(known ? { ...spare, item_name: known.item_name, size_name: known.size_name } : spare);
        if (!known && spare.status === 'OPEN') readSoon();
      },
      onReset: readSoon,
    });
    return () => {
      off();
      offSpares();
      if (resetTimer) clearTimeout(resetTimer);
    };
  }, [store, reload, readLines]);

  useEffect(() => {
    mounted.current = true;
    if (autoLoad) reload();
    return () => {
      mounted.current = false;
      if (messageTimer.current) clearTimeout(messageTimer.current);
    };
  }, [autoLoad, reload]);

  const act = useCallback((ticketId: string, action: KdsAction, lineIds: readonly string[] | null) => {
    const actionId = store.startAction(ticketId, action, lineIds);
    const send = () => (action === 'READY' ? markTicketReady(ticketId, lineIds ?? undefined) : recallTicket(ticketId, lineIds ?? undefined));
    void (async () => {
      try {
        let row: KdsTicket;
        try {
          row = await send();
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'KDS_RATE_LIMITED')) throw error;
          await sleep(RATE_LIMIT_RETRY_MS);
          row = await send();
        }
        store.finishAction(ticketId, actionId, row);
      } catch (error) {
        store.failAction(ticketId, actionId);
        showMessage(describeKdsError(error));
        if (error instanceof ApiError && error.code === 'KDS_TICKET_NOT_FOUND') store.remove(ticketId);
        // Handed over meanwhile: read the ticket, whose `order_done` takes it off the screen.
        if (error instanceof ApiError && error.code === 'ORDER_DONE') {
          void getKdsTicket(ticketId).then(fresh => store.applyRow(fresh), () => {});
        }
      }
    })();
  }, [store, showMessage]);

  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = useCallback((id: string, on: boolean) => {
    setBusy(current => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const seen = useCallback(
    (ticketId: string) => {
      mark(ticketId, true);
      ackCancel(ticketId).then(
        answer => {
          if (answer.ticket) store.applyRow(answer.ticket);
          else store.remove(ticketId);
        },
        (error: unknown) => {
          showMessage(describeKdsError(error));
          if (error instanceof ApiError && error.code === 'KDS_TICKET_NOT_FOUND') store.remove(ticketId);
        },
      ).finally(() => {
        if (mounted.current) mark(ticketId, false);
      });
    },
    [store, showMessage, mark],
  );

  const takeSpareOn = useCallback(
    (spareId: string, ticketId: string, lineId: string) => {
      mark(ticketId, true);
      takeSpare(spareId, lineId).then(
        answer => {
          store.applyRow(answer.ticket);
          store.applySpare(answer.spare);
        },
        (error: unknown) => {
          showMessage(describeKdsError(error));
          // Another screen used it (or it was wasted): read the board, which refreshes the strip (14.5).
          if (error instanceof ApiError && (error.code === 'SPARE_NOT_OPEN' || error.code === 'SPARE_NOT_FOUND' || error.code === 'SPARE_TOO_SMALL')) reload();
        },
      ).finally(() => {
        if (mounted.current) mark(ticketId, false);
      });
    },
    [store, showMessage, mark, reload],
  );

  const dismissMessage = useCallback(() => {
    if (messageTimer.current) clearTimeout(messageTimer.current);
    setMessage(null);
  }, []);

  return { store, state, reload, act, message, dismissMessage, seen, takeSpare: takeSpareOn, busy };
}

export function useBoardLists(store: KdsBoardStore): BoardLists {
  return useSyncExternalStore(store.subscribeLists, store.getLists, store.getLists);
}

/** Mahir 2.1 (K-2): changes with any ticket (read the cards with `store.getView`). */
export function useBoardVersion(store: KdsBoardStore): number {
  return useSyncExternalStore(store.subscribeAny, store.getVersion, store.getVersion);
}

export function useBoardMeta(store: KdsBoardStore): BoardMeta {
  return useSyncExternalStore(store.subscribeMeta, store.getMeta, store.getMeta);
}

export function useCardView(store: KdsBoardStore, id: string): CardView | undefined {
  const subscribe = useCallback((listener: () => void) => store.subscribeTicket(id, listener), [store, id]);
  const read = useCallback(() => store.getView(id), [store, id]);
  return useSyncExternalStore(subscribe, read, read);
}

/** POS-5: the department's OPEN spares (the strip at the top of the board). */
export function useBoardSpares(store: KdsBoardStore): readonly Spare[] {
  return useSyncExternalStore(store.subscribeSpares, store.getSpares, store.getSpares);
}
