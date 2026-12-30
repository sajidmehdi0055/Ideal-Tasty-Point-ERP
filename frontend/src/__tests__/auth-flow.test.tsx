import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import * as itemsApi from '../features/items/api';
import { clearSession, SERVER_UNREACHABLE_MESSAGE } from '../lib/api-client';
import type { CurrentUser } from '../lib/auth-types';
import { errorResponse, fakeLoginResult, fakeUser, jsonResponse } from '../test/auth';
import { stubMatchMedia } from '../test/media';

vi.mock('../features/items/api');

/*
 * Identity 1A end to end through <App/>: only `fetch` is stubbed for
 * /api/auth/* and /api/users, so the real AuthProvider and API client run.
 */

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;

function key(url: string, init?: RequestInit) {
  return `${init?.method ?? 'GET'} ${url}`;
}

function startApp(path = '/items') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

function calls(method: string, url: string) {
  return fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === `${method} ${url}`);
}

const signedOut = () => errorResponse(401, 'SESSION_EXPIRED');
const signedInAs = (user: CurrentUser) => () => jsonResponse(fakeLoginResult(user));

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [], truncated: false });
  routes = {};
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const handler = routes[key(String(input), init)];
    if (!handler) throw new Error(`Unexpected request ${key(String(input), init)}`);
    return handler(init);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  clearSession();
  window.history.pushState({}, '', '/');
  window.localStorage.clear();
});

async function fillLogin(username: string, password: string) {
  await userEvent.type(await screen.findByLabelText('Username'), username);
  await userEvent.type(screen.getByLabelText('Password'), password);
}

describe('start-up and Login screen', () => {
  it('shows a loading state during the start-up refresh, then the Login screen without the shell', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    routes['POST /api/auth/refresh'] = async () => {
      await gate;
      return signedOut();
    };
    startApp();
    expect(screen.getByRole('status')).toHaveTextContent('Checking your session…');

    release();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText('Ideal Tasty Point')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /user menu/i })).not.toBeInTheDocument();
  });

  it('signs in with Enter, sends the credentials, and opens the app on the requested page', async () => {
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = signedInAs(fakeUser('MANAGER'));
    startApp('/items');

    await fillLogin(' bilal ', 'pass-1234{Enter}');

    expect(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' })).toBeInTheDocument();
    expect(JSON.parse(String(calls('POST', '/api/auth/login')[0]![1].body))).toEqual({
      username: 'bilal',
      password: 'pass-1234',
    });
    expect(window.location.pathname).toBe('/items');
  });

  it('disables Sign in while the request runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = async () => {
      await gate;
      return errorResponse(401, 'INVALID_CREDENTIALS');
    };
    startApp();
    await fillLogin('owner', 'pass-1234');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled());
  });

  it('asks for both fields before sending anything', async () => {
    routes['POST /api/auth/refresh'] = signedOut;
    startApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('Enter your username.')).toBeInTheDocument();
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(calls('POST', '/api/auth/login')).toHaveLength(0);
  });

  it('says "Wrong username or password." on 401 INVALID_CREDENTIALS and clears the password', async () => {
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = () => errorResponse(401, 'INVALID_CREDENTIALS');
    startApp();
    await fillLogin('owner', 'wrong-pass{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Username')).toHaveValue('owner');
    expect(calls('POST', '/api/auth/refresh')).toHaveLength(1); // no refresh attempt on a login failure
  });

  it('says the account is locked and until when (Asia/Karachi) on 423 ACCOUNT_LOCKED', async () => {
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = () =>
      errorResponse(423, 'ACCOUNT_LOCKED', { locked_until: '2026-12-09T10:15:00.000Z' });
    startApp();
    await fillLogin('owner', 'wrong-pass{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This account is locked until 09 Dec 2026, 15:15 after too many wrong passwords.',
    );
  });

  it('shows the server-unreachable message when the backend is down', async () => {
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = () => new Response('', { status: 502 });
    startApp();
    await fillLogin('owner', 'pass-1234{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
  });
});

