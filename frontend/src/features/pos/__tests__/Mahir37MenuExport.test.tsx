import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { PosMenuPage } from '../setup/MenuPages';
import { ALL_POS } from './fixtures';
import { fake, posError, stubPosApi } from './pos-fake-api';

/** Mahir 3.7 (mahir-3.7-menu-export-import-contract.md E-9): the Export card of menu setup. */
const csv = (part: string) =>
  new Response('\ufeffname\r\nx\r\n', { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="menu-${part}.csv"` } });

describe('Menu export (Mahir 3.7)', () => {
  let createUrl: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fake.version = '58';
    stubMatchMedia({ wide: true, hover: true });
    createUrl = vi.fn(() => 'blob:menu');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('four parts, all ticked; Download saves one file per ticked part', async () => {
    const api = stubPosApi({ 'GET /api/pos/menu/export.csv': ({ url }) => csv(url.searchParams.get('part')!) });
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await userEvent.click(await screen.findByRole('button', { name: /Export/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Export the menu' });
    for (const label of ['Categories', 'Items, sizes and prices', 'Add-ons', 'Deals and parts']) {
      expect(within(dialog).getByLabelText(label)).toBeChecked();
    }
    await userEvent.click(within(dialog).getByLabelText('Add-ons'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('GET', '/api/pos/menu/export.csv').map(call => call.url.searchParams.get('part'))).toEqual(['categories', 'items', 'deals']);
    expect(createUrl).toHaveBeenCalledTimes(3);
  });

  it('nothing ticked: Download is disabled', async () => {
    stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await userEvent.click(await screen.findByRole('button', { name: /Export/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Export the menu' });
    for (const label of ['Categories', 'Items, sizes and prices', 'Add-ons', 'Deals and parts']) await userEvent.click(within(dialog).getByLabelText(label));
    expect(within(dialog).getByRole('button', { name: 'Download' })).toBeDisabled();
  });

  it('a refused file shows the reason, stops there and keeps the card open', async () => {
    const api = stubPosApi({ 'GET /api/pos/menu/export.csv': () => posError(403, 'FORBIDDEN') });
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await userEvent.click(await screen.findByRole('button', { name: /Export/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Export the menu' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/^Categories: /);
    expect(api.calls('GET', '/api/pos/menu/export.csv')).toHaveLength(1);
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('shown with menu.view alone (prices come with menu.view)', async () => {
    stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ['menu.view'] });
    expect(await screen.findByRole('button', { name: /Export/ })).toBeInTheDocument();
  });

  it('Import (data.import) opens Data import on the menu sizes step; hidden without data.import', async () => {
    stubPosApi();
    const first = renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: [...ALL_POS, 'data.import'] });
    expect(await screen.findByRole('link', { name: 'Import' })).toHaveAttribute('href', '/admin/import?kind=menu_sizes');
    first.unmount();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByRole('button', { name: /Export/ });
    expect(screen.queryByRole('link', { name: 'Import' })).not.toBeInTheDocument();
  });
});
