import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { appendNew, queryString, upsertRow, useDebouncedValue, usePagedList, type PageResult } from './paging';

describe('paging helpers (ADR-0021)', () => {
  it('queryString sends only defined, non-empty values', () => {
    expect(queryString({ a: 'x', b: undefined, c: null, d: '', e: 2, f: true })).toBe('?a=x&e=2&f=true');
    expect(queryString({})).toBe('');
  });

  it('upsertRow replaces a row by id or puts a new one first', () => {
    const rows = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }];
    expect(upsertRow(rows, { id: 'b', v: 3 })).toEqual([{ id: 'a', v: 1 }, { id: 'b', v: 3 }]);
    expect(upsertRow(rows, { id: 'c', v: 4 })).toEqual([{ id: 'c', v: 4 }, ...rows]);
    expect(rows[1]).toEqual({ id: 'b', v: 2 });
  });

  it('appendNew drops rows of the next page that are already shown', () => {
    expect(appendNew([{ id: 'a' }, { id: 'saved' }], [{ id: 'b' }, { id: 'saved' }])).toEqual([{ id: 'a' }, { id: 'saved' }, { id: 'b' }]);
  });

  it('Load more after a locally saved row never shows that row twice', async () => {
    const pages: Record<string, PageResult<{ id: string }>> = {
      '': { rows: [{ id: '1' }, { id: '2' }], nextCursor: 'c2' },
      c2: { rows: [{ id: 'saved-earlier' }, { id: '3' }], nextCursor: null },
    };
    const { result } = renderHook(() => usePagedList('k', async cursor => pages[cursor ?? '']!, () => 'failed'));
    await waitFor(() => expect(result.current.state.status).toBe('live'));
    // A purchase dated earlier than the loaded rows was recorded here and put into the list.
    act(() => result.current.patch(rows => [{ id: 'saved-earlier' }, ...rows]));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.state).toMatchObject({ nextCursor: null }));
    expect(result.current.state).toMatchObject({ rows: [{ id: 'saved-earlier' }, { id: '1' }, { id: '2' }, { id: '3' }] });
  });

  it('useDebouncedValue settles after the delay', async () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 20), { initialProps: { value: 'a' } });
    rerender({ value: 'ab' });
    expect(result.current).toBe('a');
    await waitFor(() => expect(result.current).toBe('ab'));
  });

  it('usePagedList loads the first page, appends the next, patches rows and drops answers of an older key', async () => {
    const pages: Record<string, PageResult<{ id: string }>> = {
      'k1:': { rows: [{ id: '1' }], nextCursor: 'c2' },
      'k1:c2': { rows: [{ id: '2' }], nextCursor: null },
      'k2:': { rows: [{ id: 'x' }], nextCursor: null },
    };
    const { result, rerender } = renderHook(
      ({ key }) => usePagedList(key, async cursor => pages[`${key}:${cursor ?? ''}`]!, () => 'failed'),
      { initialProps: { key: 'k1' } },
    );
    expect(result.current.state.status).toBe('loading');
    await waitFor(() => expect(result.current.state.status).toBe('live'));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.state).toMatchObject({ rows: [{ id: '1' }, { id: '2' }], nextCursor: null }));
    act(() => result.current.patch(rows => rows.filter(row => row.id !== '1')));
    expect(result.current.state).toMatchObject({ rows: [{ id: '2' }] });
    rerender({ key: 'k2' });
    expect(result.current.state.status).toBe('loading');
    await waitFor(() => expect(result.current.state).toMatchObject({ rows: [{ id: 'x' }] }));
  });

  it('usePagedList shows an error and retries', async () => {
    let fail = true;
    const { result } = renderHook(() =>
      usePagedList('k', async () => {
        if (fail) throw new Error('down');
        return { rows: [{ id: '1' }], nextCursor: null };
      }, () => 'Could not load'),
    );
    await waitFor(() => expect(result.current.state).toEqual({ status: 'error', message: 'Could not load' }));
    fail = false;
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state.status).toBe('live'));
  });
});
