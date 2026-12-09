import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsersPage } from '../UsersPage';
import type { UserSummary } from '../types';
import type { StockLocation } from '../../stock/types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';

/* ADR-0019 D-02 (S1): Kitchen role and the kitchen picker on the Users screen. Only `fetch` is stubbed. */

const T = '2026-12-01T05:00:00.000Z';

function summary(overrides: Partial<UserSummary> & Pick<UserSummary, 'id' | 'username' | 'display_name' | 'role'>): UserSummary {
  return {
    branch_id: 'branch-main', kitchen_location: null, must_change_password: false, active: true,
    locked_until: null, last_login_at: null, created_at: T, updated_at: T, ...overrides,
  };
}

function location(id: string, name: string, location_type: StockLocation['location_type'], active = true): StockLocation {
  return { id, branch_id: 'branch-main', name, location_type, parent_id: null, active, created_at: T, updated_at: T };
}

const OWNER = summary({ id: 'user-owner', username: 'owner', display_name: 'Imran Ahmed', role: 'OWNER' });
const UPPER_LOGIN = summary({
  id: 'u-k1', username: 'upper.kitchen', display_name: 'Upper Kitchen Login', role: 'KITCHEN',
  kitchen_location: { id: 'loc-upper', name: 'Upper Kitchen' },
});
const KEEPER = summary({ id: 'u-3', username: 'asad', display_name: 'Asad Ali', role: 'STORE_KEEPER' });
const LOCATIONS = [
  location('loc-store', 'Main Store', 'STORE'),
  location('loc-upper', 'Upper Kitchen', 'KITCHEN'),
  location('loc-lower', 'Lower Kitchen', 'KITCHEN'),
  location('loc-old', 'Old Kitchen', 'KITCHEN', false),
  location('loc-freezer', 'Upper Freezer', 'FREEZER'),
];

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;
const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;
const calls = (method: string, url: string) =>
  fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === `${method} ${url}`);
const bodyOf = (method: string, url: string) => JSON.parse(String((calls(method, url)[0]![1] as RequestInit).body)) as unknown;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    'GET /api/users': () => jsonResponse([OWNER, UPPER_LOGIN, KEEPER]),
    'GET /api/inventory/locations': () => jsonResponse(LOCATIONS),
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
  renderWithAuth(<UsersPage />, { route: '/admin/users' });
  await screen.findByRole('table', { name: 'Users' });
}

const rowOf = (name: string) => screen.getByRole('cell', { name: new RegExp(`^${name}`) }).closest('tr')!;

async function openAdd() {
  await renderPage();
  await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
  return within(screen.getByRole('dialog', { name: 'Add user' }));
}

