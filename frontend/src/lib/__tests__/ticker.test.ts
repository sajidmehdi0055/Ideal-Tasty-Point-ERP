import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTicker } from '../ticker';

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => vi.useRealTimers());

describe('createTicker', () => {
  it('starts at the real time after a pause (not at its last tick), ticks all listeners, stops with the last one', () => {
    const ticker = createTicker(1000);
    vi.setSystemTime(1_600_000);
    const heard = vi.fn();
    const stop = ticker.subscribe(heard);
    expect(ticker.now()).toBe(1_600_000);
    vi.advanceTimersByTime(2000);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(ticker.now()).toBe(1_602_000);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
