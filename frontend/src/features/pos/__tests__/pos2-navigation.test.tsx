import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { firstAllowedPath } from '../../../app/shell/HomeRedirect';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { ROLE_LABELS, ROLES } from '../../../lib/auth-types';
import { defaultPermissions } from '../../../test/permissions';

/* POS-2 contract 11.1: section "POS" — Counter, Kitchen screens, Business days, POS setup. */

const posItems = (role: Parameters<typeof defaultPermissions>[0], permissions = defaultPermissions(role)) =>
  navSectionsFor(permissions, role)
    .find(section => section.label === 'POS')
    ?.items.map(item => item.label) ?? [];

describe('POS-2 navigation (contract 11.1)', () => {
  it('a Cashier sees Counter and Business days (pos.day.manage by default), never POS setup, and lands on /pos', () => {
    // POS-3 13.1 adds My shift and Customers for the Cashier.
    // POS-5 14.1: + Approvals (his own requests).
    expect(posItems('CASHIER')).toEqual(['Counter', 'Hall abhi', 'Bookings', 'My shift', 'Customers', 'Shikayatein', 'Reviews', 'Approvals', 'Riders', 'Rider hub', 'Business days']);
    expect(firstAllowedPath(defaultPermissions('CASHIER'), 'CASHIER')).toBe('/pos');
    // Even with the menu codes, POS setup stays hidden for the Cashier role (POS-1 O-5).
    expect(posItems('CASHIER', [...defaultPermissions('CASHIER'), 'pos.setup'])).not.toContain('POS setup');
  });

  it('Owner and Manager see all four in order; Kitchen sees none; a STATION never gets Kitchen screens in a sidebar', () => {
    // POS-3 13.1: the POS-2 entries keep their order around the new ones.
    // POS-5 14.1: + Approvals and Day report.
    const all = ['Counter', 'Hall abhi', 'Bookings', 'My shift', 'Shifts', 'Customers', 'Shikayatein', 'Reviews', 'Credit approvals', 'Approvals', 'Z-report', 'Registers', 'Din ka pack', 'Sale report', 'Bill wise', 'Item sale', 'Category aur department', 'Ghante ke hisaab se', 'Kitchen aur delivery ka waqt', 'Waiter', 'Day report', 'Riders', 'Rider hub', 'Delivery setup', 'Kitchen screens', 'Business days', 'Billing setup', 'POS setup'];
    expect(posItems('OWNER')).toEqual(all);
    expect(posItems('MANAGER')).toEqual(all);
    expect(posItems('KITCHEN', [...defaultPermissions('KITCHEN'), 'pos.order.view', 'kds.ticket.view'])).toEqual([]);
    expect(posItems('STATION')).toEqual([]);
    // Owners still land on the first Inventory screen.
    expect(firstAllowedPath(defaultPermissions('OWNER'), 'OWNER')).toBe('/dashboard'); // DASH-1
  });

  it('roles and labels: Cashier and Department screen', () => {
    // The Purchaser module was removed (owner 2026-12-15): PURCHASER is no longer offered.
    expect(ROLES).toEqual(['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION']);
    expect(ROLE_LABELS.CASHIER).toBe('Cashier');
    expect(ROLE_LABELS.STATION).toBe('Department screen');
  });

  it('breadcrumbs', () => {
    expect(getBreadcrumb('/pos')).toEqual({ title: 'Counter', crumbs: ['POS', 'Counter'] });
    expect(getBreadcrumb('/pos/days')).toEqual({ title: 'Business days', crumbs: ['POS', 'Business days'] });
    expect(getBreadcrumb('/kds')).toEqual({ title: 'Kitchen screens', crumbs: ['POS', 'Kitchen screens'] });
    expect(getBreadcrumb('/pos-setup/menu').crumbs).toEqual(['POS setup', 'Menu']);
  });

  it('the Counter, Business days and Kitchen screens are lazy chunks; the shell never imports them statically', () => {
    const src = resolve(__dirname, '../../..');
    const routes = readFileSync(resolve(src, 'app/routes.ts'), 'utf8');
    expect(routes).toContain("posOrder: () => import('../features/pos/order')");
    expect(routes).toContain("kds: () => import('../features/kitchen-screen')");
    expect(routes).toContain("KdsPage: screen('kds', 'KdsPage')");
    const app = readFileSync(resolve(src, 'App.tsx'), 'utf8');
    for (const path of ['/pos', '/pos/days', '/kds']) expect(app).toContain(`path="${path}"`);
    for (const file of ['App.tsx', 'app/routes.ts', 'app/shell/nav-items.ts', 'app/shell/breadcrumbs.ts', 'app/shell/AppShell.tsx', 'main.tsx']) {
      const text = readFileSync(resolve(src, file), 'utf8');
      // The one allowed static import: the small eager STATION gate (pos-2-contract 18.4), never the kds chunk itself.
      const imports = text.split('\n').filter(line => /^import[^;]*features\/(pos|kitchen-screen)/.test(line));
      expect(imports, file).toEqual(file === 'App.tsx' ? ["import { isStationUser, StationAwareLoginPage, StationScreen } from './features/kitchen-screen/station-gate';"] : []);
    }
  });
});
