import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { noteCopyAge, resetCopyAge } from '../../../lib/copy-status';
import { karachiToday } from '../../../lib/format';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { defaultPermissions } from '../../../test/permissions';
import { errorResponse, jsonResponse, stubServer } from '../../permissions/__tests__/roles-server';
import { OWNER_MANAGER_ONLY_CODES } from '../../permissions/types';
import { settingGroupsFor } from '../../settings/settings-list';
import type { FreeEntry, StaffChoices, StaffDetail } from '../api';
import { PositionsPage, StaffFormPage, StaffPage } from '../index';

/** Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 5, 7, 8): the Staff screens on a stubbed server. */
const TODAY = karachiToday();
const POSITIONS = ['Cashier', 'Rider', 'Waiter', 'Safai'].map((name, index) => ({ id: `p${index + 1}`, name, active: true, staff_count: index }));
const person = (id: string, name: string, change: Partial<StaffDetail> = {}): StaffDetail => ({
  id, name, phone: '0300-0000101', position: { id: 'p1', name: 'Cashier' }, department: 'Counter', joined_on: '2025-03-01', left_on: null, note: null, version: 3,
  login: null, rider: null, waiter: null, still_open: [], ...change,
});
const LOGIN = { id: 'u-ali', name: 'Ali Raza', active: true, role_label: 'Cashier' };
const ali = person('s-ali', 'Ali Raza', { login: LOGIN });
const babar = person('s-babar', 'Babar Hussain', {
  position: { id: 'p2', name: 'Rider' }, department: 'Delivery', rider: { id: 'r-babar', name: 'Babar', active: true, phone: '0300-0000999', out_orders: 0, outstanding: '0.00', debt: '0.00' },
});
const rashid = person('s-rashid', 'Rashid Ali', { position: { id: 'p4', name: 'Safai' }, phone: null, joined_on: null, department: null });
const entry = (kind: FreeEntry['kind'], id: string, name: string, change: Partial<FreeEntry> = {}): FreeEntry => ({ kind, id, name, phone: null, role_label: null, ...change });
const ENTRIES = [entry('LOGIN', 'u-sana', 'Sana', { role_label: 'Cashier' }), entry('LOGIN', 'u-omar', 'Omar', { role_label: 'Cashier' }), entry('RIDER', 'r-bilal', 'Bilal', { phone: '0300-0000222' }), entry('WAITER', 'w-kashif', 'Kashif')];
const CHOICES: StaffChoices = { positions: POSITIONS, closed_positions: [{ id: 'p9', name: 'Driver', active: false, staff_count: 1 }], departments: ['Pizza kitchen', 'Counter', 'Delivery'], entries: ENTRIES, other_logins: [entry('LOGIN', 'u-kitchen', 'Upper Kitchen', { role_label: 'Kitchen' })] };

const LIST = 'GET /api/staff?state=working';
const GET = (id: string) => `GET /api/staff/${id}`;
let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;
const on = (more: Parameters<typeof stubServer>[0]) => Object.assign(routes, more);

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    [LIST]: () => jsonResponse([ali, babar, rashid]), 'GET /api/staff/choices': () => jsonResponse(CHOICES),
    [GET('s-ali')]: () => jsonResponse(ali), [GET('s-babar')]: () => jsonResponse(babar), [GET('s-rashid')]: () => jsonResponse(rashid),
  };
  server = stubServer(routes);
});
afterEach(() => {
  act(() => resetCopyAge());
  vi.unstubAllGlobals();
});

const screens = (
  <Routes>
    <Route path="/admin/staff" element={<StaffPage />} />
    <Route path="/admin/staff/positions" element={<PositionsPage />} />
    <Route path="/admin/staff/:id" element={<StaffFormPage />} />
  </Routes>
);
const open = (route: string, role: 'OWNER' | 'MANAGER' | 'CASHIER' = 'OWNER') => renderWithAuth(screens, { route, role });
const table = async () => within(await screen.findByRole('table', { name: 'Staff' }));
const dialog = async (name: RegExp | string) => within(await screen.findByRole('dialog', { name }));
const click = async (name: RegExp | string, root: { getByRole: typeof screen.getByRole } = screen) => userEvent.click(root.getByRole('button', { name }));

