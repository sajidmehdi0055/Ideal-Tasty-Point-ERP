import { useEffect } from 'react';
import type { CurrentUser } from '../../lib/auth-types';

/*
 * Local copies of definitions that Frontend-POS adds to SHARED files on its
 * own branch (pos-2-contract 11.1, 14), kept here so this branch builds and
 * tests alone.
 *
 *   duplicate of shared definition added by Frontend-POS; Master dedupes at merge
 *
 * At merge: replace each export below with the shared one (re-export or
 * direct import) and delete what is left of this file. Everything is small and
 * free of heavy imports: App.tsx imports `isStationUser` eagerly.
 */

/**
 * duplicate of shared definition added by Frontend-POS; Master dedupes at merge
 * — `lib/live.ts` `LIVE_TOPICS` gains 'KDS_TICKET' (contract 9.2, 9.5).
 */
export const KDS_TICKET_TOPIC = 'KDS_TICKET';

/**
 * duplicate of shared definition added by Frontend-POS; Master dedupes at merge
 * — `lib/auth-types.ts` `Role` gains 'CASHIER' | 'STATION' and `CurrentUser`
 * (`UserBasics`) gains `pos_department: { id, name } | null` (contract 5.4, 11.1).
 */
export const STATION_ROLE = 'STATION';
export type StationUser = CurrentUser & { pos_department?: { id: string; name: string } | null };

/** A department screen login (role STATION, ADR-0023). */
export function isStationUser(user: Pick<CurrentUser, 'role'> | null | undefined): boolean {
  return (user?.role as string | undefined) === STATION_ROLE;
}

/**
 * duplicate of shared definition added by Frontend-POS; Master dedupes at merge
 * — `NotificationsProvider` `useExtraLiveTopics(topics)` (contract 9.5): while
 * a page is mounted its topics are added to the ONE app stream's
 * `X-Live-Topics` (the provider reconnects with the last v2 id) and dropped on
 * unmount. This stand-in only keeps the reference-counted set of extra topics
 * (nothing reads it on this branch, so `/kds` gets no KDS_TICKET events until
 * merge); the Master replaces it with the provider's hook.
 */
const extraTopicCounts = new Map<string, number>();

export function useExtraLiveTopics(topics: readonly string[]): void {
  const key = topics.join(',');
  useEffect(() => {
    const list = key ? key.split(',') : [];
    for (const topic of list) extraTopicCounts.set(topic, (extraTopicCounts.get(topic) ?? 0) + 1);
    return () => {
      for (const topic of list) {
        const left = (extraTopicCounts.get(topic) ?? 0) - 1;
        if (left > 0) extraTopicCounts.set(topic, left);
        else extraTopicCounts.delete(topic);
      }
    };
  }, [key]);
}

/** The extra topics asked by the pages mounted now (test seam of the stand-in above). */
export function currentExtraLiveTopics(): string[] {
  return [...extraTopicCounts.keys()].sort();
}
