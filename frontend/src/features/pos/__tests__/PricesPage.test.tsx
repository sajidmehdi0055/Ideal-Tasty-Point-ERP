import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { PosPricesPage } from '../setup/PricesPage';
import type { PriceChangeResult } from '../types';
import { ALL_POS, HISTORY_0, HISTORY_1, PRICE_LARGE, PRICE_MEDIUM, T1 } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

const render = (permissions = ALL_POS) => renderWithAuth(<PosPricesPage />, { route: '/pos-setup/prices', permissions });

describe('Prices grid (contract 5.6, 8.2)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('without menu.price the grid is read-only and has no history', async () => {
    // The server sends who / when as null to a menu.view-only caller (O-4).
    stubPosApi({
      'GET /api/pos/menu/prices': () => posJson([PRICE_MEDIUM, PRICE_LARGE].map(row => ({ ...row, last_changed_at: null, last_changed_by_name: null }))),
    });
    render(['menu.view']);
    const row = await screen.findByTestId('price-row-b1');
    expect(row).toHaveTextContent('1,200');
    expect(screen.queryByRole('columnheader', { name: 'Last changed' })).not.toBeInTheDocument();
    expect(row).not.toHaveTextContent('Imran Ahmed');
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Price history/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save changes/ })).not.toBeInTheDocument();
  });

  it('marks changed cells, refuses a wrong price, and sends ONE PUT with expected_price; the answer replaces only those rows', async () => {
    const result: PriceChangeResult = {
      menu_version: '59',
      changed: [{ target: 'SIZE', id: 'b2', old_price: '1650.00', new_price: '1700.00' }],
      unchanged: [],
      rows: [{ ...PRICE_LARGE, price: '1700.00', last_changed_at: T1, last_changed_by_name: 'Bilal Khan' }],
    };
    const api = stubPosApi({ 'PUT /api/pos/menu/prices': () => posJson(result, { menuVersion: '59' }) });
    const user = userEvent.setup();
    render();
    const large = await screen.findByLabelText('Chicken Tikka Pizza Large price');
    expect(screen.getByRole('button', { name: 'Save changes (0)' })).toBeDisabled();
    await user.clear(large);
    await user.type(large, '1700.123');
    expect(screen.getByText('A price has at most 2 decimals (paisa).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes (1)' })).toBeDisabled();
    await user.clear(large);
    await user.type(large, '1700');
    expect(within(screen.getByTestId('price-row-b2')).getByText('Changed — not saved yet')).toBeInTheDocument();
    // Money waits for the server: the row still shows the old "last changed" until the answer.
    expect(screen.getByTestId('price-row-b2')).not.toHaveTextContent('Bilal Khan');
    await user.click(screen.getByRole('button', { name: 'Save changes (1)' }));
    await waitFor(() => expect(screen.getByTestId('price-row-b2')).toHaveTextContent('Bilal Khan'));
    expect(screen.getByLabelText('Chicken Tikka Pizza Large price')).toHaveValue('1700.00');
    expect(api.calls('PUT', '/api/pos/menu/prices')).toHaveLength(1);
    expect(api.calls('PUT', '/api/pos/menu/prices')[0]!.body).toEqual({
      changes: [{ target: 'SIZE', id: 'b2', price: '1700.00', expected_price: '1650.00' }],
    });
    expect(api.calls('GET', '/api/pos/menu/prices')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save changes (0)' })).toBeDisabled();
  });

  it('409 PRICE_CHANGED: nothing saved, those cells get the price now and a clear message; other edits stay', async () => {
    const api = stubPosApi({
      'PUT /api/pos/menu/prices': () => posError(409, 'PRICE_CHANGED', { targets: [{ target: 'SIZE', id: 'b2', current_price: '1680.00' }] }),
    });
    const user = userEvent.setup();
    render();
    const medium = await screen.findByLabelText('Chicken Tikka Pizza Medium price');
    const large = screen.getByLabelText('Chicken Tikka Pizza Large price');
    await user.clear(medium);
    await user.type(medium, '1250');
    await user.clear(large);
    await user.type(large, '1700');
    await user.click(screen.getByRole('button', { name: 'Save changes (2)' }));
    expect(await screen.findByText(/Someone else changed a price while you were editing. Nothing was saved/)).toBeInTheDocument();
    expect(screen.getByLabelText('Chicken Tikka Pizza Large price')).toHaveValue('1680.00');
    expect(within(screen.getByTestId('price-row-b2')).getByText('Changed by someone else — this is the price now')).toBeInTheDocument();
    expect(screen.getByLabelText('Chicken Tikka Pizza Medium price')).toHaveValue('1250');
    expect(screen.getByRole('button', { name: 'Save changes (1)' })).toBeEnabled();
    expect(api.calls('PUT', '/api/pos/menu/prices')[0]!.body).toEqual({
      changes: [
        { target: 'SIZE', id: 'b1', price: '1250.00', expected_price: '1200.00' },
        { target: 'SIZE', id: 'b2', price: '1700.00', expected_price: '1650.00' },
      ],
    });
    expect(api.calls('GET', '/api/pos/menu/prices')).toHaveLength(1);
  });

  it('the Add-ons tab lists add-on prices (target=ADDON)', async () => {
    const api = stubPosApi();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('price-row-b1');
    await user.click(screen.getByRole('tab', { name: 'Add-ons' }));
    expect(await screen.findByTestId('price-row-f2')).toHaveTextContent('Extra cheese');
    expect(api.calls('GET', '/api/pos/menu/prices').at(-1)!.url.searchParams.get('target')).toBe('ADDON');
  });

  it('history per row: newest first, paged', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/price-history': ({ url }) =>
        url.searchParams.get('cursor') ? posJson([HISTORY_0]) : posJson([HISTORY_1], { headers: { 'X-Next-Cursor': 'h-next' } }),
    });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('price-row-b2');
    await user.click(screen.getByRole('button', { name: 'Price history of Chicken Tikka Pizza Large' }));
    const dialog = await screen.findByRole('dialog', { name: 'Price history — Chicken Tikka Pizza, Large' });
    expect(await within(dialog).findByTestId('history-h2')).toHaveTextContent('1,600 → 1,650');
    expect(within(dialog).getByTestId('history-h2')).toHaveTextContent('Imran Ahmed · Screen');
    await user.click(within(dialog).getByRole('button', { name: 'Load more changes' }));
    expect(await within(dialog).findByTestId('history-h1')).toHaveTextContent('First price → 1,600');
    expect(within(dialog).getByTestId('history-h1')).toHaveTextContent('Import');
    const calls = api.calls('GET', '/api/pos/menu/price-history');
    expect(calls[0]!.url.searchParams.get('size_id')).toBe('b2');
    expect(calls[1]!.url.searchParams.get('cursor')).toBe('h-next');
  });

  it('search and kind filters go to the server', async () => {
    const api = stubPosApi();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('price-row-b1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'DEAL');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/prices').at(-1)!.url.searchParams.get('item_kind')).toBe('DEAL'));
    await user.type(screen.getByRole('searchbox', { name: 'Search prices' }), 'pizza');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/prices').at(-1)!.url.searchParams.get('search')).toBe('pizza'));
  });
});
