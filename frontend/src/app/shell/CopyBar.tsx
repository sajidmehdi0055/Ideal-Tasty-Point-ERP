import { useEffect, useState } from 'react';
import { apiClient } from '../../lib/api-client';
import { ageText, COPY_LIVE_SECONDS, useCopyAge } from '../../lib/copy-status';

export const COPY_POLL_MS = 15_000;

/**
 * The bar on the VPS's copy (ADR-0028; owner-approved text, 2026-12-26): live, or since when the restaurant's server
 * is not connected. Shows nothing on the restaurant's own server.
 */
export function CopyBar() {
  const copy = useCopyAge();
  const isCopy = copy !== null;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isCopy) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      // The answer's header updates the age; without an answer the age shown keeps growing.
      apiClient.get('/api/sync/status').catch(() => undefined).finally(() => setNow(Date.now()));
    }, COPY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [isCopy]);

  if (!copy) return null;
  const age = copy.ageSeconds === null ? null : copy.ageSeconds + Math.max(0, Math.floor((now - copy.at) / 1000));
  const live = age !== null && age <= COPY_LIVE_SECONDS;
  return (
    <div
      role="status"
      data-testid="copy-bar"
      className={`flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b px-4 py-1.5 text-sm md:px-gutter ${
        live ? 'border-line bg-success-50 text-success-700' : 'border-warning-600 bg-warning-50 text-warning-700'
      }`}
    >
      <span className="font-semibold">
        <span aria-hidden="true">{live ? '● ' : '▲ '}</span>
        {live ? 'Live' : 'Dukaan ka server abhi juda nahi.'}
      </span>
      <span>{age === null ? 'Abhi dukaan se data nahi aaya.' : `Aakhri update: ${ageText(age)}`}</span>
      <span>Yahan sirf dekh sakte hain.</span>
    </div>
  );
}
