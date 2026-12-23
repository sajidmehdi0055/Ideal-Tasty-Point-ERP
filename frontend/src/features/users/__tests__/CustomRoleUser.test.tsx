import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsersPage } from '../UsersPage';
import type { UserSummary } from '../types';
import type { CustomRoleEntry } from '../../permissions/types';
import { DELIVERY, DELIVERY_CODES, DELIVERY_ID, errorResponse, jsonResponse, OLD, OLD_ID, roleMatrix, stubServer } from '../../permissions/__tests__/roles-server';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';

/* Mahir 7.1: custom roles on the Users screen (mahir-7.1-custom-roles-contract.md 5, 7). */

const T = '2026-12-01T05:00:00.000Z';
function summary(overrides: Partial<UserSummary> & Pick<UserSummary, 'id' | 'username' | 'display_name' | 'role'>): UserSummary {
  return {
    branch_id: 'branch-main', custom_role: null, must_change_password: false, active: true, locked_until: null, last_login_at: null, created_at: T, updated_at: T,
    ...overrides,
  };
}
const NIGHT_ID = '33333333-3333-4333-8333-333333333333';
const NIGHT: CustomRoleEntry = { ...DELIVERY, key: NIGHT_ID, name: 'Night Kitchen', base_role: 'KITCHEN' };
const RIDER_ID = '44444444-4444-4444-8444-444444444444';
const RIDER: CustomRoleEntry = { ...DELIVERY, key: RIDER_ID, name: 'Rider Desk' };
const AYESHA = summary({ id: 'u-a', username: 'ayesha', display_name: 'Ayesha Khan', role: 'CASHIER', custom_role: { id: DELIVERY_ID, name: 'Delivery Cashier' } });
const BILAL = summary({ id: 'u-b', username: 'bilal', display_name: 'Bilal Ahmed', role: 'CASHIER' });
const GONE = summary({ id: 'u-g', username: 'gone', display_name: 'Gone Cook', role: 'KITCHEN', active: false, custom_role: { id: OLD_ID, name: 'Old Role' }, kitchen_location: { id: 'loc-1', name: 'Upper Kitchen' } });
const KITCHEN_PLACE = { id: 'loc-1', branch_id: 'branch-main', name: 'Upper Kitchen', location_type: 'KITCHEN', parent_id: null, active: true, created_at: T, updated_at: T };

let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;
beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    'GET /api/users': () => jsonResponse([AYESHA, BILAL, GONE]),
    'GET /api/permissions': () => jsonResponse(roleMatrix([DELIVERY, NIGHT, OLD, RIDER])),
    'GET /api/inventory/locations': () => jsonResponse([KITCHEN_PLACE]),
  };
  server = stubServer(routes);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function openDialog(buttonName: string) {
  renderWithAuth(<UsersPage />, { route: '/admin/users' });
  await screen.findByRole('table', { name: 'Users' });
  await userEvent.click(screen.getByRole('button', { name: buttonName }));
  const dialog = within(screen.getByRole('dialog'));
  await dialog.findByRole('option', { name: 'Rider Desk (based on Cashier)' });
  return dialog;
}

