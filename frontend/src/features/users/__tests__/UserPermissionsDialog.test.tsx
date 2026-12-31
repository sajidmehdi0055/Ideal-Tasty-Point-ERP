import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsersPage } from '../UsersPage';
import type { UserSummary } from '../types';
import type { UserPermissions } from '../../permissions/types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { ALL_CODES, GRANTABLE_CODES, PERMISSION_CATALOG } from '../../../test/permissions';
import { stubMatchMedia } from '../../../test/media';

/* Users → Permissions dialog (Identity 1B) against the contract: only fetch is stubbed. */

const T = '2026-12-01T05:00:00.000Z';
const base = { branch_id: 'branch-main', must_change_password: false, active: true, locked_until: null, last_login_at: null, created_at: T, updated_at: T };
const OWNER: UserSummary = { ...base, id: 'user-owner', username: 'owner', display_name: 'Imran Ahmed', role: 'OWNER' };
const MANAGER: UserSummary = { ...base, id: 'u-2', username: 'bilal', display_name: 'Bilal Khan', role: 'MANAGER' };
const KEEPER: UserSummary = { ...base, id: 'u-3', username: 'asad', display_name: 'Asad Ali', role: 'STORE_KEEPER' };

const MANAGER_PERMS: UserPermissions = {
  user_id: 'u-2',
  role: 'MANAGER',
  role_permissions: GRANTABLE_CODES,
  overrides: [{ code: 'stock.adjust', effect: 'DENY' }],
  effective: GRANTABLE_CODES.filter(code => code !== 'stock.adjust'),
};
const KEEPER_PERMS: UserPermissions = {
  user_id: 'u-3',
  role: 'STORE_KEEPER',
  role_permissions: ['item.view'],
  overrides: [],
  effective: ['item.view'],
};

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;
const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;
const calls = (method: string, url: string) =>
  fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === `${method} ${url}`);

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    'GET /api/users': () => jsonResponse([OWNER, MANAGER, KEEPER]),
    'GET /api/permissions': () =>
      jsonResponse({ catalog: PERMISSION_CATALOG, roles: { OWNER: ALL_CODES, MANAGER: GRANTABLE_CODES, STORE_KEEPER: ['item.view'] } }),
    'GET /api/users/u-2/permissions': () => jsonResponse(MANAGER_PERMS),
    'GET /api/users/u-3/permissions': () => jsonResponse(KEEPER_PERMS),
    'PUT /api/users/u-2/permissions': init => {
      const { overrides } = JSON.parse(String(init?.body)) as Pick<UserPermissions, 'overrides'>;
      return jsonResponse({ ...MANAGER_PERMS, overrides });
    },
    'PUT /api/users/u-3/permissions': init => {
      const { overrides } = JSON.parse(String(init?.body)) as Pick<UserPermissions, 'overrides'>;
      return jsonResponse({ ...KEEPER_PERMS, overrides });
    },
  };
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const handler = routes[key(String(input), init)];
    if (!handler) throw new Error(`Unexpected request ${key(String(input), init)}`);
    return handler(init);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function openFor(name: string) {
  renderWithAuth(<UsersPage />, { route: '/admin/users' });
  await screen.findByRole('table', { name: 'Users' });
  await userEvent.click(screen.getByRole('button', { name: `Permissions of ${name}` }));
  const dialog = screen.getByRole('dialog', { name: `Permissions for ${name}` });
  await within(dialog).findByRole('table', { name: `Permissions of ${name}` });
  return dialog;
}

const row = (code: string) => within(screen.getByTestId(`user-permission-${code}`));
const choice = (label: string, option: 'Role default' | 'Allow' | 'Block') =>
  within(screen.getByRole('radiogroup', { name: label })).getByRole('radio', { name: option });

