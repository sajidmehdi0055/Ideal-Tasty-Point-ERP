import { useEffect, useState } from 'react';
import { KDS_TEXT } from './messages';

/**
 * Connection state of a department screen (pos-2-contract 11.4): a header dot
 * "Live" (green) / "Reconnecting…" (amber), and after 10 s without a
 * connection a full-width red bar; it goes as soon as the stream is live again.
 */
export const NOT_CONNECTED_AFTER_MS = 10_000;

/** True once the stream has not been live for NOT_CONNECTED_AFTER_MS. */
export function useNotConnected(live: boolean): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (live) return;
    const timer = setTimeout(() => setDown(true), NOT_CONNECTED_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setDown(false);
    };
  }, [live]);
  return down && !live;
}

export function ConnectionDot({ live }: { live: boolean }) {
  return (
    <span role="status" className="flex items-center gap-2 text-[18px] font-semibold">
      <span aria-hidden="true" className={`h-4 w-4 rounded-full ${live ? 'bg-success-600' : 'bg-warning-600 animate-pulse motion-reduce:animate-none'}`} />
      {live ? KDS_TEXT.live : KDS_TEXT.reconnecting}
    </span>
  );
}

export function NotConnectedBar({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p role="alert" className="bg-danger-solid px-4 py-3 text-center text-[22px] font-extrabold text-on-action">
      {KDS_TEXT.notConnected}
    </p>
  );
}
