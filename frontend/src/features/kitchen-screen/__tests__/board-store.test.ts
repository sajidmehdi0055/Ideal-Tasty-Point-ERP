import { describe, expect, it } from 'vitest';
import { applyPending, KdsBoardStore } from '../board-store';
import { kdsBoard, kdsLine, kdsTicket, SERVER_TIME } from './fixtures';

/** The board state without React (pos-2-contract 9.5): versions, the read / event race, the optimistic overlay. */
describe('KdsBoardStore', () => {
  it('an event that arrives while the board is read wins over the older answer', () => {
    const store = new KdsBoardStore();
    store.beginRead();
    store.applyRow(kdsTicket({ live_version: '12', status: 'READY', ready_at: SERVER_TIME }));
    store.applyRow(kdsTicket({ id: 'ticket-new', live_version: '13' }));
    store.loadBoard(kdsBoard({ open: [kdsTicket({ live_version: '10' })] }));
    expect(store.getLists().open).toEqual(['ticket-new']);
    expect(store.getLists().ready).toEqual(['ticket-1']);
  });

  it('a board read drops tickets that are no longer on the board (no event since the read started)', () => {
    const store = new KdsBoardStore();
    store.loadBoard(kdsBoard({ open: [kdsTicket(), kdsTicket({ id: 'old' })] }));
    store.beginRead();
    store.loadBoard(kdsBoard({ open: [kdsTicket()] }));
    expect(store.getLists().open).toEqual(['ticket-1']);
  });

  it('reports open tickets never shown before (sound after a re-read), not the ones already seen', () => {
    const store = new KdsBoardStore();
    expect(store.loadBoard(kdsBoard())).toEqual(['ticket-1']);
    expect(store.loadBoard(kdsBoard({ open: [kdsTicket(), kdsTicket({ id: 'x' })] }))).toEqual(['x']);
  });

  it('keeps the view object of an unchanged card (no re-render) and orders open oldest first, ready newest first', () => {
    const store = new KdsBoardStore();
    store.loadBoard(kdsBoard({
      open: [kdsTicket({ id: 'b', sent_at: '2026-12-13T11:50:00Z' }), kdsTicket({ id: 'a', sent_at: '2026-12-13T11:40:00Z' })],
      recent_ready: [
        kdsTicket({ id: 'r1', status: 'READY', ready_at: '2026-12-13T11:58:00Z' }),
        kdsTicket({ id: 'r2', status: 'READY', ready_at: '2026-12-13T11:59:00Z' }),
      ],
    }));
    expect(store.getLists()).toEqual({ open: ['a', 'b'], ready: ['r2', 'r1'] });
    const viewA = store.getView('a');
    store.applyRow(kdsTicket({ id: 'b', sent_at: '2026-12-13T11:50:00Z', live_version: '11' }));
    expect(store.getView('a')).toBe(viewA);
  });

  it('the optimistic overlay: a line Ready, the whole ticket Ready, a take back; dropped on failure', () => {
    const store = new KdsBoardStore();
    store.loadBoard(kdsBoard());
    const line = store.startAction('ticket-1', 'READY', ['ticket-1-l1']);
    expect(store.getView('ticket-1')!.ticket.lines!.map(l => l.status)).toEqual(['READY', 'NEW']);
    expect(store.getView('ticket-1')!.pendingLineIds.has('ticket-1-l1')).toBe(true);
    const all = store.startAction('ticket-1', 'READY', null);
    expect(store.getView('ticket-1')!.ticket.status).toBe('READY');
    expect(store.getLists().ready).toEqual(['ticket-1']);
    store.failAction('ticket-1', all);
    store.failAction('ticket-1', line);
    expect(store.getView('ticket-1')!.pending).toBe(false);
    expect(store.getView('ticket-1')!.ticket.status).toBe('NEW');
    expect(store.getLists().open).toEqual(['ticket-1']);
  });

  it('applyPending: a take back of a READY ticket makes it NEW with every Ready line back', () => {
    const ready = kdsTicket({ status: 'READY', ready_at: SERVER_TIME, lines: [kdsLine({ id: 'a', status: 'READY' }), kdsLine({ id: 'c', status: 'CANCELLED' })] });
    const view = applyPending(ready, [{ id: 1, action: 'RECALL', lineIds: null, at: SERVER_TIME }]);
    expect(view.ticket.status).toBe('NEW');
    expect(view.ticket.ready_at).toBeNull();
    expect(view.ticket.lines!.map(l => l.status)).toEqual(['NEW', 'CANCELLED']);
  });

  it('lines_omitted keeps the lines shown until the same version is read in full', () => {
    const store = new KdsBoardStore();
    store.loadBoard(kdsBoard());
    const result = store.applyRow({ ...kdsTicket({ live_version: '11', batch_no: 1 }), lines: null, lines_omitted: true });
    expect(result.needsLines).toBe(true);
    expect(store.getView('ticket-1')!.ticket.lines).toHaveLength(2);
    expect(store.needsLines('ticket-1')).toBe(true);
    const full = kdsTicket({ live_version: '11', lines: [kdsLine({ id: 'only' })] });
    expect(store.applyRow(full).applied).toBe(true);
    expect(store.getView('ticket-1')!.ticket.lines!.map(l => l.id)).toEqual(['only']);
    expect(store.needsLines('ticket-1')).toBe(false);
    // The same version again (no omission) is a duplicate.
    expect(store.applyRow(full).applied).toBe(false);
  });
});
