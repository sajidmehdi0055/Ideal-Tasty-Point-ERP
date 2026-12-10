import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { USER_COLUMNS, UsersPage } from '../UsersPage';
import type { UserSummary } from '../types';
import type { UserSessionView } from '../api';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';

/* POS-2 contract 11.5 / 5.4: Cashier and Department screen roles, the Department select, the screen session. Only fetch is stubbed. */

const T = '2026-12-11T05:00:00.000Z';

function summary(overrides: Partial<UserSummary> & Pick<UserSummary, 'id' | 'username' | 'display_name' | 'role'>): UserSummary {
  return {
    branch_id: 'branch-main', kitchen_location: null, pos_department: null, must_change_password: false, active: true,
    locked_until: null, last_login_at: null, created_at: T, updated_at: T, ...overrides,
  };
}

const OWNER = summary({ id: 'user-owner', username: 'owner', display_name: 'Imran Ahmed', role: 'OWNER' });
const PIZZA_SCREEN = summary({ id: 'u-s1', username: 'pizza.screen', display_name: 'Pizza Screen', role: 'STATION', pos_department: { id: 'd1', name: 'Pizza' } });
const CASHIER = summary({ id: 'u-c1', username: 'sana', display_name: 'Sana Riaz', role: 'CASHIER' });
const DEPARTMENTS = [
  { id: 'd2', name: 'Cold drinks', sort_order: 1, active: true, created_at: T, updated_at: T, active_item_count: 2 },
  { id: 'd1', name: 'Pizza', sort_order: 0, active: true, created_at: T, updated_at: T, active_item_count: 1 },
];
const DEPARTMENTS_URL = '/api/pos/departments?active=true&limit=500';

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
    'GET /api/users': () => jsonResponse([OWNER, PIZZA_SCREEN, CASHIER]),
    [`GET ${DEPARTMENTS_URL}`]: () => jsonResponse(DEPARTMENTS),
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

