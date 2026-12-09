import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
  applyLiveRow, dispatchLiveData, dispatchLiveReset, isNewer, LIVE_RESET_DEBOUNCE_MS, LiveRowMemo, matchesSearch, subscribeLive, useLiveRows,
} from '../live';

interface Row { id: string; live_version?: string; created_at: string; status: string }
const row = (id: string, version: string, created: string, status = 'SENT'): Row => ({ id, live_version: version, created_at: created, status });
const all = { fits: () => true, complete: false };

describe('live rows (live-data-events design 7.2, 7.3)', () => {
  it('compares versions as integers, beyond 2^53', () => {
    expect(isNewer('10', '9')).toBe(true);
    expect(isNewer('9', '10')).toBe(false);
    expect(isNewer('5', '5')).toBe(false);
    expect(isNewer('9007199254740993', '9007199254740992')).toBe(true);
    expect(isNewer('1', undefined)).toBe(true);
    expect(isNewer(undefined, '1')).toBe(false);
  });

  it('replaces a shown row only with a newer version; a stale or duplicate event is dropped', () => {
    const rows = [row('a', '5', '2026-12-10T10:00:00.000Z'), row('b', '3', '2026-12-10T09:00:00.000Z')];
    expect(applyLiveRow(rows, row('a', '5', '2026-12-10T10:00:00.000Z', 'RECEIVED'), all)).toBe(rows);
    expect(applyLiveRow(rows, row('a', '4', '2026-12-10T10:00:00.000Z', 'RECEIVED'), all)).toBe(rows);
    const next = applyLiveRow(rows, row('a', '6', '2026-12-10T10:00:00.000Z', 'RECEIVED'), all);
    expect(next.map(entry => `${entry.id}:${entry.status}`)).toEqual(['a:RECEIVED', 'b:SENT']);
  });

  it('removes a row that leaves the filter, inserts a new one at its place, ignores one beyond the loaded range', () => {
    const rows = [row('a', '5', '2026-12-10T10:00:00.000Z'), row('b', '3', '2026-12-10T09:00:00.000Z')];
    const sentOnly = { fits: (entry: Row) => entry.status === 'SENT', complete: false };
    expect(applyLiveRow(rows, row('a', '6', '2026-12-10T10:00:00.000Z', 'RECEIVED'), sentOnly).map(entry => entry.id)).toEqual(['b']);
    expect(applyLiveRow(rows, row('n', '7', '2026-12-10T11:00:00.000Z'), sentOnly).map(entry => entry.id)).toEqual(['n', 'a', 'b']);
    expect(applyLiveRow(rows, row('m', '7', '2026-12-10T09:30:00.000Z'), sentOnly).map(entry => entry.id)).toEqual(['a', 'm', 'b']);
    expect(applyLiveRow(rows, row('o', '7', '2026-12-10T08:00:00.000Z'), sentOnly)).toBe(rows);
    expect(applyLiveRow(rows, row('o', '7', '2026-12-10T08:00:00.000Z'), { ...sentOnly, complete: true }).map(entry => entry.id)).toEqual(['a', 'b', 'o']);
    expect(applyLiveRow(rows, row('x', '7', '2026-12-10T11:00:00.000Z', 'CANCELLED'), sentOnly)).toBe(rows);
  });

  it('remembers the newest row per id from any source; an older list answer keeps the event row', () => {
    const memo = new LiveRowMemo<Row>();
    const shown = row('a', '5', '2026-12-10T10:00:00.000Z');
    expect(memo.accept(row('a', '7', shown.created_at, 'RECEIVED'), shown)).toEqual({ before: shown });
    expect(memo.accept(row('a', '7', shown.created_at, 'RECEIVED'), shown)).toBeNull();
    expect(memo.accept(row('a', '6', shown.created_at, 'CANCELLED'))).toBeNull();
    expect(memo.fresher(shown).status).toBe('RECEIVED');
    const newer = row('a', '9', shown.created_at, 'RECEIVED');
    expect(memo.fresher(newer)).toBe(newer);
    expect(memo.accept(row('z', '1', shown.created_at))).toEqual({ before: undefined });
  });

  it('matches the list search the way the server does (case-insensitive substring)', () => {
    expect(matchesSearch('', ['x'])).toBe(true);
    expect(matchesSearch('f-00007', ['TRF-000071', null])).toBe(true);
    expect(matchesSearch('kitchen', ['Main Store', undefined])).toBe(false);
  });

  it('routes events to subscribers of their type until they unsubscribe', () => {
    const log: string[] = [];
    const off = subscribeLive('TRANSFER', { onData: event => log.push(`data:${event.id}`), onReset: () => log.push('reset') });
    dispatchLiveData({ type: 'TRANSFER', id: 't1', version: '1', op: 'UPSERT', fields: {} });
    dispatchLiveData({ type: 'REQUISITION', id: 'r1', version: '1', op: 'UPSERT', fields: {} });
    dispatchLiveReset(['REQUISITION', 'TRANSFER']);
    off();
    dispatchLiveData({ type: 'TRANSFER', id: 't2', version: '2', op: 'UPSERT', fields: {} });
    expect(log).toEqual(['data:t1', 'reset']);
  });

  it('useLiveRows: a burst of data_reset reloads once, after the burst; nothing after unmount', () => {
    vi.useFakeTimers();
    try {
      const onReset = vi.fn();
      const { unmount } = renderHook(() => useLiveRows('TRANSFER', { onReset }));
      for (let i = 0; i < 5; i += 1) {
        dispatchLiveReset(['TRANSFER']);
        vi.advanceTimersByTime(200);
      }
      expect(onReset).not.toHaveBeenCalled();
      vi.advanceTimersByTime(LIVE_RESET_DEBOUNCE_MS);
      expect(onReset).toHaveBeenCalledTimes(1);
      dispatchLiveReset(['TRANSFER']);
      unmount();
      vi.advanceTimersByTime(LIVE_RESET_DEBOUNCE_MS * 2);
      expect(onReset).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
