import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { ALL_CODES, defaultPermissions, PERMISSION_CATALOG } from '../../../test/permissions';
import type { OverrideEffect, PermissionInfo, PersonPermissions } from '../types';
import { WhoCanDoWhatPage } from '../WhoCanDoWhatPage';
import { DELIVERY_ID, errorResponse, jsonResponse, roleMatrix, stubServer } from './roles-server';

/* Mahir 7.2: who can do what (mahir-7.2-who-can-do-what-contract.md 2, 5). */

function person(id: string, name: string, role: Role, change: {
  custom?: string; list?: PermissionCode[]; overrides?: [PermissionCode, OverrideEffect][]; without?: PermissionCode[]; plus?: PermissionCode[];
} = {}): PersonPermissions {
  const list = change.list ?? defaultPermissions(role);
  return {
    id, display_name: name, role, custom_role: change.custom ? { id: DELIVERY_ID, name: change.custom } : null, role_permissions: list,
    overrides: (change.overrides ?? []).map(([code, effect]) => ({ code, effect })),
    // `effective` is the server's answer: written out here, never worked out by the screen.
    effective: [...list.filter(code => !change.without?.includes(code)), ...(change.plus ?? [])],
  };
}

/** The fixture catalog plus an Owner-and-Manager code (Mahir 4.3 O-14), which it does not have. */
const CATALOG: PermissionInfo[] = [
  ...PERMISSION_CATALOG, { code: 'purchase.return', group: 'Purchasing', label: 'Return goods to a supplier', owner_only: false, requires: [] },
];

const PEOPLE: PersonPermissions[] = [
  person('p-ayesha', 'Ayesha', 'CASHIER', {
    overrides: [['customer.credit.manage', 'GRANT'], ['pos.payment.take', 'GRANT'], ['pos.day.manage', 'DENY'], ['supplier.manage', 'DENY']],
    without: ['pos.day.manage'], plus: ['customer.credit.manage'],
  }),
  person('p-bilal', 'Bilal', 'CASHIER', { custom: 'Delivery Cashier', list: ['menu.view', 'pos.order.view', 'pos.order.create'],
    overrides: [['pos.order.view', 'DENY'], ['receipt.create', 'GRANT']], without: ['pos.order.view', 'pos.order.create'] }),
  person('p-imran', 'Imran', 'OWNER', { list: ALL_CODES }),
  person('p-old', 'Old Login', 'PURCHASER', { list: [], overrides: [['item.create', 'GRANT']] }),
  person('p-screen', 'Pizza Screen', 'STATION'),
  person('p-tahir', 'Tahir', 'MANAGER'),
];

let routes: Parameters<typeof stubServer>[0];
let server: ReturnType<typeof stubServer>;
beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/permissions': () => jsonResponse({ ...roleMatrix(), catalog: CATALOG }), 'GET /api/permissions/who': () => jsonResponse({ people: PEOPLE }) };
  server = stubServer(routes);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function open(query = '') {
  const view = renderWithAuth(<WhoCanDoWhatPage />, { route: `/admin/permissions/who${query}` });
  await screen.findByRole('region', { name: 'One person' });
  return view;
}
const cells = (code: string) => within(screen.getByTestId(`who-permission-${code}`)).getAllByRole('cell').slice(1).map(cell => cell.textContent);
const holders = () => within(screen.getByRole('region', { name: 'One permission' })).queryAllByRole('listitem')
  .map(entry => [...entry.children].map(child => child.textContent));
const labelOf = (code: string) => CATALOG.find(item => item.code === code)!.label;

