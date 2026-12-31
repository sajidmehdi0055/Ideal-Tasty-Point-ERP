import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CompareRolesPage } from '../CompareRolesPage';
import type { PermissionMatrix } from '../types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { ALL_CODES, ACCOUNTANT_CODES, CASHIER_CODES, GRANTABLE_CODES, PERMISSION_CATALOG, STATION_CODES } from '../../../test/permissions';
import { stubMatchMedia } from '../../../test/media';
import { SERVER_UNREACHABLE_MESSAGE } from '../../../lib/api-client';

/* Roles & permissions (Identity 1B) against docs/engineering/identity-1b-contract.md: only fetch is stubbed. */

// Closed under ADR-0015 requirements (stock.view needs item.view and location.view).
const KEEPER_START = ['item.view', 'location.view', 'stock.view'];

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
const acceptPut = (role: 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN' | 'CASHIER' | 'ACCOUNTANT' | 'STATION'): Handler => init => {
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
  const view = renderWithAuth(<CompareRolesPage />, { route: '/admin/permissions/compare' });
  await screen.findByRole('table', { name: 'Permissions by role' });
  return view;
}

/**
 * Tick boxes by their accessible name (the matrix sets it with aria-label).
 * One DOM query over the ~200 boxes instead of getByRole, which computes the
 * role and accessible name of every element on each lookup (QA: this file
 * made ~84 such lookups and was the slowest of the suite). A name must match
 * exactly one box.
 */
const queryBoxNamed = (name: string): HTMLInputElement | null => {
  const found = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter(input => input.getAttribute('aria-label') === name);
  if (found.length > 1) throw new Error(`More than one tick box is named "${name}"`);
  return found[0] ?? null;
};
const boxNamed = (name: string): HTMLInputElement => {
  const found = queryBoxNamed(name);
  if (!found) throw new Error(`No tick box is named "${name}"`);
  return found;
};
const box = (label: string, role: 'Owner' | 'Manager' | 'Store Keeper' | 'Kitchen' | 'Cashier' | 'Accountant' | 'Department screen') =>
  boxNamed(`${label} — ${role}`);

