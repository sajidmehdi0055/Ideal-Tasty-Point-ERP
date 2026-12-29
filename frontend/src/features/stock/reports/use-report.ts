import { useEffect, useState } from 'react';
import { describeReportError } from './shared';

export type ReportLoad<Report> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; report: Report };

/**
 * One report answer for the current filters (Mahir 6.9: Low stock and the Purchase demand sheet; 6.6), null = nothing to ask yet. Read when the screen
 * opens and when a filter changes, never by itself (contract D-12); an answer of older filters is dropped.
 */
export function useReport<Filters, Report>(filters: Filters | null, read: (filters: Filters) => Promise<Report>): { load: ReportLoad<Report>; reload: () => void } {
  const key = JSON.stringify(filters);
  const [token, setToken] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; load: ReportLoad<Report> } | null>(null);
  useEffect(() => {
    if (key === 'null') return undefined;
    let ignore = false;
    read(JSON.parse(key) as Filters).then(
      report => {
        if (!ignore) setAnswer({ key, load: { status: 'live', report } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ key, load: { status: 'error', message: describeReportError(error) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, read]);
  return {
    load: answer && answer.key === key ? answer.load : { status: 'loading' },
    reload: () => {
      setAnswer(null);
      setToken(value => value + 1);
    },
  };
}