describe('Who can do what', () => {
  it('is for the Owner only: no API call for a Manager; breadcrumbs', () => {
    renderWithAuth(<WhoCanDoWhatPage />, { role: 'MANAGER' });
    expect(screen.getByText("You don't have access to Roles & permissions")).toBeInTheDocument();
    expect(server.fetchMock).not.toHaveBeenCalled();
    expect(getBreadcrumb('/admin/permissions/who')).toEqual({ title: 'Who can do what', crumbs: ['Administration', 'Roles & permissions', 'Who can do what'] });
  });

  it('loading, error with Try again, then the two empty look-ups', async () => {
    routes['GET /api/permissions/who'] = () => errorResponse(500, 'INTERNAL_ERROR');
    renderWithAuth(<WhoCanDoWhatPage />, { route: '/admin/permissions/who' });
    expect(screen.getByText('Loading people and permissions…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load who can do what")).toBeInTheDocument();
    routes['GET /api/permissions/who'] = () => jsonResponse({ people: PEOPLE });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No person chosen')).toBeInTheDocument();
    expect(screen.getByText('No permission chosen')).toBeInTheDocument();
  });

  it('says so when the server sends nobody', async () => {
    routes['GET /api/permissions/who'] = () => jsonResponse({ people: [] });
    renderWithAuth(<WhoCanDoWhatPage />, { route: '/admin/permissions/who' });
    expect(await screen.findByText('Nothing to show')).toBeInTheDocument();
  });

  it('a person or permission in the address that does not exist', async () => {
    await open('?person=nobody&permission=no.such');
    expect(screen.getByText('This person cannot be shown')).toBeInTheDocument();
    expect(screen.getByText('This permission cannot be shown')).toBeInTheDocument();
  });

  it.each([
    ['p-imran', 'users.manage', 'Yes', 'Owner, always'],
    ['p-ayesha', 'customer.credit.manage', 'Yes', 'Allowed for this person'],
    ['p-ayesha', 'pos.payment.take', 'Yes', 'Allowed for this person'], // the role has it too
    ['p-ayesha', 'menu.view', 'Yes', 'Role: Cashier'],
    ['p-bilal', 'menu.view', 'Yes', 'Role: Delivery Cashier'],
    ['p-ayesha', 'pos.day.manage', 'No', 'Blocked for this person'],
    ['p-ayesha', 'supplier.manage', 'No', 'Blocked for this person'], // the role never had it
    ['p-bilal', 'pos.order.create', 'No', `Off: needs "${labelOf('pos.order.view')}"`],
    ['p-bilal', 'receipt.create', 'No', `Off: needs "${labelOf('receipt.view')}", "${labelOf('po.view')}"`],
    ['p-tahir', 'users.manage', 'No', 'Not possible for this role'],
    ['p-ayesha', 'purchase.return', 'No', 'Not possible for this role'],
    ['p-screen', 'menu.view', 'No', 'Not possible for this role'],
    ['p-old', 'menu.view', 'No', 'Not possible for this role'],
    ['p-old', 'item.create', 'No', 'Not possible for this role'], // a stored Allow whose needed code is missing too
    ['p-ayesha', 'pos.discount.approve', 'No', 'Not in the role'],
  ])('%s, %s: %s, %s, in both views', async (id, code, yes, text) => {
    await open(`?person=${id}&permission=${code}`);
    expect(cells(code)).toEqual([yes, text]);
    const name = PEOPLE.find(entry => entry.id === id)!.display_name;
    const list = holders();
    if (yes === 'Yes') expect(list).toContainEqual([name, text]);
    else expect(list.map(entry => entry[0])).not.toContain(name);
  });

  it.each(['menu.view', 'pos.order.create', 'customer.credit.manage', 'users.manage', 'kds.ticket.view'])(
    'the people under %s are those whose rights hold it, in the order of the server',
    async code => {
      await open(`?permission=${code}`);
      const expected = PEOPLE.filter(entry => entry.effective.includes(code)).map(entry => entry.display_name);
      expect(holders().map(entry => entry[0])).toEqual(expected);
      expect(screen.getByText(`${expected.length} ${expected.length === 1 ? 'person' : 'people'} can do this.`)).toBeInTheDocument();
    },
  );

  it('the summary: from the role + allowed personally = what he has; a Block that takes nothing away is not counted', async () => {
    await open('?person=p-ayesha');
    const has = PEOPLE[0]!.effective.length;
    expect(screen.getByText(`${has} permissions: ${has - 2} from the role, 2 allowed personally. 1 blocked personally.`)).toBeInTheDocument();
    expect(screen.getAllByText('Yes')).toHaveLength(has);
    expect(screen.getAllByRole('row')).toHaveLength(1 + CATALOG.length + new Set(CATALOG.map(item => item.group)).size);
  });

  it('the summary of an Owner and of one single permission', async () => {
    const { unmount } = await open('?person=p-imran');
    expect(screen.getByText(`${ALL_CODES.length} permissions: an Owner always has every permission.`)).toBeInTheDocument();
    unmount();
    await open('?person=p-bilal');
    expect(screen.getByText('1 permission: 1 from the role, 0 allowed personally. 1 blocked personally.')).toBeInTheDocument();
  });

  it('search and choose with mouse and keys; the address keeps both, and back returns to the choice before', async () => {
    const { router } = await open();
    const personField = screen.getByRole('combobox', { name: 'Person' });
    await userEvent.click(personField);
    expect(within(screen.getByRole('listbox', { name: 'Person' })).getAllByRole('option')).toHaveLength(PEOPLE.length);
    await userEvent.type(personField, 'delivery');
    await userEvent.click(screen.getByRole('option', { name: 'Bilal (Delivery Cashier)' }));
    expect(personField).toHaveValue('Bilal (Delivery Cashier)');
    expect(screen.getByRole('table', { name: 'Permissions of Bilal' })).toBeInTheDocument();

    const permissionField = screen.getByRole('combobox', { name: 'Permission' });
    await userEvent.click(permissionField);
    await userEvent.type(permissionField, 'close business');
    expect(screen.getAllByRole('option').map(option => option.textContent)).toContain(labelOf('pos.day.manage'));
    await userEvent.clear(permissionField);
    await userEvent.type(permissionField, 'list open items{Enter}');
    expect(permissionField).toHaveValue(labelOf('item.view'));
    expect(router.state.location.search).toBe('?person=p-bilal&permission=item.view');

    await userEvent.click(personField);
    await userEvent.type(personField, 'tahir{ArrowDown}{Enter}');
    expect(router.state.location.search).toBe('?person=p-tahir&permission=item.view');
    await router.navigate(-1);
    await waitFor(() => expect(personField).toHaveValue('Bilal (Delivery Cashier)'));
    expect(permissionField).toHaveValue(labelOf('item.view'));
    // Chosen on the data already here.
    expect(server.calls('GET', '/api/permissions/who')).toHaveLength(1);
  });

  it('no match, Escape and leaving the field keep the choice; options stand under their group', async () => {
    const { router } = await open('?person=p-tahir');
    const field = screen.getByRole('combobox', { name: 'Person' });
    await userEvent.click(field);
    await userEvent.type(field, 'zzz');
    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument();
    await userEvent.keyboard('{Enter}{Escape}');
    expect(field).toHaveValue('Tahir (Manager)');
    await userEvent.type(field, 'aye');
    await userEvent.tab();
    expect(field).toHaveValue('Tahir (Manager)');
    expect(router.state.location.search).toBe('?person=p-tahir');
    await userEvent.click(screen.getByRole('combobox', { name: 'Permission' }));
    expect(within(screen.getByRole('listbox', { name: 'Permission' })).getByText('POS approvals')).toBeInTheDocument();
  });
});
