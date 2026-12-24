import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import type { Role } from '../../../lib/auth-types';
import { errorResponse, jsonResponse, stubServer } from '../../permissions/__tests__/roles-server';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import type { UserSessionRow } from '../api';
import { DevicesPage } from '../DevicesPage';

/* Mahir 7.3: devices and logins of all users (mahir-7.3-devices-and-logins-contract.md 2, 5). */

const T = '2026-12-22T06:55:00.000Z';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
function login(id: string, user: [id: string, name: string, role: Role, custom?: string], change: Partial<UserSessionRow> = {}): UserSessionRow {
  return {
    id, session_class: 'STANDARD', device_label: null, push_on: false, lock_screen_ack: false, login_expired: false, user_agent: WINDOWS,
    created_at: T, last_used_at: T, idle_expires_at: T, absolute_expires_at: T, current: false, ...change,
    user: { id: user[0], display_name: user[1], role: user[2], custom_role: user[3] ? { id: `role-${user[3]}`, name: user[3] } : null },
  };
}
const OWNER: [string, string, Role] = ['user-owner', 'Imran Ahmed', 'OWNER'];
const LOGINS: UserSessionRow[] = [
  login('s-asad', ['u-asad', 'Asad Ali', 'CASHIER']),
  login('s-bilal-1', ['u-bilal', 'Bilal Khan', 'MANAGER'], { session_class: 'APPROVAL_PHONE', device_label: "Bilal's phone", push_on: true }),
  login('s-bilal-2', ['u-bilal', 'Bilal Khan', 'MANAGER'], { device_label: 'Old tablet', push_on: true, login_expired: true }),
  login('s-hina', ['u-hina', 'Hina', 'CASHIER', 'Delivery Cashier']),
  login('s-me', OWNER, { current: true }),
  login('s-my-phone', OWNER, { device_label: 'My phone', session_class: 'APPROVAL_PHONE', push_on: true }),
  login('s-pizza', ['u-pizza', 'Pizza Screen', 'STATION'], { session_class: 'STATION_SCREEN', idle_expires_at: null, absolute_expires_at: null }),
];

const LIST = 'GET /api/users/sessions';
let logins: UserSessionRow[];
let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;
const revoke = (user: string, session: string) => `POST /api/users/${user}/sessions/${session}/revoke`;
const loginsOf = (user: string) => `GET /api/users/${user}/sessions`;
const everywhere = (user: string) => `POST /api/users/${user}/revoke-sessions`;
const lists = () => server.calls('GET', '/api/users/sessions').length;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  logins = LOGINS;
  routes = { [LIST]: () => jsonResponse({ sessions: logins }) };
  server = stubServer(routes);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function open() {
  renderWithAuth(<DevicesPage />, { route: '/admin/devices' });
  await screen.findByRole('table', { name: 'Logins' });
}
const row = (id: string) => within(screen.getByTestId(`login-${id}`));
const shownIds = () => screen.queryAllByTestId(/^login-/).map(entry => entry.dataset.testid!.replace('login-', ''));
const dialog = () => within(screen.getByRole('dialog'));

