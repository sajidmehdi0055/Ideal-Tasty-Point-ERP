import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SidebarPanel, SidebarRail, type SidebarPanelVariant } from '../Sidebar';
import { navSectionsFor } from '../nav-items';
import type { Role } from '../../../lib/auth-types';

function renderPanel(variant: SidebarPanelVariant, collapsed: string[] = [], role: Role = 'MANAGER') {
  return render(
    <MemoryRouter initialEntries={['/items']}>
      <SidebarPanel
        variant={variant}
        sections={navSectionsFor(role)}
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
        <SidebarRail sections={navSectionsFor('OWNER')} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Users' })).toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter>
        <SidebarRail sections={navSectionsFor('MANAGER')} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
  });

  it('lists Item Master, Catalog Settings and the Stock screens as live, and the rest as pending', () => {
    renderPanel('pinned');
    for (const label of [/item master/i, /catalog settings/i, /stock locations/i, /stock ledger/i]) {
      expect(screen.getByRole('link', { name: label })).not.toHaveTextContent('Pending');
    }
    for (const label of [/suppliers/i, /purchases & rates/i]) {
      expect(screen.getByRole('link', { name: label })).toHaveTextContent('Pending');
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
        <SidebarRail sections={navSectionsFor('MANAGER')} onExpand={vi.fn()} expandLabel="Pin sidebar" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Catalog Settings' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Stock Ledger' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Suppliers (pending)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin sidebar' })).toBeInTheDocument();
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
        <SidebarRail sections={navSectionsFor('MANAGER')} onExpand={vi.fn()} expandLabel="Pin sidebar" />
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
