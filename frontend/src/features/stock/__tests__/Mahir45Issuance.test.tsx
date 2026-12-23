import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { navSectionsFor } from '../../../app/shell/nav-items';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { defaultPermissions } from '../../../test/permissions';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import * as stockApi from '../api';
import { DepartmentStockPage } from '../department-stock/DepartmentStockPage';
import type { DepartmentStockReport } from '../department-stock/api';
import { PendingLinesPage } from '../pending/PendingLinesPage';
import type { PendingLine } from '../pending/api';
import { StockTransfersPage } from '../transfers/StockTransfersPage';
import type { StockTransferSummary } from '../transfers/types';
import { location } from './fixtures';

/* Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.1–4.3, 5; design docs/design/mahir-4.5). */

vi.mock('../api');

const STORE = location('loc-store', 'Main store', 'STORE');
const BIRYANI = location('loc-biryani', 'Biryani kitchen', 'KITCHEN');
const PIZZA = location('loc-pizza', 'Pizza kitchen', 'KITCHEN');

const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function transfer(id: string, status: StockTransferSummary['status'], extra: Partial<StockTransferSummary> = {}): StockTransferSummary {
  return {
    id, transfer_number: `TR-000${id}`, from_location_id: STORE.id, from_location_name: STORE.name, to_location_id: BIRYANI.id,
    to_location_name: BIRYANI.name, status, requisition_number: null, line_count: 6, created_at: minutesAgo(50), updated_at: minutesAgo(50),
    created_by_name: 'Store Keeper', status_reason: null, settled_at: null, ...extra,
  };
}
const TRANSFERS = [
  transfer('412', 'SENT'),
  transfer('411', 'RECEIVED', { settled_at: '2026-12-23T06:20:00Z' }),
  transfer('409', 'CANCELLED', { status_reason: 'Ghalat department', created_by_name: 'Biryani station' }),
];

function pending(id: string, extra: Partial<PendingLine> = {}): PendingLine {
  return {
    requisition_id: 'req-88', requisition_number: 'KD-000088', requisition_created_at: '2026-12-23T03:15:00Z', kitchen_location_id: BIRYANI.id,
    kitchen_location_name: BIRYANI.name, line_id: id, line_no: 1, item_id: `item-${id}`, item_code: `IT-${id}`, item_name: `Item ${id}`, base_uom: 'KG',
    requested_quantity: '12.000000', allowed_quantity: '12.000000', sent_quantity: '8.000000', closed_quantity: '0.000000', pending_quantity: '4.000000',
    ...extra,
  };
}

function routes(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /api/inventory/transfers': () =>
      new Response(JSON.stringify(TRANSFERS), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Transfer-Summary': JSON.stringify({ SENT: 3, RECEIVED: 20, CANCELLED: 1, received_today: 11 }) },
      }),
    'GET /api/inventory/requisitions/pending-lines': () => json([pending('a'), pending('b'), pending('c'), pending('d'), pending('e'), pending('f')]),
    'GET /api/inventory/transfers/by-item': () =>
      json([{
        item_id: 'item-chicken', item_code: 'CH-1', item_name: 'Chicken boneless', base_uom: 'KG', from_location_id: STORE.id, from_location_name: STORE.name,
        to_location_id: BIRYANI.id, to_location_name: BIRYANI.name, sent_quantity: '12.000000', received_quantity: '8.000000', in_transit_quantity: '4.000000',
        cancelled_quantity: '0.000000',
      }]),
    'GET /api/inventory/transfers/by-pair': () =>
      json([{
        from_location_id: STORE.id, from_location_name: STORE.name, to_location_id: BIRYANI.id, to_location_name: BIRYANI.name, transfer_count: 7,
        in_transit_count: 2, received_count: 5, cancelled_count: 1, in_transit_line_count: 9,
      }]),
    ...extra,
  });
}

