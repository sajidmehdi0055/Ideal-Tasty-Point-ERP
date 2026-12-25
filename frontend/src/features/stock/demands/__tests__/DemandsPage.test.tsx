import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { defaultPermissions } from '../../../../test/permissions';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { CHICKEN, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { DemandsPage, rowsForTab } from '../DemandsPage';
import type { RequisitionSummary } from '../types';
import { DEMAND, DEMAND_LOCATIONS, LOWER, SUMMARIES } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const CHICKEN_APPROVAL = { ...CHICKEN, needs_kitchen_approval: true };
const ITEMS = [RICE, CHICKEN_APPROVAL];

function render(role: 'OWNER' | 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN', permissions?: string[]) {
  return renderWithAuth(<DemandsPage />, { route: '/stock/demands', user: fakeUser(role, permissions ? { permissions } : {}) });
}
/** A fake of `GET /api/inventory/requisitions` (ADR-0021 batch 2): the tab filters "on the server", counts on the first page. */
function serveDemands(all: RequisitionSummary[]) {
  vi.mocked(api.listDemandPage).mockImplementation(async (query = {}) => {
    const tab = query.waiting_approval ? 'waiting' : query.can_send ? 'ready' : query.status ? 'open' : 'all';
    const term = (query.search ?? '').toLowerCase();
    const rows = rowsForTab(all, tab).filter(
      row => !term || row.requisition_number.toLowerCase().includes(term) || row.kitchen_location_name.toLowerCase().includes(term),
    );
    const counts = {
      waiting_approval: rowsForTab(all, 'waiting').length,
      can_send: rowsForTab(all, 'ready').length,
      open: rowsForTab(all, 'open').length,
      total: all.length,
    };
    return { rows, nextCursor: null, counts: query.summary ? counts : null };
  });
}

const tabNames = () => screen.getAllByRole('tab').map(tab => tab.textContent?.replace(/\d+$/, '').trim());

async function pickItem(scope: HTMLElement, search: string, name: string) {
  await userEvent.type(within(scope).getByRole('combobox', { name: 'Item' }), search);
  await userEvent.click(await within(scope).findByRole('option', { name: new RegExp(name) }));
}

describe('Kitchen demands list (ADR-0019 D-03)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    serveDemands(SUMMARIES);
    vi.mocked(api.createDemand).mockResolvedValue(DEMAND);
    vi.mocked(stockApi.listLocations).mockResolvedValue(DEMAND_LOCATIONS);
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows the no-access state without requisition.view and requests nothing', () => {
    render('STORE_KEEPER', ['item.view']);
    expect(screen.getByText("You don't have access to Kitchen demands")).toBeInTheDocument();
    expect(api.listDemandPage).not.toHaveBeenCalled();
  });

  it('a Manager gets Waiting approval first, with counts, and every kitchen', async () => {
    render('MANAGER');
    await screen.findByRole('table', { name: 'Kitchen demands' });
    expect(tabNames()).toEqual(['Waiting approval', 'Ready to send', 'Open', 'All']);
    expect(screen.getByRole('tab', { name: /Waiting approval/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('1 demands')).toBeInTheDocument();
    const rows = within(screen.getByRole('table', { name: 'Kitchen demands' })).getAllByRole('link').map(link => link.textContent);
    expect(rows).toEqual(['REQ-000007']);
    expect(screen.getByRole('columnheader', { name: /Kitchen/ })).toBeInTheDocument();
    expect(api.listDemandPage).toHaveBeenCalledWith({ status: 'OPEN,PARTLY_SENT', waiting_approval: true, limit: 50, summary: true });
    await userEvent.click(screen.getByRole('tab', { name: /^All/ }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Kitchen demands' })).getAllByRole('link')).toHaveLength(4));
    expect(api.listDemandPage).toHaveBeenLastCalledWith({ limit: 50, summary: true });
    expect(screen.getByText(LOWER.name)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'REQ-000007' })).toHaveAttribute('href', '/stock/demands/req-7');
    expect(screen.getByRole('button', { name: 'New demand' })).toBeInTheDocument();
  });

  it('a Store Keeper starts on Ready to send, cannot approve or create', async () => {
    render('STORE_KEEPER');
    await screen.findByRole('table', { name: 'Kitchen demands' });
    expect(tabNames()).toEqual(['Ready to send', 'Open', 'All']);
    expect(within(screen.getByRole('table', { name: 'Kitchen demands' })).getAllByRole('link').map(link => link.textContent)).toEqual(['REQ-000007', 'REQ-000006']);
    expect(screen.queryByRole('button', { name: 'New demand' })).not.toBeInTheDocument();
  });

  it('a Kitchen user sees Open and All, no Kitchen column, and can create', async () => {
    render('KITCHEN');
    await screen.findByRole('table', { name: 'Kitchen demands' });
    expect(tabNames()).toEqual(['Open', 'All']);
    expect(screen.queryByRole('columnheader', { name: /^Kitchen$/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New demand' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /^All/ }));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
  });

  it('shows an empty state per tab and an error with retry', async () => {
    vi.mocked(api.listDemandPage).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
    render('MANAGER');
    expect(await screen.findByText('Operation failed')).toBeInTheDocument();
    vi.mocked(api.listDemandPage).mockResolvedValueOnce({ rows: [], nextCursor: null, counts: { open: 0, waiting_approval: 0, can_send: 0, total: 0 } });
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Nothing in “Waiting approval”')).toBeInTheDocument();
  });

  it('ADR-0021: search asks the server for the demand number or kitchen', async () => {
    render('MANAGER');
    await screen.findByRole('table', { name: 'Kitchen demands' });
    await userEvent.click(screen.getByRole('tab', { name: /^All/ }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search demands' }), 'req-000006');
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Kitchen demands' })).getAllByRole('link').map(l => l.textContent)).toEqual(['REQ-000006']));
    expect(api.listDemandPage).toHaveBeenLastCalledWith({ search: 'req-000006', limit: 50, summary: true });
  });

  it('rowsForTab follows the derived figures and never lists a cancelled demand as open', () => {
    expect(rowsForTab(SUMMARIES, 'waiting').map(r => r.id)).toEqual(['req-7']);
    expect(rowsForTab(SUMMARIES, 'ready').map(r => r.id)).toEqual(['req-7', 'req-6']);
    expect(rowsForTab(SUMMARIES, 'open').map(r => r.id)).toEqual(['req-7', 'req-6']);
    expect(rowsForTab([{ ...SUMMARIES[3]!, lines_waiting: 1, lines_ready: 1 }], 'waiting')).toEqual([]);
  });

  it('nav and breadcrumbs: Kitchen demands under Stock for requisition.view, Kitchen included', () => {
    const stock = (permissions: string[], role?: 'KITCHEN') =>
      navSectionsFor(permissions, role).find(section => section.label === 'Stock')?.items.map(item => item.label) ?? [];
    // Mahir 4.7 (contract D-9): Kitchen enters its closing count, so its Stock menu has Closing Inventory.
    expect(stock(defaultPermissions('KITCHEN'), 'KITCHEN')).toEqual(['Stock Adjustments', 'Stock Transfers', 'Kitchen demands', 'Abhi bhejna hai', 'Closing Inventory', 'Production', 'Wastage']);
    expect(stock(defaultPermissions('STORE_KEEPER'))).toContain('Kitchen demands');
    expect(stock(['item.view', 'location.view'])).not.toContain('Kitchen demands');
    expect(getBreadcrumb('/stock/demands')).toEqual({ title: 'Kitchen demands', crumbs: ['Stock', 'Kitchen demands'] });
    expect(getBreadcrumb('/stock/demands/req-7').crumbs).toEqual(['Stock', 'Kitchen demands', 'Demand']);
  });
});

describe('New demand dialog', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(api.listDemands).mockResolvedValue([]);
    vi.mocked(api.createDemand).mockResolvedValue(DEMAND);
    vi.mocked(stockApi.listLocations).mockResolvedValue(DEMAND_LOCATIONS);
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('a Kitchen user: kitchen fixed, approval items tagged, the request leaves the kitchen out', async () => {
    const { router } = render('KITCHEN');
    await userEvent.click(await screen.findByRole('button', { name: 'New demand' }));
    const dialog = screen.getByRole('dialog', { name: 'New demand' });
    expect(within(dialog).getByLabelText('Kitchen')).toHaveValue('Upper Kitchen');
    expect(stockApi.listLocations).not.toHaveBeenCalled();
    const line1 = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(line1, 'Bas', 'Basmati Rice');
    await userEvent.type(within(line1).getByLabelText('Quantity (kg)'), '20');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));
    const line2 = within(dialog).getByRole('group', { name: 'Line 2' });
    await pickItem(line2, 'Chi', 'Chicken');
    expect(within(line2).getByText('Needs approval')).toBeInTheDocument();
    expect(within(line1).queryByText('Needs approval')).not.toBeInTheDocument();
    await userEvent.type(within(line2).getByLabelText('Quantity (kg)'), '12.5');
    await userEvent.type(within(line2).getByLabelText('Line note (optional)'), 'boneless');
    expect(within(dialog).getByText(/1 line needs approval/)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Needed by (optional)'), '2026-12-10T06:00');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    await waitFor(() => expect(api.createDemand).toHaveBeenCalledTimes(1));
    expect(api.createDemand).toHaveBeenCalledWith({
      needed_by: '2026-12-10T01:00:00.000Z',
      lines: [{ item_id: RICE.id, quantity: '20' }, { item_id: CHICKEN.id, quantity: '12.5', note: 'boneless' }],
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/stock/demands/req-7'));
  });

  it('a Manager must choose an active kitchen; client checks before sending; server line errors land on the line', async () => {
    render('MANAGER');
    await userEvent.click(await screen.findByRole('button', { name: 'New demand' }));
    const dialog = screen.getByRole('dialog', { name: 'New demand' });
    const kitchen = await within(dialog).findByRole('combobox', { name: /Kitchen/ });
    await waitFor(() => expect(within(kitchen).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose a kitchen', 'Upper Kitchen', 'Lower Kitchen']));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    expect(within(dialog).getByText('Choose the kitchen this demand is for.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose an item.')).toBeInTheDocument();
    expect(api.createDemand).not.toHaveBeenCalled();
    await userEvent.selectOptions(kitchen, 'Lower Kitchen');
    const line1 = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(line1, 'Bas', 'Basmati Rice');
    await userEvent.type(within(line1).getByLabelText('Quantity (kg)'), '5');
    vi.mocked(api.createDemand).mockRejectedValueOnce(new ApiError(409, 'ITEM_INACTIVE', 'lines[0]: item is inactive'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    expect(await within(line1).findByText(/This item is inactive/)).toBeInTheDocument();
    expect(api.createDemand).toHaveBeenCalledWith({ kitchen_location_id: LOWER.id, lines: [{ item_id: RICE.id, quantity: '5' }] });
  });
});
