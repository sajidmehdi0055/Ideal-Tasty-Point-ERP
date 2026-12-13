import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, json } from '../../catalog-settings/__tests__/fetch-routes';
import { location } from '../../stock/__tests__/fixtures';
import { PosDepartmentsPage } from '../setup/PlacesPages';
import { ALL_POS, DEPT_DRINKS, DEPT_OFF, DEPT_PIZZA } from './fixtures';
import { posError, posJson, stubPosApi } from './pos-fake-api';

/* RCP-1 12.5 (docs/engineering/rcp-1-prd-0-contract.md 6.1, 6.2, 8.6): a department's stock location. */

const PIZZA_KITCHEN = location('loc-pizza', 'Pizza Kitchen', 'KITCHEN');
const UPPER = location('loc-upper', 'Upper Kitchen', 'KITCHEN');
const STORE = location('loc-main', 'Main Store', 'STORE');
const LOCATIONS = [STORE, PIZZA_KITCHEN, UPPER];
const WITH_LOCATIONS = [...ALL_POS, 'location.view', 'location.manage'];

afterEach(() => vi.unstubAllGlobals());

describe('Departments: stock location (12.5)', () => {
  it('the column shows the linked location or "Not linked"; hidden without location.view', async () => {
    stubPosApi({
      'GET /api/pos/departments': () => posJson([{ ...DEPT_PIZZA, stock_location_id: 'loc-pizza' }, DEPT_DRINKS, DEPT_OFF]),
      'GET /api/inventory/locations': () => json(LOCATIONS),
    });
    const { unmount } = renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: WITH_LOCATIONS });
    expect(await screen.findByRole('columnheader', { name: 'Stock location' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('place-row-d1')).toHaveTextContent('Pizza Kitchen'));
    expect(screen.getByTestId('place-row-d2')).toHaveTextContent('Not linked');
    expect(screen.getByTestId('place-row-d2')).toHaveTextContent('Needed for stock from sales');
    unmount();
    stubPosApi();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    await screen.findByTestId('place-row-d1');
    expect(screen.queryByRole('columnheader', { name: 'Stock location' })).not.toBeInTheDocument();
  });

  it('the select offers active KITCHEN locations only, the one linked elsewhere disabled with its department; Save PATCHes stock_location_id', async () => {
    const api = stubPosApi({
      'GET /api/pos/departments': () => posJson([{ ...DEPT_PIZZA, stock_location_id: 'loc-pizza' }, DEPT_DRINKS, DEPT_OFF]),
      'GET /api/inventory/locations': () => json(LOCATIONS),
      'PATCH /api/pos/departments/d2': () => posJson({ ...DEPT_DRINKS, stock_location_id: 'loc-upper' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: WITH_LOCATIONS });
    await user.click(await screen.findByRole('button', { name: 'Stock location of Cold drinks' }));
    const dialog = await screen.findByRole('dialog');
    const select = within(dialog).getByLabelText('Kitchen location');
    const options = within(select).getAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Not linked', 'Pizza Kitchen — linked to Pizza', 'Upper Kitchen']);
    expect(options[1]).toBeDisabled();
    await user.selectOptions(select, 'loc-upper');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('PATCH', '/api/pos/departments/d2')[0]!.body).toEqual({ stock_location_id: 'loc-upper' });
    expect(screen.getByTestId('place-row-d2')).toHaveTextContent('Upper Kitchen');
  });

  it('a link change while a day is open reads plainly; the taken message names the department', async () => {
    let calls = 0;
    stubPosApi({
      'GET /api/pos/departments': () => posJson([{ ...DEPT_PIZZA, stock_location_id: 'loc-pizza' }, DEPT_DRINKS]),
      'GET /api/inventory/locations': () => json(LOCATIONS),
      'PATCH /api/pos/departments/d1': () => {
        calls += 1;
        return calls === 1 ? posError(409, 'DEPARTMENT_LOCATION_DAY_OPEN') : posError(409, 'DEPARTMENT_LOCATION_TAKEN', { department_name: 'Biryani' });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: WITH_LOCATIONS });
    await user.click(await screen.findByRole('button', { name: 'Stock location of Pizza' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Kitchen location'), 'loc-upper');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/A business day is open/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/already the stock location of Biryani/)).toBeInTheDocument();
  });

  it('Create kitchen location: POST the location, then PATCH the department; when the PATCH fails the new location stays offered and chosen', async () => {
    const api = stubPosApi({
      'GET /api/pos/departments': () => posJson([DEPT_DRINKS]),
      'GET /api/inventory/locations': () => json(LOCATIONS),
      'POST /api/inventory/locations': () => json(location('loc-cold', 'Cold drinks', 'KITCHEN'), 201),
      'PATCH /api/pos/departments/d2': () => apiError(409, 'DEPARTMENT_LOCATION_DAY_OPEN'),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: WITH_LOCATIONS });
    await user.click(await screen.findByRole('button', { name: 'Stock location of Cold drinks' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create kitchen location' }));
    expect(within(dialog).getByLabelText('New kitchen location')).toHaveValue('Cold drinks');
    await user.click(within(dialog).getByRole('button', { name: 'Create and link' }));
    expect(await within(dialog).findByText(/Cold drinks was created, but linking failed/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/locations')[0]!.body).toEqual({ name: 'Cold drinks', location_type: 'KITCHEN' });
    expect(api.calls('PATCH', '/api/pos/departments/d2')[0]!.body).toEqual({ stock_location_id: 'loc-cold' });
    expect(within(dialog).getByLabelText('Kitchen location')).toHaveValue('loc-cold');
  });

  it('no Create without location.manage', async () => {
    stubPosApi({ 'GET /api/pos/departments': () => posJson([DEPT_DRINKS]), 'GET /api/inventory/locations': () => json(LOCATIONS) });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: [...ALL_POS, 'location.view'] });
    await user.click(await screen.findByRole('button', { name: 'Stock location of Cold drinks' }));
    expect(screen.queryByRole('button', { name: 'Create kitchen location' })).not.toBeInTheDocument();
  });
});
