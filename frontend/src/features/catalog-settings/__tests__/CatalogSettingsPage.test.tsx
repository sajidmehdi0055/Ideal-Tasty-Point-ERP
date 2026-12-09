import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { CurrentUser, Role } from '../../../lib/auth-types';
import { TestAuthProvider, fakeUser, userWith } from '../../../test/auth';
import { CatalogSettingsPage } from '../CatalogSettingsPage';
import * as uomApi from '../uom/api';

vi.mock('../uom/api');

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

  it('switches to the Brands tab and shows its pending placeholder', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();

    await userEvent.click(screen.getByRole('tab', { name: /brands/i }));
    expect(screen.getByText(/pending frontend integration|isn't wired up yet/i)).toBeInTheDocument();
  });

  it('marks Brands and Pack variants as Pending (Units of measure is not), and they offer no list or actions', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();

    expect(within(screen.getByRole('tab', { name: /brands/i })).getByText('Pending')).toBeInTheDocument();
    expect(within(screen.getByRole('tab', { name: /pack variants/i })).getByText('Pending')).toBeInTheDocument();
    expect(within(screen.getByRole('tab', { name: /units of measure/i })).queryByText('Pending')).not.toBeInTheDocument();
    await screen.findByText('No UOMs yet');

    await userEvent.click(screen.getByRole('tab', { name: /pack variants/i }));
    expect(screen.getByRole('tab', { name: /pack variants/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /pack variants/i })).toHaveFocus();
    expect(screen.getByText(/pack variant's backend .* isn't wired up yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /units of measure/i }));
    expect(await screen.findByText('No UOMs yet')).toBeInTheDocument();
  });

  it('uses the Figma tab labels: "Units of measure", "Brands", "Pack variants" (132:14179)', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    renderPage();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Units of measure',
      'BrandsPending',
      'Pack variantsPending',
    ]);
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
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['BrandsPending']);
    expect(screen.getByRole('tab', { name: /brands/i })).toHaveAttribute('aria-selected', 'true');
    expect(uomApi.listUoms).not.toHaveBeenCalled();
  });
});
