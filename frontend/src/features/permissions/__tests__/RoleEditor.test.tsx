import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { RoleEditorPage } from '../RoleEditorPage';
import type { RolePreview } from '../types';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { CASHIER_CODES, KITCHEN_CODES, PERMISSION_CATALOG } from '../../../test/permissions';
import { DELIVERY, DELIVERY_CODES, DELIVERY_ID, errorResponse, jsonResponse, roleMatrix, stubServer } from './roles-server';

/* Mahir 7.1: create, copy, edit and the review step (mahir-7.1-custom-roles-contract.md 5, 7). */

const TOTAL = PERMISSION_CATALOG.length;
const URL = `/api/permissions/roles/${DELIVERY_ID}`;
const label = (code: string) => PERMISSION_CATALOG.find(item => item.code === code)!.label;
const PREVIEW: RolePreview = { added: [], removed: [], staff: [], revision: 'rev-delivery' };
let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.stubGlobal('scrollTo', vi.fn());
  routes = {
    'GET /api/permissions': () => jsonResponse(roleMatrix()),
    [`POST ${URL}/preview`]: () => jsonResponse(PREVIEW),
    [`PUT ${URL}`]: () => jsonResponse(roleMatrix()),
    'POST /api/permissions/roles': () => jsonResponse(roleMatrix(), 201),
  };
  server = stubServer(routes);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function open(path: string) {
  const view = renderWithAuth(
    <Routes>
      <Route path="/admin/permissions/roles/:role" element={<RoleEditorPage />} />
      <Route path="/admin/permissions" element={<p>List of roles</p>} />
    </Routes>,
    { route: `/admin/permissions/roles/${path}` },
  );
  await screen.findByRole('button', { name: 'Review and save' });
  return view;
}
const button = (name: string) => screen.getByRole('button', { name });
const box = (code: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: label(code) });
const group = (name: string) =>
  userEvent.click(within(screen.getByRole('navigation', { name: 'Permission groups' })).getByRole('button', { name: new RegExp(`^${name}`) }));
const section = (name: RegExp) => within(screen.getByRole('region', { name }));