describe('must change password', () => {
  const temp = fakeUser('STORE_KEEPER', { must_change_password: true });

  async function openForced() {
    routes['POST /api/auth/refresh'] = signedOut;
    routes['POST /api/auth/login'] = signedInAs(temp);
    startApp('/stock/ledger');
    await fillLogin('asad', 'temp-pass{Enter}');
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
  }

  async function fillChange(current: string, next: string, repeat: string) {
    if (current) await userEvent.type(screen.getByLabelText('Current password'), current);
    if (next) await userEvent.type(screen.getByLabelText('New password'), next);
    if (repeat) await userEvent.type(screen.getByLabelText('Repeat new password'), repeat);
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
  }

  it('shows only the change-password screen (no shell) after signing in with a temporary password', async () => {
    await openForced();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /user menu/i })).not.toBeInTheDocument();
    expect(screen.getByText(temp.username)).toBeInTheDocument();
  });

  it('checks the fields before sending: length, repeat, and different from the current one', async () => {
    await openForced();
    await fillChange('temp-pass', 'short', 'other');
    expect(screen.getByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(screen.getByText('The two new passwords do not match.')).toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText('New password'));
    await userEvent.clear(screen.getByLabelText('Repeat new password'));
    await fillChange('', 'temp-pass', 'temp-pass');
    expect(screen.getByText('The new password must be different from the current one.')).toBeInTheDocument();
    expect(calls('POST', '/api/auth/change-password')).toHaveLength(0);
  });

  it.each([
    [401, 'INVALID_CREDENTIALS', 'Current password', 'The current password is wrong.'],
    [400, 'PASSWORD_TOO_SHORT', 'New password', 'This password is too short. Use at least 8 characters.'],
    [400, 'PASSWORD_UNCHANGED', 'New password', 'The new password must be different from the current one.'],
  ])('maps %s %s to the %s field', async (status, code, field, message) => {
    await openForced();
    routes['POST /api/auth/change-password'] = () => errorResponse(status, code);
    await fillChange('temp-pass', 'new-pass-123', 'new-pass-123');

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText(field)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
  });

  it('maps VALIDATION_ERROR issues to their fields', async () => {
    await openForced();
    routes['POST /api/auth/change-password'] = () =>
      jsonResponse({ error: 'VALIDATION_ERROR', issues: [{ path: ['new_password'], message: 'Too long' }] }, 400);
    await fillChange('temp-pass', 'new-pass-123', 'new-pass-123');
    expect(await screen.findByText('Too long')).toBeInTheDocument();
  });

  it('on success stores the new session and opens the app', async () => {
    await openForced();
    routes['POST /api/auth/change-password'] = () => jsonResponse(fakeLoginResult(fakeUser('STORE_KEEPER'), 'fresh'));
    await fillChange('temp-pass', 'new-pass-123', 'new-pass-123');

    expect(await screen.findByRole('button', { name: 'User menu: Asad Ali, Store Keeper' })).toBeInTheDocument();
    expect(JSON.parse(String(calls('POST', '/api/auth/change-password')[0]![1].body))).toEqual({
      current_password: 'temp-pass',
      new_password: 'new-pass-123',
    });
    // The Store Keeper still has no Inventory edit rights (rule unchanged until 1B).
    expect(await screen.findByText("You don't have access to the Stock Ledger", undefined, { timeout: 10_000 })).toBeInTheDocument(); // the screen's chunk loads on open (ADR-0021 C)
    expect(screen.getByText('Password changed')).toBeInTheDocument();
  });

  it('on 423 ACCOUNT_LOCKED signs out to the Login screen and says until when', async () => {
    await openForced();
    routes['POST /api/auth/change-password'] = () =>
      errorResponse(423, 'ACCOUNT_LOCKED', { locked_until: '2026-12-09T10:15:00.000Z' });
    await fillChange('wrong-pass', 'new-pass-123', 'new-pass-123');

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Too many wrong passwords. Your account is locked until 09 Dec 2026, 15:15. Sign in again after that.',
    );
    expect(calls('POST', '/api/auth/logout')).toHaveLength(0); // the server already ended every session
  });

  it('can log out from the forced screen', async () => {
    await openForced();
    routes['POST /api/auth/logout'] = () => new Response(null, { status: 204 });
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(calls('POST', '/api/auth/logout')).toHaveLength(1);
  });

  it('switches to the change-password screen when an API answers 403 PASSWORD_CHANGE_REQUIRED', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('OWNER'));
    routes['GET /api/users'] = () => errorResponse(403, 'PASSWORD_CHANGE_REQUIRED');
    startApp('/admin/users');
    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
  });
});