describe('Users — custom roles', () => {
  it('the list shows the custom name and its base', async () => {
    renderWithAuth(<UsersPage />);
    await screen.findByRole('table', { name: 'Users' });
    const row = within(screen.getByRole('cell', { name: /^Ayesha Khan/ }).closest('tr')!);
    expect(row.getByText('Delivery Cashier')).toBeInTheDocument();
    expect(row.getByText('Based on Cashier')).toBeInTheDocument();
  });

  it('offers built-in roles, then active custom roles; the kitchen field follows the base; sends custom_role_id only', async () => {
    routes['POST /api/users'] = () => jsonResponse(summary({ id: 'u-n', username: 'night', display_name: 'Night Cook', role: 'KITCHEN', custom_role: { id: NIGHT_ID, name: 'Night Kitchen' } }), 201);
    const dialog = await openDialog('Add user');
    expect(within(dialog.getByLabelText('Role')).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Choose a role', 'Owner', 'Manager', 'Store Keeper', 'Kitchen', 'Cashier', 'Accountant', 'Department screen',
      'Delivery Cashier (based on Cashier)', 'Night Kitchen (based on Kitchen)', 'Rider Desk (based on Cashier)',
    ]);
    await userEvent.type(dialog.getByLabelText('Username'), 'night');
    await userEvent.type(dialog.getByLabelText('Display name'), 'Night Cook');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), NIGHT_ID);
    const kitchen = await dialog.findByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(kitchen).toBeEnabled());
    await userEvent.selectOptions(kitchen, 'loc-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText(/Night Cook \(night\) · Night Kitchen/)).toBeInTheDocument();
    expect(server.bodyOf('POST', '/api/users')).toEqual({
      username: 'night', display_name: 'Night Cook', custom_role_id: NIGHT_ID, kitchen_location_id: 'loc-1', temporary_password: 'first-pass-1',
    });
  });

  it('a change between two roles of the same base says that personal Allow / Block was cleared', async () => {
    routes['PATCH /api/users/u-a'] = () => jsonResponse({ ...AYESHA, custom_role: { id: RIDER_ID, name: 'Rider Desk' } });
    const dialog = await openDialog('Edit Ayesha Khan');
    expect(dialog.getByLabelText('Role')).toHaveValue(DELIVERY_ID);
    await userEvent.selectOptions(dialog.getByLabelText('Role'), RIDER_ID);
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Delivery Cashier → Rider Desk\. Personal Allow \/ Block permission settings were cleared/)).toBeInTheDocument();
    expect(server.bodyOf('PATCH', '/api/users/u-a')).toEqual({ custom_role_id: RIDER_ID });
  });

  it('back to the built-in role of the same base sends custom_role_id null', async () => {
    routes['PATCH /api/users/u-a'] = () => jsonResponse({ ...AYESHA, custom_role: null });
    const dialog = await openDialog('Edit Ayesha Khan');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'CASHIER');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Delivery Cashier → Cashier/)).toBeInTheDocument();
    expect(server.bodyOf('PATCH', '/api/users/u-a')).toEqual({ role: 'CASHIER', custom_role_id: null });
  });

  it('changing only the name of a custom-role user does not send the role', async () => {
    routes['PATCH /api/users/u-a'] = () => jsonResponse({ ...AYESHA, display_name: 'Ayesha K' });
    const dialog = await openDialog('Edit Ayesha Khan');
    await userEvent.clear(dialog.getByLabelText('Display name'));
    await userEvent.type(dialog.getByLabelText('Display name'), 'Ayesha K');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('User updated');
    expect(server.bodyOf('PATCH', '/api/users/u-a')).toEqual({ display_name: 'Ayesha K' });
  });

  it('coming back on a switched-off role is refused at the role field', async () => {
    routes['PATCH /api/users/u-g'] = () => errorResponse(409, 'ROLE_INACTIVE');
    const dialog = await openDialog('Edit Gone Cook');
    expect(dialog.getByRole('option', { name: 'Old Role (switched off)' })).toBeInTheDocument();
    await userEvent.click(dialog.getByLabelText('Active'));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('This role is switched off. Choose an active role.')).toBeInTheDocument();
  });

  it('built-in roles stay usable when the custom roles cannot be loaded', async () => {
    routes['GET /api/permissions'] = () => new Response('', { status: 502 });
    renderWithAuth(<UsersPage />);
    await screen.findByRole('table', { name: 'Users' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Ayesha Khan' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByText(/Couldn't load the custom roles/)).toBeInTheDocument();
    expect(dialog.getByLabelText('Role')).toHaveValue(DELIVERY_ID);
    expect(dialog.getByRole('option', { name: 'Manager' })).toBeInTheDocument();
  });

  it('the per-user permissions dialog names the custom role and uses its list', async () => {
    routes['GET /api/users/u-a/permissions'] = () =>
      jsonResponse({ user_id: 'u-a', role: 'CASHIER', custom_role: AYESHA.custom_role, role_permissions: DELIVERY_CODES, overrides: [], effective: DELIVERY_CODES });
    renderWithAuth(<UsersPage />);
    await screen.findByRole('table', { name: 'Users' });
    await userEvent.click(screen.getByRole('button', { name: 'Permissions of Ayesha Khan' }));
    expect(await screen.findByText('on top of the Delivery Cashier role')).toBeInTheDocument();
    // On in the built-in Cashier list, not in this role.
    expect(within(screen.getByTestId('user-permission-pos.day.manage')).getByText('Role default: not allowed')).toBeInTheDocument();
  });
});
