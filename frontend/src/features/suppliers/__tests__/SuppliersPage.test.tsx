import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SuppliersPage } from '../SuppliersPage';
import type { Supplier } from '../types';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { renderWithAuth, userWith } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';

/* Purchasing → Suppliers (2B) against backend/README "Supplier Master" (S-03): only fetch is stubbed. */

const T = '2026-12-01T05:00:00.000Z';
const supplier = (id: string, name: string, type: Supplier['type'], contact: string | null, active = true): Supplier => ({
  id,
  name,
  type,
  contact,
  active,
  created_at: T,
  updated_at: T,
});
const AL_REHMAN = supplier('s-1', 'Al-Rehman Traders', 'CREDIT', '0300-1234567');
const BARKAT = supplier('s-2', 'Al Barkat Traders', 'CASH', null);
const MADINA = supplier('s-3', 'Madina Poultry', 'CREDIT', 'Haji Aslam 0321-7654321');
const OLD = supplier('s-4', 'Old Spice House', 'CASH', '', false);

let routes: Record<string, RouteHandler>;
let api: ReturnType<typeof stubApi>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/inventory/suppliers': () => json([MADINA, OLD, AL_REHMAN, BARKAT]) };
  api = stubApi(routes);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const MANAGER = userWith(['supplier.view', 'supplier.manage'], 'MANAGER');

async function renderPage(options: Parameters<typeof renderWithAuth>[1] = {}) {
  renderWithAuth(<SuppliersPage />, { route: '/suppliers', ...options });
  return screen.findByRole('table', { name: 'Suppliers' });
}

const rows = () =>
  within(screen.getByRole('table', { name: 'Suppliers' }))
    .getAllByRole('row')
    .slice(1)
    .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));

describe('Suppliers — access and list', () => {
  it('shows the no-access state without supplier.view and makes no API call', () => {
    renderWithAuth(<SuppliersPage />, { permissions: ['item.view'] });
    expect(screen.getByText("You don't have access to Suppliers")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('lists active suppliers by name with type, contact and status; tiles count them', async () => {
    await renderPage();
    expect(rows().map(row => row.slice(0, 4))).toEqual([
      ['Al Barkat Traders', 'Cash', '—', 'Active'],
      ['Al-Rehman Traders', 'Credit', '0300-1234567', 'Active'],
      ['Madina Poultry', 'Credit', 'Haji Aslam 0321-7654321', 'Active'],
    ]);
    const tiles = within(screen.getByLabelText('Supplier summary'));
    expect(tiles.getByText('Suppliers').parentElement).toHaveTextContent('4');
    expect(tiles.getByText('1 inactive')).toBeInTheDocument();
    expect(tiles.getByText('Credit suppliers').parentElement).toHaveTextContent('2');

    await userEvent.click(screen.getByLabelText('Show inactive'));
    expect(rows()).toHaveLength(4);
    await userEvent.type(screen.getByLabelText('Search suppliers by name or contact'), '0321');
    expect(rows().map(row => row[0])).toEqual(['Madina Poultry']);
  });

  it('supplier.view only: read-only (no New supplier, no Actions column)', async () => {
    await renderPage({ permissions: ['supplier.view'] });
    expect(screen.queryByRole('button', { name: 'New supplier' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /actions/i })).not.toBeInTheDocument();
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/inventory/suppliers'] = () => new Response('', { status: 502 });
    renderWithAuth(<SuppliersPage />);
    expect(await screen.findByText("Couldn't load suppliers")).toBeInTheDocument();
    routes['GET /api/inventory/suppliers'] = () => json([]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
  });
});

describe('Suppliers — active status is Owner only (supplier.deactivate)', () => {
  it('a Manager can edit but sees no Activate/Deactivate, a note says why, and the edit dialog has no Active switch', async () => {
    routes['PATCH /api/inventory/suppliers/s-1'] = ({ body }) => json({ ...AL_REHMAN, ...(body as object) });
    await renderPage({ user: MANAGER });
    expect(screen.queryByRole('button', { name: /^Deactivate/ })).not.toBeInTheDocument();
    expect(screen.getByText('Only the Owner can activate or deactivate suppliers')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Edit Al-Rehman Traders' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit supplier' }));
    expect(dialog.queryByRole('switch', { name: 'Active' })).not.toBeInTheDocument();
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: /type/i }), 'CASH');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Supplier updated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/suppliers/s-1')[0]?.body).toEqual({ type: 'CASH' });
  });

  it('an Owner deactivates from the row: PATCH { active: false } and a toast', async () => {
    routes['PATCH /api/inventory/suppliers/s-3'] = () => json({ ...MADINA, active: false });
    await renderPage();
    expect(screen.queryByText('Only the Owner can activate or deactivate suppliers')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Madina Poultry' }));
    expect(await screen.findByText('Supplier deactivated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/suppliers/s-3')[0]?.body).toEqual({ active: false });
    // ADR-0021 D-01.1: the row changes from the save answer; the list is not read again.
    // Inactive suppliers are hidden until "Show inactive" is ticked.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Deactivate Madina Poultry' })).not.toBeInTheDocument());
    expect(api.calls('GET', '/api/inventory/suppliers')).toHaveLength(1);
  });

  it('an Owner can change Active in the edit dialog; a 403 is shown as a permission message', async () => {
    routes['PATCH /api/inventory/suppliers/s-2'] = () => apiError(403, 'FORBIDDEN');
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Al Barkat Traders' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit supplier' }));
    await userEvent.click(dialog.getByRole('switch', { name: 'Active' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent("You don't have permission for this.");
    expect(api.calls('PATCH', '/api/inventory/suppliers/s-2')[0]?.body).toEqual({ active: false });
  });
});

