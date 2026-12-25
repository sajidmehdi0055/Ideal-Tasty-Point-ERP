import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../../lib/api-client';
import { ageText, resetCopyAge } from '../../../lib/copy-status';
import { COPY_POLL_MS, CopyBar } from '../CopyBar';

const answer = (age: string | null) => new Response('{}', { status: 200, headers: age === null ? {} : { 'X-ITP-Copy-Age': age } });

describe('CopyBar', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    act(() => resetCopyAge());
  });

  it("shows nothing and asks nothing on the restaurant's own server", async () => {
    const fetchMock = vi.fn(async () => answer(null));
    vi.stubGlobal('fetch', fetchMock);
    render(<CopyBar />);
    await act(async () => { await apiClient.get('/api/inventory/items'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * COPY_POLL_MS); });
    expect(screen.queryByTestId('copy-bar')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says live on the copy, then since when the restaurant is not connected, then live again', async () => {
    let age = '3';
    vi.stubGlobal('fetch', vi.fn(async () => answer(age)));
    render(<CopyBar />);
    await act(async () => { await apiClient.get('/api/inventory/items'); });
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Live');
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Aakhri update: abhi');
    age = '725';
    await act(async () => { await vi.advanceTimersByTimeAsync(COPY_POLL_MS); });
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Dukaan ka server abhi juda nahi.');
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Aakhri update: 12 minute pehle');
    age = '2';
    await act(async () => { await vi.advanceTimersByTimeAsync(COPY_POLL_MS); });
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Live');
  });

  it('keeps counting when the VPS itself does not answer', async () => {
    let up = true;
    vi.stubGlobal('fetch', vi.fn(async () => { if (!up) throw new TypeError('offline'); return answer('0'); }));
    render(<CopyBar />);
    await act(async () => { await apiClient.get('/api/inventory/items'); });
    up = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * COPY_POLL_MS); });
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Aakhri update: 5 minute pehle');
  });

  it('says so while nothing has arrived yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer('none')));
    render(<CopyBar />);
    await act(async () => { await apiClient.get('/api/inventory/items'); });
    expect(screen.getByTestId('copy-bar')).toHaveTextContent('Abhi dukaan se data nahi aaya.');
  });

  it('words the age in whole minutes, hours and days', () => {
    expect([0, 59, 60, 3599, 3600, 86_399, 86_400, 200_000].map(ageText)).toEqual(['abhi', 'abhi', '1 minute pehle', '59 minute pehle', '1 ghanta pehle', '23 ghante pehle', '1 din pehle', '2 din pehle']);
  });
});
