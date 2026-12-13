import { describe, expect, it } from 'vitest';
import { badgeCount, relativeTime, resolutionText, safeLink } from '../format';

describe('notification formatting and link safety', () => {
  it('keeps in-app links and replaces anything else with the notification centre (design 2.2, 8c)', () => {
    for (const good of ['/stock/demands/req-7', '/transfers?open=trf-2', '/stock/negative']) expect(safeLink(good)).toBe(good);
    for (const bad of ['//evil.example', '/\\evil', 'https://evil.example/', '/a b', 'javascript:alert(1)', '', 'stock/demands', '/x@y', '/a:b']) {
      expect({ bad, link: safeLink(bad) }).toEqual({ bad, link: '/notifications' });
    }
  });

  it('formats outcomes, relative times and the badge', () => {
    expect(resolutionText({ outcome: 'APPROVED', by_name: 'Ali', at: '2026-12-10T05:42:00.000Z' })).toBe('Approved by Ali · 10:42');
    expect(resolutionText({ outcome: 'SUPERSEDED', by_name: null, at: '2026-12-10T05:42:00.000Z' })).toBe('Superseded · 10:42');
    expect(resolutionText({ outcome: 'RECEIVED', by_name: 'Ali', at: '2026-12-10T05:42:00.000Z', counter_name: 'POS 2' })).toBe('Received at POS 2 by Ali · 10:42');
    expect(resolutionText({ outcome: 'RECEIVED', by_name: 'Ali', at: '2026-12-10T05:42:00.000Z', counter_name: null })).toBe('Received by Ali · 10:42');
    const now = new Date('2026-12-10T06:00:00.000Z');
    expect(relativeTime('2026-12-10T05:59:40.000Z', now)).toBe('just now');
    expect(relativeTime('2026-12-10T05:58:00.000Z', now)).toBe('2 min ago');
    expect(relativeTime('2026-12-10T03:00:00.000Z', now)).toBe('3 h ago');
    expect(relativeTime('2026-12-08T03:00:00.000Z', now)).toBe('08 Dec 2026, 08:00');
    expect(badgeCount(3)).toBe('3');
    expect(badgeCount(10)).toBe('9+');
  });
});