describe('Suppliers — create and edit', () => {
  async function openCreate() {
    await renderPage({ user: MANAGER });
    await userEvent.click(screen.getByRole('button', { name: 'New supplier' }));
    return screen.getByRole('dialog', { name: 'New supplier' });
  }

  it('requires name and type, then sends the trimmed values (contact left out when empty)', async () => {
    routes['POST /api/inventory/suppliers'] = ({ body }) => json({ ...BARKAT, id: 's-9', ...(body as object) }, 201);
    const dialog = within(await openCreate());
    await userEvent.click(dialog.getByRole('button', { name: 'Create supplier' }));
    expect(dialog.getByText('Required')).toBeInTheDocument();
    expect(dialog.getByText('Choose Cash or Credit.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/suppliers')).toHaveLength(0);

    await userEvent.type(dialog.getByLabelText(/name/i), '  Karachi Meat Co  ');
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: /type/i }), 'CREDIT');
    await userEvent.click(dialog.getByRole('button', { name: 'Create supplier' }));

    expect(await screen.findByText('Supplier created')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/suppliers')[0]?.body).toEqual({ name: 'Karachi Meat Co', type: 'CREDIT' });
  });

  it('sends the contact when typed, and refuses one longer than 500 characters', async () => {
    routes['POST /api/inventory/suppliers'] = ({ body }) => json({ ...BARKAT, id: 's-9', ...(body as object) }, 201);
    const dialog = within(await openCreate());
    await userEvent.type(dialog.getByLabelText(/name/i), 'Sabzi Mandi Stall 4');
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: /type/i }), 'CASH');
    const contact = dialog.getByLabelText(/contact/i);
    await userEvent.click(contact);
    await userEvent.paste('x'.repeat(501));
    await userEvent.click(dialog.getByRole('button', { name: 'Create supplier' }));
    expect(dialog.getByText('Use at most 500 characters.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/suppliers')).toHaveLength(0);

    await userEvent.clear(contact);
    await userEvent.type(contact, ' 0333-1112223 ');
    await userEvent.click(dialog.getByRole('button', { name: 'Create supplier' }));
    await screen.findByText('Supplier created');
    expect(api.calls('POST', '/api/inventory/suppliers')[0]?.body).toEqual({
      name: 'Sabzi Mandi Stall 4',
      type: 'CASH',
      contact: '0333-1112223',
    });
  });

  it('maps 409 DUPLICATE_SUPPLIER_NAME to the Name field', async () => {
    routes['POST /api/inventory/suppliers'] = () => apiError(409, 'DUPLICATE_SUPPLIER_NAME');
    const dialog = within(await openCreate());
    await userEvent.type(dialog.getByLabelText(/name/i), 'al-rehman traders');
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: /type/i }), 'CASH');
    await userEvent.click(dialog.getByRole('button', { name: 'Create supplier' }));
    expect(await dialog.findByText('A supplier with this name already exists.')).toBeInTheDocument();
    expect(dialog.getByLabelText(/name/i)).toHaveAttribute('aria-invalid', 'true');
  });

  it('clearing the contact sends contact: "" (the backend has no separate "remove" value)', async () => {
    routes['PATCH /api/inventory/suppliers/s-1'] = ({ body }) => json({ ...AL_REHMAN, ...(body as object) });
    await renderPage({ user: MANAGER });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Al-Rehman Traders' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit supplier' }));
    await userEvent.clear(dialog.getByLabelText(/contact/i));
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Supplier updated');
    expect(api.calls('PATCH', '/api/inventory/suppliers/s-1')[0]?.body).toEqual({ contact: '' });
  });

  it('maps 404 SUPPLIER_NOT_FOUND and a VALIDATION_ERROR on name', async () => {
    routes['PATCH /api/inventory/suppliers/s-1'] = () => apiError(404, 'SUPPLIER_NOT_FOUND');
    await renderPage({ user: MANAGER });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Al-Rehman Traders' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit supplier' }));
    await userEvent.type(dialog.getByLabelText(/name/i), ' & Sons');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('This supplier no longer exists.');

    routes['PATCH /api/inventory/suppliers/s-1'] = () =>
      json({ error: 'VALIDATION_ERROR', message: 'x', issues: [{ path: ['name'], message: 'NUL characters are invalid' }] }, 400);
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await dialog.findByText('NUL characters are invalid')).toBeInTheDocument();
  });
});
