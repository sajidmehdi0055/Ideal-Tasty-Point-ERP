import { useCallback, useEffect, useRef } from 'react';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { usePagedList } from '../../../lib/paging';
import { useCsvDownload as useSharedCsvDownload } from '../../../lib/use-csv-download';
import { describeLedgerError } from './messages';

/** One whole answer (balances, statement) with the loading, error and retry rules of `usePagedList`. `describe`: another module's error texts (Mahir 10.1). */
export function useAnswer<T>(key: string, load: () => Promise<T>, describe: (error: unknown) => string = describeLedgerError) {
  const { state, retry } = usePagedList<T>(key, async () => ({ rows: [await load()], nextCursor: null }), describe);
  return { state, value: state.status === 'live' ? (state.rows[0] ?? null) : null, retry };
}

/** Contract 1: no live rows; a list is read again when the window gets the focus back. */
export function useRefetchOnFocus(refetch: () => void): void {
  useEffect(() => {
    window.addEventListener('focus', refetch);
    return () => window.removeEventListener('focus', refetch);
  }, [refetch]);
}

/** One `Idempotency-Key` per write, kept for a retry of the same write. */
export function useRequestKeys(): (slot: string) => string {
  const keys = useRef(new Map<string, string>());
  return useCallback((slot: string) => {
    const key = keys.current.get(slot) ?? newIdempotencyKey();
    keys.current.set(slot, key);
    return key;
  }, []);
}

/** "CSV (Excel)": the file of the filters on screen, or the reason it could not be made (lib/use-csv-download). `describe`: another module's error texts (Mahir 10.1). */
export function useCsvDownload(download: () => Promise<{ blob: Blob; filename: string }>, describe: (error: unknown) => string = describeLedgerError) {
  const { downloading, exportCsv } = useSharedCsvDownload(download, describe, 'CSV nahi ban saki');
  return { downloading, run: exportCsv };
}
