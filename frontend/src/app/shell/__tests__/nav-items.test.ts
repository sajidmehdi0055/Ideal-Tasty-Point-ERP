import { describe, expect, it } from 'vitest';
import { getBreadcrumb } from '../breadcrumbs';
import { LANDING_ORDER, NAV_SECTIONS, navPathFor } from '../nav-items';

const ENTRIES = NAV_SECTIONS.flatMap(section => section.items.map(item => ({ section: section.label, item })));

describe('the menu (UI-MENU-001)', () => {
  it('has the eleven main categories in the approved order', () => {
    expect(NAV_SECTIONS.map(section => section.label)).toEqual([
      'Dashboard', 'POS', 'Delivery', 'Customers', 'Sale reports', 'Purchase', 'Store', 'Kitchen & recipes', 'Accounting', 'Settings', 'Users',
    ]);
  });

  it('lost no entry of the menu before it, and offers each once', () => {
    const paths = ENTRIES.map(entry => entry.item.to);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of LANDING_ORDER) expect(paths).toContain(path);
    expect(new Set(LANDING_ORDER).size).toBe(71);
  });

  it.each(ENTRIES.map(entry => [entry.item.to, entry.section, entry.item.label] as const))('%s: the path above the page names %s and %s', (to, section, label) => {
    const { crumbs } = getBreadcrumb(to);
    expect(crumbs[0]).toBe(section);
    expect(crumbs[crumbs.length - 1]).toBe(label);
  });

  it('Bulk edit and Price groups have their path above the page, under Settings and POS setup', () => {
    expect(getBreadcrumb('/pos-setup/bulk')).toEqual({ title: 'Bulk edit', crumbs: ['Settings', 'POS setup', 'Bulk edit'] });
    expect(getBreadcrumb('/pos-setup/price-groups')).toEqual({ title: 'Price groups', crumbs: ['Settings', 'POS setup', 'Price groups'] });
  });

  it('finds the entry a page belongs to by its longest address', () => {
    expect(navPathFor('/pos')).toBe('/pos');
    expect(navPathFor('/pos/reports/day')).toBe('/pos/reports/day');
    expect(navPathFor('/items/new')).toBe('/items');
    expect(navPathFor('/stock/counts/daily-list')).toBe('/stock/counts');
    expect(navPathFor('/admin/permissions/who')).toBe('/admin/permissions');
    expect(navPathFor('/notifications')).toBeNull();
  });
});
