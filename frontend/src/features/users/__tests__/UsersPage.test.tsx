import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsersPage } from '../UsersPage';
import type { UserSummary } from '../types';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { SERVER_UNREACHABLE_MESSAGE } from '../../../lib/api-client';

/* Users screen (Identity 1A) against the API contract: only `fetch` is stubbed. */

const T = '2026-12-01T05:00:00.000Z';

function summary(overrides: Partial<UserSummary> & Pick<UserSummary, 'id' | 'username' | 'display_name' | 'role'>): UserSummary {
  return {
    branch_id: 'branch-main',
    must_change_password: false,
    active: true,
    locked_until: null,
    last_login_at: null,
    created_at: T,
    updated_at: T,
    ...overrides,
  };
}

// `user-owner` is the signed-in Owner of renderWithAuth's default fake user.
const OWNER = summary({
  id: 'user-owner',
  username: 'owner',
  display_name: 'Imran Ahmed',
  role: 'OWNER',
  last_login_at: '2026-12-09T04:30:00.000Z',
});
const MANAGER = summary({ id: 'u-2', username: 'bilal', display_name: 'Bilal Khan', role: 'MANAGER', must_change_password: true });
const KEEPER = summary({
  id: 'u-3',
  username: 'asad',
  display_name: 'Asad Ali',
  role: 'STORE_KEEPER',
  locked_until: '2099-01-01T00:00:00.000Z',
  last_login_at: '2026-12-08T13:05:00.000Z',
});
const FORMER = summary({ id: 'u-4', username: 'old.cashier', display_name: 'Old Cashier', role: 'MANAGER', active: false });
const USERS = [OWNER, MANAGER, KEEPER, FORMER];

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;
const calls = (method: string, url: string) =>
  fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === `${method} ${url}`);
const bodyOf = (method: string, url: string, index = 0) =>
  JSON.parse(String((calls(method, url)[index]![1] as RequestInit).body)) as unknown;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/users': () => jsonResponse(USERS) };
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