describe('Users → Permissions', () => {
  it('is offered for Managers and Store Keepers but not for Owners', async () => {
    renderWithAuth(<UsersPage />, { route: '/admin/users' });
    await screen.findByRole('table', { name: 'Users' });
    expect(screen.getByRole('button', { name: 'Permissions of Bilal Khan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Permissions of Asad Ali' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Permissions of Imran Ahmed' })).not.toBeInTheDocument();
  });

  it('lists every grantable permission by group with role default, choice and result (no Owner-only rows)', async () => {
    const dialog = await openFor('Bilal Khan');
    expect(within(dialog).getAllByRole('radiogroup')).toHaveLength(GRANTABLE_CODES.length);
    expect(screen.queryByTestId('user-permission-users.manage')).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-permission-location.deactivate')).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual([
      'Items',
      'Catalog',
      'Suppliers',
      'Purchases',
      'Purchase orders',
      'Receiving',
      'Supplier payments',
      'Price list',
      'Locations',
      'Stock',
      'Transfers',
      'Kitchen demands',
      'Stock count',
      'POS menu',
      'POS setup',
      'POS orders',
      // Mahir 9.2 (contract 6).
      'Tables and bookings',
      // POS-3 4.1.
      'POS payments',
      'Customers and credit',
      // Mahir 9.1.
      'Complaints and reviews',
      // POS-5 4.1.
      'POS approvals',
      // POS-4 4.1: "Riders and delivery" after "Customers and credit".
      'Riders and delivery',
      'POS reports',
      'Kitchen screens',
      'Recipes',
      'Production',
      // Mahir 5.5.
      'Wastage',
      // Mahir 10.1.
      'Accounts',
      // DASH-1.
      'Dashboard',
      'Staff',
      // Mahir 11.1: activity.view, the one grantable code of the group.
      'Administration',
    ]);

    // Blocked on top of the role: role ✓, Block chosen, result –.
    expect(row('stock.adjust').getByTestId('role-default')).toHaveTextContent('Role default: allowed');
    expect(choice('Stock adjustments', 'Block')).toBeChecked();
    expect(row('stock.adjust').getByTestId('effective')).toHaveTextContent('Result: not allowed');
    // Untouched: role default chosen, result follows the role.
    expect(choice('Create items', 'Role default')).toBeChecked();
    expect(row('item.create').getByTestId('effective')).toHaveTextContent('Result: allowed');
    expect(within(dialog).getByText('0 allowed')).toBeInTheDocument();
    expect(within(dialog).getByText('1 blocked')).toBeInTheDocument();
  });

  it('updates the result as choices change and saves the complete override list', async () => {
    await openFor('Bilal Khan');
    await userEvent.click(choice('Create items', 'Block'));
    expect(row('item.create').getByTestId('effective')).toHaveTextContent('Result: not allowed');
    await userEvent.click(choice('Stock adjustments', 'Role default'));
    expect(row('stock.adjust').getByTestId('effective')).toHaveTextContent('Result: allowed');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Permissions saved')).toBeInTheDocument();
    const [put] = calls('PUT', '/api/users/u-2/permissions');
    expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({ overrides: [{ code: 'item.create', effect: 'DENY' }] });
    expect(screen.queryByRole('dialog', { name: 'Permissions for Bilal Khan' })).not.toBeInTheDocument();
  });

  it('Allow gives a Store Keeper a permission the role lacks; overrides go in catalog order', async () => {
    await openFor('Asad Ali');
    expect(row('stock.view').getByTestId('role-default')).toHaveTextContent('Role default: not allowed');
    await userEvent.click(choice('Balances and movements', 'Allow'));
    // stock.view also needs location.view, so it is not effective yet.
    expect(row('stock.view').getByTestId('effective')).toHaveTextContent('Result: not allowed');
    expect(row('stock.view').getByTestId('needs-hint')).toHaveTextContent('needs List stock locations');
    await userEvent.click(choice('List stock locations', 'Allow'));
    await userEvent.click(choice('Create items', 'Allow'));
    expect(row('stock.view').getByTestId('effective')).toHaveTextContent('Result: allowed');
    expect(row('stock.view').queryByTestId('needs-hint')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Permissions saved');
    const [put] = calls('PUT', '/api/users/u-3/permissions');
    expect(JSON.parse(String((put![1] as RequestInit).body))).toEqual({
      overrides: [
        { code: 'item.create', effect: 'GRANT' },
        { code: 'location.view', effect: 'GRANT' },
        { code: 'stock.view', effect: 'GRANT' },
      ],
    });
  });

  it('a Block of item.view also switches off what needs it, with a "needs" hint (ADR-0015 closure)', async () => {
    await openFor('Bilal Khan');
    await userEvent.click(choice('List and open items', 'Block'));

    expect(row('item.view').getByTestId('effective')).toHaveTextContent('Result: not allowed');
    expect(row('item.view').queryByTestId('needs-hint')).not.toBeInTheDocument(); // blocked itself, not by a requirement
    for (const code of ['item.create', 'item.edit', 'stock.view', 'transfer.view']) {
      expect(row(code).getByTestId('effective')).toHaveTextContent('Result: not allowed');
      expect(row(code).getByTestId('role-default')).toHaveTextContent('Role default: allowed');
    }
    expect(row('item.create').getByTestId('needs-hint')).toHaveTextContent('needs List and open items');
    // Transitively: stock.adjust needs stock.view, which is now off.
    expect(row('stock.opening').getByTestId('effective')).toHaveTextContent('Result: not allowed');
    expect(row('stock.opening').getByTestId('needs-hint')).toHaveTextContent('needs Balances and movements');
    // Unrelated codes keep their value.
    expect(row('location.view').getByTestId('effective')).toHaveTextContent('Result: allowed');
    expect(row('uom.view').getByTestId('effective')).toHaveTextContent('Result: allowed');
  });

  it('closes without a request when nothing changed', async () => {
    await openFor('Bilal Khan');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(calls('PUT', '/api/users/u-2/permissions')).toHaveLength(0);
  });

  it('asks before discarding unsaved choices', async () => {
    const dialog = await openFor('Bilal Khan');
    await userEvent.click(choice('Create items', 'Block'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
  });

  it.each([
    [409, 'OWNER_PERMISSIONS_FIXED', {}, 'An Owner always has every permission, so their permissions cannot be changed.'],
    [400, 'OWNER_ONLY_PERMISSION', { codes: ['users.manage'] }, '“Users, password resets, permissions” can only belong to Owners'],
    [400, 'UNKNOWN_PERMISSION', { codes: ['item.create'] }, 'The server does not know “Create items”.'],
    [404, 'USER_NOT_FOUND', {}, 'This user no longer exists.'],
  ])('shows %s %s inline and keeps the dialog open', async (status, code, extra, message) => {
    routes['PUT /api/users/u-2/permissions'] = () => errorResponse(status, code, extra);
    const dialog = await openFor('Bilal Khan');
    await userEvent.click(choice('Create items', 'Block'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('dialog', { name: 'Permissions for Bilal Khan' })).toBeInTheDocument();
  });

  it('maps a VALIDATION_ERROR (duplicate code) to its message', async () => {
    routes['PUT /api/users/u-2/permissions'] = () =>
      jsonResponse({ error: 'VALIDATION_ERROR', message: 'x', issues: [{ path: ['overrides'], message: 'Duplicate permission code' }] }, 400);
    const dialog = await openFor('Bilal Khan');
    await userEvent.click(choice('Create items', 'Block'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Duplicate permission code');
  });

  it('shows a load error with Try again inside the dialog', async () => {
    routes['GET /api/users/u-2/permissions'] = () => errorResponse(404, 'USER_NOT_FOUND');
    renderWithAuth(<UsersPage />, { route: '/admin/users' });
    await screen.findByRole('table', { name: 'Users' });
    await userEvent.click(screen.getByRole('button', { name: 'Permissions of Bilal Khan' }));
    const dialog = screen.getByRole('dialog', { name: 'Permissions for Bilal Khan' });
    expect(await within(dialog).findByText('This user no longer exists. Close this dialog and refresh the list.')).toBeInTheDocument();
    routes['GET /api/users/u-2/permissions'] = () => jsonResponse(MANAGER_PERMS);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('table', { name: 'Permissions of Bilal Khan' })).toBeInTheDocument();
  });
});

describe('Users → Permissions for a Department screen (POS-2 contract 4.3)', () => {
  it('offers only the Kitchen screen permissions (kds.*), with the hint', async () => {
    const SCREEN: UserSummary = { ...base, id: 'u-s1', username: 'pizza.screen', display_name: 'Pizza Screen', role: 'STATION', pos_department: { id: 'd1', name: 'Pizza' } };
    routes['GET /api/users'] = () => jsonResponse([OWNER, SCREEN]);
    routes['GET /api/users/u-s1/permissions'] = () =>
      jsonResponse({ user_id: 'u-s1', role: 'STATION', role_permissions: ['kds.ticket.view', 'kds.ticket.ready'], overrides: [], effective: ['kds.ticket.view', 'kds.ticket.ready'] });
    const dialog = await openFor('Pizza Screen');
    expect(within(dialog).getAllByRole('radiogroup')).toHaveLength(2);
    expect(within(dialog).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['Kitchen screens']);
    expect(within(dialog).getByTestId('station-kds-only')).toHaveTextContent('Department screens can only have Kitchen screen permissions');
    expect(screen.queryByTestId('user-permission-pos.order.view')).not.toBeInTheDocument();
  });
});

describe('Users → Permissions: Owner and Manager only (Mahir 4.3 O-14, PKQ-145)', () => {
  const RETURN = { code: 'purchase.return', group: 'Purchases', label: 'Return goods to a supplier', owner_only: false, requires: [] };
  beforeEach(() => {
    routes['GET /api/permissions'] = () =>
      jsonResponse({ catalog: [...PERMISSION_CATALOG, RETURN], roles: { OWNER: ALL_CODES, MANAGER: GRANTABLE_CODES, STORE_KEEPER: ['item.view'] } });
  });

  it('is fixed for a Store Keeper: disabled, with "Sirf Owner aur Manager"', async () => {
    await openFor('Asad Ali');
    expect(row(RETURN.code).getByTestId('owner-manager-only-hint')).toHaveTextContent('Sirf Owner aur Manager');
    expect(choice(RETURN.label, 'Allow')).toBeDisabled();
    expect(choice(RETURN.label, 'Role default')).toBeChecked();
  });

  it('is open for a Manager', async () => {
    await openFor('Bilal Khan');
    expect(row(RETURN.code).queryByTestId('owner-manager-only-hint')).not.toBeInTheDocument();
    expect(choice(RETURN.label, 'Allow')).toBeEnabled();
  });
});
