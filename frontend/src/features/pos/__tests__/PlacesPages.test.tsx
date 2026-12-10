import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, dispatchLiveReset, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { PosCountersPage, PosDepartmentsPage, PosTablesPage } from '../setup/PlacesPages';
import { ALL_POS, COUNTER_1, DEPT_DRINKS, DEPT_OFF, DEPT_PIZZA, T1 } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

const menuEvent = (version: string) =>
  act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version, op: 'UPSERT', fields: { menu_version: version, live_version: version } }));

describe('Departments / Counters / Tables (contract 8.2)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('lists departments with their item counts and status', async () => {
    stubPosApi();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    const pizza = await screen.findByTestId('place-row-d1');
    expect(pizza).toHaveTextContent('Pizza');
    expect(pizza).toHaveTextContent('1 item');
    expect(pizza).toHaveTextContent('Active');
    expect(screen.getByTestId('place-row-d2')).toHaveTextContent('2 items');
    expect(screen.getByTestId('place-row-d3')).toHaveTextContent('Off');
    expect(screen.getByRole('button', { name: 'Switch on Tandoor' })).toBeInTheDocument();
  });

  it('departments are read-only with menu.view only; counters and tables need pos.setup', async () => {
    stubPosApi();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ['menu.view'] });
    await screen.findByTestId('place-row-d1');
    expect(screen.queryByRole('button', { name: 'Add department' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Pizza' })).not.toBeInTheDocument();
    renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: ['menu.view'] });
    expect(screen.getByText("You don't have access to POS counters")).toBeInTheDocument();
  });

  it('empty state offers the create action ("add Pizza, Biryani …")', async () => {
    stubPosApi({ 'GET /api/pos/departments': () => posJson([]) });
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    expect(await screen.findByText('No departments yet — add Pizza, Biryani … Every menu item needs one.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add department' })).toBeInTheDocument();
  });

  it('error state with Retry; a 403 says the permission is missing', async () => {
    let fail = true;
    stubPosApi({ 'GET /api/pos/tables': () => (fail ? posError(403, 'FORBIDDEN') : posJson([], { menuVersion: null })) });
    renderWithAuth(<PosTablesPage />, { route: '/pos-setup/tables', permissions: ALL_POS });
    expect(await screen.findByText("Couldn't load tables")).toBeInTheDocument();
    expect(screen.getByText(/You don't have permission for this/)).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No tables yet')).toBeInTheDocument();
  });

  it('a create puts its row first and an edit replaces only its row — no list request', async () => {
    const api = stubPosApi({
      'POST /api/pos/counters': ({ body }) =>
        posJson({ ...COUNTER_1, id: 'k2', name: (body as { name: string }).name, sort_order: 1 }, { status: 201, menuVersion: null }),
      'PATCH /api/pos/counters/k1': ({ body }) => posJson({ ...COUNTER_1, ...(body as object), updated_at: T1 }, { menuVersion: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: ALL_POS });
    await screen.findByTestId('place-row-k1');

    await user.click(screen.getByRole('button', { name: 'Add counter' }));
    const dialog = screen.getByRole('dialog', { name: 'New counter' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'POS 2');
    await user.click(within(dialog).getByRole('button', { name: 'Add counter' }));
    expect(await screen.findByTestId('place-row-k2')).toHaveTextContent('POS 2');
    expect(api.calls('POST', '/api/pos/counters')[0]!.body).toEqual({ name: 'POS 2', sort_order: 0 });

    await user.click(screen.getByRole('button', { name: 'Edit POS 1' }));
    const edit = screen.getByRole('dialog', { name: 'Edit POS 1' });
    const name = within(edit).getByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, 'Front till');
    await user.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('place-row-k1')).toHaveTextContent('Front till'));
    // Only the changed field is sent; the list is read once (no reload after the saves).
    expect(api.calls('PATCH', '/api/pos/counters/k1')[0]!.body).toEqual({ name: 'Front till' });
    expect(api.calls('GET', '/api/pos/counters')).toHaveLength(1);
  });

  it('a name already used offers "Open the existing one" (it may be switched off)', async () => {
    const api = stubPosApi({
      'POST /api/pos/departments': () => posError(409, 'DUPLICATE_DEPARTMENT_NAME', { existing_id: 'd3' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    await screen.findByTestId('place-row-d1');
    await user.click(screen.getByRole('button', { name: 'Add department' }));
    const dialog = screen.getByRole('dialog', { name: 'New department' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'tandoor');
    await user.click(within(dialog).getByRole('button', { name: 'Add department' }));
    expect(await within(dialog).findByText(/A department with this name already exists/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Open the existing one' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/departments').at(-1)!.url.searchParams.get('search')).toBe('tandoor'));
  });

  it('switching off a department with items asks first, then updates only its row', async () => {
    const api = stubPosApi({
      'PATCH /api/pos/departments/d2': () => posJson({ ...DEPT_DRINKS, active: false }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    await screen.findByTestId('place-row-d2');
    await user.click(screen.getByRole('button', { name: 'Switch off Cold drinks' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch off Cold drinks?' });
    expect(dialog).toHaveTextContent('2 items (and deals that use them) will not be offered on the POS until you switch it on again.');
    expect(dialog).toHaveTextContent('Nothing is deleted');
    expect(api.calls('PATCH', '/api/pos/departments/d2')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(screen.getByTestId('place-row-d2')).toHaveTextContent('Off'));
    expect(api.calls('PATCH', '/api/pos/departments/d2')[0]!.body).toEqual({ active: false });
    expect(api.calls('GET', '/api/pos/departments')).toHaveLength(1);
  });

  it('switching on (or off without items) needs no confirmation', async () => {
    const api = stubPosApi({ 'PATCH /api/pos/departments/d3': () => posJson({ ...DEPT_OFF, active: true }, { menuVersion: '59' }) });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    await user.click(await screen.findByRole('button', { name: 'Switch on Tandoor' }));
    await waitFor(() => expect(screen.getByTestId('place-row-d3')).toHaveTextContent('Active'));
    expect(api.calls('PATCH', '/api/pos/departments/d3')[0]!.body).toEqual({ active: true });
  });

  it('server search is sent after the debounce; Load more appends without duplicates', async () => {
    const api = stubPosApi({
      'GET /api/pos/departments': ({ url }) =>
        url.searchParams.get('cursor') === 'p2'
          ? posJson([DEPT_DRINKS, DEPT_OFF])
          : posJson([DEPT_PIZZA, DEPT_DRINKS], { headers: { 'X-Next-Cursor': 'p2' } }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
    await screen.findByTestId('place-row-d2');
    await user.click(screen.getByRole('button', { name: 'Load more departments' }));
    await screen.findByTestId('place-row-d3');
    expect(screen.getAllByTestId(/^place-row-/).map(row => row.dataset.testid)).toEqual(['place-row-d1', 'place-row-d2', 'place-row-d3']);
    await user.type(screen.getByRole('searchbox', { name: 'Search departments' }), 'piz');
    await waitFor(() => expect(api.calls('GET', '/api/pos/departments').at(-1)!.url.searchParams.get('search')).toBe('piz'));
    expect(api.calls('GET', '/api/pos/departments').filter(call => call.url.searchParams.get('search') === 'p')).toHaveLength(0);
  });

  describe('live MENU events (6.3)', () => {
    it('an event not newer than the version known → no request; a newer one → exactly one reload after the debounce', async () => {
      const api = stubPosApi();
      renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
      await screen.findByTestId('place-row-d1');
      vi.useFakeTimers();
      menuEvent('58');
      menuEvent('57');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
      });
      expect(api.calls('GET', '/api/pos/departments')).toHaveLength(1);

      fake.version = '60';
      menuEvent('59');
      menuEvent('60');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS - 10);
      });
      expect(api.calls('GET', '/api/pos/departments')).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(api.calls('GET', '/api/pos/departments')).toHaveLength(2);
      // The reload keeps the rows on screen (no spinner).
      expect(screen.getByTestId('place-row-d1')).toBeInTheDocument();
    });

    it('its own save: the event of the version the save answered is ignored', async () => {
      const api = stubPosApi({ 'PATCH /api/pos/departments/d3': () => posJson({ ...DEPT_OFF, active: true }, { menuVersion: '59' }) });
      renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
      await screen.findByTestId('place-row-d3');
      act(() => screen.getByRole('button', { name: 'Switch on Tandoor' }).click());
      await waitFor(() => expect(screen.getByTestId('place-row-d3')).toHaveTextContent('Active'));
      vi.useFakeTimers();
      menuEvent('59');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
      });
      expect(api.calls('GET', '/api/pos/departments')).toHaveLength(1);
    });

    it('a data_reset with MENU reloads once; counters ignore MENU', async () => {
      const api = stubPosApi();
      renderWithAuth(<PosDepartmentsPage />, { route: '/pos-setup/departments', permissions: ALL_POS });
      renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: ALL_POS });
      await screen.findByTestId('place-row-d1');
      await screen.findByTestId('place-row-k1');
      vi.useFakeTimers();
      act(() => dispatchLiveReset(['MENU']));
      menuEvent('70');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
      });
      expect(api.calls('GET', '/api/pos/departments')).toHaveLength(2);
      expect(api.calls('GET', '/api/pos/counters')).toHaveLength(1);
    });
  });
});