describe('signed in', () => {
  it('logs out from the header user menu: POST /api/auth/logout, then the Login screen', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('OWNER'));
    routes['POST /api/auth/logout'] = () => new Response(null, { status: 204 });
    startApp();

    await userEvent.click(await screen.findByRole('button', { name: 'User menu: Imran Ahmed, Owner' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    const [logout] = calls('POST', '/api/auth/logout');
    expect((logout![1].headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });

  it('changes the password from the user menu in a dialog', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('MANAGER'));
    routes['POST /api/auth/change-password'] = () => jsonResponse(fakeLoginResult(fakeUser('MANAGER'), 'fresh'));
    startApp();

    await userEvent.click(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change password' }));
    const dialog = screen.getByRole('dialog', { name: 'Change password' });
    await userEvent.type(within(dialog).getByLabelText('Current password'), 'old-pass-1');
    await userEvent.type(within(dialog).getByLabelText('New password'), 'new-pass-12');
    await userEvent.type(within(dialog).getByLabelText('Repeat new password'), 'new-pass-12');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Change password' })).not.toBeInTheDocument();
    expect(calls('POST', '/api/auth/change-password')).toHaveLength(1);
  });

  it('a 423 ACCOUNT_LOCKED in the change-password dialog signs out to the Login screen', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('MANAGER'));
    routes['POST /api/auth/change-password'] = () =>
      errorResponse(423, 'ACCOUNT_LOCKED', { locked_until: '2026-12-09T10:15:00.000Z' });
    routes['POST /api/auth/login'] = signedInAs(fakeUser('MANAGER'));
    startApp();

    await userEvent.click(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change password' }));
    const dialog = screen.getByRole('dialog', { name: 'Change password' });
    await userEvent.type(within(dialog).getByLabelText('Current password'), 'wrong-pass');
    await userEvent.type(within(dialog).getByLabelText('New password'), 'new-pass-12');
    await userEvent.type(within(dialog).getByLabelText('Repeat new password'), 'new-pass-12');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change password' }));

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your account is locked until 09 Dec 2026, 15:15.');
    expect(screen.queryByRole('button', { name: /user menu/i })).not.toBeInTheDocument();

    // The notice goes away once the user signs in again.
    await fillLogin('bilal', 'pass-1234{Enter}');
    expect(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' })).toBeInTheDocument();
  });

  it('shows the Login screen when a 401 cannot be fixed by a refresh', async () => {
    let refreshes = 0;
    routes['POST /api/auth/refresh'] = () => {
      refreshes += 1;
      return refreshes === 1 ? jsonResponse(fakeLoginResult()) : signedOut();
    };
    routes['GET /api/users'] = () => errorResponse(401, 'UNAUTHENTICATED');
    startApp('/admin/users');

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(calls('GET', '/api/users')).toHaveLength(1);
    expect(refreshes).toBe(2);
  });

  it('refreshes once and repeats the call when the access token expired', async () => {
    let refreshes = 0;
    routes['POST /api/auth/refresh'] = () => {
      refreshes += 1;
      return jsonResponse(fakeLoginResult(fakeUser(), `token-${refreshes}`));
    };
    routes['GET /api/users'] = init =>
      (init?.headers as Record<string, string>).Authorization === 'Bearer token-2'
        ? jsonResponse([])
        : errorResponse(401, 'UNAUTHENTICATED');
    startApp('/admin/users');

    expect(await screen.findByText('No users yet')).toBeInTheDocument();
    expect(calls('GET', '/api/users')).toHaveLength(2);
  });

  it('opens /admin/users for an Owner, with the Users category in the sidebar', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('OWNER'));
    routes['GET /api/users'] = () => jsonResponse([]);
    startApp('/admin/users');

    expect(await screen.findByRole('heading', { name: 'Users', level: 2 })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Users' })).toHaveAttribute('aria-current', 'true');
  });

  it('gives a Manager the no-access state on /admin/users, no Users link, and no API call', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('MANAGER'));
    startApp('/admin/users');

    expect(await screen.findByText("You don't have access to Users")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Users' })).not.toBeInTheDocument();
    expect(calls('GET', '/api/users')).toHaveLength(0);
  });
});

