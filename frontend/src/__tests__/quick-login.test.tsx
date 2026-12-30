import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import * as itemsApi from '../features/items/api';
import { apiClient, clearSession, refreshSession } from '../lib/api-client';
import { errorResponse, fakeLoginResult, fakeUser, jsonResponse } from '../test/auth';
import { stubMatchMedia } from '../test/media';

vi.mock('../features/items/api');

/*
 * TEST COPY quick login on the Login screen, through <App/> with only `fetch`
 * stubbed: the panel appears only when GET /api/auth/quick-login/users
 * answers; with 404 (the real install) the screen is unchanged.
 */
type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
let routes: Record<string, Handler>;
let fetchMock: ReturnType<typeof vi.fn>;
const key = (url: string, init?: RequestInit) => `${init?.method ?? 'GET'} ${url}`;

const USERS = [
  { id: '11111111-1111-4111-8111-111111111111', username: 'owner.one', display_name: 'Imran Ahmed', role: 'OWNER' },
  { id: '22222222-2222-4222-8222-222222222222', username: 'manager.one', display_name: 'Bilal Khan', role: 'MANAGER' },
  { id: '33333333-3333-4333-8333-333333333333', username: 'cashier.one', display_name: 'Sana Riaz', role: 'CASHIER' },
];

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [], truncated: false });
  routes = { 'POST /api/auth/refresh': () => errorResponse(401, 'SESSION_EXPIRED') };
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

function startApp() {
  window.history.pushState({}, '', '/items');
  return render(<App />);
}

describe('TEST COPY quick login panel', () => {
  it('is not shown when the server has no quick login (404): the Login screen is unchanged', async () => {
    routes['GET /api/auth/quick-login/users'] = () => errorResponse(404, 'NOT_FOUND');
    startApp();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(call => key(String(call[0]), call[1] as RequestInit) === 'GET /api/auth/quick-login/users')).toBe(true));
    expect(screen.queryByText(/TEST COPY/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Imran Ahmed' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
  });

  it('shows one button per user grouped by role and signs in without a password', async () => {
    routes['GET /api/auth/quick-login/users'] = () => jsonResponse({ users: USERS });
    routes['POST /api/auth/quick-login'] = () => jsonResponse(fakeLoginResult(fakeUser('MANAGER')));
    startApp();
    const panel = (await screen.findByRole('heading', { name: 'TEST COPY – quick login (no password)' })).closest('section')!;
    for (const label of ['Owner', 'Manager', 'Cashier']) expect(within(panel).getByRole('heading', { name: label })).toBeInTheDocument();
    expect(within(panel).getAllByRole('button').map(button => button.textContent)).toEqual(['Yeh list is browser mein band karein', 'Imran Ahmed', 'Bilal Khan', 'Sana Riaz']);
    // The normal form is still there.
    expect(screen.getByLabelText('Password')).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: 'Bilal Khan' }));
    expect(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' })).toBeInTheDocument();
    const posted = fetchMock.mock.calls.filter(call => key(String(call[0]), call[1] as RequestInit) === 'POST /api/auth/quick-login');
    expect(posted).toHaveLength(1);
    expect(JSON.parse(String((posted[0]![1] as RequestInit).body))).toEqual({ user_id: USERS[1]!.id });
  });

  it('shows the error when a quick sign-in is refused', async () => {
    routes['GET /api/auth/quick-login/users'] = () => jsonResponse({ users: USERS });
    routes['POST /api/auth/quick-login'] = () => errorResponse(401, 'INVALID_CREDENTIALS');
    startApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Sana Riaz' }));
    expect(await screen.findByText('Wrong username or password.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sana Riaz' })).toBeEnabled();
  });

  it('test server: after the Owner\'s password the list comes first, and "Login badlein" brings it back on every screen', async () => {
    let open = false;
    routes['GET /api/auth/quick-login/users'] = () => (open ? jsonResponse({ users: USERS }) : errorResponse(404, 'NOT_FOUND'));
    routes['POST /api/auth/login'] = () => { open = true; return jsonResponse({ ...fakeLoginResult(fakeUser('OWNER')), test_login: true }); };
    routes['POST /api/auth/quick-login'] = () => jsonResponse({ ...fakeLoginResult(fakeUser('MANAGER')), test_login: true });
    routes['POST /api/auth/logout?switch=1'] = () => new Response(null, { status: 204 });
    startApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'owner.one');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Kis ka login kholna hai?' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Bilal Khan' }));
    expect(await screen.findByRole('button', { name: 'User menu: Bilal Khan, Manager' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Login badlein' }));
    expect(await screen.findByRole('button', { name: 'Sana Riaz' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('test server: the Owner can stay in his own login; without test_login there is no tab', async () => {
    routes['GET /api/auth/quick-login/users'] = () => jsonResponse({ users: USERS });
    routes['POST /api/auth/login'] = () => jsonResponse({ ...fakeLoginResult(fakeUser('OWNER')), test_login: true });
    startApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'owner.one');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: /ke login mein jaari rakhein/ }));
    expect(await screen.findByRole('button', { name: 'Login badlein' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Kis ka login kholna hai?' })).not.toBeInTheDocument();
  });

  it('no tab and no list after an ordinary sign-in', async () => {
    routes['GET /api/auth/quick-login/users'] = () => errorResponse(404, 'NOT_FOUND');
    routes['POST /api/auth/login'] = () => jsonResponse(fakeLoginResult(fakeUser('OWNER')));
    startApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'owner.one');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-pass');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: /^User menu/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Login badlein' })).not.toBeInTheDocument();
  });

  it('test server: a tab whose browser now holds another user does not send its request under his name', async () => {
    routes['POST /api/auth/refresh'] = () => jsonResponse({ ...fakeLoginResult(fakeUser('OWNER')), test_login: true });
    await refreshSession();
    const other = fakeUser('CASHIER');
    routes['POST /api/auth/refresh'] = () => jsonResponse({ ...fakeLoginResult({ ...other, id: USERS[2]!.id }), test_login: true });
    const save = vi.fn(() => errorResponse(401, 'UNAUTHENTICATED'));
    routes['POST /api/save'] = save;
    await expect(apiClient.post('/api/save', {})).rejects.toMatchObject({ status: 401 });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('the list on the sign-in page can be closed', async () => {
    routes['GET /api/auth/quick-login/users'] = () => jsonResponse({ users: USERS });
    const logout = vi.fn(() => new Response(null, { status: 204 }));
    routes['POST /api/auth/logout'] = logout;
    startApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Yeh list is browser mein band karein' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sana Riaz' })).not.toBeInTheDocument());
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
