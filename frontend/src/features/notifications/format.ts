import { formatDate, formatTime, karachiDayKey } from '../../lib/format';
import type { Resolution, ResolutionOutcome } from './types';

/**
 * Links stay inside the ERP (design 2.2): exactly one leading slash and a
 * fixed character class, the same rule as the database CHECK. Anything else
 * opens the notification centre instead.
 */
export const LINK_PATTERN = /^\/(?!\/)[A-Za-z0-9/_?=&.-]*$/;

export function safeLink(link: string): string {
  return LINK_PATTERN.test(link) && !link.includes('\\') ? link : '/notifications';
}

const OUTCOME_LABELS: Record<ResolutionOutcome, string> = {
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  MIXED: 'Decided',
  NOT_NEEDED: 'No longer needed',
  SENT: 'Sent',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
  RECEIVED: 'Received',
  SENT_BACK: 'Sent back for recount',
  FINALISED: 'Finalised',
  SUPERSEDED: 'Superseded',
  WITHDRAWN: 'Withdrawn',
  STALE: 'Closed: the order changed',
  WRITTEN_OFF: 'Written off',
  DUE: 'Put in Due',
  RETURNED: 'Rider back',
};

/** "Approved by Ali · 10:42" (design 4.3); "Received at POS 2 by Ali · 15:05" when the resolve names a counter (POS-4 9.1). */
export function resolutionText(resolution: Resolution): string {
  const label = OUTCOME_LABELS[resolution.outcome] ?? resolution.outcome;
  const at = resolution.counter_name ? ` at ${resolution.counter_name}` : '';
  const by = resolution.by_name && resolution.outcome !== 'SUPERSEDED' ? ` by ${resolution.by_name}` : '';
  return `${label}${at}${by} · ${formatTime(resolution.at)}`;
}

export function resolutionTone(outcome: ResolutionOutcome): 'success' | 'danger' | 'neutral' {
  if (outcome === 'APPROVED' || outcome === 'RECEIVED' || outcome === 'FINALISED' || outcome === 'SENT') return 'success';
  if (outcome === 'REJECTED') return 'danger';
  return 'neutral';
}

/** "just now", "2 min ago", "3 h ago", then the date (Asia/Karachi). */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const seconds = Math.floor((now.getTime() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24 && karachiDayKey(iso) === karachiDayKey(now)) return `${hours} h ago`;
  return `${formatDate(iso)}, ${formatTime(iso)}`;
}

/** "9+" above nine (design 9, bell badge). */
export function badgeCount(count: number): string {
  return count > 9 ? '9+' : String(count);
}
