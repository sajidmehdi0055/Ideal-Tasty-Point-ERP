import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { CurrentUser, Role } from '../../../lib/auth-types';
import { TestAuthProvider, fakeUser, userWith } from '../../../test/auth';
import { CatalogSettingsPage } from '../CatalogSettingsPage';
import * as uomApi from '../uom/api';
import * as brandsApi from '../brands/api';
import * as packVariantsApi from '../pack-variants/api';
import * as itemsApi from '../../items/api';

vi.mock('../uom/api');
vi.mock('../brands/api');
vi.mock('../pack-variants/api');
vi.mock('../../items/api');

function renderPage(role: Role | CurrentUser = 'OWNER') {
  return render(
    <TestAuthProvider user={typeof role === 'string' ? fakeUser(role) : role}>
      <MemoryRouter initialEntries={['/catalog-settings']}>
        <CatalogSettingsPage />
      </MemoryRouter>
    </TestAuthProvider>,
  );
}

describe('CatalogSettingsPage', () => {
  beforeEach(() => {
    vi.mocked(brandsApi.listBrands).mockResolvedValue([]);
    vi.mocked(packVariantsApi.listPackVariants).mockResolvedValue([]);
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [], truncated: false });
  });

  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('shows an access-denied card, with no tabs, for a Store Keeper', () => {
    renderPage('STORE_KEEPER');

    expect(screen.getByText("You don't have access to Catalog Settings")).toBeInTheDocument();
    expect(
      screen.getByText(/you don't have permission for this\. an owner can give it to you in administration → roles & permissions/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('shows the tabs and the live Units of measure panel for an Owner', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();

    expect(screen.getByRole('tablist', { name: /catalog settings/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /units of measure/i })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No UOMs yet')).toBeInTheDocument();
  });

  it('switches to the Brands tab and shows the live brand list (2A)', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();

    await userEvent.click(screen.getByRole('tab', { name: /brands/i }));
    expect(await screen.findByText('No brands yet')).toBeInTheDocument();
    expect(brandsApi.listBrands).toHaveBeenCalledTimes(1);
  });

  it('no tab is Pending any more; switching tabs keeps focus on the chosen tab and loads its live list (2A)', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();

    for (const name of [/units of measure/i, /brands/i, /pack variants/i]) {
      expect(within(screen.getByRole('tab', { name })).queryByText('Pending')).not.toBeInTheDocument();
    }
    await screen.findByText('No UOMs yet');

    await userEvent.click(screen.getByRole('tab', { name: /pack variants/i }));
    expect(screen.getByRole('tab', { name: /pack variants/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /pack variants/i })).toHaveFocus();
    expect(await screen.findByText('No pack variants yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New pack variant' }).length).toBeGreaterThan(0);

    await userEvent.click(screen.getByRole('tab', { name: /units of measure/i }));
    expect(await screen.findByText('No UOMs yet')).toBeInTheDocument();
  });

  it('uses the Figma tab labels: "Units of measure", "Brands", "Pack variants" (132:14179), then Categories (Mahir 4.1) and Labels (Mahir 5.6)', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Units of measure', 'Brands', 'Pack variants', 'Categories', 'Labels']);
    await screen.findByText('No UOMs yet');
  });

  it('uom.view only: the units list without New unit, Edit or Activate/Deactivate', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([
      { id: 'u1', name: 'KG', unit_type: 'WEIGHT', active: true } as Awaited<ReturnType<typeof uomApi.listUoms>>[number],
    ]);
    renderPage(userWith(['uom.view']));

    expect(await screen.findByText('KG')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New unit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
    // Only the tab the user may view is offered.
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Units of measure']);
  });

  it('uom.manage gives New unit and the row actions', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([
      { id: 'u1', name: 'KG', unit_type: 'WEIGHT', active: true } as Awaited<ReturnType<typeof uomApi.listUoms>>[number],
    ]);
    renderPage(userWith(['uom.view', 'uom.manage']));
    expect(await screen.findByText('KG')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New unit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
  });

  it('brand.view only: opens on the Brands tab, without the Units of measure tab and without loading units', () => {
    renderPage(userWith(['brand.view']));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Brands']);
    expect(screen.getByRole('tab', { name: /brands/i })).toHaveAttribute('aria-selected', 'true');
    expect(uomApi.listUoms).not.toHaveBeenCalled();
  });
});
