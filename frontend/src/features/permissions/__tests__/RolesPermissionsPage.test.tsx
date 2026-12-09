import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RolesPermissionsPage } from '../RolesPermissionsPage';
import type { PermissionMatrix } from '../types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { ALL_CODES, GRANTABLE_CODES, PERMISSION_CATALOG } from '../../../test/permissions';
import { stubMatchMedia } from '../../../test/media';
import { SERVER_UNREACHABLE_MESSAGE } from '../../../lib/api-client';

/* Roles & permissions (Identity 1B) against docs/engineering/identity-1b-contract.md: only fetch is stubbed. */

const KEEPER_START = ['item.view', 'stock.view'];

function matrix(roles: Partial<PermissionMatrix['roles']> = {}): PermissionMatrix {
  return {
    catalog: PERMISSION_CATALOG,
    roles: { OWNER: ALL_CODES, MANAGER: GRANTABLE_CODES, STORE_KEEPER: KEEPER_START, ...roles },
  };
}

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;
let server: PermissionMatrix;

const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;
const calls = (method: string, url: string) =>
  fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === `${method} ${url}`);
const puts = () => fetchMock.mock.calls.filter(call => (call[1] as RequestInit | undefined)?.method === 'PUT');
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body)) as { permissions: string[] };

/** A PUT that the "server" accepts: stores the list and answers the whole matrix. */
const acceptPut = (role: 'MANAGER' | 'STORE_KEEPER'): Handler => init => {
  server = { ...server, roles: { ...server.roles, [role]: (JSON.parse(String(init?.body)) as { permissions: string[] }).permissions } };
  return jsonResponse(server);
};

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  server = matrix();
  routes = {
    'GET /api/permissions': () => jsonResponse(server),
    'PUT /api/permissions/roles/MANAGER': acceptPut('MANAGER'),
    'PUT /api/permissions/roles/STORE_KEEPER': acceptPut('STORE_KEEPER'),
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

async function renderPage() {
  const view = renderWithAuth(<RolesPermissionsPage />, { route: '/admin/permissions' });
  await screen.findByRole('table', { name: 'Permissions by role' });
  return view;
}

const box = (label: string, role: 'Owner' | 'Manager' | 'Store Keeper') =>
  screen.getByRole('checkbox', { name: `${label} — ${role}` }) as HTMLInputElement;

describe('Roles & permissions — access and loading', () => {
  it.each(['MANAGER', 'STORE_KEEPER'] as const)('shows the no-access state to a %s without users.manage, no API call', role => {
    renderWithAuth(<RolesPermissionsPage />, { role });
    expect(screen.getByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/permissions'] = () => new Response('', { status: 502 });
    renderWithAuth(<RolesPermissionsPage />);
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    routes['GET /api/permissions'] = () => jsonResponse(server);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Permissions by role' })).toBeInTheDocument();
  });
});

describe('Roles & permissions — the matrix', () => {
  it('groups permissions in catalog order; Owner all ticked and locked; Owner-only rows locked with a badge', async () => {
    await renderPage();
    const groups = screen.getAllByTestId(/^group-/).map(row => within(row).getAllByRole('cell')[0]?.textContent);
    expect(groups).toEqual([
      'Items',
      'Catalog',
      'Suppliers',
      'Purchases',
      'Purchase orders',
      'Receiving',
      'Locations',
      'Stock',
      'Transfers',
      'Administration',
    ]);

    for (const item of PERMISSION_CATALOG) {
      expect(box(item.label, 'Owner')).toBeChecked();
      expect(box(item.label, 'Owner')).toBeDisabled();
    }

    const ownerOnly = within(screen.getByTestId('permission-row-location.deactivate'));
    expect(ownerOnly.getByText('Owner only')).toBeInTheDocument();
    expect(box("Change a location's active status", 'Manager')).toBeDisabled();
    expect(box("Change a location's active status", 'Manager')).not.toBeChecked();
    expect(box('Users, password resets, permissions', 'Store Keeper')).toBeDisabled();
    expect(screen.getAllByText('Owner only')).toHaveLength(3);

    expect(box('Create items', 'Manager')).toBeChecked();
    expect(box('List and open items', 'Store Keeper')).toBeChecked();
    expect(box('Create items', 'Store Keeper')).not.toBeChecked();
    expect(box('Create items', 'Store Keeper')).toBeEnabled();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('Save sends one PUT for the changed role only, with its complete list in catalog order', async () => {
    await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(box('Stock adjustments', 'Store Keeper'));
    expect(screen.getByText('2 unsaved changes')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Permissions saved')).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    expect(calls('PUT', '/api/permissions/roles/STORE_KEEPER')).toHaveLength(1);
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STORE_KEEPER')[0]!)).toEqual({
      permissions: ['item.view', 'item.create', 'stock.view', 'stock.adjust'],
    });
    expect(screen.getByText(/Store Keeper: 2 added, 0 removed/)).toBeInTheDocument();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
  });

  it('sends a PUT per changed role when both changed; a removal sends the shorter full list', async () => {
    await renderPage();
    await userEvent.click(box('Create items', 'Manager')); // untick
    await userEvent.click(box('Receive goods', 'Store Keeper')); // tick
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Permissions saved');

    expect(puts().map(call => String(call[0]))).toEqual([
      '/api/permissions/roles/MANAGER',
      '/api/permissions/roles/STORE_KEEPER',
    ]);
    expect(bodyOf(calls('PUT', '/api/permissions/roles/MANAGER')[0]!).permissions).toEqual(
      GRANTABLE_CODES.filter(code => code !== 'item.create'),
    );
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STORE_KEEPER')[0]!).permissions).toEqual([
      'item.view',
      'receipt.create',
      'stock.view',
    ]);
  });

  it('a group tick box sets every grantable permission of the group for that role, and shows "some" when mixed', async () => {
    await renderPage();
    const groupBox = screen.getByRole('checkbox', { name: 'All Stock permissions — Store Keeper' }) as HTMLInputElement;
    expect(groupBox.indeterminate).toBe(true); // only stock.view is ticked
    await userEvent.click(groupBox);
    expect(box('Enter opening stock', 'Store Keeper')).toBeChecked();
    expect(box('Stock adjustments', 'Store Keeper')).toBeChecked();
    expect(groupBox).toBeChecked();
    expect(groupBox.indeterminate).toBe(false);

    // A group with only Owner-only codes has no group box.
    expect(screen.queryByRole('checkbox', { name: 'All Administration permissions — Manager' })).not.toBeInTheDocument();
    // Locations: the group box only covers the grantable codes.
    await userEvent.click(screen.getByRole('checkbox', { name: 'All Locations permissions — Store Keeper' }));
    expect(box('List stock locations', 'Store Keeper')).toBeChecked();
    expect(box("Change a location's active status", 'Store Keeper')).not.toBeChecked();
  });

  it('Discard puts every box back', async () => {
    await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(box('Create items', 'Manager'));
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(box('Create items', 'Store Keeper')).not.toBeChecked();
    expect(box('Create items', 'Manager')).toBeChecked();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });
});

describe('Roles & permissions — unsaved-changes guard', () => {
  it('asks before leaving with unsaved changes: Keep editing stays, Discard changes leaves', async () => {
    const { router } = await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));

    await act(() => router.navigate('/elsewhere'));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    expect(within(dialog).getByText(/1 unsaved permission change/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/admin/permissions');
    expect(box('Create items', 'Store Keeper')).toBeChecked();

    await act(() => router.navigate('/elsewhere'));
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', {
        name: 'Discard changes',
      }),
    );
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it('lets the user leave without asking when nothing changed', async () => {
    const { router } = await renderPage();
    await act(() => router.navigate('/elsewhere'));
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Leave without saving?' })).not.toBeInTheDocument();
  });

  it('asks the browser before a reload or tab close while there are unsaved changes', async () => {
    await renderPage();
    const before = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(false);

    await userEvent.click(box('Create items', 'Store Keeper'));
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(true);
  });
});