describe('UsersPage — access', () => {
  it.each(['MANAGER', 'STORE_KEEPER'] as const)('shows the no-access state to a %s without calling the API', role => {
    renderWithAuth(<UsersPage />, { role });
    expect(screen.getByText("You don't have access to Users")).toBeInTheDocument();
    expect(screen.getByText('Only an Owner can see this page. Ask the owner for access.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a load error with Try again that reads the list again', async () => {
    routes['GET /api/users'] = () => new Response('', { status: 502 });
    renderWithAuth(<UsersPage />);
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();

    routes['GET /api/users'] = () => jsonResponse(USERS);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Users' })).toBeInTheDocument();
  });
});

describe('UsersPage — list', () => {
  it('lists name, username, role, status and last login (Asia/Karachi) for an Owner', async () => {
    await renderPage();
    expect(calls('GET', '/api/users')).toHaveLength(1);

    const owner = within(rowOf('Imran Ahmed'));
    expect(owner.getByText('(you)')).toBeInTheDocument();
    expect(owner.getByText('owner')).toBeInTheDocument();
    expect(owner.getByText('Owner')).toBeInTheDocument();
    expect(owner.getByText('Active')).toBeInTheDocument();
    // POS-2 re-check C-f: the date and the time on two lines (fits at 1366 × 768), the full text as the tooltip.
    expect(owner.getByTestId('last-login')).toHaveTextContent('09 Dec 202609:30');
    expect(owner.getByTestId('last-login')).toHaveAttribute('title', '09 Dec 2026, 09:30');

    const manager = within(rowOf('Bilal Khan'));
    expect(manager.getByText('Manager')).toBeInTheDocument();
    expect(manager.getByText('Never')).toBeInTheDocument();
    expect(manager.getByText('Temporary password')).toBeInTheDocument();

    const keeper = within(rowOf('Asad Ali'));
    expect(keeper.getByText('Store Keeper')).toBeInTheDocument();
    expect(keeper.getByText('Locked until 01 Jan 2099, 05:00')).toBeInTheDocument();
    expect(keeper.getByTestId('last-login')).toHaveAttribute('title', '08 Dec 2026, 18:05');

    expect(within(rowOf('Old Cashier')).getByText('Inactive')).toBeInTheDocument();
    expect(screen.getByText('4 users · 1 inactive')).toBeInTheDocument();
  });
});

describe('UsersPage — Add user', () => {
  async function openAdd() {
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    return screen.getByRole('dialog', { name: 'Add user' });
  }

  async function fillAdd(dialog: HTMLElement, values: { username?: string; name?: string; role?: string; password?: string }) {
    const d = within(dialog);
    if (values.username) await userEvent.type(d.getByLabelText('Username'), values.username);
    if (values.name) await userEvent.type(d.getByLabelText('Display name'), values.name);
    if (values.role) await userEvent.selectOptions(d.getByLabelText('Role'), values.role);
    if (values.password) await userEvent.type(d.getByLabelText('Temporary password'), values.password);
    await userEvent.click(d.getByRole('button', { name: 'Add user' }));
  }

  it('starts empty: no role chosen and no temporary password prefilled', async () => {
    const dialog = within(await openAdd());
    expect(dialog.getByLabelText('Username')).toHaveValue('');
    expect(dialog.getByLabelText('Display name')).toHaveValue('');
    expect(dialog.getByLabelText('Role')).toHaveValue('');
    expect(dialog.getByLabelText('Temporary password')).toHaveValue('');
    expect(dialog.getByLabelText('Temporary password')).toHaveAttribute('type', 'password');
    expect(dialog.getByText(/they must change it when they first sign in/i)).toBeInTheDocument();
  });

  it('checks the fields before sending', async () => {
    const dialog = await openAdd();
    await fillAdd(dialog, { username: 'a b', password: 'short' });
    const d = within(dialog);
    expect(d.getByText('Use only letters, digits, dot (.), underscore (_) or hyphen (-).')).toBeInTheDocument();
    expect(d.getByText('Enter the name.')).toBeInTheDocument();
    expect(d.getByText('Choose a role.')).toBeInTheDocument();
    expect(d.getByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(calls('POST', '/api/users')).toHaveLength(0);
  });

  it('creates the user with the typed temporary password, refreshes the list and shows a toast', async () => {
    routes['POST /api/users'] = () =>
      jsonResponse(summary({ id: 'u-9', username: 'sana', display_name: 'Sana Iqbal', role: 'STORE_KEEPER', must_change_password: true }), 201);
    const dialog = await openAdd();
    await fillAdd(dialog, { username: 'sana', name: ' Sana Iqbal ', role: 'STORE_KEEPER', password: 'first-pass-1' });

    expect(await screen.findByText('User added')).toBeInTheDocument();
    expect(bodyOf('POST', '/api/users')).toEqual({
      username: 'sana',
      display_name: 'Sana Iqbal',
      role: 'STORE_KEEPER',
      temporary_password: 'first-pass-1',
    });
    expect(screen.queryByRole('dialog', { name: 'Add user' })).not.toBeInTheDocument();
    await waitFor(() => expect(calls('GET', '/api/users')).toHaveLength(2));
  });

  it.each([
    [409, 'USERNAME_TAKEN', 'Username', 'This username is already taken. Choose another one.'],
    [400, 'PASSWORD_TOO_SHORT', 'Temporary password', 'This password is too short. Use at least 8 characters.'],
  ])('maps %s %s to the %s field', async (status, code, field, message) => {
    routes['POST /api/users'] = () => errorResponse(status, code);
    const dialog = await openAdd();
    await fillAdd(dialog, { username: 'bilal', name: 'Bilal', role: 'MANAGER', password: 'first-pass-1' });

    const d = within(dialog);
    expect(await d.findByText(message)).toBeInTheDocument();
    expect(d.getByLabelText(field)).toHaveAttribute('aria-invalid', 'true');
    expect(calls('GET', '/api/users')).toHaveLength(1);
  });

  it('maps VALIDATION_ERROR issues to their fields', async () => {
    routes['POST /api/users'] = () =>
      jsonResponse({ error: 'VALIDATION_ERROR', issues: [{ path: ['display_name'], message: 'Too long' }] }, 400);
    const dialog = await openAdd();
    await fillAdd(dialog, { username: 'sana', name: 'Sana', role: 'MANAGER', password: 'first-pass-1' });
    expect(await within(dialog).findByText('Too long')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Display name')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('UsersPage — Edit', () => {
  async function openEdit(name: string) {
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: `Edit ${name}` }));
    return screen.getByRole('dialog', { name: `Edit ${name}` });
  }

  it('sends only the changed fields, refreshes the list and shows a toast', async () => {
    routes['PATCH /api/users/u-2'] = () => jsonResponse({ ...MANAGER, role: 'OWNER', active: false });
    const dialog = within(await openEdit('Bilal Khan'));
    expect(dialog.getByLabelText('Username')).toBeDisabled();
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'OWNER');
    await userEvent.click(dialog.getByLabelText('Active'));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('User updated')).toBeInTheDocument();
    expect(bodyOf('PATCH', '/api/users/u-2')).toEqual({ role: 'OWNER', active: false });
    expect(screen.getByText(/Manager → Owner · Active → Inactive/)).toBeInTheDocument();
    // A role change clears personal Allow / Block settings on the server; the toast says so.
    expect(screen.getByText(/Personal Allow \/ Block permission settings were cleared/)).toBeInTheDocument();
    await waitFor(() => expect(calls('GET', '/api/users')).toHaveLength(2));
  });

  it('closes without a request when nothing changed', async () => {
    const dialog = within(await openEdit('Bilal Khan'));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(calls('PATCH', '/api/users/u-2')).toHaveLength(0);
  });

  it('does not let an Owner change their own role or active flag (name only)', async () => {
    routes['PATCH /api/users/user-owner'] = () => jsonResponse({ ...OWNER, display_name: 'Imran A.' });
    const dialog = within(await openEdit('Imran Ahmed'));
    expect(dialog.getByLabelText('Role')).toBeDisabled();
    expect(dialog.getByLabelText('Active')).toBeDisabled();
    await userEvent.clear(dialog.getByLabelText('Display name'));
    await userEvent.type(dialog.getByLabelText('Display name'), 'Imran A.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('User updated');
    expect(bodyOf('PATCH', '/api/users/user-owner')).toEqual({ display_name: 'Imran A.' });
    expect(screen.queryByText(/permission settings were cleared/)).not.toBeInTheDocument();
  });

  it.each([
    [409, 'LAST_OWNER', 'This change would leave no active Owner. Make another user an active Owner first.'],
    [409, 'CANNOT_CHANGE_SELF', "You can't change your own role or make yourself inactive. Another Owner has to do it."],
    [404, 'USER_NOT_FOUND', 'This user no longer exists. Close this dialog and refresh the list.'],
  ])('explains %s %s inline and keeps the dialog open', async (status, code, message) => {
    routes['PATCH /api/users/u-2'] = () => errorResponse(status, code);
    const dialogElement = await openEdit('Bilal Khan');
    const dialog = within(dialogElement);
    await userEvent.selectOptions(dialog.getByLabelText('Role'), 'STORE_KEEPER');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent(message);
    expect(dialogElement).toBeInTheDocument();
    expect(calls('GET', '/api/users')).toHaveLength(1);
  });

  it('maps a VALIDATION_ERROR on display_name to the field', async () => {
    routes['PATCH /api/users/u-2'] = () =>
      jsonResponse({ error: 'VALIDATION_ERROR', issues: [{ path: ['display_name'], message: 'Name is required' }] }, 400);
    const dialog = within(await openEdit('Bilal Khan'));
    await userEvent.type(dialog.getByLabelText('Display name'), ' Jr');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Name is required')).toBeInTheDocument();
  });
});

describe('UsersPage — Reset password', () => {
  async function openReset() {
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Reset password for Asad Ali' }));
    return screen.getByRole('dialog', { name: 'Reset password for Asad Ali' });
  }

  it('explains the must-change rule, starts empty and checks the length', async () => {
    const dialog = within(await openReset());
    expect(dialog.getByText(/They must change it the next time they sign in/)).toBeInTheDocument();
    expect(dialog.getByLabelText('Temporary password')).toHaveValue('');
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'short');
    await userEvent.click(dialog.getByRole('button', { name: 'Reset password' }));
    expect(dialog.getByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(calls('POST', '/api/users/u-3/reset-password')).toHaveLength(0);
  });

  it("disables Reset password on the Owner's own row and points to Change password", async () => {
    await renderPage();
    const own = screen.getByRole('button', { name: 'Reset password for Imran Ahmed' });
    expect(own).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(own);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    own.focus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Use Change password in your user menu');
    expect(own).toHaveAccessibleDescription('Use Change password in your user menu');
    // Other rows keep the action.
    expect(screen.getByRole('button', { name: 'Reset password for Bilal Khan' })).not.toHaveAttribute('aria-disabled');
  });

  it('can show the typed password to check it', async () => {
    const dialog = within(await openReset());
    await userEvent.click(dialog.getByLabelText('Show password'));
    expect(dialog.getByLabelText('Temporary password')).toHaveAttribute('type', 'text');
  });

  it('sends the typed temporary password, refreshes the list and shows a toast', async () => {
    routes['POST /api/users/u-3/reset-password'] = () =>
      jsonResponse({ ...KEEPER, must_change_password: true, locked_until: null });
    const dialog = within(await openReset());
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'temp-pass-9');
    await userEvent.click(dialog.getByRole('button', { name: 'Reset password' }));

    expect(await screen.findByText('Password reset')).toBeInTheDocument();
    expect(bodyOf('POST', '/api/users/u-3/reset-password')).toEqual({ temporary_password: 'temp-pass-9' });
    await waitFor(() => expect(calls('GET', '/api/users')).toHaveLength(2));
  });

  it.each([
    [400, 'PASSWORD_TOO_SHORT', 'This password is too short. Use at least 8 characters.'],
    [404, 'USER_NOT_FOUND', 'This user no longer exists. Close this dialog and refresh the list.'],
    [409, 'CANNOT_RESET_SELF', "You can't reset your own password here. Use Change password in your user menu."],
  ])('shows %s %s inline', async (status, code, message) => {
    routes['POST /api/users/u-3/reset-password'] = () => errorResponse(status, code);
    const dialog = within(await openReset());
    await userEvent.type(dialog.getByLabelText('Temporary password'), 'temp-pass-9');
    await userEvent.click(dialog.getByRole('button', { name: 'Reset password' }));
    expect(await dialog.findByText(message)).toBeInTheDocument();
  });
});

describe('UsersPage — Sign out everywhere', () => {
  it('asks first, then revokes the sessions, refreshes the list and shows a toast', async () => {
    routes['POST /api/users/u-2/revoke-sessions'] = () => new Response(null, { status: 204 });
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out Bilal Khan everywhere' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Sign out Bilal Khan everywhere?' }));
    expect(dialog.getByText(/The account stays active/)).toBeInTheDocument();
    expect(calls('POST', '/api/users/u-2/revoke-sessions')).toHaveLength(0);

    await userEvent.click(dialog.getByRole('button', { name: 'Sign out everywhere' }));
    expect(await screen.findByText('Signed out everywhere')).toBeInTheDocument();
    expect(calls('POST', '/api/users/u-2/revoke-sessions')).toHaveLength(1);
    await waitFor(() => expect(calls('GET', '/api/users')).toHaveLength(2));
  });

  it('warns the Owner when it is their own account', async () => {
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out Imran Ahmed everywhere' }));
    expect(screen.getByText(/this browser is signed out too/)).toBeInTheDocument();
  });

  it('shows a 404 inline', async () => {
    routes['POST /api/users/u-2/revoke-sessions'] = () => errorResponse(404, 'USER_NOT_FOUND');
    await renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out Bilal Khan everywhere' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Sign out Bilal Khan everywhere?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Sign out everywhere' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('This user no longer exists.');
  });
});