describe('permissions from the session (Identity 1B)', () => {
  it('opens Roles & permissions for an Owner', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('OWNER'));
    routes['GET /api/permissions'] = () => jsonResponse({ catalog: [], roles: { OWNER: [], MANAGER: [], STORE_KEEPER: [] } });
    startApp('/admin/permissions');
    expect(await screen.findByRole('heading', { name: 'Roles & permissions', level: 2 })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Users' })).toHaveAttribute('aria-current', 'true');
  });

  it('gives a Manager no Roles & permissions link and the no-access state, without an API call', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('MANAGER'));
    startApp('/admin/permissions');
    expect(await screen.findByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Users' })).not.toBeInTheDocument();
    expect(calls('GET', '/api/permissions')).toHaveLength(0);
  });

  it('builds the sidebar from the permissions in the session answer', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('STORE_KEEPER', { permissions: ['item.view', 'stock.view'] }));
    startApp('/items');
    await screen.findByRole('button', { name: 'User menu: Asad Ali, Store Keeper' });
    const rail = screen.getByRole('navigation', { name: 'Primary' });
    // UI-MENU-001: both permissions open screens of Store only, so the rail has that one icon.
    expect(within(rail).queryAllByRole('link')).toEqual([]);
    await userEvent.click(within(rail).getByRole('button', { name: 'Store' }));
    expect(within(screen.getByTestId('sidebar-peek')).getAllByRole('link').map(link => link.textContent)).toEqual([
      'Item Master',
      'Stock Ledger',
      // Mahir 4.5: Department stock needs stock.view only.
      'Department stock',
      // POS-6: the department-location report needs stock.view only.
      'Sales usage',
    ]);
  });
});

describe('home screen by permission (Identity 1B)', () => {
  it.each([
    ['an Owner', fakeUser('OWNER'), '/', '/dashboard'], // DASH-1
    ['a Store Keeper with location.view only', fakeUser('STORE_KEEPER', { permissions: ['location.view'] }), '/', '/stock/locations'],
    ['a Store Keeper with uom.view, on an unknown URL', fakeUser('STORE_KEEPER', { permissions: ['uom.view'] }), '/nope', '/catalog-settings'],
  ])('sends %s from %s to the first screen they may view', async (_who, user, from, to) => {
    routes['POST /api/auth/refresh'] = signedInAs(user);
    routes['GET /api/inventory/locations'] = () => jsonResponse([]);
    routes['GET /api/inventory/uoms'] = () => jsonResponse([]);
    startApp(from);
    await waitFor(() => expect(window.location.pathname).toBe(to));
    expect(screen.queryByText(/You don't have access/)).not.toBeInTheDocument();
  });

  it('shows a friendly page, with the user menu, when no screen is assigned', async () => {
    routes['POST /api/auth/refresh'] = signedInAs(fakeUser('STORE_KEEPER', { permissions: [] }));
    startApp('/');
    expect(
      await screen.findByText('No screens are assigned to you yet. Ask an Owner to give you permissions.'),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('button', { name: 'User menu: Asad Ali, Store Keeper' })).toBeInTheDocument();
    expect(screen.queryByText(/You don't have access/)).not.toBeInTheDocument();
  });
});