describe('Staff list', () => {
  it('shows each person, "—" for a phone or date nobody knows, and what each one is in the ERP', async () => {
    open('/admin/staff');
    const rows = (await table()).getAllByRole('row');
    expect(rows.slice(1).map(row => within(row).getAllByRole('cell').slice(0, 6).map(cell => cell.textContent))).toEqual([
      ['Ali Raza', 'Cashier', 'Counter', '0300-0000101', '01 Mar 2025', 'Login: Cashier'], ['Babar Hussain', 'Rider', 'Delivery', '0300-0000101', '01 Mar 2025', 'Rider'],
      ['Rashid Ali', 'Safai', 'Sab', '—', '—', 'Kuch nahi']]);
    expect(await screen.findByText(/2 logins, 1 rider, 1 waiter/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add staff' })).toHaveAttribute('href', '/admin/staff/new');
    expect(screen.getByRole('link', { name: 'Kaam ki list' })).toHaveAttribute('href', '/admin/staff/positions');
  });

  it('filters go to the server; an empty answer and an error say so', async () => {
    on({ 'GET /api/staff?state=left': () => jsonResponse([]), 'GET /api/staff?state=left&search=zz': () => errorResponse(500, 'INTERNAL_ERROR') });
    open('/admin/staff');
    await table();
    await userEvent.selectOptions(screen.getByLabelText('Haal'), 'left');
    expect(await screen.findByText('Is talash mein koi nahi mila')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Talash'), 'zz');
    expect(await screen.findByText('List nahi aa saki')).toBeInTheDocument();
  });

  it('left with the login open: red mark; only the Owner has the button, and it asks first', async () => {
    const gone = person('s-gone', 'Ali Raza', { left_on: '2026-12-31', login: LOGIN, still_open: ['LOGIN'] });
    let left = [gone];
    on({ 'GET /api/staff?state=left': () => jsonResponse(left), 'PATCH /api/users/u-ali': () => { left = [{ ...gone, still_open: [], login: { ...LOGIN, active: false } }]; return jsonResponse({}); } });
    const { unmount } = open('/admin/staff', 'MANAGER');
    await table();
    await userEvent.selectOptions(screen.getByLabelText('Haal'), 'left');
    expect(await screen.findByText('Login khula hai')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /login band karein/ })).not.toBeInTheDocument();
    unmount();
    open('/admin/staff');
    await table();
    await userEvent.selectOptions(screen.getByLabelText('Haal'), 'left');
    await userEvent.click(await screen.findByRole('button', { name: 'Ali Raza ka login band karein' }));
    expect(server.calls('PATCH', '/api/users/u-ali')).toHaveLength(0);
    await click('Haan, band karein', await dialog(/login band karein/));
    expect(await screen.findByText('Login: Cashier (band)')).toBeInTheDocument();
    expect(server.bodyOf('PATCH', '/api/users/u-ali')).toEqual({ active: false });
    expect(screen.queryByText('Login khula hai')).not.toBeInTheDocument();
  });

  it('the first view shows on top, in red, who left with the login open; a closed position somebody has stays in the filter', async () => {
    const gone = person('s-gone', 'Zahid', { left_on: '2026-12-31', login: LOGIN, still_open: ['LOGIN'] });
    on({ [LIST]: () => jsonResponse([gone, ali]), 'GET /api/staff?state=working&position_id=p9': () => jsonResponse([]) });
    open('/admin/staff', 'MANAGER');
    const first = within((await table()).getAllByRole('row')[1]!);
    expect(first.getByText('Login khula hai')).toBeInTheDocument();
    expect(first.getByText('31 Dec 2026')).toBeInTheDocument();
    await userEvent.selectOptions(await screen.findByLabelText('Kaam'), await screen.findByRole('option', { name: 'Driver (band)' }));
    expect(await screen.findByText('Is talash mein koi nahi mila')).toBeInTheDocument();
  });

  it('a phone shows cards in place of the table', async () => {
    stubMatchMedia({ wide: false });
    open('/admin/staff');
    const cards = within(await screen.findByRole('list', { name: 'Staff' })).getAllByRole('listitem');
    expect(cards.map(card => within(card).getByRole('link').getAttribute('href'))).toEqual(['/admin/staff/s-ali', '/admin/staff/s-babar', '/admin/staff/s-rashid']);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('without the right nothing is asked of the server; with staff.view alone nothing can be changed', async () => {
    const { unmount } = open('/admin/staff', 'CASHIER');
    expect(screen.getByText('Yeh screen sirf Owner aur Manager ko nazar aati hai.')).toBeInTheDocument();
    expect(server.fetchMock).not.toHaveBeenCalled();
    unmount();
    renderWithAuth(screens, { route: '/admin/staff', user: fakeUser('MANAGER', { permissions: ['staff.view'] }) });
    await table();
    expect(screen.queryByRole('link', { name: 'Add staff' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ali Raza: dekhein' })).toBeInTheDocument();
  });

  it('the live copy shows everything and changes nothing', async () => {
    act(() => noteCopyAge('5'));
    const { unmount } = open('/admin/staff');
    await table();
    expect(screen.queryByRole('link', { name: 'Add staff' })).not.toBeInTheDocument();
    unmount();
    open('/admin/staff/s-ali');
    expect(await screen.findByLabelText('Naam')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kaam chhor diya' })).not.toBeInTheDocument();
  });
});

describe('"Staff mein nahi" (the banner)', () => {
  it('"Naya banda" opens the form filled in; saved, the next entry is offered', async () => {
    on({ 'POST /api/staff': () => jsonResponse(person('s-new', 'Bilal', { position: { id: 'p2', name: 'Rider' } }), 201) });
    const { router } = open('/admin/staff');
    await screen.findByText(/2 logins, 1 rider, 1 waiter/);
    await click('Dekhein');
    await click('Bilal: naya banda', await dialog('Staff mein nahi'));
    expect(await screen.findByLabelText('Naam')).toHaveValue('Bilal');
    expect(screen.getByLabelText(/^Phone/)).toHaveValue('0300-0000222');
    expect(screen.getByLabelText('Kaam')).toHaveValue('p2');
    expect(screen.getByLabelText('Rider')).toHaveValue('r-bilal');
    await click('Save');
    await dialog('Staff mein nahi');
    expect(router.state.location.search).toBe('?entries=1');
    expect(server.bodyOf('POST', '/api/staff')).toEqual({ name: 'Bilal', phone: '0300-0000222', position_id: 'p2', department: null, joined_on: null, note: null, login_id: null, rider: 'r-bilal', waiter: null });
  });

  it('"Mojood bande se jorein" does not offer someone who left', async () => {
    on({ [LIST]: () => jsonResponse([person('s-gone', 'Zahid', { left_on: '2026-12-31', still_open: ['LOGIN'] }), ali]) });
    open('/admin/staff?entries=1');
    const box = await dialog('Staff mein nahi');
    await click('Kashif: mojood bande se jorein', box);
    await box.findByRole('option', { name: /Ali Raza/ });
    expect(box.queryByRole('option', { name: /Zahid/ })).not.toBeInTheDocument();
  });

  it('"Mojood bande se jorein" gives the waiter to someone who has none', async () => {
    on({ 'PATCH /api/staff/s-ali': () => jsonResponse(ali) });
    open('/admin/staff?entries=1');
    const box = await dialog('Staff mein nahi');
    await click('Kashif: mojood bande se jorein', box);
    await box.findByRole('option', { name: /Ali Raza/ });
    await userEvent.selectOptions(box.getByLabelText('Kashif kaun hai?'), 's-ali');
    await click('Jorein', box);
    await waitFor(() => expect(server.bodyOf('PATCH', '/api/staff/s-ali')).toEqual({ waiter: 'w-kashif', version: 3 }));
  });
});

describe('the form', () => {
  it('phone and date may stay empty; a new rider needs a phone; "Aur likhein" takes an own department; one key per request', async () => {
    let answer = () => errorResponse(500, 'INTERNAL_ERROR');
    on({ 'POST /api/staff': () => answer() });
    open('/admin/staff/new');
    await screen.findByLabelText('Naam');
    await click('Save');
    expect(screen.getByText('Naam likhein.')).toBeInTheDocument();
    expect(screen.getByText('Kaam chunein.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Naam'), 'Rashid Ali');
    await userEvent.selectOptions(screen.getByLabelText('Kaam'), 'p4');
    await userEvent.selectOptions(screen.getByLabelText('Department (marzi ho to)'), 'Aur likhein…');
    await userEvent.type(screen.getByLabelText('Department ka naam'), 'Parking');
    await userEvent.selectOptions(screen.getByLabelText('Rider'), 'NEW');
    await click('Save');
    expect(screen.getByRole('alert')).toHaveTextContent('Rider ke liye phone zaroori hai.');
    expect(server.calls('POST', '/api/staff')).toHaveLength(0);
    await userEvent.selectOptions(screen.getByLabelText('Rider'), '');
    await click('Save');
    expect(await screen.findByText(/dobara koshish karein/)).toBeInTheDocument();
    answer = () => jsonResponse(rashid, 201);
    await click('Save');
    await table();
    const keys = server.calls('POST', '/api/staff').map(call => new Headers((call[1] as RequestInit).headers).get('Idempotency-Key'));
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(server.bodyOf('POST', '/api/staff')).toMatchObject({ phone: null, joined_on: null, department: 'Parking', rider: null });
  });

  it('only what changed is sent, with the version; a rider\'s own name and phone stand beside the link', async () => {
    on({ 'PATCH /api/staff/s-babar': () => jsonResponse(babar) });
    open('/admin/staff/s-babar');
    expect(await screen.findByText('Riders ki list mein: Babar, 0300-0000999')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Note (marzi ho to)'), 'Shaam');
    // Leaving first would lose the change.
    expect(screen.getByRole('button', { name: 'Kaam chhor diya' })).toBeDisabled();
    await click('Save');
    await table();
    expect(server.bodyOf('PATCH', '/api/staff/s-babar')).toEqual({ note: 'Shaam', version: 3 });
  });

  it('a Manager reads the login as text and never sends it; the Owner chooses, kitchen logins too', async () => {
    on({ 'PATCH /api/staff/s-ali': () => jsonResponse(ali) });
    const { unmount } = open('/admin/staff/s-ali', 'MANAGER');
    await screen.findByLabelText('Naam');
    expect(screen.queryByLabelText('Login')).not.toBeInTheDocument();
    expect(screen.getByText(/Login sirf Owner jor sakta hai/)).toBeInTheDocument();
    unmount();
    open('/admin/staff/s-ali');
    const select = await screen.findByLabelText('Login');
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['Nahi', 'Ali Raza, Cashier (logins ki list se)', 'Sana, Cashier (logins ki list se)', 'Omar, Cashier (logins ki list se)',
      'Upper Kitchen, Kitchen (logins ki list se)']);
  });

  it('a rider who has not settled stays on the record: what he has out is shown as when leaving', async () => {
    on({ 'PATCH /api/staff/s-babar': () => errorResponse(409, 'RIDER_NOT_SETTLED', { rider: { id: 'r-babar', name: 'Babar' }, out_orders: 2, outstanding: '2645.00', debt: '0.00' }) });
    open('/admin/staff/s-babar');
    await userEvent.selectOptions(await screen.findByLabelText('Rider'), '');
    await click('Save');
    const box = await dialog('Babar abhi hata nahi sakte');
    expect(box.getByText('Rs 2,645')).toBeInTheDocument();
    expect(box.getByRole('link', { name: 'Riders kholo' })).toHaveAttribute('href', '/pos/riders');
    await click('Cancel', box);
    expect(screen.getByLabelText('Rider')).toHaveValue('');
  });

  it('a name too long for a new rider or waiter is said on the field, before anything is sent', async () => {
    open('/admin/staff/new');
    await userEvent.type(await screen.findByLabelText('Naam'), 'a'.repeat(41));
    await userEvent.selectOptions(screen.getByLabelText('Kaam'), 'p3');
    await userEvent.selectOptions(screen.getByLabelText('Waiter'), 'NEW');
    await click('Save');
    expect(screen.getByRole('alert')).toHaveTextContent('Naye rider ya waiter ka naam 40 huroof tak ho sakta hai.');
    expect(server.calls('POST', '/api/staff')).toHaveLength(0);
  });

  it('leaving with something unsaved asks first', async () => {
    const { router } = open('/admin/staff/s-ali');
    await userEvent.type(await screen.findByLabelText('Note (marzi ho to)'), 'Shaam');
    await userEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    const box = await dialog('Leave without saving?');
    expect(router.state.location.pathname).toBe('/admin/staff/s-ali');
    await click('Keep editing', box);
    expect(screen.getByLabelText('Note (marzi ho to)')).toHaveValue('Shaam');
    await userEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    await click('Discard changes', await dialog('Leave without saving?'));
    await table();
  });

  it('without the rider and waiter rights the choices are not offered', async () => {
    renderWithAuth(screens, { route: '/admin/staff/s-babar', user: fakeUser('MANAGER', { permissions: ['staff.view', 'staff.manage'] }) });
    await screen.findByLabelText('Naam');
    expect(screen.queryByLabelText('Rider')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Waiter')).not.toBeInTheDocument();
  });

  it('the same person: shown, and saved as another only when said so', async () => {
    const gone = person('s-old', 'Rashid Ali', { left_on: '2026-01-02' });
    on({ 'POST /api/staff': init => (JSON.parse(String(init!.body)).confirm_same ? jsonResponse(rashid, 201) : errorResponse(409, 'STAFF_LOOKS_SAME', { staff: [gone] })) });
    open('/admin/staff/new');
    await userEvent.type(await screen.findByLabelText('Naam'), 'Rashid Ali');
    await userEvent.selectOptions(screen.getByLabelText('Kaam'), 'p4');
    await click('Save');
    const box = await dialog('Kya yeh wohi banda hai?');
    expect(box.getByText(/chhora 02 Jan 2026/)).toBeInTheDocument();
    expect(box.getByRole('link', { name: 'Wapas kaam par' })).toHaveAttribute('href', '/admin/staff/s-old');
    await click('Alag banda hai, save karein', box);
    await table();
    expect(server.bodyOf('POST', '/api/staff', 1)).toMatchObject({ confirm_same: true });
  });

  it('a taken rider name offers that rider; a record changed meanwhile offers the record of now', async () => {
    let answer = () => errorResponse(409, 'DUPLICATE_RIDER_NAME', { rider: { id: 'r-off', name: 'Ali Raza' } });
    on({ 'PATCH /api/staff/s-ali': () => answer() });
    open('/admin/staff/s-ali');
    await userEvent.selectOptions(await screen.findByLabelText('Rider'), 'NEW');
    await click('Save');
    await screen.findByText('Is naam ka rider pehle se hai.');
    await click('Isi rider se jorein');
    expect(screen.getByLabelText('Rider')).toHaveValue('r-off');
    answer = () => errorResponse(409, 'STAFF_CHANGED', { staff: ali });
    await click('Save');
    await screen.findByText(/abhi kisi aur ne badla hai/);
    await click('Naya record dikhayein');
    await waitFor(() => expect(screen.getByLabelText('Rider')).toHaveValue(''));
  });
});

describe('"Kaam chhor diya" and "Wapas kaam par"', () => {
  it('the Owner: login off and out everywhere; the date is today and may be earlier', async () => {
    let now = ali;
    const gone = { ...ali, left_on: TODAY, version: 4, login: { ...LOGIN, active: false } };
    on({ [GET('s-ali')]: () => jsonResponse(now), 'POST /api/staff/s-ali/leave': () => { now = gone; return jsonResponse({ staff: gone, done: { login: 'OFF', rider: null, waiter: null } }); } });
    open('/admin/staff/s-ali');
    await userEvent.click(await screen.findByRole('button', { name: 'Kaam chhor diya' }));
    const box = await dialog('Ali Raza ne kaam chhor diya?');
    expect(await box.findByText('Band hoga')).toBeInTheDocument();
    expect(box.getByText('Sab se bahar')).toBeInTheDocument();
    expect(box.getByLabelText('Kis din')).toHaveValue(TODAY);
    await click('Haan, chhor diya', box);
    expect(await screen.findByText('Login: band')).toBeInTheDocument();
    expect(server.bodyOf('POST', '/api/staff/s-ali/leave')).toEqual({ version: 3, left_on: TODAY });
    expect(await screen.findByRole('button', { name: 'Wapas kaam par' })).toBeInTheDocument();
    expect(screen.getByLabelText('Kaam kab chhora')).toHaveValue(TODAY);
  });

  it('an open shift is said, and stops nothing', async () => {
    on({ [GET('s-ali')]: () => jsonResponse({ ...ali, open_shift: true }) });
    open('/admin/staff/s-ali');
    await userEvent.click(await screen.findByRole('button', { name: 'Kaam chhor diya' }));
    const box = await dialog('Ali Raza ne kaam chhor diya?');
    expect(await box.findByText('Is ki shift khuli hai, pehle band karwayein.')).toBeInTheDocument();
    expect(box.getByRole('button', { name: 'Haan, chhor diya' })).toBeEnabled();
  });

  it('back: a record changed meanwhile is shown again before it is taken back', async () => {
    let gone: StaffDetail = { ...ali, left_on: '2026-12-01', version: 5 };
    on({ [GET('s-ali')]: () => jsonResponse(gone), 'POST /api/staff/s-ali/back': init => (JSON.parse(String(init!.body)).version === 6 ? jsonResponse({ staff: ali, done: { login: null, rider: null, waiter: null } }) : errorResponse(409, 'STAFF_CHANGED', { staff: gone })) });
    open('/admin/staff/s-ali');
    await userEvent.click(await screen.findByRole('button', { name: 'Wapas kaam par' }));
    const box = await dialog('Ali Raza wapas kaam par?');
    await userEvent.click(await box.findByRole('button', { name: 'Haan, wapas kaam par' }));
    await box.findByText(/abhi kisi aur ne badla hai/);
    expect(box.queryByRole('button', { name: 'Haan, wapas kaam par' })).not.toBeInTheDocument();
    gone = { ...gone, version: 6 };
    await click('Naya record dikhayein', box);
    await userEvent.click(await box.findByRole('button', { name: 'Haan, wapas kaam par' }));
    await waitFor(() => expect(server.bodyOf('POST', '/api/staff/s-ali/back', 1)).toEqual({ version: 6 }));
  });

  it('a Manager: the Owner closes the login and is told', async () => {
    open('/admin/staff/s-ali', 'MANAGER');
    await userEvent.click(await screen.findByRole('button', { name: 'Kaam chhor diya' }));
    const box = await dialog('Ali Raza ne kaam chhor diya?');
    expect(await box.findByText('Owner band karega')).toBeInTheDocument();
    expect(box.getByText(/Owner ko foran ittila jayegi: "Ali Raza chhor gaya, login band karein"/)).toBeInTheDocument();
    expect(box.queryByText('Sab se bahar')).not.toBeInTheDocument();
  });

  it('a rider with orders and money out cannot be marked; also when it happened a moment ago', async () => {
    let staff: StaffDetail = { ...babar, rider: { ...babar.rider!, out_orders: 2, outstanding: '2645.00' } };
    on({ [GET('s-babar')]: () => jsonResponse(staff), 'POST /api/staff/s-babar/leave': () => errorResponse(409, 'RIDER_NOT_SETTLED', { rider: { id: 'r-babar', name: 'Babar' }, out_orders: 1, outstanding: '850.00', debt: '200.00' }) });
    const { unmount } = open('/admin/staff/s-babar');
    await userEvent.click(await screen.findByRole('button', { name: 'Kaam chhor diya' }));
    let box = await dialog('Babar Hussain abhi band nahi ho sakta');
    expect(box.getByText('2')).toBeInTheDocument();
    expect(box.getByText('Rs 2,645')).toBeInTheDocument();
    expect(box.queryByRole('button', { name: 'Haan, chhor diya' })).not.toBeInTheDocument();
    expect(box.getByRole('link', { name: 'Riders kholo' })).toHaveAttribute('href', '/pos/riders');
    unmount();
    staff = babar;
    open('/admin/staff/s-babar');
    await userEvent.click(await screen.findByRole('button', { name: 'Kaam chhor diya' }));
    box = await dialog('Babar Hussain ne kaam chhor diya?');
    await userEvent.click(await box.findByRole('button', { name: 'Haan, chhor diya' }));
    box = await dialog('Babar Hussain abhi band nahi ho sakta');
    expect(box.getByText('Rs 850')).toBeInTheDocument();
    expect(box.getByText('Rs 200')).toBeInTheDocument();
  });

  it('back: names what comes on and that the Owner opens the login; the link of the notice opens the person', async () => {
    let gone: StaffDetail = { ...babar, left_on: '2026-12-01', version: 5, rider: { ...babar.rider!, active: false }, login: { ...LOGIN, active: false } };
    on({ [GET('s-babar')]: () => jsonResponse(gone), 'POST /api/staff/s-babar/back': () => { gone = { ...babar, version: 6 }; return jsonResponse({ staff: gone, done: { login: null, rider: 'ON', waiter: null } }); } });
    open('/admin/staff?open=s-babar');
    await userEvent.click(await screen.findByRole('button', { name: 'Wapas kaam par' }));
    const box = await dialog('Babar Hussain wapas kaam par?');
    expect(await box.findByText('Rider: Babar')).toBeInTheDocument();
    expect(box.getByText('Chalu hoga')).toBeInTheDocument();
    expect(box.getByText('Band rahega')).toBeInTheDocument();
    expect(box.getByRole('link', { name: 'Users screen' })).toHaveAttribute('href', '/admin/users');
    await click('Haan, wapas kaam par', box);
    expect(await screen.findByRole('button', { name: 'Kaam chhor diya' })).toBeInTheDocument();
    expect(server.bodyOf('POST', '/api/staff/s-babar/back')).toEqual({ version: 5 });
  });
});

describe('Positions', () => {
  it('added, renamed, closed; a taken name is said', async () => {
    let list = POSITIONS;
    on({
      'GET /api/staff/positions': () => jsonResponse(list),
      'POST /api/staff/positions': () => (list.length === 4 ? errorResponse(409, 'DUPLICATE_POSITION_NAME') : jsonResponse(POSITIONS[0], 201)),
      'PATCH /api/staff/positions/p2': () => { list = list.map(p => (p.id === 'p2' ? { ...p, active: false } : p)); return jsonResponse(list[1]); },
    });
    open('/admin/staff/positions', 'MANAGER');
    await screen.findByRole('table', { name: 'Positions' });
    await click('Add position');
    let box = await dialog('Add position');
    await userEvent.type(box.getByLabelText('Kaam ka naam'), 'Rider');
    await click('Save', box);
    expect(await box.findByText('Is naam ka kaam pehle se list mein hai.')).toBeInTheDocument();
    await click('Cancel', box);
    await click('Discard', box);
    await click('Rider: edit');
    box = await dialog('Edit position');
    await userEvent.click(box.getByRole('checkbox'));
    expect(box.getByText(/1 log is kaam par hain/)).toBeInTheDocument();
    await click('Save', box);
    expect(await screen.findByText('Band')).toBeInTheDocument();
    expect(server.bodyOf('PATCH', '/api/staff/positions/p2')).toEqual({ active: false });
  });
});

describe('where it is found', () => {
  const users = (role: 'OWNER' | 'MANAGER' | 'CASHIER') => navSectionsFor(defaultPermissions(role), role).find(section => section.label === 'Users')?.items.map(item => item.label);
  it('menu: the Owner after Users, a Manager this one entry, others nothing; breadcrumbs; All settings', () => {
    expect(users('OWNER')).toEqual(['Users', 'Staff', 'Roles & permissions', 'Devices and logins', 'Activity']);
    expect(users('MANAGER')).toEqual(['Staff']);
    expect(users('CASHIER')).toBeUndefined();
    expect(getBreadcrumb('/admin/staff')).toEqual({ title: 'Staff', crumbs: ['Users', 'Staff'] });
    expect(getBreadcrumb('/admin/staff/positions')).toEqual({ title: 'Positions', crumbs: ['Users', 'Staff', 'Positions'], links: { Staff: '/admin/staff' } });
    expect(getBreadcrumb('/admin/staff/new').title).toBe('Add staff');
    expect(getBreadcrumb('/admin/staff/s-ali').title).toBe('Edit staff');
    const settings = (role: 'MANAGER' | 'CASHIER') => settingGroupsFor(fakeUser(role)).find(group => group.name === 'Users and security')?.items.map(item => item.name);
    expect(settings('MANAGER')).toEqual(['Staff', 'Positions']);
    expect(settings('CASHIER')).toBeUndefined();
    expect([...OWNER_MANAGER_ONLY_CODES]).toEqual(expect.arrayContaining(['staff.view', 'staff.manage']));
  });
});