describe('Users — Cashier and Department screen (POS-2)', () => {
  it('lists the role labels and the department of a Department screen', async () => {
    await renderPage();
    expect(within(rowOf('Pizza Screen')).getByText('Department screen')).toBeInTheDocument();
    expect(within(rowOf('Pizza Screen')).getByTestId('user-department')).toHaveTextContent('Pizza');
    expect(within(rowOf('Sana Riaz')).getByText('Cashier')).toBeInTheDocument();
  });

  it('the department is on its own line under the role, never squeezed beside it (review fix MINOR-1)', async () => {
    await renderPage();
    const department = within(rowOf('Pizza Screen')).getByTestId('user-department');
    expect(department.parentElement!.className).toContain('flex-col');
    expect(department.className).toContain('block');
    expect(department).toHaveAttribute('title', 'Pizza');
  });

  it('Edit of another user opens by a pointer click; the Actions cell wraps its buttons instead of overflowing (review fix M-1)', async () => {
    const user = userEvent.setup();
    await renderPage();
    const actions = within(rowOf('Pizza Screen')).getByTestId('user-actions');
    expect(actions.className).toContain('flex-wrap');
    expect(actions.closest('td')!.className).not.toContain('overflow-hidden');
    expect(USER_COLUMNS.find(column => column.id === 'actions')!.minWidth).toBeGreaterThanOrEqual(480);
    const edit = within(actions).getByRole('button', { name: 'Edit Pizza Screen' });
    await user.pointer([{ target: edit }, { keys: '[MouseLeft]', target: edit }]);
    expect(await screen.findByRole('dialog', { name: 'Edit Pizza Screen' })).toBeInTheDocument();
  });

  it('the Department select appears only for a Department screen, lists active departments, with the one-login-per-screen hint', async () => {
    const dialog = await openAdd();
    expect(dialog.getByRole('option', { name: 'Cashier' })).toBeInTheDocument();
    expect(dialog.getByRole('option', { name: 'Department screen' })).toBeInTheDocument();
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'CASHIER');
    expect(dialog.queryByRole('combobox', { name: /^Department/ })).not.toBeInTheDocument();
    expect(calls('GET', DEPARTMENTS_URL)).toHaveLength(0);

    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'STATION');
    const picker = await dialog.findByRole('combobox', { name: /^Department/ });
    await waitFor(() => expect(picker).toBeEnabled());
    expect(within(picker).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose a department', 'Cold drinks', 'Pizza']);
    expect(
      dialog.getByText(
        'One login per screen. It stays signed in until the screen signs out or an Owner ends it. Signing in with it on another device signs the first screen out.',
      ),
    ).toBeInTheDocument();
  });

  it('requires a department, then sends pos_department_id with a new Department screen (never for other roles)', async () => {
    routes['POST /api/users'] = () => jsonResponse({ ...PIZZA_SCREEN, id: 'u-s2', username: 'drinks.screen', pos_department: { id: 'd2', name: 'Cold drinks' } }, 201);
    const dialog = await openAdd();
    await userEvent.type(dialog.getByLabelText('Username'), 'drinks.screen');
    await userEvent.type(dialog.getByLabelText('Display name'), 'Drinks Screen');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'STATION');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await dialog.findByText('Choose the department whose tickets this screen shows.')).toBeInTheDocument();
    expect(calls('POST', '/api/users')).toHaveLength(0);

    const picker = dialog.getByRole('combobox', { name: /^Department/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'd2');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('User added')).toBeInTheDocument();
    expect(bodyOf('POST', '/api/users')).toEqual({
      username: 'drinks.screen', display_name: 'Drinks Screen', role: 'STATION', pos_department_id: 'd2', temporary_password: 'first-pass-1',
    });
  });

  it('maps STATION_DEPARTMENT_INVALID to the Department field', async () => {
    routes['POST /api/users'] = () => errorResponse(409, 'STATION_DEPARTMENT_INVALID');
    const dialog = await openAdd();
    await userEvent.type(dialog.getByLabelText('Username'), 'x.screen');
    await userEvent.type(dialog.getByLabelText('Display name'), 'X Screen');
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'STATION');
    const picker = await dialog.findByRole('combobox', { name: /^Department/ });
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, 'd1');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'first-pass-1');
    await userEvent.click(dialog.getByRole('button', { name: 'Add user' }));
    expect(await dialog.findByText('Choose an active department of this branch (POS setup → Departments).')).toBeInTheDocument();
  });

  it('edit: changing a Department screen\'s department warns "Its screen will be signed out." and sends only the department', async () => {
    routes['PATCH /api/users/u-s1'] = () => jsonResponse({ ...PIZZA_SCREEN, pos_department: { id: 'd2', name: 'Cold drinks' } });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Pizza Screen' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Pizza Screen' }));
    const picker = await dialog.findByRole('combobox', { name: /^Department/ });
    await waitFor(() => expect(picker).toHaveValue('d1'));
    expect(dialog.queryByTestId('station-change-warning')).not.toBeInTheDocument();
    await userEvent.selectOptions(picker, 'd2');
    expect(dialog.getByTestId('station-change-warning')).toHaveTextContent('Its screen will be signed out.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('User updated')).toBeInTheDocument();
    expect(bodyOf('PATCH', '/api/users/u-s1')).toEqual({ pos_department_id: 'd2' });
  });

  it('edit: a Department screen changed to Cashier warns and sends the role only', async () => {
    routes['PATCH /api/users/u-s1'] = () => jsonResponse({ ...PIZZA_SCREEN, role: 'CASHIER', pos_department: null });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Pizza Screen' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Pizza Screen' }));
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'CASHIER');
    expect(dialog.getByTestId('station-change-warning')).toHaveTextContent('Its screen will be signed out.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('User updated')).toBeInTheDocument();
    expect(bodyOf('PATCH', '/api/users/u-s1')).toEqual({ role: 'CASHIER' });
  });

  it('Devices: a Department screen login shows "Department screen" and "Until signed out" (end times null)', async () => {
    const session: UserSessionView = {
      id: 's-1', session_class: 'STATION_SCREEN', device_label: null, push_on: false, lock_screen_ack: false, user_agent: 'Mozilla/5.0 (Linux; Android 14) Chrome/130',
      created_at: T, last_used_at: T, idle_expires_at: null, absolute_expires_at: null,
    };
    routes['GET /api/users/u-s1/sessions'] = () => jsonResponse([session]);
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Devices and logins of Pizza Screen' }));
    const list = await screen.findByRole('list', { name: 'Active logins' });
    expect(within(list).getByText('Department screen')).toBeInTheDocument();
    expect(within(list).getByText('Until signed out')).toBeInTheDocument();
  });
});
