import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SidebarPanel, SidebarRail, type SidebarPanelVariant } from '../Sidebar';
import { navSectionsFor } from '../nav-items';
import type { Role } from '../../../lib/auth-types';
import { defaultPermissions } from '../../../test/permissions';
import { setNavBadge } from '../../../lib/nav-badges';

function renderPanel(variant: SidebarPanelVariant, collapsed: string[] = [], role: Role = 'MANAGER') {
  return render(
    <MemoryRouter initialEntries={['/items']}>
      <SidebarPanel
        variant={variant}
        sections={navSectionsFor(defaultPermissions(role))}
        navLabel="Primary"
        collapsedGroups={new Set(collapsed)}
        onToggleGroup={vi.fn()}
      />
    </MemoryRouter>,
  );
}

describe('SidebarPanel', () => {
  it('shows Administration → Users only to an Owner (Identity 1A)', () => {
    const { unmount } = renderPanel('pinned', [], 'OWNER');
    expect(screen.getByRole('button', { name: 'Administration' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Users' })).toHaveAttribute('href', '/admin/users');
    unmount();

    for (const role of ['MANAGER', 'STORE_KEEPER'] as const) {
      const view = renderPanel('pinned', [], role);
      expect(screen.queryByRole('button', { name: 'Administration' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('shows the Users link in the icon rail for an Owner only', () => {
    const { unmount } = render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('OWNER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Users' })).toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('MANAGER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
  });

  it('lists every Inventory, Purchasing and Stock screen as live (Phase 2)', () => {
    renderPanel('pinned');
    for (const label of [/item master/i, /catalog settings/i, /suppliers/i, /purchases & rates/i, /purchase orders/i, /stock locations/i, /stock ledger/i]) {
      expect(screen.getByRole('link', { name: label })).not.toHaveTextContent('Pending');
    }
  });

  it('groups nav items under Inventory, Purchasing and Stock', () => {
    renderPanel('pinned');
    for (const section of ['Inventory', 'Purchasing', 'Stock']) {
      expect(screen.getByRole('button', { name: section })).toHaveAttribute('aria-expanded', 'true');
    }
  });

  it('hides the links of a collapsed group', () => {
    renderPanel('pinned', ['Purchasing']);
    expect(screen.getByRole('button', { name: 'Purchasing' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /suppliers/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /item master/i })).toBeInTheDocument();
  });

  it('marks the current route as active', () => {
    renderPanel('pinned');
    expect(screen.getByRole('link', { name: /item master/i })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    ['pinned', 'Collapse sidebar'],
    ['peek', 'Pin sidebar'],
    ['drawer', 'Close navigation'],
  ] as const)('%s variant shows its own control (%s)', (variant, control) => {
    renderPanel(variant);
    expect(screen.getByRole('button', { name: control })).toBeInTheDocument();
  });
});

describe('SidebarRail', () => {
  it('labels every icon link and its expand button', () => {
    render(
      <MemoryRouter initialEntries={['/catalog-settings']}>
        <SidebarRail sections={navSectionsFor(defaultPermissions('MANAGER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Catalog Settings' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Stock Ledger' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Suppliers' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Purchases & Rates' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin sidebar' })).toBeInTheDocument();
  });

  it('shows the sidebar counts on the collapsed rail too (Recipe approvals waiting, Riders late; QA Nit-1)', () => {
    render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('OWNER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('rail-badge-/stock/recipe-approvals')).not.toBeInTheDocument();
    act(() => {
      setNavBadge('/stock/recipe-approvals', 3);
      setNavBadge('/pos/riders', 12);
    });
    expect(screen.getByTestId('rail-badge-/stock/recipe-approvals')).toHaveTextContent('3');
    expect(screen.getByRole('link', { name: 'Recipe approvals, 3 waiting' })).toBeInTheDocument();
    expect(screen.getByTestId('rail-badge-/pos/riders')).toHaveTextContent('9+');
    expect(screen.getByRole('link', { name: 'Riders, 12 late' })).toBeInTheDocument();
    act(() => {
      setNavBadge('/stock/recipe-approvals', 0);
      setNavBadge('/pos/riders', 0);
    });
    expect(screen.queryByTestId('rail-badge-/stock/recipe-approvals')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Recipe approvals' })).toBeInTheDocument();
  });
});

describe('Active item styling (UI-REFRESH-001, Direction A)', () => {
  it('the active panel link is tinted and has the left indicator bar', () => {
    renderPanel('pinned');
    const active = screen.getByRole('link', { name: /item master/i });
    expect(active).toHaveClass('bg-sidebar-item-active', 'text-sidebar-text-active', 'before:bg-sidebar-indicator');
    const inactive = screen.getByRole('link', { name: /catalog settings/i });
    expect(inactive).not.toHaveClass('bg-sidebar-item-active');
    expect(inactive).not.toHaveClass('before:bg-sidebar-indicator');
  });

  it('the active rail icon is tinted and has the left indicator bar', () => {
    render(
      <MemoryRouter initialEntries={['/stock/ledger']}>
        <SidebarRail sections={navSectionsFor(defaultPermissions('MANAGER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    const active = screen.getByRole('link', { name: 'Stock Ledger' });
    expect(active).toHaveAttribute('aria-current', 'page');
    expect(active).toHaveClass('bg-sidebar-item-active', 'text-sidebar-text-active', 'before:bg-sidebar-indicator');
    expect(screen.getByRole('link', { name: 'Item Master' })).not.toHaveClass('before:bg-sidebar-indicator');
  });

  it('uses sidebar tokens only (no hard-coded colours), so Light and Dark both work', () => {
    const { container } = renderPanel('pinned');
    const html = container.innerHTML;
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(html).not.toMatch(/\b(bg|text|border)-(white|black|slate|gray|zinc|neutral|red|blue|amber|green)\b/);
  });
});

describe('Sidebar visibility by permission (Identity 1B)', () => {
  function renderWith(permissions: string[]) {
    return render(
      <MemoryRouter initialEntries={['/items']}>
        <SidebarPanel
          variant="pinned"
          sections={navSectionsFor(permissions)}
          navLabel="Primary"
          collapsedGroups={new Set()}
          onToggleGroup={vi.fn()}
        />
      </MemoryRouter>,
    );
  }
  const linkNames = () => screen.queryAllByRole('link').map(link => link.textContent);

  it('shows a Store Keeper with item.view and stock.view only Item Master, Stock Ledger and Sales usage (POS-6)', () => {
    renderWith(['item.view', 'item.create', 'stock.view', 'stock.opening']);
    expect(linkNames()).toEqual(['Item Master', 'Stock Ledger', 'Department ka stock', 'Sales usage']);
    expect(screen.getByRole('button', { name: 'Inventory' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Purchasing' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Administration' })).not.toBeInTheDocument();
  });

  it('shows nothing (and no sections) without any view permission', () => {
    renderWith(['item.create', 'stock.opening']);
    expect(linkNames()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Inventory' })).not.toBeInTheDocument();
  });

  it.each([['uom.view'], ['brand.view'], ['pack_variant.view']])('shows Catalog Settings with %s alone', code => {
    renderWith([code]);
    expect(linkNames()).toEqual(['Catalog Settings']);
  });

  it('maps Stock Locations to location.view, Suppliers to supplier.view and Purchases & Rates to purchase.view', () => {
    const first = renderWith(['location.view', 'supplier.view']);
    expect(linkNames()).toEqual(['Suppliers', 'Stock Locations']);
    expect(screen.getByRole('link', { name: /suppliers/i })).not.toHaveTextContent('Pending');
    expect(screen.queryByRole('link', { name: /purchases & rates/i })).not.toBeInTheDocument();
    first.unmount();

    renderWith(['purchase.view']);
    expect(linkNames()).toEqual(['Purchases & Rates']);
  });

  it('shows Purchases & Rates with purchase.view and Purchase Orders (after it) with po.view (Phase 2C/2D)', () => {
    renderWith(['supplier.view', 'item.view', 'purchase.view', 'po.view']);
    // Mahir 4.4 Part C (contract 5): Repeating orders follows with the same right.
    expect(linkNames()).toEqual(['Item Master', 'Suppliers', 'Purchases & Rates', 'Purchase Orders', 'Repeating orders']);
  });

  it('Mahir 4.4: the supplier ledger entries follow Suppliers; payments also show with only the record code', () => {
    const { unmount } = renderWith(['supplier.view', 'supplier.balance.view', 'supplier.payment.view', 'purchase.view']);
    expect(linkNames()).toEqual(['Suppliers', 'Supplier balances', 'Supplier payments', 'Purchases & Rates']);
    unmount();
    renderWith(['supplier.payment.record']);
    expect(linkNames()).toEqual(['Supplier payments']);
  });

  it('Mahir 4.4: the Accountant sees exactly the screens of the contract, the Cashier only his payments under Purchasing', () => {
    const names = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
    // Mahir 4.4 Part B (contract 6): plus the Price list, read-only.
    // Mahir 8.1 (PKQ-179): the sales reports are for whoever sees the day report.
    // Mahir 10.1 (PKQ-192 Q-7 a, Q-8 a): plus the five Accounting screens.
    expect(names('ACCOUNTANT')).toEqual([
      'Dashboard', 'Supplier balances', 'Supplier payments', 'Price list', 'Purchases & Rates', 'Purchase bills', 'Purchase returns', 'Z-report', 'Registers', 'Din ka pack', 'Sale report', 'Bill wise', 'Item sale', 'Category aur department', 'Ghante ke hisaab se', 'Kitchen aur delivery ka waqt', 'Waiter', 'Day report',
      'Hath se entry', 'Khata (ledger)', 'Trial balance', 'Khaton ki list', 'Saal aur mahine',
    ]);
    expect(names('CASHIER')[0]).toBe('Supplier payments');
    expect(names('CASHIER')).not.toContain('Supplier balances');
    expect(names('STORE_KEEPER')).not.toContain('Supplier payments');
  });

  it('Mahir 10.1: the Accounting group shows only the screens each accounts.* code opens, and nothing of later slices', () => {
    const labels = (codes: string[]) => navSectionsFor(codes).flatMap(section => section.items.map(item => `${section.label} › ${item.label}`));
    expect(labels(['accounts.entry.record'])).toEqual(['Accounting › Hath se entry']);
    expect(labels(['accounts.ledger.view'])).toEqual([
      'Accounting › Hath se entry', 'Accounting › Khata (ledger)', 'Accounting › Trial balance', 'Accounting › Khaton ki list', 'Accounting › Saal aur mahine',
    ]);
    expect(labels(['accounts.chart.manage'])).toEqual(['Accounting › Khaton ki list']);
    expect(labels(['accounts.period.lock'])).toEqual(['Accounting › Saal aur mahine']);
    // The two Owner-only codes open no screen by themselves.
    expect(labels(['accounts.entry.approve', 'accounts.period.reopen'])).toEqual([]);
    const names = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
    // The Manager writes entries and sees only his own (PKQ-192 Q-16 a); Cashier, Store Keeper and Kitchen see no Accounting.
    expect(names('MANAGER').filter(label => ['Hath se entry', 'Khata (ledger)', 'Trial balance', 'Khaton ki list', 'Saal aur mahine'].includes(label))).toEqual(['Hath se entry']);
    expect(names('OWNER').slice(-9, -4)).toEqual(['Hath se entry', 'Khata (ledger)', 'Trial balance', 'Khaton ki list', 'Saal aur mahine']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION'] as const) expect(names(role)).not.toContain('Hath se entry');
    for (const later of ['Cash book', 'Nafa nuqsan', 'Balance sheet', 'Khud banne wali entries']) expect(names('OWNER')).not.toContain(later);
    renderWith(['accounts.entry.record']);
    expect(screen.getByRole('link', { name: 'Hath se entry' })).toHaveAttribute('href', '/accounts/entries');
  });

  it('Mahir 4.4 Part B: the Price list follows Supplier payments with supplier.price.view only', () => {
    const { unmount } = renderWith(['supplier.view', 'supplier.payment.view', 'purchase.view', 'supplier.price.view']);
    expect(linkNames()).toEqual(['Suppliers', 'Supplier payments', 'Price list', 'Purchases & Rates']);
    unmount();
    renderWith(['supplier.view', 'supplier.payment.view', 'purchase.view']);
    expect(linkNames()).not.toContain('Price list');
    const names = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
    expect(names('MANAGER')).toContain('Price list');
    expect(names('STORE_KEEPER')).not.toContain('Price list');
    expect(names('CASHIER')).not.toContain('Price list');
  });

    it('shows Administration → Users and Roles & permissions only with users.manage', () => {
    const { unmount } = renderWith(defaultPermissions('MANAGER'));
    expect(screen.queryByRole('link', { name: 'Roles & permissions' })).not.toBeInTheDocument();
    unmount();
    renderWith(['users.manage']);
    expect(linkNames()).toEqual(['Users', 'Roles & permissions', 'Devices and logins']);
    expect(screen.getByRole('link', { name: 'Devices and logins' })).toHaveAttribute('href', '/admin/devices');
    expect(screen.getByRole('link', { name: 'Roles & permissions' })).toHaveAttribute('href', '/admin/permissions');
  });

  it('shows Administration → Data import only with data.import (ADR-0017: Owner only)', () => {
    for (const role of ['MANAGER', 'STORE_KEEPER'] as const) {
      const { unmount } = renderWith(defaultPermissions(role));
      expect(screen.queryByRole('link', { name: 'Data import' })).not.toBeInTheDocument();
      unmount();
    }
    const owner = renderWith(defaultPermissions('OWNER'));
    expect(screen.getByRole('link', { name: 'Data import' })).toHaveAttribute('href', '/admin/import');
    owner.unmount();
    renderWith(['data.import']);
    expect(linkNames()).toEqual(['Data import']);
  });
});