describe('Roles & permissions — save errors', () => {
  it.each([
    [
      400,
      'UNKNOWN_PERMISSION',
      { codes: ['item.create'] },
      'The server does not know “Create items”. Reload the page and try again.',
    ],
    [
      400,
      'OWNER_ONLY_PERMISSION',
      { codes: ['users.manage'] },
      '“Users, password resets, permissions” can only belong to Owners and cannot be given or blocked here.',
    ],
    [409, 'ROLE_NOT_EDITABLE', {}, 'The Owner role always has every permission and cannot be changed.'],
  ])('maps %s %s to a clear message and keeps the changes', async (status, code, extra, message) => {
    routes['PUT /api/permissions/roles/STORE_KEEPER'] = () => errorResponse(status, code, extra);
    await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(`Couldn't save the Store Keeper permissions: ${message}`);
    expect(box('Create items', 'Store Keeper')).toBeChecked();
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument();
    expect(screen.queryByText('Permissions saved')).not.toBeInTheDocument();
  });

  it('when the second role fails, the first stays saved and only the failed role is still unsaved', async () => {
    routes['PUT /api/permissions/roles/STORE_KEEPER'] = () => errorResponse(400, 'VALIDATION_ERROR');
    await renderPage();
    await userEvent.click(box('Create items', 'Manager'));
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save the Store Keeper permissions");
    await waitFor(() => expect(screen.getByText('1 unsaved change')).toBeInTheDocument());
    expect(server.roles.MANAGER).not.toContain('item.create');

    routes['PUT /api/permissions/roles/STORE_KEEPER'] = acceptPut('STORE_KEEPER');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Permissions saved');
    expect(calls('PUT', '/api/permissions/roles/MANAGER')).toHaveLength(1); // not sent again
  });
});