describe('Role editor — opening', () => {
  it('is for the Owner only: no API call for a Manager', () => {
    renderWithAuth(<RoleEditorPage />, { role: 'MANAGER' });
    expect(screen.getByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(server.fetchMock).not.toHaveBeenCalled();
  });

  it('shows loading, then an error with Try again', async () => {
    routes['GET /api/permissions'] = () => new Response('', { status: 502 });
    renderWithAuth(<RoleEditorPage />);
    expect(screen.getByText('Loading the role…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the role")).toBeInTheDocument();
    routes['GET /api/permissions'] = () => jsonResponse(roleMatrix());
    await userEvent.click(button('Try again'));
    expect(await screen.findByRole('heading', { name: 'New role' })).toBeInTheDocument();
  });

  it.each(['OWNER', 'no-such-role', 'new?copy=STATION', 'new?copy=OWNER'])('does not open %s', async path => {
    renderWithAuth(
      <Routes>
        <Route path="/admin/permissions/roles/:role" element={<RoleEditorPage />} />
      </Routes>,
      { route: `/admin/permissions/roles/${path}` },
    );
    expect(await screen.findByText('This role cannot be opened')).toBeInTheDocument();
  });
});

describe('Role editor — new role', () => {
  it('offers the five bases (no Department screen), starts from the base and creates after the review', async () => {
    const { router } = await open('new');
    expect(within(screen.getByLabelText('Based on')).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Choose a role', 'Manager', 'Store Keeper', 'Kitchen', 'Cashier', 'Accountant',
    ]);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(button('Review and save'));
    expect(screen.getByText('Enter a name for the role.')).toBeInTheDocument();
    expect(screen.getByText('Choose the role it is based on.')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Role name'), ' Night Kitchen ');
    await userEvent.selectOptions(screen.getByLabelText('Based on'), 'CASHIER');
    expect(screen.getByText(`${CASHIER_CODES.length} of ${TOTAL} allowed`)).toBeInTheDocument();
    // Ticks not touched yet: another base brings its own list.
    await userEvent.selectOptions(screen.getByLabelText('Based on'), 'KITCHEN');
    expect(screen.getByText(`${KITCHEN_CODES.length} of ${TOTAL} allowed`)).toBeInTheDocument();

    await group('Wastage');
    await userEvent.click(box('wastage.record'));
    await userEvent.click(button('Review and save'));
    expect(screen.getByRole('heading', { name: 'Check the changes: Night Kitchen' })).toHaveFocus();
    // Kitchen's starting codes without wastage.record (Mahir 4.6 added stock.adjust.request; Mahir 4.7 count.view and count.enter).
    expect(section(/^Will be allowed \(11\)/).getAllByRole('listitem')).toHaveLength(11);
    expect(screen.queryByRole('region', { name: /Will be taken away|Who is affected/ })).not.toBeInTheDocument();
    expect(server.fetchMock).toHaveBeenCalledTimes(1); // nothing asked, nothing saved yet

    await userEvent.click(button('Save role'));
    expect(await screen.findByText('Role created')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/permissions');
    const body = server.bodyOf('POST', '/api/permissions/roles');
    expect(body).toMatchObject({ name: 'Night Kitchen', description: null, base_role: 'KITCHEN' });
    expect([...(body.permissions as string[])].sort()).toEqual(KITCHEN_CODES.filter(code => code !== 'wastage.record').sort());
  });

  it('a copy is pre-filled; a taken name comes back to the name field with the ticks kept', async () => {
    routes['POST /api/permissions/roles'] = () => errorResponse(409, 'ROLE_NAME_TAKEN');
    await open(`new?copy=${DELIVERY_ID}`);
    expect(screen.getByLabelText('Role name')).toHaveValue('Copy of Delivery Cashier');
    expect(screen.getByLabelText('Description')).toHaveValue(DELIVERY.description);
    expect(screen.getByLabelText('Based on')).toHaveValue('CASHIER');
    expect(screen.getByText(`${DELIVERY_CODES.length} of ${TOTAL} allowed`)).toBeInTheDocument();
    await userEvent.click(button('Review and save'));
    await userEvent.click(button('Save role'));
    expect(await screen.findByText('Another role already has this name. Choose another one.')).toBeInTheDocument();
    expect(screen.getByLabelText('Role name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(`${DELIVERY_CODES.length} of ${TOTAL} allowed`)).toBeInTheDocument();
    const body = server.bodyOf('POST', '/api/permissions/roles');
    expect(body).toMatchObject({ name: 'Copy of Delivery Cashier', base_role: 'CASHIER' });
    expect(body).not.toHaveProperty('revision');
  });
});

describe('Role editor — ticks', () => {
  it('ticking brings what it needs, unticking takes what needs it; "Changed" marks them; Discard puts them back', async () => {
    await open(DELIVERY_ID);
    expect(screen.getByLabelText('Based on')).toBeDisabled();
    expect(button('Review and save')).toBeDisabled();
    await group('POS payments');
    await userEvent.click(box('pos.payment.take'));
    expect(screen.getAllByText('Changed')).toHaveLength(1);
    await group('Riders and delivery');
    expect(box('pos.rider.receive')).not.toBeChecked();
    await userEvent.click(box('pos.rider.receive'));
    await group('POS payments');
    expect(box('pos.payment.take')).toBeChecked();
    expect(screen.queryByText('Changed')).not.toBeInTheDocument();
    await userEvent.click(box('pos.payment.take'));
    await userEvent.click(button('Discard'));
    expect(box('pos.payment.take')).toBeChecked();
  });

  it('Allow all skips Owner-only permissions, Allow none clears the group', async () => {
    await open(DELIVERY_ID);
    await group('Riders and delivery');
    await userEvent.click(button('Allow all'));
    expect(box('pos.writeoff.alert')).toBeDisabled();
    expect(box('pos.writeoff.alert')).not.toBeChecked();
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').filter(input => input.checked)).toHaveLength(7);
    await userEvent.click(button('Allow none'));
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').filter(input => input.checked)).toHaveLength(0);
  });

  it('a Department screen can only be given Kitchen screen permissions', async () => {
    await open('STATION');
    expect(screen.queryByLabelText('Role name')).not.toBeInTheDocument();
    expect(box('kds.ticket.view')).toBeEnabled();
    await group('Items');
    expect(box('item.view')).toBeDisabled();
    expect(button('Allow all')).toBeDisabled();
  });
});

describe('Role editor — review and save', () => {
  it('shows what goes with what, who keeps it by a personal Allow, and saves with the revision', async () => {
    let answer!: () => void;
    const asked = new Promise<void>(resolve => { answer = resolve; });
    routes[`POST ${URL}/preview`] = async () => {
      await asked;
      return jsonResponse({
        added: [], removed: ['pos.payment.take', 'pos.rider.receive'], revision: 'rev-delivery',
        staff: [
          { id: 'a', display_name: 'Ayesha Khan', active: true, gains: [], loses: ['pos.payment.take', 'pos.rider.receive'], keeps_by_allow: [] },
          { id: 'b', display_name: 'Bilal Ahmed', active: false, gains: [], loses: ['pos.rider.receive', 'pos.payment.credit'], keeps_by_allow: ['pos.payment.take'] },
        ],
      } satisfies RolePreview);
    };
    const { router } = await open(DELIVERY_ID);
    await group('POS payments');
    await userEvent.click(box('pos.payment.take'));
    await userEvent.click(button('Review and save'));
    expect(button('Save changes')).toBeDisabled(); // not before the people are shown
    answer();

    const affected = within(await screen.findByRole('region', { name: 'Who is affected (2 staff)' }));
    expect(affected.getAllByRole('listitem')[0]).toHaveTextContent(/^Ayesha Khan$/);
    const second = affected.getAllByRole('listitem')[1]!;
    expect(second).toHaveTextContent('Inactive');
    expect(second).toHaveTextContent(`has a personal “Allow” for “${label('pos.payment.take')}”, so keeps it`);
    expect(second).toHaveTextContent(`also loses “${label('pos.payment.credit')}”`);
    expect(screen.getByText('Nothing is saved yet. 9 permissions now, 7 after saving.')).toBeInTheDocument();
    const removed = section(/^Will be taken away \(2\)/).getAllByRole('listitem');
    expect(removed[0]).toHaveTextContent(label('pos.payment.take'));
    expect(removed[0]).not.toHaveTextContent('goes too');
    expect(removed[1]).toHaveTextContent(`(goes too, because it needs “${label('pos.payment.take')}”)`);

    await userEvent.click(button('Save changes'));
    expect(await screen.findByText('Role saved')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/permissions');
    const permissions = DELIVERY_CODES.filter(code => !code.includes('payment.take') && code !== 'pos.rider.receive');
    expect(server.bodyOf('POST', `${URL}/preview`)).toEqual({ permissions });
    expect(server.bodyOf('PUT', URL)).toEqual({ name: DELIVERY.name, description: DELIVERY.description, active: true, permissions, revision: 'rev-delivery' });
  });

  it('a new name only: shows old and new, asks for no preview', async () => {
    await open(DELIVERY_ID);
    await userEvent.type(screen.getByLabelText('Role name'), ' 2');
    await userEvent.click(button('Review and save'));
    expect(section(/^Name and description/).getByRole('listitem')).toHaveTextContent('Role name: Delivery Cashier → Delivery Cashier 2');
    await userEvent.click(button('Save changes'));
    expect(await screen.findByText('Role saved')).toBeInTheDocument();
    expect(server.calls('POST', `${URL}/preview`)).toHaveLength(0);
  });

  it('a built-in role is saved with its list and revision only', async () => {
    routes['POST /api/permissions/roles/STATION/preview'] = () => jsonResponse({ ...PREVIEW, removed: ['kds.ticket.ready'], revision: 'rev-STATION' });
    routes['PUT /api/permissions/roles/STATION'] = () => jsonResponse(roleMatrix());
    await open('STATION');
    await userEvent.click(box('kds.ticket.ready'));
    await userEvent.click(button('Review and save'));
    expect(await screen.findByText('Nobody has this role now.')).toBeInTheDocument();
    await userEvent.click(button('Save changes'));
    expect(await screen.findByText('Role saved')).toBeInTheDocument();
    expect(server.bodyOf('PUT', '/api/permissions/roles/STATION')).toEqual({ permissions: ['kds.ticket.view'], revision: 'rev-STATION' });
  });

  async function untickPayments() {
    await group('POS payments');
    await userEvent.click(box('pos.payment.take'));
    await userEvent.click(button('Review and save'));
  }

  it('ROLE_CHANGED keeps the ticks and offers to load the role again', async () => {
    routes[`PUT ${URL}`] = () => errorResponse(409, 'ROLE_CHANGED');
    await open(DELIVERY_ID);
    await untickPayments();
    await screen.findByText('Nobody has this role now.');
    await userEvent.click(button('Save changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed this role in the meantime, so nothing was saved.');
    expect(button('Save changes')).toBeDisabled();

    await userEvent.click(button('Back'));
    await group('POS payments');
    expect(box('pos.payment.take')).not.toBeChecked();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    routes['GET /api/permissions'] = () => jsonResponse(roleMatrix([{ ...DELIVERY, name: 'Rider Cashier', revision: 'rev-2' }]));
    await userEvent.click(button('Load it again'));
    expect(await screen.findByLabelText('Role name')).toHaveValue('Rider Cashier');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a preview of a newer role is a conflict before anything is sent', async () => {
    routes[`POST ${URL}/preview`] = () => jsonResponse({ ...PREVIEW, revision: 'rev-newer' });
    await open(DELIVERY_ID);
    await untickPayments();
    expect(await screen.findByRole('button', { name: 'Load it again' })).toBeInTheDocument();
    expect(button('Save changes')).toBeDisabled();
    expect(server.calls('PUT', URL)).toHaveLength(0);
  });

  it('a failed preview blocks saving until it is asked again', async () => {
    routes[`POST ${URL}/preview`] = () => new Response('', { status: 502 });
    await open(DELIVERY_ID);
    await untickPayments();
    expect(await screen.findByText("Couldn't check who is affected")).toBeInTheDocument();
    expect(button('Save changes')).toBeDisabled();
    routes[`POST ${URL}/preview`] = () => jsonResponse(PREVIEW);
    await userEvent.click(button('Try again'));
    await waitFor(() => expect(button('Save changes')).toBeEnabled());
  });

  it('asks before leaving with unsaved changes, in the editor and in the review', async () => {
    const { router } = await open(DELIVERY_ID);
    await untickPayments();
    await act(() => router.navigate('/elsewhere'));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await userEvent.click(button('Back'));
    await act(() => router.navigate('/elsewhere'));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    expect(server.calls('PUT', URL)).toHaveLength(0);
  });
});
