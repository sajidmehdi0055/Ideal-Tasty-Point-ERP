import { afterEach, beforeEach, expect } from 'vitest';

/**
 * Errors that would end a real API process (nobody listens to them). While a test runs they are collected here instead of
 * by vitest, so the test that causes one fails itself; call in a describe block.
 */
export function noUncaughtErrors(): { errors: string[] } {
  const seen = { errors: [] as string[] };
  const events = ['uncaughtException', 'unhandledRejection'] as const;
  const collect = (error: unknown) => { seen.errors.push(error instanceof Error ? error.message : String(error)); };
  let before: NodeJS.UncaughtExceptionListener[][] = [];
  beforeEach(() => {
    seen.errors = [];
    before = events.map(event => process.listeners(event as 'uncaughtException'));
    for (const event of events) process.removeAllListeners(event).on(event, collect);
  });
  afterEach(async () => {
    // Errors of the last statements still arrive with the next packets.
    await new Promise(done => setTimeout(done, 50));
    events.forEach((event, i) => {
      process.removeAllListeners(event);
      for (const listener of before[i]!) process.on(event as 'uncaughtException', listener);
    });
    expect(seen.errors).toEqual([]);
  });
  return seen;
}
