import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, json } from '../../catalog-settings/__tests__/fetch-routes';
import { location } from '../../stock/__tests__/fixtures';
import { PosDepartmentsPage } from '../setup/PlacesPages';
import { DEPT_DRINKS, DEPT_PIZZA } from './fixtures';
import { posJson, stubPosApi } from './pos-fake-api';

/* Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 3, 4.5; design Setup): which categories a station sees on "Mera stock". */

const PIZZA_KITCHEN = location('loc-pizza', 'Pizza kitchen', 'KITCHEN');
const CATEGORIES = [
  { id: 'c-dairy', name: 'Dairy', active: true },
  { id: 'c-meat', name: 'Gosht', active: true },
  { id: 'c-pack', name: 'Packing', active: false },
];
const ANSWER = { department_id: 'd1', version_no: 2, category_ids: ['c-meat', 'c-pack'], categories: CATEGORIES, changed_by_name: 'Imran Ahmed', changed_at: '2026-12-22T10:00:00Z' };

afterEach(() => vi.unstubAllGlobals());

function routes(put: (body: unknown) => Response) {
  return stubPosApi({
    'GET /api/pos/departments': () => posJson([{ ...DEPT_PIZZA, stock_location_id: 'loc-pizza' }, DEPT_DRINKS]),
    'GET /api/inventory/locations': () => json([PIZZA_KITCHEN]),
    'GET /api/inventory/station-stock-categories/d1': () => json(ANSWER),
    'PUT /api/inventory/station-stock-categories/d1': ({ body }) => put(body),
  });
}

describe('POS setup → department: Mera stock categories (4.5)', () => {
  it('Owner: shows the set, the location and the last change; Save sends the shown version and the new set', async () => {
    const api = routes(body => json({ ...ANSWER, version_no: 3, category_ids: (body as { category_ids: string[] }).category_ids }));
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', role: 'OWNER' });
    await userEvent.click(await screen.findByRole('button', { name: 'Mera stock categories of Pizza' }));
    const dialog = await screen.findByRole('dialog', { name: 'Department: Pizza' });
    expect(await within(dialog).findByRole('checkbox', { name: 'Gosht' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Dairy' })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Packing/ })).toBeChecked();
    expect(dialog).toHaveTextContent('Stock location: Pizza kitchen (pehle se juri hui)');
    expect(dialog).toHaveTextContent('Aakhri badlao: Imran Ahmed');
    expect(dialog).toHaveTextContent('Koi category na chuni ho to station ko apni location ka saara maal dikhega.');
    expect(within(dialog).getByRole('button', { name: 'Save karein' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Dairy' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('PUT', '/api/inventory/station-stock-categories/d1')[0]!.body).toEqual({ version_no: 2, category_ids: ['c-meat', 'c-pack', 'c-dairy'] });
    expect(await screen.findByText('Pizza: Mera stock categories save ho gayin')).toBeInTheDocument();
  });

  it('a stale version (409) says so and reads the current set again', async () => {
    const api = routes(() => apiError(409, 'STATION_CATEGORIES_CHANGED'));
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', role: 'MANAGER' });
    await userEvent.click(await screen.findByRole('button', { name: 'Mera stock categories of Pizza' }));
    const dialog = await screen.findByRole('dialog', { name: 'Department: Pizza' });
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Dairy' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Kisi aur ne abhi yeh categories badli hain');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/station-stock-categories/d1')).toHaveLength(2));
    expect(await within(dialog).findByRole('checkbox', { name: 'Dairy' })).not.toBeChecked();
  });

  it('without pos.setup there is no button (Store Keeper, Cashier, Station hold none; menu.view only reads the list)', async () => {
    routes(() => json(ANSWER));
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ['menu.view'] });
    await screen.findByTestId('place-row-d1');
    expect(screen.queryByRole('button', { name: 'Mera stock categories of Pizza' })).not.toBeInTheDocument();
    for (const role of ['STORE_KEEPER', 'CASHIER', 'STATION'] as const) expect(defaultPermissions(role)).not.toContain('pos.setup');
  });
});