const as = (role: Role, permissions?: PermissionCode[]) => ({ role, permissions: permissions ?? defaultPermissions(role) });

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(stockApi.listLocations).mockResolvedValue([STORE, BIRYANI, PIZZA]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('Stock Transfers — 4.5 status words, tiles, three views, CSV', () => {
  it('shows the design words, the note under each status, who sent it, and the three tiles', async () => {
    routes();
    renderWithAuth(<StockTransfersPage />, { route: '/transfers', ...as('OWNER') });
    const table = await screen.findByRole('table', { name: 'Stock transfers' });
    expect(within(table).getByTestId('transfer-row-412')).toHaveTextContent('Raste mein50 min se');
    expect(within(table).getByTestId('transfer-row-411')).toHaveTextContent('Mil gaya');
    expect(within(table).getByTestId('transfer-row-409')).toHaveTextContent('RaddGhalat department');
    expect(within(table).getByTestId('transfer-row-409')).toHaveTextContent('Biryani station');
    const tiles = screen.getByLabelText('Transfers summary');
    await waitFor(() => expect(tiles).toHaveTextContent('Pending6 lines'));
    expect(tiles).toHaveTextContent('Raste mein3 transfers');
    expect(tiles).toHaveTextContent('Aaj mil gaye11 transfers');
    expect(screen.getByRole('button', { name: 'Naya transfer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV \(Excel\)/ })).toBeInTheDocument();
  });

  it('sends the place and day filters to the list; the item and pair views start at today and use the same filters', async () => {
    const { calls } = routes();
    renderWithAuth(<StockTransfersPage />, { route: '/transfers', ...as('MANAGER') });
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kahan' }), BIRYANI.id);
    await waitFor(() => expect(calls('GET', '/api/inventory/transfers').at(-1)!.url.searchParams.get('to_location_id')).toBe(BIRYANI.id));

    await userEvent.click(screen.getByRole('button', { name: 'Item ke hisab se' }));
    expect(screen.getByRole('button', { name: 'Item ke hisab se' })).toHaveAttribute('aria-pressed', 'true');
    const items = await screen.findByRole('table', { name: 'Item ke hisab se' });
    expect(within(items).getByText('Chicken boneless').closest('tr')).toHaveTextContent('Chicken bonelessCH-1Main storeBiryani kitchen12840kg');
    expect(within(items).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Item', 'Kahan se', 'Kahan', 'Bheja', 'Mila', 'Raste mein', 'Radd', 'Unit']);
    const query = calls('GET', '/api/inventory/transfers/by-item')[0]!.url.searchParams;
    expect(query.get('to_location_id')).toBe(BIRYANI.id);
    expect(query.get('date_from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(query.get('date_to')).toBe(query.get('date_from'));

    await userEvent.click(screen.getByRole('button', { name: 'Department ka khulasa' }));
    const pairs = await screen.findByRole('table', { name: 'Department ka khulasa' });
    expect(within(pairs).getByTestId(`by-pair-${STORE.id}-${BIRYANI.id}`)).toHaveTextContent('Main storeBiryani kitchen72951');
  });

  it('CSV asks for the view on screen with its filters', async () => {
    const { calls } = routes({ 'GET /api/inventory/transfers/export.csv': () => new Response('a,b\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderWithAuth(<StockTransfersPage />, { route: '/transfers', ...as('OWNER') });
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Department ka khulasa' }));
    await screen.findByRole('table', { name: 'Department ka khulasa' });
    await userEvent.click(screen.getByRole('button', { name: /CSV \(Excel\)/ }));
    await waitFor(() => expect(calls('GET', '/api/inventory/transfers/export.csv')).toHaveLength(1));
    expect(calls('GET', '/api/inventory/transfers/export.csv')[0]!.url.searchParams.get('view')).toBe('pair');
  });

  it('an empty summary view says so', async () => {
    routes({ 'GET /api/inventory/transfers/by-item': () => json([]) });
    renderWithAuth(<StockTransfersPage />, { route: '/transfers', ...as('STORE_KEEPER') });
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Item ke hisab se' }));
    expect(await screen.findByText('Is filter mein koi transfer nahi')).toBeInTheDocument();
  });

  it('without requisition.view there is no Pending tile and no pending request', async () => {
    const { calls } = routes();
    renderWithAuth(<StockTransfersPage />, { route: '/transfers', ...as('STORE_KEEPER', ['transfer.view', 'location.view', 'item.view']) });
    await screen.findByRole('table', { name: 'Stock transfers' });
    expect(screen.getByLabelText('Transfers summary')).not.toHaveTextContent('Pending');
    expect(calls('GET', '/api/inventory/requisitions/pending-lines')).toHaveLength(0);
  });
});

describe('Abhi bhejna hai (4.2)', () => {
  const LINES = [
    pending('l1', { item_name: 'Chicken boneless', source_on_hand: '31.000000' }),
    pending('l2', { item_name: 'Yogurt', allowed_quantity: '5.000000', sent_quantity: '0.000000', pending_quantity: '5.000000', source_on_hand: '2.000000' }),
    pending('l3', { item_name: 'Ice cubes', kitchen_location_id: PIZZA.id, kitchen_location_name: PIZZA.name, source_on_hand: '0.000000' }),
  ];

  it('Owner: oldest first with the store figure from the chosen store, the notes, and Bhejein opening the demand form', async () => {
    const { calls } = routes({
      'GET /api/inventory/requisitions/pending-lines': () => json(LINES),
      'GET /api/inventory/requisitions/req-88': () =>
        json({
          id: 'req-88', requisition_number: 'KD-000088', branch_id: 'branch-main', kitchen_location_id: BIRYANI.id, kitchen_location_name: BIRYANI.name,
          status: 'PARTLY_SENT', status_reason: null, note: null, created_at: '2026-12-23T03:15:00Z', updated_at: '2026-12-23T03:15:00Z', transfers: [],
          lines: [{
            id: 'l1', line_no: 1, item_id: 'item-l1', item_code: 'IT-l1', item_name: 'Chicken boneless', base_uom: 'KG', requested_quantity: '12.000000',
            approved_quantity: null, approval_state: 'NOT_NEEDED', allowed_quantity: '12.000000', sent_quantity: '8.000000', can_send_quantity: '4.000000',
            closed: false, closed_quantity: '0.000000', decision_reason: null, received_quantity: '8.000000',
          }],
        }),
    });
    renderWithAuth(<PendingLinesPage />, { route: '/stock/pending', ...as('OWNER') });
    const table = await screen.findByRole('table', { name: 'Abhi bhejna hai' });
    expect(calls('GET', '/api/inventory/requisitions/pending-lines')[0]!.url.searchParams.get('source_location_id')).toBe(STORE.id);
    expect(within(table).getByTestId('pending-l1')).toHaveTextContent('Chicken bonelessIT-l1Biryani kitchenKD-000088');
    expect(within(table).getByTestId('pending-l1')).toHaveTextContent('12 kg8 kg4 kg31 kg');
    expect(within(table).getByTestId('pending-l2')).toHaveTextContent('Store mein kam');
    expect(within(table).getByTestId('pending-l3')).toHaveTextContent('Store mein nahi');
    expect(within(table).getByTestId('pending-l1')).not.toHaveTextContent('Store mein');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Item' }), 'yog');
    expect(within(table).queryByTestId('pending-l1')).not.toBeInTheDocument();
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Item' }));

    await userEvent.click(within(table).getByRole('button', { name: 'Bhejein Chicken boneless (KD-000088)' }));
    const dialog = await screen.findByRole('dialog');
    expect(calls('GET', '/api/inventory/requisitions/req-88')).toHaveLength(1);
    // N-3: the store chosen on the page starts as the source.
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'From (source)' })).toHaveValue(STORE.id));
  });

  it('Store Keeper: Bhejein but no store column (no stock.view, no source asked)', async () => {
    const { calls } = routes({ 'GET /api/inventory/requisitions/pending-lines': () => json(LINES.map(line => ({ ...line, source_on_hand: undefined }))) });
    renderWithAuth(<PendingLinesPage />, { route: '/stock/pending', ...as('STORE_KEEPER') });
    const table = await screen.findByRole('table', { name: 'Abhi bhejna hai' });
    expect(within(table).queryByText('Store mein abhi')).not.toBeInTheDocument();
    expect(within(table).getAllByRole('button', { name: /^Bhejein/ })).toHaveLength(3);
    expect(calls('GET', '/api/inventory/requisitions/pending-lines')[0]!.url.searchParams.has('source_location_id')).toBe(false);
  });

  it('Kitchen: sees the lines, no Bhejein; a department filter goes to the server', async () => {
    const { calls } = routes({ 'GET /api/inventory/requisitions/pending-lines': () => json(LINES) });
    renderWithAuth(<PendingLinesPage />, { route: '/stock/pending', ...as('KITCHEN') });
    const table = await screen.findByRole('table', { name: 'Abhi bhejna hai' });
    expect(within(table).queryByRole('button', { name: /^Bhejein/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Department' }), PIZZA.id);
    await waitFor(() => expect(calls('GET', '/api/inventory/requisitions/pending-lines').at(-1)!.url.searchParams.get('kitchen_location_id')).toBe(PIZZA.id));
  });

  it('empty list, and no access for Station and Cashier', async () => {
    routes({ 'GET /api/inventory/requisitions/pending-lines': () => json([]) });
    const view = renderWithAuth(<PendingLinesPage />, { route: '/stock/pending', ...as('MANAGER') });
    expect(await screen.findByText('Abhi kuch bhejna baqi nahi')).toBeInTheDocument();
    view.unmount();
    for (const role of ['STATION', 'CASHIER'] as const) {
      const other = renderWithAuth(<PendingLinesPage />, { route: '/stock/pending', ...as(role) });
      expect(screen.getByText("You don't have access to Abhi bhejna hai")).toBeInTheDocument();
      other.unmount();
    }
  });
});

describe('Department ka stock (4.3)', () => {
  const REPORT: DepartmentStockReport = {
    location_id: BIRYANI.id, location_name: BIRYANI.name, department_name: 'Biryani', date_from: '2026-12-23', date_to: '2026-12-23',
    rows: [{
      item_id: 'item-chicken', item_code: 'CH-1', item_name: 'Chicken boneless', base_uom: 'KG', category_name: 'Gosht', opening: '3.000000',
      received: '8.000000', sold: '9.200000', production_used: '0.000000', wastage: '0.300000', sent_on: '0.000000', adjusted: '0.000000', closing: '1.500000',
    }],
  };
  const departments = () => json([{ id: 'd-biryani', name: 'Biryani', sort_order: 1, active: true, active_item_count: 4, stock_location_id: BIRYANI.id, created_at: '', updated_at: '' }]);

  it('Manager with cost: the design columns plus Durusti, the department name in the picker and the title, and the Rs columns the API sends', async () => {
    const { calls } = routes({
      'GET /api/pos/departments': departments,
      'GET /api/inventory/reports/department-stock': () =>
        json({ ...REPORT, rows: REPORT.rows.map(row => ({ ...row, unit_cost: '950.000000', closing_value: '-1350.50' })), closing_value_total: '-1350.50' }),
    });
    renderWithAuth(<DepartmentStockPage />, { route: '/stock/department-stock', ...as('MANAGER') });
    const table = await screen.findByRole('table', { name: 'Department ka stock' });
    expect(screen.getByRole('heading', { name: 'Department ka stock: Biryani' })).toBeInTheDocument();
    const heads = within(table).getAllByRole('columnheader').map(cell => cell.textContent);
    expect(heads).toEqual(['Item', 'Unit', 'Shuru mein', 'Mila', 'Bika (recipe se)', 'Production mein', 'Wastage', 'Aage bheja', 'Durusti', 'Ab bacha', 'Rate (Rs)', 'Ab bacha (Rs)']);
    expect(within(table).getByTestId('dept-item-chicken')).toHaveTextContent('kg389.200.3001.5');
    expect(within(table).getByTestId('dept-item-chicken')).toHaveTextContent('1.5950−1,350.50');
    expect(within(table).getByTestId('dept-item-chicken')).not.toHaveTextContent('950.000000');
    expect(within(table).getByTestId('dept-total')).toHaveTextContent('−1,350.50');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Department' })).toHaveTextContent('Biryani'));
    expect(calls('GET', '/api/inventory/reports/department-stock').at(-1)!.url.searchParams.get('location_id')).toBe(BIRYANI.id);
  });

  it('without the Rs keys there are no Rs columns; an empty answer says so', async () => {
    routes({ 'GET /api/pos/departments': departments, 'GET /api/inventory/reports/department-stock': () => json(REPORT) });
    const view = renderWithAuth(<DepartmentStockPage />, { route: '/stock/department-stock', ...as('MANAGER', ['stock.view', 'location.view', 'item.view']) });
    const table = await screen.findByRole('table', { name: 'Department ka stock' });
    expect(within(table).queryByText('Rate (Rs)')).not.toBeInTheDocument();
    expect(within(table).queryByTestId('dept-total')).not.toBeInTheDocument();
    view.unmount();
    routes({ 'GET /api/inventory/reports/department-stock': () => json({ ...REPORT, rows: [] }) });
    renderWithAuth(<DepartmentStockPage />, { route: '/stock/department-stock', ...as('MANAGER', ['stock.view', 'location.view', 'item.view']) });
    expect(await screen.findByText('Is arse mein koi maal nahi aaya na gaya')).toBeInTheDocument();
  });

  it('Store Keeper, Station and Cashier have no access', () => {
    for (const role of ['STORE_KEEPER', 'STATION', 'CASHIER'] as const) {
      const view = renderWithAuth(<DepartmentStockPage />, { route: '/stock/department-stock', ...as(role) });
      expect(screen.getByText("You don't have access to Department ka stock")).toBeInTheDocument();
      view.unmount();
    }
  });
});

describe('Sidebar entries (contract 5)', () => {
  const labels = (role: Role) => navSectionsFor(defaultPermissions(role), role).flatMap(section => section.items.map(item => item.label));
  it.each([
    ['OWNER', true, true],
    ['MANAGER', true, true],
    ['STORE_KEEPER', true, false],
    ['KITCHEN', true, false],
    ['CASHIER', false, false],
    ['STATION', false, false],
  ] as const)('%s: Abhi bhejna hai %s, Department ka stock %s', (role, pendingShown, deptShown) => {
    expect(labels(role).includes('Abhi bhejna hai')).toBe(pendingShown);
    expect(labels(role).includes('Department ka stock')).toBe(deptShown);
  });
});
