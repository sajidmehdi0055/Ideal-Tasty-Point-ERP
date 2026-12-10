import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { PosAddonsPage } from '../setup/AddonsPage';
import { ALL_POS, EXTRAS, SAUCES } from './fixtures';
import { fake, posJson, stubPosApi } from './pos-fake-api';

const render = (permissions = ALL_POS) => renderWithAuth(<PosAddonsPage />, { route: '/pos-setup/addons', permissions });

describe('Add-ons (contract 8.2)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists groups, each expandable to its add-ons with prices', async () => {
    stubPosApi();
    const user = userEvent.setup();
    render();
    const extras = await screen.findByTestId('addon-group-f1');
    expect(extras).toHaveTextContent('1 add-on · offered on 1 item');
    expect(within(screen.getByTestId('addon-group-f3')).getByText('چٹنی')).toHaveAttribute('dir', 'rtl');
    expect(screen.queryByTestId('addon-f2')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show add-ons of Extras' }));
    expect(screen.getByTestId('addon-f2')).toHaveTextContent('Extra cheese');
    expect(screen.getByTestId('addon-f2')).toHaveTextContent('150');
  });

  it('switching off a group that items offer asks first; the group row is replaced', async () => {
    const api = stubPosApi({ 'PATCH /api/pos/menu/addon-groups/f1': () => posJson({ ...EXTRAS, active: false }, { menuVersion: '59' }) });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('addon-group-f1');
    await user.click(screen.getByRole('button', { name: 'Switch off Extras' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch off Extras?' });
    expect(dialog).toHaveTextContent('1 item offers this group.');
    await user.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(screen.getByTestId('addon-group-f1')).toHaveTextContent('Off'));
    expect(api.calls('PATCH', '/api/pos/menu/addon-groups/f1')[0]!.body).toEqual({ active: false });
    expect(api.calls('GET', '/api/pos/menu/addon-groups')).toHaveLength(1);
  });

  it('a group no item offers is switched off without asking', async () => {
    const api = stubPosApi({ 'PATCH /api/pos/menu/addon-groups/f3': () => posJson({ ...SAUCES, active: false }, { menuVersion: '59' }) });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: 'Switch off Sauces' }));
    await waitFor(() => expect(screen.getByTestId('addon-group-f3')).toHaveTextContent('Off'));
    expect(api.calls('PATCH', '/api/pos/menu/addon-groups/f3')).toHaveLength(1);
  });

  it('a new add-on is created with its price (validated); the group row is replaced', async () => {
    const api = stubPosApi({
      'POST /api/pos/menu/addon-groups/f3/addons': ({ body }) =>
        posJson({ ...SAUCES, addons: [{ id: 'f9', ...(body as { name: string; name_ur: string | null; price: string; sort_order: number }), active: true }] }, {
          status: 201,
          menuVersion: '59',
        }),
    });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('addon-group-f3');
    await user.click(within(screen.getByTestId('addon-group-f3')).getByRole('button', { name: 'Add add-on' }));
    const dialog = screen.getByRole('dialog', { name: 'New add-on in Sauces' });
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Garlic mayo');
    await user.type(within(dialog).getByLabelText(/^Price/), '-20');
    await user.click(within(dialog).getByRole('button', { name: 'Add add-on' }));
    expect(within(dialog).getByText('A price cannot be below 0.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/menu/addon-groups/f3/addons')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText(/^Price/));
    await user.type(within(dialog).getByLabelText(/^Price/), '80');
    await user.click(within(dialog).getByRole('button', { name: 'Add add-on' }));
    expect(await screen.findByTestId('addon-f9')).toHaveTextContent('Garlic mayo');
    expect(api.calls('POST', '/api/pos/menu/addon-groups/f3/addons')[0]!.body).toEqual({
      name: 'Garlic mayo', name_ur: null, price: '80.00', sort_order: 0,
    });
  });

  it('without menu.price, "Add add-on" is disabled; without menu.manage nothing can be changed', async () => {
    stubPosApi();
    const view = render(['menu.view', 'menu.manage']);
    await screen.findByTestId('addon-group-f1');
    expect(within(screen.getByTestId('addon-group-f1')).getByRole('button', { name: 'Add add-on' })).toBeDisabled();
    view.unmount();
    render(['menu.view']);
    await screen.findByTestId('addon-group-f1');
    expect(screen.queryByRole('button', { name: 'Add group' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Extras' })).not.toBeInTheDocument();
  });
});
