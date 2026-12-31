import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SidebarPanel, SidebarRail, type SidebarPanelVariant } from '../Sidebar';
import { useOpenCategory } from '../sidebar-prefs';
import { navSectionsFor } from '../nav-items';
import type { Role } from '../../../lib/auth-types';
import { defaultPermissions } from '../../../test/permissions';
import { setNavBadge } from '../../../lib/nav-badges';

/** SidebarPanel with the open category it gets from AppShell. */
function Panel(props: Omit<ComponentProps<typeof SidebarPanel>, 'openCategory' | 'onOpenCategory'>) {
  const [openCategory, onOpenCategory] = useOpenCategory(props.sections, useLocation().pathname);
  return <SidebarPanel {...props} openCategory={openCategory} onOpenCategory={onOpenCategory} />;
}

function renderPanel(variant: SidebarPanelVariant, role: Role = 'MANAGER', path = '/items') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Panel
        variant={variant}
        sections={navSectionsFor(defaultPermissions(role))}
        navLabel="Primary"
      />
    </MemoryRouter>,
  );
}

describe('SidebarPanel', () => {
  it('shows Users only to an Owner (Identity 1A)', () => {
    const { unmount } = renderPanel('pinned', 'OWNER');
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Users', hidden: true })).toHaveAttribute('href', '/admin/users');
    unmount();

    for (const role of ['MANAGER', 'STORE_KEEPER'] as const) {
      const view = renderPanel('pinned', role);
      expect(screen.queryByRole('button', { name: 'Users' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Users', hidden: true })).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('shows the Users icon in the rail for an Owner only', () => {
    const { unmount } = render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('OWNER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: 'Users' })).toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('MANAGER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: 'Users' })).not.toBeInTheDocument();
  });

  it('lists every Inventory, Purchasing and Stock screen as live (Phase 2)', () => {
    renderPanel('pinned');
    for (const label of [/item master/i, /catalog settings/i, /suppliers/i, /purchases & rates/i, /purchase orders/i, /stock locations/i, /stock ledger/i]) {
      expect(screen.getByRole('link', { name: label, hidden: true })).not.toHaveTextContent('Pending');
    }
  });

  it('shows the main categories only, with the one of the page open (UI-MENU-001)', () => {
    renderPanel('pinned', 'OWNER');
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      'POS', 'Delivery', 'Customers', 'Sale reports', 'Purchase', 'Store', 'Kitchen & recipes', 'Accounting', 'Settings', 'Users', 'Collapse sidebar',
    ]);
    expect(screen.getAllByRole('button', { expanded: true }).map(button => button.textContent)).toEqual(['Store']);
    expect(screen.queryByRole('link', { name: 'Suppliers' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Item Master' })).toBeInTheDocument();
  });

  it('a category with one entry for this user is a direct link with the name of the entry', () => {
    render(
      <MemoryRouter>
        <Panel variant="pinned" sections={navSectionsFor(['wastage.view', 'pos.rider.view'])} navLabel="Primary" />
        <SidebarRail sections={navSectionsFor(['wastage.view', 'pos.rider.view'])} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/stock/wastage', '/stock/wastage']);
    expect(screen.getAllByRole('link', { name: 'Wastage' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Kitchen & recipes' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Delivery' })).toHaveLength(2);
  });

  it('scrolls the page entry into sight when pinned only; a peek must stay under the rail icons', () => {
    const scrolled: (string | null)[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent);
    };
    try {
      for (const variant of ['peek', 'drawer'] as const) renderPanel(variant, 'OWNER', '/stock/sales-usage').unmount();
      expect(scrolled).toEqual([]);
      renderPanel('pinned', 'OWNER', '/stock/sales-usage');
      expect(scrolled).toEqual(['Sales usage']);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('a page marks its own entry only, not the one its address starts with (Counter on Hall status)', () => {
    renderPanel('pinned', 'OWNER', '/pos/floor');
    expect(screen.getAllByRole('link', { current: 'page' }).map(link => link.textContent)).toEqual(['Hall status']);
  });

  it('shows the counts of a closed category on it, and on the entries once it is open', async () => {
    renderPanel('pinned', 'OWNER');
    act(() => {
      setNavBadge('/stock/recipe-approvals', 2);
      setNavBadge('/stock/wastage', 1);
    });
    expect(screen.getByTestId('category-badge-Kitchen & recipes')).toHaveTextContent('3 waiting');
    await userEvent.click(screen.getByRole('button', { name: /^Kitchen & recipes/ }));
    expect(screen.queryByTestId('category-badge-Kitchen & recipes')).not.toBeInTheDocument();
    expect(screen.getByTestId('nav-badge-/stock/recipe-approvals')).toHaveTextContent('2');
    act(() => {
      setNavBadge('/stock/recipe-approvals', 0);
      setNavBadge('/stock/wastage', 0);
    });
  });

  it('marks the current route as active', () => {
    renderPanel('pinned');
    expect(screen.getByRole('link', { name: /item master/i, hidden: true })).toHaveAttribute('aria-current', 'page');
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
  it('has one named icon per main category, marks the one of the page, and labels its expand button', () => {
    const onOpenCategory = vi.fn();
    render(
      <MemoryRouter initialEntries={['/catalog-settings']}>
        <SidebarRail sections={navSectionsFor(defaultPermissions('OWNER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" onOpenCategory={onOpenCategory} />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('link').map(link => link.getAttribute('aria-label'))).toEqual(['Dashboard']);
    expect(screen.getAllByRole('button')).toHaveLength(11); // ten categories and the expand button
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Store' })).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByRole('button', { name: 'Store' }));
    expect(onOpenCategory).toHaveBeenCalledWith(6, 'Store');
    expect(screen.getByRole('button', { name: 'Pin sidebar' })).toBeInTheDocument();
  });

  it('shows the counts of each category on its icon (Recipe approvals waiting, Riders late; QA Nit-1)', () => {
    render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor(defaultPermissions('OWNER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('rail-badge-Kitchen & recipes')).not.toBeInTheDocument();
    act(() => {
      setNavBadge('/stock/recipe-approvals', 3);
      setNavBadge('/pos/riders', 12);
    });
    expect(screen.getByTestId('rail-badge-Kitchen & recipes')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: 'Kitchen & recipes, 3 waiting' })).toBeInTheDocument();
    expect(screen.getByTestId('rail-badge-Delivery')).toHaveTextContent('9+');
    expect(screen.getByRole('button', { name: 'Delivery, 12 late' })).toBeInTheDocument();
    act(() => {
      setNavBadge('/stock/recipe-approvals', 0);
      setNavBadge('/pos/riders', 0);
    });
    expect(screen.queryByTestId('rail-badge-Kitchen & recipes')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kitchen & recipes' })).toBeInTheDocument();
  });
});

describe('Active item styling (UI-REFRESH-001, Direction A)', () => {
  it('the active panel link is tinted and has the left indicator bar', () => {
    renderPanel('pinned');
    const active = screen.getByRole('link', { name: /item master/i, hidden: true });
    expect(active).toHaveClass('bg-sidebar-item-active', 'text-sidebar-text-active', 'before:bg-sidebar-indicator');
    const inactive = screen.getByRole('link', { name: 'Stock Ledger' });
    expect(inactive).not.toHaveClass('bg-sidebar-item-active');
    expect(inactive).not.toHaveClass('before:bg-sidebar-indicator');
  });

  it('the active rail icon is tinted and has the left indicator bar', () => {
    render(
      <MemoryRouter initialEntries={['/stock/ledger']}>
        <SidebarRail sections={navSectionsFor(defaultPermissions('MANAGER'))} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    const active = screen.getByRole('button', { name: 'Store' });
    expect(active).toHaveAttribute('aria-current', 'true');
    expect(active).toHaveClass('bg-sidebar-item-active', 'text-sidebar-text-active', 'before:bg-sidebar-indicator');
    expect(screen.getByRole('button', { name: 'Purchase' })).not.toHaveClass('before:bg-sidebar-indicator');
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
        <Panel
          variant="pinned"
          sections={navSectionsFor(permissions)}
          navLabel="Primary"
        />
      </MemoryRouter>,
    );
  }
  // Entries of closed categories included.
  const linkNames = () => screen.queryAllByRole('link', { hidden: true }).map(link => link.textContent);

  it('shows a Store Keeper with item.view and stock.view only Item Master, Stock Ledger and Sales usage (POS-6)', () => {
    renderWith(['item.view', 'item.create', 'stock.view', 'stock.opening']);
    expect(linkNames()).toEqual(['Item Master', 'Stock Ledger', 'Department stock', 'Sales usage']);
    expect(screen.getByRole('button', { name: 'Store' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Purchase' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Users' })).not.toBeInTheDocument();
  });

  it('shows nothing (and no sections) without any view permission', () => {
    renderWith(['item.create', 'stock.opening']);
    expect(linkNames()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Store' })).not.toBeInTheDocument();
  });

  it.each([['uom.view'], ['brand.view'], ['pack_variant.view']])('shows Catalog Settings with %s alone', code => {
    renderWith([code]);
    // Mahir 11.2: All settings comes with any Settings screen.
    expect(linkNames()).toEqual(['All settings', 'Catalog Settings']);
  });

  it('maps Stock Locations to location.view, Suppliers to supplier.view and Purchases & Rates to purchase.view', () => {
    const first = renderWith(['location.view', 'supplier.view']);
    expect(linkNames()).toEqual(['Suppliers', 'Stock Locations']);
    expect(screen.getByRole('link', { name: /suppliers/i, hidden: true })).not.toHaveTextContent('Pending');
    expect(screen.queryByRole('link', { name: /purchases & rates/i, hidden: true })).not.toBeInTheDocument();
    first.unmount();

    renderWith(['purchase.view']);
    expect(linkNames()).toEqual(['Purchases & Rates']);
  });

  it('shows Purchases & Rates with purchase.view and Purchase Orders (after it) with po.view (Phase 2C/2D)', () => {
    renderWith(['supplier.view', 'item.view', 'purchase.view', 'po.view']);
    // Mahir 4.4 Part C (contract 5): Repeating orders follows with the same right.
    expect(linkNames()).toEqual(['Suppliers', 'Purchases & Rates', 'Purchase Orders', 'Repeating orders', 'Item Master']);
  });

  it('Mahir 4.4: the supplier ledger entries follow Suppliers; payments also show with only the record code', () => {
    const { unmount } = renderWith(['supplier.view', 'supplier.balance.view', 'supplier.payment.view', 'purchase.view']);
    expect(linkNames()).toEqual(['Suppliers', 'Supplier balances', 'Supplier payments', 'Purchases & Rates']);
    unmount();
    renderWith(['supplier.payment.record']);
    expect(linkNames()).toEqual(['Supplier payments']);
  });

  it('Mahir 4.4: the Accountant sees exactly the screens of the contract, the Cashier only his payments under Purchase', () => {
    const names = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
    // Mahir 4.4 Part B (contract 6): plus the Price list, read-only.
    // Mahir 8.1 (PKQ-179): the sales reports are for whoever sees the day report.
    // Mahir 10.1 (PKQ-192 Q-7 a, Q-8 a): plus the Accounting screens; Mahir 10.3 adds three.
    expect(names('ACCOUNTANT')).toEqual([
      'Dashboard', 'Z-report', 'Registers', 'Daily pack', 'Sale report', 'Bill wise', 'Item sale', 'Category & department', 'Hourly sales', 'Cancellations', 'Discounts', 'Kitchen & delivery time', 'Waiter', 'Day report',
      'Supplier balances', 'Supplier payments', 'Price list', 'Purchases & Rates', 'Purchase bills', 'Purchase returns',
      'Manual entries', 'To sort', 'Ledger', 'Trial balance', 'Checks', 'Chart of accounts', 'Automatic entries', 'Years & months',
    ]);
    expect(names('CASHIER')).toContain('Supplier payments');
    expect(names('CASHIER')).not.toContain('Supplier balances');
    expect(names('STORE_KEEPER')).not.toContain('Supplier payments');
  });

  it('Mahir 10.1: the Accounting group shows only the screens each accounts.* code opens, and nothing of later slices', () => {
    const labels = (codes: string[]) => navSectionsFor(codes).flatMap(section => section.items.map(item => `${section.label} › ${item.label}`));
    expect(labels(['accounts.entry.record'])).toEqual(['Accounting › Manual entries', 'Accounting › To sort']);
    expect(labels(['accounts.ledger.view'])).toEqual([
      'Accounting › Manual entries', 'Accounting › To sort', 'Accounting › Ledger', 'Accounting › Trial balance', 'Accounting › Checks', 'Accounting › Chart of accounts',
      'Accounting › Automatic entries', 'Accounting › Years & months',
    ]);
    expect(labels(['accounts.chart.manage'])).toEqual(['Accounting › Chart of accounts', 'Accounting › Automatic entries']);
    expect(labels(['accounts.period.lock'])).toEqual(['Accounting › Years & months']);
    // The two Owner-only codes open no screen by themselves.
    expect(labels(['accounts.entry.approve', 'accounts.period.reopen'])).toEqual([]);
    const names = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
    // The Manager writes entries and sees only his own (PKQ-192 Q-16 a) and To sort (PKQ-260); Cashier, Store Keeper and Kitchen see no Accounting.
    expect(names('MANAGER').filter(label => ['Manual entries', 'To sort', 'Ledger', 'Trial balance', 'Checks', 'Chart of accounts', 'Automatic entries', 'Years & months'].includes(label))).toEqual(['Manual entries', 'To sort']);
    expect(navSectionsFor(defaultPermissions('OWNER'), 'OWNER').find(section => section.label === 'Accounting')?.items.map(item => item.label)).toEqual(['Manual entries', 'To sort', 'Ledger', 'Trial balance', 'Checks', 'Chart of accounts', 'Automatic entries', 'Years & months']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION'] as const) expect(names(role)).not.toContain('Manual entries');
    for (const later of ['Cash book', 'Nafa nuqsan', 'Balance sheet']) expect(names('OWNER')).not.toContain(later);
    renderWith(['accounts.entry.record']);
    expect(screen.getByRole('link', { name: 'Manual entries', hidden: true })).toHaveAttribute('href', '/accounts/entries');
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

    it('shows Users and Roles & permissions only with users.manage', () => {
    const { unmount } = renderWith(defaultPermissions('MANAGER'));
    expect(screen.queryByRole('link', { name: 'Roles & permissions', hidden: true })).not.toBeInTheDocument();
    unmount();
    renderWith(['users.manage']);
    expect(linkNames()).toEqual(['Users', 'Roles & permissions', 'Devices and logins']);
    expect(screen.getByRole('link', { name: 'Devices and logins', hidden: true })).toHaveAttribute('href', '/admin/devices');
    expect(screen.getByRole('link', { name: 'Roles & permissions', hidden: true })).toHaveAttribute('href', '/admin/permissions');
  });

  it('shows Settings → Data import only with data.import (ADR-0017: Owner only)', () => {
    for (const role of ['MANAGER', 'STORE_KEEPER'] as const) {
      const { unmount } = renderWith(defaultPermissions(role));
      expect(screen.queryByRole('link', { name: 'Data import', hidden: true })).not.toBeInTheDocument();
      unmount();
    }
    const owner = renderWith(defaultPermissions('OWNER'));
    expect(screen.getByRole('link', { name: 'Data import', hidden: true })).toHaveAttribute('href', '/admin/import');
    owner.unmount();
    renderWith(['data.import']);
    expect(linkNames()).toEqual(['All settings', 'Data import']);
  });
});
