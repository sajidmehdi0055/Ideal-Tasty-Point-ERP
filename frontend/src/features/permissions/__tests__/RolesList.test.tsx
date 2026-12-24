import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RolesPermissionsPage } from '../RolesPermissionsPage';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { PERMISSION_CATALOG } from '../../../test/permissions';
import { DELIVERY, DELIVERY_ID, errorResponse, jsonResponse, OLD_ID, roleMatrix, stubServer } from './roles-server';

/* Mahir 7.1: the list of roles (mahir-7.1-custom-roles-contract.md 5, 7). */

const TOTAL = PERMISSION_CATALOG.length;
let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/permissions': () => jsonResponse(roleMatrix()) };
  server = stubServer(routes);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function renderList() {
  renderWithAuth(<RolesPermissionsPage />, { route: '/admin/permissions' });
  await screen.findByRole('table', { name: 'Roles' });
}
const row = (key: string) => within(screen.getByTestId(`role-${key}`));

describe('Roles list', () => {
  it('is for the Owner only: no API call for a Manager', () => {
    renderWithAuth(<RolesPermissionsPage />, { role: 'MANAGER' });
    expect(screen.getByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(server.fetchMock).not.toHaveBeenCalled();
  });

  it('shows loading, then an error with Try again', async () => {
    routes['GET /api/permissions'] = () => new Response('', { status: 502 });
    renderWithAuth(<RolesPermissionsPage />);
    expect(screen.getByText('Loading roles…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the roles")).toBeInTheDocument();
    routes['GET /api/permissions'] = () => jsonResponse(roleMatrix());
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Roles' })).toBeInTheDocument();
  });

  it('says so when a server sends no list of roles', async () => {
    routes['GET /api/permissions'] = () => jsonResponse({ ...roleMatrix(), role_list: undefined });
    renderWithAuth(<RolesPermissionsPage />);
    expect(await screen.findByText('No roles to show')).toBeInTheDocument();
  });

  it('shows type, staff, "n of" the live catalog, last change and the right actions', async () => {
    await renderList();
    expect(row('OWNER').getByText('All')).toBeInTheDocument();
    expect(row('OWNER').getByText('Never')).toBeInTheDocument();
    expect(row('OWNER').getByText('Cannot be changed')).toBeInTheDocument();
    expect(row('OWNER').queryByRole('link')).not.toBeInTheDocument();

    expect(row('CASHIER').getByText('Built-in')).toBeInTheDocument();
    expect(row('CASHIER').getByText('Starting values')).toBeInTheDocument();
    expect(row('CASHIER').getByRole('link', { name: 'Edit Cashier' })).toHaveAttribute('href', '/admin/permissions/roles/CASHIER');
    expect(row('CASHIER').getByRole('link', { name: 'Copy Cashier' })).toHaveAttribute('href', '/admin/permissions/roles/new?copy=CASHIER');
    // A Department screen can be edited but is no base of a custom role (Q-A).
    expect(row('STATION').getByRole('link', { name: 'Edit Department screen' })).toBeInTheDocument();
    expect(row('STATION').queryByRole('link', { name: /Copy/ })).not.toBeInTheDocument();

    const delivery = row(DELIVERY_ID);
    expect(delivery.getByText('Custom, based on Cashier')).toBeInTheDocument();
    expect(delivery.getByText(`9 of ${TOTAL}`)).toBeInTheDocument();
    expect(delivery.getByText('+ 1 inactive')).toBeInTheDocument();
    expect(delivery.getByText('22 Dec 2026')).toBeInTheDocument();
    expect(delivery.getByText('by Imran Ahmed')).toBeInTheDocument();
    expect(row(OLD_ID).getByText('Switched off')).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Compare all roles' })).toHaveAttribute('href', '/admin/permissions/compare');
    expect(screen.getByRole('link', { name: 'New role' })).toHaveAttribute('href', '/admin/permissions/roles/new');
    expect(screen.getByRole('link', { name: 'Who can do what' })).toHaveAttribute('href', '/admin/permissions/who');
  });

  it('switching off sends the complete role with active false; ROLE_IN_USE names the people', async () => {
    const url = `/api/permissions/roles/${DELIVERY_ID}`;
    routes[`PUT ${url}`] = () => errorResponse(409, 'ROLE_IN_USE', { users: ['Ayesha Khan', 'Bilal Ahmed'] });
    await renderList();
    await userEvent.click(screen.getByRole('button', { name: 'Switch off Delivery Cashier' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Switch off Delivery Cashier?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Switch off' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Active people still have this role: Ayesha Khan, Bilal Ahmed. Give them another role first');
    expect(server.bodyOf('PUT', url)).toEqual({
      name: DELIVERY.name, description: DELIVERY.description, active: false, permissions: DELIVERY.permissions, revision: 'rev-delivery',
    });
  });

  it('switches a role on again and reads the list anew', async () => {
    const url = `/api/permissions/roles/${OLD_ID}`;
    routes[`PUT ${url}`] = () => jsonResponse(roleMatrix());
    await renderList();
    await userEvent.click(screen.getByRole('button', { name: 'Switch on Old Role' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Switch on' }));
    expect(await screen.findByText('Role switched on')).toBeInTheDocument();
    expect(server.bodyOf('PUT', url)).toMatchObject({ active: true, revision: 'rev-old' });
    await waitFor(() => expect(server.calls('GET', '/api/permissions')).toHaveLength(2));
  });

  it('ROLE_CHANGED while switching off: nothing is changed, the list can be loaded again', async () => {
    routes[`PUT /api/permissions/roles/${DELIVERY_ID}`] = () => errorResponse(409, 'ROLE_CHANGED');
    await renderList();
    await userEvent.click(screen.getByRole('button', { name: 'Switch off Delivery Cashier' }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Switch off' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('nothing was changed');
    expect(dialog.getByRole('button', { name: 'Switch off' })).toBeDisabled();
    await userEvent.click(dialog.getByRole('button', { name: 'Load it again' }));
    await waitFor(() => expect(server.calls('GET', '/api/permissions')).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