describe('Users — Kitchen role', () => {
  it('lists the kitchen next to the Kitchen role', async () => {
    await renderPage();
    const row = within(rowOf('Upper Kitchen Login'));
    expect(row.getByText('Kitchen')).toBeInTheDocument();
    expect(row.getByText('Upper Kitchen')).toBeInTheDocument();
    expect(within(rowOf('Asad Ali')).getByText('Store Keeper')).toBeInTheDocument();
  });

  it('offers Kitchen in the role picker; the Kitchen picker appears only for it and lists active kitchens only', async () => {
    const dialog = await openAdd();
    expect(dialog.getByRole('option', { name: 'Kitchen' })).toBeInTheDocument();
    expect(dialog.queryByLabelText(/^Kitchen/)).not.toBeInTheDocument();
    expect(calls('GET', '/api/inventory/locations')).toHaveLength(0);

    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    const picker = await dialog.findByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toBeEnabled());
    const names = within(picker).getAllByRole('option').map(option => option.textContent);
    expect(names).toEqual(['Choose a kitchen', 'Lower Kitchen', 'Upper Kitchen']);
    expect(dialog.getByText('A Kitchen user sees and receives only the transfers to this kitchen and its freezers.')).toBeInTheDocument();
  });

  it('requires a kitchen before sending, then sends kitchen_location_id with the new user', async () => {
    routes['POST /api/users'] = () =>
      jsonResponse(summary({ id: 'u-9', username: 'lower.kitchen', display_name: 'Lower Kitchen Login', role: 'KITCHEN', kitchen_location: { id: 'loc-lower', name: 'Lower Kitchen' } }), 201);
    const dialog = await openAdd();
    await userEvent.type(dialog.getByLabelText('Username'), 'lower.kitchen');
    await userEvent.type(dialog.getByLabelText('Display name'), 'Lower Kitchen Login');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await dialog.findByText('Choose the kitchen this user works in.')).toBeInTheDocument();
    expect(calls('POST', '/api/users')).toHaveLength(0);

    const picker = dialog.getByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'loc-lower');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('User added')).toBeInTheDocument();
    expect(bodyOf('POST', '/api/users')).toEqual({
      username: 'lower.kitchen', display_name: 'Lower Kitchen Login', role: 'KITCHEN',
      kitchen_location_id: 'loc-lower', temporary_password: 'first-pass-1',
    });
  });

  it('never sends a kitchen for another role', async () => {
    routes['POST /api/users'] = () => jsonResponse(summary({ id: 'u-8', username: 'sana', display_name: 'Sana', role: 'MANAGER' }), 201);
    const dialog = await openAdd();
    await userEvent.type(dialog.getByLabelText('Username'), 'sana');
    await userEvent.type(dialog.getByLabelText('Display name'), 'Sana');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    const picker = await dialog.findByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'loc-upper');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'MANAGER');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('User added')).toBeInTheDocument();
    expect(bodyOf('POST', '/api/users')).not.toHaveProperty('kitchen_location_id');
  });

  it.each([
    ['KITCHEN_LOCATION_INVALID', 409, 'Choose a Kitchen location of this branch.'],
    ['LOCATION_INACTIVE', 409, 'This kitchen is inactive. Choose an active kitchen.'],
    ['KITCHEN_LOCATION_REQUIRED', 400, 'Choose the kitchen this user works in.'],
  ])('maps %s to the Kitchen field', async (code, status, message) => {
    routes['POST /api/users'] = () => errorResponse(status, code);
    const dialog = await openAdd();
    await userEvent.type(dialog.getByLabelText('Username'), 'k.two');
    await userEvent.type(dialog.getByLabelText('Display name'), 'K Two');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    const picker = await dialog.findByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'loc-upper');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await dialog.findByText(message)).toBeInTheDocument();
    expect(picker).toHaveAttribute('aria-invalid', 'true');
  });

  it('says so when there is no active kitchen yet', async () => {
    routes['GET /api/inventory/locations'] = () => jsonResponse([LOCATIONS[0], LOCATIONS[3]]);
    const dialog = await openAdd();
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    expect(await dialog.findByText('There is no active Kitchen location yet. Add one under Stock → Stock Locations first.')).toBeInTheDocument();
  });

  it('edit: shows the current kitchen and sends only a changed kitchen', async () => {
    routes['PATCH /api/users/u-k1'] = () => jsonResponse({ ...UPPER_LOGIN, kitchen_location: { id: 'loc-lower', name: 'Lower Kitchen' } });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Upper Kitchen Login' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Upper Kitchen Login' }));
    const picker = await dialog.findByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toHaveValue('loc-upper'));
    await userEvent.selectOptions(picker, 'loc-lower');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('User updated')).toBeInTheDocument();
    expect(bodyOf('PATCH', '/api/users/u-k1')).toEqual({ kitchen_location_id: 'loc-lower' });
  });

  it('edit: changing a Store Keeper to Kitchen needs a kitchen and sends role and kitchen together', async () => {
    routes['PATCH /api/users/u-3'] = () => jsonResponse({ ...KEEPER, role: 'KITCHEN', kitchen_location: { id: 'loc-upper', name: 'Upper Kitchen' } });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Asad Ali' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Asad Ali' }));
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'KITCHEN');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Choose the kitchen this user works in.')).toBeInTheDocument();
    const picker = dialog.getByRole('combobox', { name: /^Kitchen/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'loc-upper');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('User updated')).toBeInTheDocument();
    expect(bodyOf('PATCH', '/api/users/u-3')).toEqual({ role: 'KITCHEN', kitchen_location_id: 'loc-upper' });
  });
});
