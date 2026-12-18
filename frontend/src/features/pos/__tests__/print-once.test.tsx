import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePrintOnce } from '../pay/receipt/print';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('usePrintOnce', () => {
  it('kitchen slip (catchPrintError=false): a print error is not swallowed, and onDone still runs', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'print').mockImplementation(() => {
      throw new Error('no printer');
    });
    const onDone = vi.fn();
    renderHook(() => usePrintOnce(onDone, false));
    expect(() => vi.runAllTimers()).toThrow('no printer');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('receipt / report (default): a print error is ignored, and onDone runs once', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'print').mockImplementation(() => {
      throw new Error('no printer');
    });
    const onDone = vi.fn();
    renderHook(() => usePrintOnce(onDone));
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