describe('Devices and logins', () => {
  it('is for the Owner only: no API call for a Manager; breadcrumbs', () => {
    renderWithAuth(<DevicesPage />, { role: 'MANAGER' });
    expect(screen.getByText("You don't have access to Devices and logins")).toBeInTheDocument();
    expect(server.fetchMock).not.toHaveBeenCalled();
    expect(getBreadcrumb('/admin/devices')).toEqual({ title: 'Devices and logins', crumbs: ['Administration', 'Devices and logins'] });
  });

  it('loading, error with Try again, and nobody signed in', async () => {
    routes[LIST] = () => errorResponse(500, 'INTERNAL_ERROR');
    renderWithAuth(<DevicesPage />);
    expect(screen.getByText('Loading logins…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the logins")).toBeInTheDocument();
    routes[LIST] = () => jsonResponse({ sessions: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No logins to show')).toBeInTheDocument();
  });

  it('shows person, role, device, badges, times and notifications', async () => {
    await open();
    expect(shownIds()).toEqual(LOGINS.map(entry => entry.id));
    expect(screen.getByText('7 logins, 5 people')).toBeInTheDocument();
    expect(row('s-asad').getByText('Cashier')).toBeInTheDocument();
    expect(row('s-asad').getByText('Windows, Chrome')).toBeInTheDocument();
    expect(row('s-asad').getByText('Off')).toBeInTheDocument();
    expect(row('s-asad').getAllByText('22 Dec 2026')).toHaveLength(2);
    expect(row('s-asad').getAllByText('11:55')).toHaveLength(2);
    expect(row('s-hina').getByText('Delivery Cashier')).toBeInTheDocument();
    expect(row('s-bilal-1').getByText("Bilal's phone")).toBeInTheDocument();
    expect(row('s-bilal-1').getByText('Approval phone')).toBeInTheDocument();
    expect(row('s-bilal-1').getByText('On')).toBeInTheDocument();
    expect(row('s-bilal-2').getByText('Login expired, still receives alerts')).toBeInTheDocument();
    expect(row('s-pizza').getAllByText('Department screen')).toHaveLength(2); // the role and the device
  });

  it('on a narrow screen Notifications stands in the Device cell, so Actions stay in sight', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1099px)', addEventListener: () => {}, removeEventListener: () => {} }));
    await open();
    expect(screen.queryByRole('columnheader', { name: 'Notifications' })).not.toBeInTheDocument();
    expect(row('s-bilal-1').getByText('Notifications on')).toBeInTheDocument();
    expect(row('s-asad').getByText('Notifications off')).toBeInTheDocument();
    expect(row('s-asad').getAllByRole('cell')).toHaveLength(screen.getAllByRole('columnheader').length);
    expect(row('s-asad').getAllByRole('button')).toHaveLength(2);
  });

  it('no way to end the current login: no button on it, and none "everywhere" on the own other login', async () => {
    await open();
    expect(row('s-me').getByText('This device')).toBeInTheDocument();
    expect(row('s-me').getByText('Now')).toBeInTheDocument();
    expect(row('s-me').queryByRole('button')).not.toBeInTheDocument();
    expect(row('s-my-phone').getAllByRole('button').map(button => button.textContent)).toEqual(['Sign out']);
    expect(row('s-asad').getAllByRole('button').map(button => button.textContent)).toEqual(['Sign out', 'Sign out everywhere']);
  });

  it('filters by person, role (built-in and custom) and kind of device; the count follows; clear', async () => {
    await open();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search a person' }), 'bil');
    expect(shownIds()).toEqual(['s-bilal-1', 's-bilal-2']);
    expect(screen.getByText('2 logins, 1 person')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kind of device' }), 'Approval phones');
    expect(shownIds()).toEqual(['s-bilal-1']);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'Cashier');
    expect(screen.getByText('No login matches')).toBeInTheDocument();
    expect(screen.getByText('0 logins, 0 people')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(shownIds()).toHaveLength(7);
    // Someone with a custom role is under that role, not under its base.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'Cashier');
    expect(shownIds()).toEqual(['s-asad']);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'Delivery Cashier');
    expect(shownIds()).toEqual(['s-hina']);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'All roles');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kind of device' }), 'Department screens');
    expect(shownIds()).toEqual(['s-pizza']);
  });

  it('Sign out: asks with the person and the device, ends that login, reads the list again; the filter stays', async () => {
    routes[revoke('u-hina', 's-hina')] = () => {
      logins = LOGINS.filter(entry => entry.id !== 's-hina');
      return new Response(null, { status: 204 });
    };
    await open();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'Delivery Cashier');
    await userEvent.click(row('s-hina').getByRole('button', { name: 'Sign out Hina on Windows, Chrome' }));
    expect(screen.getByRole('dialog', { name: 'Sign out Hina?' })).toHaveTextContent('Hina is signed out on Windows, Chrome now');
    expect(dialog().getByText('An open shift stays open.')).toBeInTheDocument();
    await userEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(server.fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.click(row('s-hina').getByRole('button', { name: 'Sign out Hina on Windows, Chrome' }));
    await userEvent.click(dialog().getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Signed out')).toBeInTheDocument();
    expect(await screen.findByText('No login matches')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Role' })).toHaveDisplayValue('Delivery Cashier');
    expect(lists()).toBe(2);
  });

  it('Sign out everywhere: reads the logins again and names every one that ends, also one made after the list was read', async () => {
    let answer: (response: Response) => void = () => {};
    routes[loginsOf('u-bilal')] = () => new Promise<Response>(resolve => { answer = resolve; });
    routes[everywhere('u-bilal')] = () => {
      logins = LOGINS.filter(entry => entry.user.id !== 'u-bilal');
      return new Response(null, { status: 204 });
    };
    await open();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kind of device' }), 'Approval phones');
    await userEvent.click(row('s-bilal-1').getByRole('button', { name: 'Sign out Bilal Khan everywhere' }));
    const confirm = screen.getByRole('dialog', { name: 'Sign out Bilal Khan everywhere?' });
    // Not before he can see what ends.
    expect(dialog().getByRole('button', { name: 'Sign out everywhere' })).toBeDisabled();
    answer(jsonResponse([...LOGINS.slice(1, 3), login('s-bilal-3', ['u-bilal', 'Bilal Khan', 'MANAGER'])]));
    await waitFor(() => expect(confirm).toHaveTextContent("3 logins of Bilal Khan end now: Bilal's phone; Old tablet; Windows, Chrome."));
    expect(confirm).not.toHaveTextContent('shift');
    await userEvent.click(dialog().getByRole('button', { name: 'Sign out everywhere' }));
    expect(await screen.findByText('Signed out everywhere')).toBeInTheDocument();
    await waitFor(() => expect(shownIds()).toEqual(['s-my-phone']));
  });

  it('Sign out everywhere stays possible when the logins cannot be read; it claims no number', async () => {
    routes[loginsOf('u-asad')] = () => errorResponse(500, 'INTERNAL_ERROR');
    await open();
    await userEvent.click(row('s-asad').getByRole('button', { name: 'Sign out Asad Ali everywhere' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Every login of Asad Ali ends now.'));
    expect(dialog().getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled();
  });

  it('a Department screen: must be signed in again on the spot', async () => {
    routes[loginsOf('u-pizza')] = () => jsonResponse([LOGINS[6]]);
    await open();
    await userEvent.click(row('s-pizza').getByRole('button', { name: 'Sign out Pizza Screen everywhere' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('1 login of Pizza Screen ends now'));
    expect(screen.getByRole('dialog')).toHaveTextContent('must be signed in again on the spot');
  });

  it('a login that ended meanwhile (404) is no error: the list is read again', async () => {
    routes[revoke('u-asad', 's-asad')] = () => {
      logins = LOGINS.slice(1);
      return errorResponse(404, 'SESSION_NOT_FOUND');
    };
    await open();
    await userEvent.click(row('s-asad').getByRole('button', { name: /^Sign out Asad Ali on/ }));
    await userEvent.click(dialog().getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Already signed out')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('login-s-asad')).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('another failure stays in the dialog and can be tried again', async () => {
    routes[revoke('u-asad', 's-asad')] = () => errorResponse(500, 'INTERNAL_ERROR');
    await open();
    await userEvent.click(row('s-asad').getByRole('button', { name: /^Sign out Asad Ali on/ }));
    await userEvent.click(dialog().getByRole('button', { name: 'Sign out' }));
    expect(await dialog().findByRole('alert')).toBeInTheDocument();
    expect(lists()).toBe(1);
    routes[revoke('u-asad', 's-asad')] = () => new Response(null, { status: 204 });
    await userEvent.click(dialog().getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(lists()).toBe(2);
  });

  it('Refresh reads the list again', async () => {
    await open();
    logins = LOGINS.slice(0, 1);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('1 login, 1 person')).toBeInTheDocument();
  });
});