describe('Roles & permissions — access and loading', () => {
  it.each(['MANAGER', 'STORE_KEEPER'] as const)('shows the no-access state to a %s without users.manage, no API call', role => {
    renderWithAuth(<CompareRolesPage />, { role });
    expect(screen.getByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/permissions'] = () => new Response('', { status: 502 });
    renderWithAuth(<CompareRolesPage />);
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    routes['GET /api/permissions'] = () => jsonResponse(server);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Permissions by role' })).toBeInTheDocument();
    // P1 notifications (design 9): the matrix also decides who is told.
    expect(screen.getByTestId('notifications-matrix-note')).toHaveTextContent('These permissions also decide who receives notifications');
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
      // POS-3 4.1: "POS payments" after "POS orders", "Customers and credit" before "Kitchen screens".
      'POS payments',
      'Customers and credit',
      // Mahir 9.1.
      'Complaints and reviews',
      // POS-5 4.1: "POS approvals" after "Customers and credit", "POS reports" after "Riders and delivery".
      'POS approvals',
      // POS-4 4.1: "Riders and delivery" after "Customers and credit".
      'Riders and delivery',
      'POS reports',
      'Kitchen screens',
      'Recipes',
      'Production',
      // Mahir 5.5 (mahir-5.5-wastage-contract 2).
      'Wastage',
      // Mahir 10.1 (mahir-10.1-ledger-core-contract 7).
      'Accounts',
      // DASH-1 4: before Administration.
      'Dashboard',
      'Staff',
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
    // RCP-1 4.1: recipe.approve is Owner only (shown locked like the others); POS-5 4.1: + pos.writeoff.alert and pos.refund.cash_alert.
    expect(box('Approve or reject recipe changes', 'Manager')).toBeDisabled();
    // Mahir 4.4 (contract 6): + supplier.payment.approve and supplier.opening.manage.
    // Mahir 4.6 (contract 6): + stock.adjust.reason.manage. Mahir 4.7 (contract 6): + count.reason.manage. Mahir 10.1 (contract 7): + accounts.entry.approve and accounts.period.reopen.
    expect(screen.getAllByText('Owner only')).toHaveLength(13);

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
      permissions: ['item.view', 'item.create', 'location.view', 'stock.view', 'stock.adjust'],
    });
    expect(screen.getByText(/Store Keeper: 2 added, 0 removed/)).toBeInTheDocument();
    expect(screen.getByText('No unsaved changes')).toBeInTheDocument();
  });

  it('sends a PUT per changed role when both changed; a removal sends the shorter full list', async () => {
    await renderPage();
    await userEvent.click(box('Create items', 'Manager')); // untick
    await userEvent.click(box('List suppliers', 'Store Keeper')); // tick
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
      'supplier.view',
      'location.view',
      'stock.view',
    ]);
  });

  it('a group tick box sets every grantable permission of the group for that role, and shows "some" when mixed', async () => {
    await renderPage();
    const groupBox = boxNamed('All Stock permissions — Store Keeper');
    // Only stock.view is ticked. The mark is set in an effect after the first paint, so wait for it.
    await waitFor(() => expect(groupBox.indeterminate).toBe(true));
    await userEvent.click(groupBox);
    expect(box('Enter opening stock', 'Store Keeper')).toBeChecked();
    expect(box('Stock adjustments', 'Store Keeper')).toBeChecked();
    expect(groupBox).toBeChecked();
    expect(groupBox.indeterminate).toBe(false);

    // Administration (Mahir 11.1): its box covers the one grantable code, activity.view; the Owner-only codes stay unticked.
    const activity = 'See the activity log (who did what) and the order trail';
    expect(box(activity, 'Store Keeper')).not.toBeChecked();
    await userEvent.click(boxNamed('All Administration permissions — Store Keeper'));
    expect(box(activity, 'Store Keeper')).toBeChecked();
    expect(box('Import master data and opening stock from CSV files', 'Store Keeper')).not.toBeChecked();
    await userEvent.click(boxNamed('All Administration permissions — Store Keeper'));
    expect(box(activity, 'Store Keeper')).not.toBeChecked();
    // Locations: the group box only covers the grantable codes.
    await userEvent.click(boxNamed('All Locations permissions — Store Keeper'));
    expect(box('List stock locations', 'Store Keeper')).toBeChecked();
    expect(box("Change a location's active status", 'Store Keeper')).not.toBeChecked();
  });

  it('shows data.import (ADR-0017) under Administration as Owner only, like users.manage: never grantable', async () => {
    await renderPage();
    const row = within(screen.getByTestId('permission-row-data.import'));
    expect(row.getByText('Import master data and opening stock from CSV files')).toBeInTheDocument();
    expect(row.getByText('Owner only')).toBeInTheDocument();
    const label = 'Import master data and opening stock from CSV files';
    expect(box(label, 'Owner')).toBeChecked();
    expect(box(label, 'Owner')).toBeDisabled();
    for (const role of ['Manager', 'Store Keeper'] as const) {
      expect(box(label, role)).not.toBeChecked();
      expect(box(label, role)).toBeDisabled();
    }
    // The Administration rows sit together after the group row (Mahir 11.1 adds activity.view, the one grantable code there).
    const order = screen.getAllByTestId(/^(group|permission-row)-/).map(element => element.getAttribute('data-testid'));
    expect(order.slice(-4)).toEqual(['group-Administration', 'permission-row-users.manage', 'permission-row-data.import', 'permission-row-activity.view']);
    // Ticking the whole group never ticks data.import.
    await userEvent.click(boxNamed('All Administration permissions — Store Keeper'));
    expect(box(label, 'Store Keeper')).not.toBeChecked();

    // Saving another change never sends data.import for a role.
    await userEvent.click(boxNamed('All Stock permissions — Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Permissions saved');
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STORE_KEEPER')[0]!).permissions).not.toContain('data.import');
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

describe('Roles & permissions — required permissions (ADR-0015)', () => {
  it('explains the rule in a short note', async () => {
    await renderPage();
    expect(screen.getByTestId('requires-note')).toHaveTextContent(/ticking one also ticks what it needs/);
    expect(screen.getByTestId('requires-note')).toHaveTextContent(/unticking one also unticks everything that needs it/);
  });

  it('ticking a code also ticks what it requires, transitively', async () => {
    await renderPage();
    expect(box('List suppliers', 'Store Keeper')).not.toBeChecked();
    // receipt.create → receipt.view, po.view → supplier.view (+ item.view, location.view already ticked)
    await userEvent.click(box('Receive goods', 'Store Keeper'));
    for (const label of ['Receive goods', 'List and open goods receipts', 'List and open purchase orders', 'List suppliers']) {
      expect(box(label, 'Store Keeper')).toBeChecked();
    }
    expect(box('Create, edit, cancel, close purchase orders', 'Store Keeper')).not.toBeChecked();
    expect(screen.getByText('4 unsaved changes')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Permissions saved');
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STORE_KEEPER')[0]!).permissions).toEqual([
      'item.view',
      'supplier.view',
      'po.view',
      'receipt.view',
      'receipt.create',
      'location.view',
      'stock.view',
    ]);
  });

  it('unticking a code also unticks every code that requires it, transitively', async () => {
    await renderPage();
    await userEvent.click(box('List and open items', 'Manager'));
    for (const label of [
      'Create items',
      'Edit items',
      'List pack variants',
      'Create, edit, activate, deactivate pack variants',
      'List purchase records and rate comparison',
      'Create a purchase record',
      'Receive goods',
      'Balances and movements',
      'Stock adjustments',
      'Send a transfer',
    ]) {
      expect(box(label, 'Manager')).not.toBeChecked();
    }
    // Codes that do not need item.view stay.
    for (const label of ['List units', 'List brands', 'List suppliers', 'List stock locations', 'Create and edit locations']) {
      expect(box(label, 'Manager')).toBeChecked();
    }
  });

  it('maps 400 PERMISSION_REQUIRES to the codes and what they need, by label', async () => {
    routes['PUT /api/permissions/roles/STORE_KEEPER'] = () =>
      errorResponse(400, 'PERMISSION_REQUIRES', {
        missing: [{ code: 'stock.adjust', requires: ['stock.view'] }, { code: 'item.create', requires: ['item.view'] }],
      });
    await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't save the Store Keeper permissions: “Stock adjustments” needs “Balances and movements”; “Create items” needs “List and open items”. Tick what they need and try again.",
    );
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
    expect(router.state.location.pathname).toBe('/admin/permissions/compare');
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

describe('Roles & permissions — Kitchen column (ADR-0019 D-02)', () => {
  const KITCHEN_START = ['item.view', 'location.view', 'transfer.view', 'transfer.receive'];

  beforeEach(() => {
    server = matrix({ KITCHEN: KITCHEN_START });
    routes['GET /api/permissions'] = () => jsonResponse(server);
    routes['PUT /api/permissions/roles/KITCHEN'] = acceptPut('KITCHEN');
  });

  it('shows a Kitchen column with the seeded Kitchen permissions ticked, and the kitchen note', async () => {
    await renderPage();
    expect(screen.getByRole('columnheader', { name: 'Kitchen' })).toBeInTheDocument();
    for (const item of PERMISSION_CATALOG.filter(entry => !entry.owner_only)) {
      expect({ code: item.code, ticked: box(item.label, 'Kitchen').checked }).toEqual({ code: item.code, ticked: KITCHEN_START.includes(item.code) });
    }
    expect(box('Receive more than was sent', 'Kitchen').checked).toBe(false);
    expect(box('Receive more than was sent', 'Manager').checked).toBe(true);
    expect(box('Users, password resets, permissions', 'Kitchen')).toBeDisabled();
    expect(screen.getByTestId('kitchen-note')).toHaveTextContent('Kitchen users only ever see their own kitchen');
  });

  it('ticking for Kitchen also ticks what it requires, and Save sends PUT /roles/KITCHEN only', async () => {
    await renderPage();
    await userEvent.click(box('Balances and movements', 'Kitchen'));
    expect(box('Balances and movements', 'Kitchen').checked).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(calls('PUT', '/api/permissions/roles/KITCHEN')).toHaveLength(1);
    expect(bodyOf(calls('PUT', '/api/permissions/roles/KITCHEN')[0]!).permissions).toEqual(
      ['item.view', 'location.view', 'stock.view', 'transfer.view', 'transfer.receive'],
    );
    expect(await screen.findByText('Permissions saved')).toBeInTheDocument();
  });

  it('an older server without roles.KITCHEN shows the column empty instead of failing', async () => {
    const { KITCHEN: _kitchen, ...roles } = matrix().roles as PermissionMatrix['roles'];
    void _kitchen;
    server = { catalog: PERMISSION_CATALOG, roles };
    await renderPage();
    expect(box('List and open items', 'Kitchen').checked).toBe(false);
  });
});

describe('Roles & permissions — receive more than was sent (ADR-0018 update, S1 QA)', () => {
  it('ticking "Receive a transfer" for the Store Keeper pre-ticks "Receive more than was sent", which can be unticked', async () => {
    server = matrix({ STORE_KEEPER: ['item.view', 'location.view', 'transfer.view'] });
    await renderPage();
    expect(box('Receive more than was sent', 'Store Keeper').checked).toBe(false);
    await userEvent.click(box('Receive a transfer', 'Store Keeper'));
    expect(box('Receive a transfer', 'Store Keeper').checked).toBe(true);
    expect(box('Receive more than was sent', 'Store Keeper').checked).toBe(true);
    await userEvent.click(box('Receive more than was sent', 'Store Keeper'));
    expect(box('Receive more than was sent', 'Store Keeper').checked).toBe(false);
    expect(box('Receive a transfer', 'Store Keeper').checked).toBe(true);
  });

  it('the same for the Manager: ticking "Receive a transfer" pre-ticks "Receive more than was sent"', async () => {
    server = matrix({ MANAGER: ['item.view', 'location.view', 'transfer.view'] });
    await renderPage();
    expect(box('Receive more than was sent', 'Manager').checked).toBe(false);
    await userEvent.click(box('Receive a transfer', 'Manager'));
    expect(box('Receive more than was sent', 'Manager').checked).toBe(true);
    await userEvent.click(box('Receive more than was sent', 'Manager'));
    expect(box('Receive more than was sent', 'Manager').checked).toBe(false);
    expect(box('Receive a transfer', 'Manager').checked).toBe(true);
  });

  it('does not pre-tick it for the Kitchen role, and says it is not meant for Kitchen users', async () => {
    server = matrix({ KITCHEN: ['item.view', 'location.view', 'transfer.view'] });
    await renderPage();
    await userEvent.click(box('Receive a transfer', 'Kitchen'));
    expect(box('Receive more than was sent', 'Kitchen').checked).toBe(false);
    expect(screen.getByTestId('receive-excess-kitchen-hint')).toHaveTextContent('Not meant for Kitchen users');
    expect(screen.getByTestId('kitchen-note')).toHaveTextContent(/not for Kitchen users/);
  });
});

describe('Roles & permissions — Cashier and Department screen (POS-2 contract 4.3, 11.5)', () => {
  it('shows the two new columns with their seeded permissions; Department screen cells other than kds.* are disabled with the hint', async () => {
    server = matrix({ CASHIER: CASHIER_CODES, STATION: STATION_CODES });
    await renderPage();
    expect(screen.getByRole('columnheader', { name: 'Cashier' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Department screen' })).toBeInTheDocument();
    expect(box('Take orders and add items to a sent order', 'Cashier')).toBeChecked();
    expect(box('Start and close the business day', 'Cashier')).toBeChecked();
    expect(box('Mark tickets or lines Ready and take a Ready back', 'Cashier')).not.toBeChecked();

    const ready = box('Mark tickets or lines Ready and take a Ready back', 'Department screen');
    expect(ready).toBeChecked();
    expect(ready).toBeEnabled();
    const order = box('Take orders and add items to a sent order', 'Department screen');
    expect(order).toBeDisabled();
    expect(order).not.toBeChecked();
    expect(order).toHaveAttribute('title', 'Department screens can only have Kitchen screen permissions');
    expect(box('List and open items', 'Department screen')).toBeDisabled();
    expect(screen.getByTestId('station-note')).toHaveTextContent('Department screens can only have Kitchen screen permissions');
  });

  it('a group tick for the Department screen only ever ticks kds.* codes; Save sends PUT /roles/STATION', async () => {
    server = matrix({ CASHIER: CASHIER_CODES, STATION: [] });
    routes['PUT /api/permissions/roles/STATION'] = acceptPut('STATION');
    await renderPage();
    // Only the Kitchen screens group has a tick box in the Department screen column.
    expect(queryBoxNamed('All POS orders permissions — Department screen')).toBeNull();
    await userEvent.click(boxNamed('All Kitchen screens permissions — Department screen'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls('PUT', '/api/permissions/roles/STATION')).toHaveLength(1));
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STATION')[0]!)).toEqual({ permissions: ['kds.ticket.view', 'kds.ticket.ready'] });
  });

  it('maps 400 STATION_KDS_ONLY to a plain message', async () => {
    server = matrix({ CASHIER: CASHIER_CODES, STATION: STATION_CODES });
    routes['PUT /api/permissions/roles/CASHIER'] = () => errorResponse(400, 'STATION_KDS_ONLY');
    await renderPage();
    await userEvent.click(box('Mark tickets or lines Ready and take a Ready back', 'Cashier'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Department screens can only have Kitchen screen permissions. Untick the others/)).toBeInTheDocument();
  });

  it('an older server without CASHIER / STATION shows both columns empty instead of failing', async () => {
    await renderPage();
    expect(box('Take orders and add items to a sent order', 'Cashier')).not.toBeChecked();
    expect(box('See department tickets (a department screen: only its own department)', 'Department screen')).not.toBeChecked();
  });
});

describe('Roles & permissions — Accountant and supplier payments (Mahir 4.4 contract 6)', () => {
  it('shows the Accountant column with its starting values; approving stays Owner only; Save sends PUT /roles/ACCOUNTANT', async () => {
    server = matrix({ ACCOUNTANT: ACCOUNTANT_CODES });
    routes['PUT /api/permissions/roles/ACCOUNTANT'] = acceptPut('ACCOUNTANT');
    await renderPage();
    expect(screen.getByRole('columnheader', { name: 'Accountant' })).toBeInTheDocument();
    expect(box('Write a supplier payment (the Owner approves it); see own payments', 'Accountant')).toBeChecked();
    const approve = box('Approve or reject supplier payments and reversals', 'Accountant');
    expect(approve).toBeDisabled();
    expect(approve).not.toBeChecked();
    await userEvent.click(box("See a supplier's total balance in the payment form (no details)", 'Accountant'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Permissions saved')).toBeInTheDocument();
    expect(bodyOf(calls('PUT', '/api/permissions/roles/ACCOUNTANT')[0]!).permissions.sort()).toEqual(ACCOUNTANT_CODES.filter(code => code !== 'supplier.balance.total').sort());
  });
});

describe('Roles & permissions — Owner and Manager only (Mahir 4.3 O-14, PKQ-145)', () => {
  const RETURN = { code: 'purchase.return', group: 'Purchases', label: 'Return goods to a supplier', owner_only: false, requires: [] };

  it('purchase.return is grantable for the Manager only: other roles show a disabled box with "Sirf Owner aur Manager"', async () => {
    server = { catalog: [...PERMISSION_CATALOG, RETURN], roles: { OWNER: [...ALL_CODES, RETURN.code], MANAGER: [...GRANTABLE_CODES, RETURN.code], STORE_KEEPER: KEEPER_START } };
    await renderPage();
    expect(box(RETURN.label, 'Manager')).toBeEnabled();
    expect(box(RETURN.label, 'Manager')).toBeChecked();
    for (const role of ['Store Keeper', 'Kitchen', 'Cashier', 'Department screen'] as const) {
      expect(box(RETURN.label, role)).toBeDisabled();
      expect(box(RETURN.label, role)).not.toBeChecked();
      expect(box(RETURN.label, role)).toHaveAttribute('title', 'Sirf Owner aur Manager');
    }
    expect(within(screen.getByTestId('permission-row-purchase.return')).getByText('Sirf Owner aur Manager')).toBeInTheDocument();
    // A group tick for the Store Keeper never ticks it.
    await userEvent.click(boxNamed('All Purchases permissions — Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls('PUT', '/api/permissions/roles/STORE_KEEPER')).toHaveLength(1));
    expect(bodyOf(calls('PUT', '/api/permissions/roles/STORE_KEEPER')[0]!).permissions).not.toContain(RETURN.code);
  });

  it('maps 400 MANAGER_ONLY_PERMISSION to a clear message', async () => {
    server = { catalog: [...PERMISSION_CATALOG, RETURN], roles: { OWNER: ALL_CODES, MANAGER: GRANTABLE_CODES, STORE_KEEPER: KEEPER_START } };
    routes['PUT /api/permissions/roles/STORE_KEEPER'] = () => errorResponse(400, 'MANAGER_ONLY_PERMISSION', { codes: [RETURN.code] });
    await renderPage();
    await userEvent.click(box('Create items', 'Store Keeper'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn\'t save the Store Keeper permissions: “Return goods to a supplier” can only belong to the Owner and the Manager (Sirf Owner aur Manager).');
  });
});
