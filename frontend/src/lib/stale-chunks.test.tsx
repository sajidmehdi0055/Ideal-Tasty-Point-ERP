import { afterEach, describe, expect, it, vi } from 'vitest';
import { lazy } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { RouteError } from '../app/RouteError';
import { installStaleChunkReload, isStaleChunkError, reloadOnceForStaleChunks } from './stale-chunks';

/** QA 2026-12-10: a tab on the old deploy asks for chunks that no longer exist. */
function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

describe('stale chunks after a deploy', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('vite:preloadError reloads once; another within a minute does not (no loop); later it may again', () => {
    let now = 1_000_000;
    const reload = vi.fn();
    const deps = { storage: memoryStorage(), reload, now: () => now };
    const remove = installStaleChunkReload(window, deps);
    const first = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented).toBe(true);
    now += 30_000;
    const second = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(second);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.defaultPrevented).toBe(false);
    now += 60_000;
    expect(reloadOnceForStaleChunks(deps)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    remove();
  });

  it('recognises the missing-chunk errors of Chrome, Firefox and Safari, and nothing else', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/A-1.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('a screen whose chunk is gone shows "The app was updated" with Reload (after the one automatic reload)', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    window.sessionStorage.setItem('itp-erp:stale-chunk-reload', String(Date.now())); // the automatic reload already happened
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/StockLedgerPage-old.js')));
    const router = createMemoryRouter([{ path: '*', element: <Gone />, errorElement: <RouteError /> }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('The app was updated')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('any other screen error says "Something went wrong" and never reloads by itself', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Broken(): never {
      throw new Error('boom');
    }
    const router = createMemoryRouter([{ path: '*', element: <Broken />, errorElement: <RouteError /> }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });
});
