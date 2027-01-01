import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import type { Role } from '../../../../lib/auth-types';
import * as stockApi from '../../api';
import type { StockTransfer } from '../../transfers/types';
import * as api from '../api';
import { DemandDetailPage } from '../DemandDetailPage';
import type { Requisition } from '../types';
import { DEMAND, DEMAND_LOCATIONS, demandLine, MAIN_STORE, STORE_FREEZER, UPPER, UPPER_FREEZER } from './fixtures';

vi.mock('../api');
vi.mock('../../api');

const TRANSFER = { id: 'trf-9', transfer_number: 'TRF-000009' } as StockTransfer;

function render(role: Role, demand: Requisition = DEMAND, permissions?: string[], userId?: string) {
  vi.mocked(api.getDemand).mockResolvedValue(demand);
  const user = fakeUser(role, { ...(permissions ? { permissions } : {}), ...(userId ? { id: userId } : {}) });
  return renderWithAuth(
    <Routes>
      <Route path="/stock/demands/:id" element={<DemandDetailPage />} />
    </Routes>,
    { route: `/stock/demands/${demand.id}`, user },
  );
}
const actionNames = () =>
  ['Approve / reject', 'Send from demand', 'Close remainder', 'Cancel demand'].filter(name => screen.queryByRole('button', { name: new RegExp(name.replace('/', '\\/')) }));

describe('Demand detail (ADR-0019 D-03)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(DEMAND_LOCATIONS);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows header, lines with approval state, still open and the empty transfers list', async () => {
    render('MANAGER');
    expect(await screen.findByRole('heading', { name: 'REQ-000007' })).toBeInTheDocument();
    expect(screen.getByText('Dinner rush')).toBeInTheDocument();
    const chicken = screen.getByTestId('demand-line-2');
    expect(within(chicken).getByText('Waiting')).toBeInTheDocument();
    expect(within(chicken).getByText('12 kg')).toBeInTheDocument();
    const ghee = screen.getByTestId('demand-line-3');
    expect(within(ghee).getByText('Approved')).toBeInTheDocument();
    expect(within(ghee).getAllByText('4 kg')).toHaveLength(2);
    expect(within(ghee).getByText('Only 4 today')).toBeInTheDocument();
    expect(screen.getByText('Nothing has been sent from this demand yet.')).toBeInTheDocument();
  });

  it.each([
    ['MANAGER', undefined, undefined, ['Approve / reject', 'Send from demand', 'Close remainder', 'Cancel demand']],
    ['STORE_KEEPER', undefined, undefined, ['Send from demand', 'Close remainder']],
    ['KITCHEN', undefined, 'user-kitchen', ['Cancel demand']],
    ['KITCHEN', undefined, 'someone-else', []],
    ['STORE_KEEPER', ['item.view', 'location.view', 'requisition.view'], undefined, []],
  ] as const)('%s (%j, user %s) sees actions %j', async (role, permissions, userId, expected) => {
    render(role, DEMAND, permissions ? [...permissions] : undefined, userId);
    await screen.findByRole('heading', { name: 'REQ-000007' });
    expect(actionNames()).toEqual(expected);
  });

  it('no cancel once something is sent, no actions on a cancelled demand, and its reason is shown', async () => {
    const partly: Requisition = { ...DEMAND, status: 'PARTLY_SENT', lines: [{ ...DEMAND.lines[0]!, sent_quantity: '5.000000' }, ...DEMAND.lines.slice(1)] };
    const first = render('MANAGER', partly);
    await screen.findByRole('heading', { name: 'REQ-000007' });
    expect(actionNames()).not.toContain('Cancel demand');
    first.unmount();
    render('MANAGER', { ...DEMAND, status: 'CANCELLED', status_reason: 'Ordered twice' });
    await screen.findByRole('heading', { name: 'REQ-000007' });
    expect(actionNames()).toEqual([]);
    expect(screen.getByRole('note')).toHaveTextContent('Cancelled — reason: Ordered twice');
  });

  it('shows "Demand not found" for another kitchen (404)', async () => {
    vi.mocked(api.getDemand).mockRejectedValue(new ApiError(404, 'REQUISITION_NOT_FOUND', 'Demand not found'));
    renderWithAuth(
      <Routes>
        <Route path="/stock/demands/:id" element={<DemandDetailPage />} />
      </Routes>,
      { route: '/stock/demands/req-x', role: 'KITCHEN' },
    );
    expect(await screen.findByText('Demand not found')).toBeInTheDocument();
  });

  it('approve dialog: nothing decided by default, "Approve all", a lower quantity, reject needs a reason', async () => {
    const decided = { ...DEMAND, lines: DEMAND.lines.map(line => (line.id === 'line-2' ? { ...line, approval_state: 'APPROVED' as const } : line)) };
    vi.mocked(api.decideDemand).mockResolvedValue(decided);
    render('MANAGER');
    await userEvent.click(await screen.findByRole('button', { name: 'Approve / reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve lines — REQ-000007' });
    expect(within(dialog).getAllByRole('radiogroup')).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save decisions' }));
    expect(within(dialog).getByText('Choose Approve or Reject for at least one line.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Reject' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save decisions' }));
    expect(within(dialog).getByText('A rejection needs a reason.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve all' }));
    const qty = within(dialog).getByLabelText('Approved quantity (kg)');
    expect(qty).toHaveValue('12');
    await userEvent.clear(qty);
    await userEvent.type(qty, '13');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save decisions' }));
    expect(within(dialog).getByText('At most the 12 requested.')).toBeInTheDocument();
    await userEvent.clear(qty);
    await userEvent.type(qty, '8');
    await userEvent.type(within(dialog).getByLabelText('Reason (optional)'), 'Only 8 needed');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save decisions' }));
    await waitFor(() => expect(api.decideDemand).toHaveBeenCalledWith('req-7', {
      lines: [{ line_id: 'line-2', decision: 'APPROVE', approved_quantity: '8', reason: 'Only 8 needed' }],
    }));
    expect(await screen.findByText('Decisions saved')).toBeInTheDocument();
  });

  it('send dialog: source outside the kitchen, destination kitchen or own freezer, pre-filled maximum that cannot be exceeded', async () => {
    vi.mocked(api.sendFromDemand).mockResolvedValue({ requisition: { ...DEMAND, status: 'PARTLY_SENT' }, transfer: TRANSFER });
    render('STORE_KEEPER');
    await userEvent.click(await screen.findByRole('button', { name: /Send from demand/ }));
    const dialog = screen.getByRole('dialog', { name: 'Send from REQ-000007' });
    const from = within(dialog).getByRole('combobox', { name: /From/ });
    await waitFor(() => expect(within(from).getAllByRole('option').map(o => o.textContent)).toEqual(['Choose a store', 'Lower Kitchen', MAIN_STORE.name, `${STORE_FREEZER.name} · ${MAIN_STORE.name}`]));
    const to = within(dialog).getByRole('combobox', { name: /To/ });
    expect(within(to).getAllByRole('option').map(o => o.textContent)).toEqual([UPPER.name, `${UPPER_FREEZER.name} · ${UPPER.name}`]);
    const [onion, ghee] = within(dialog).getAllByLabelText('Send now (kg)');
    expect(onion).toHaveValue('20');
    expect(ghee).toHaveValue('4');
    // The waiting chicken line is read-only.
    expect(within(within(dialog).getByRole('region', { name: 'Lines that cannot be sent' })).getByText('Chicken')).toBeInTheDocument();
    await userEvent.clear(ghee!);
    await userEvent.type(ghee!, '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(within(dialog).getByText('At most 4 can be sent.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose where the stock leaves from.')).toBeInTheDocument();
    await userEvent.clear(ghee!);
    await userEvent.type(ghee!, '0');
    await userEvent.clear(onion!);
    await userEvent.type(onion!, '15');
    await userEvent.selectOptions(from, MAIN_STORE.name);
    await userEvent.selectOptions(to, `${UPPER_FREEZER.name} · ${UPPER.name}`);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    await waitFor(() => expect(api.sendFromDemand).toHaveBeenCalledWith('req-7', {
      from_location_id: MAIN_STORE.id, to_location_id: UPPER_FREEZER.id, lines: [{ line_id: 'line-1', quantity: '15' }],
    }));
    expect(await screen.findByText('Transfer sent')).toBeInTheDocument();
  });

  it('send dialog: the minus-stock warning names the items without numbers, and "Save anyway" resends with confirmNegative', async () => {
    const warning = new ApiError(409, 'STOCK_WILL_GO_NEGATIVE', 'Stock at Main Store will go below zero', undefined, {
      lines: [{ line_no: 1, item_id: 'item-onion', item_code: 'IT-001', item_name: 'Onion', base_uom: 'KG', location_id: MAIN_STORE.id, location_name: MAIN_STORE.name, will_go_negative: true }],
    });
    vi.mocked(api.sendFromDemand).mockRejectedValueOnce(warning).mockResolvedValueOnce({ requisition: DEMAND, transfer: TRANSFER });
    render('STORE_KEEPER');
    await userEvent.click(await screen.findByRole('button', { name: /Send from demand/ }));
    const dialog = screen.getByRole('dialog', { name: 'Send from REQ-000007' });
    const from = within(dialog).getByRole('combobox', { name: /From/ });
    await waitFor(() => expect(within(from).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(from, MAIN_STORE.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    const alert = await screen.findByRole('dialog', { name: 'Stock will go below zero' });
    expect(within(alert).getByText('Stock at Main Store will go below zero for: Onion.')).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.sendFromDemand).toHaveBeenLastCalledWith('req-7', expect.objectContaining({ confirmNegative: true })));
  });

  it('send dialog: 409 NO_STOCK_RECORD names the item of the refused line', async () => {
    const line = DEMAND.lines[0]!;
    vi.mocked(api.sendFromDemand).mockRejectedValue(
      new ApiError(409, 'NO_STOCK_RECORD', 'lines[0]: Enter opening stock for this item at this location first', undefined, {
        lines: [{ line_no: 1, item_id: line.item_id, location_id: MAIN_STORE.id }],
      }),
    );
    render('STORE_KEEPER');
    await userEvent.click(await screen.findByRole('button', { name: /Send from demand/ }));
    const dialog = screen.getByRole('dialog', { name: 'Send from REQ-000007' });
    const from = within(dialog).getByRole('combobox', { name: /From/ });
    await waitFor(() => expect(within(from).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(from, MAIN_STORE.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(await within(dialog).findByText(new RegExp(`^${line.item_name} has no stock entry at Main Store yet\\.`))).toBeInTheDocument();
    expect(within(dialog).queryByText(/An item has no stock entry/)).not.toBeInTheDocument();
  });

  it('send dialog: a demand changed meanwhile (409 QUANTITY_EXCEEDS_OPEN) asks to reload', async () => {
    vi.mocked(api.sendFromDemand).mockRejectedValue(new ApiError(409, 'QUANTITY_EXCEEDS_OPEN', 'A line sends more than may still be sent on the demand'));
    render('STORE_KEEPER');
    await userEvent.click(await screen.findByRole('button', { name: /Send from demand/ }));
    const dialog = screen.getByRole('dialog', { name: 'Send from REQ-000007' });
    const from = within(dialog).getByRole('combobox', { name: /From/ });
    await waitFor(() => expect(within(from).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(from, MAIN_STORE.name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(await within(dialog).findByText(/The demand changed meanwhile/)).toBeInTheDocument();
    await waitFor(() => expect(api.getDemand).toHaveBeenCalledTimes(2));
  });

  it('Q-047: a line reopened by a cancelled transfer (closed 2, open 4) can be closed again; a fully closed line cannot', async () => {
    const reopened: Requisition = { ...DEMAND, status: 'PARTLY_SENT', lines: [
      demandLine(1, 'item-onion', 'Onion', { requested_quantity: '6.000000', allowed_quantity: '6.000000', sent_quantity: '0.000000',
        closed_quantity: '2.000000', closed: false, close_reason: 'Rest not coming', can_send_quantity: '4.000000', open_quantity: '4.000000' }),
      demandLine(2, 'item-salt', 'Salt', { requested_quantity: '3.000000', allowed_quantity: '3.000000', sent_quantity: '1.000000',
        closed_quantity: '2.000000', closed: true, close_reason: 'Salt finished', can_send_quantity: '0.000000', open_quantity: '0.000000' }),
    ] };
    vi.mocked(api.closeDemandLines).mockResolvedValue(reopened);
    render('MANAGER', reopened);
    await userEvent.click(await screen.findByRole('button', { name: 'Close remainder' }));
    const dialog = screen.getByRole('dialog', { name: 'Close remainder — REQ-000007' });
    expect(within(dialog).getByRole('checkbox', { name: 'Close Onion' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: 'Close Salt' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Close Onion' }));
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Still not coming');
    await userEvent.click(within(dialog).getByRole('button', { name: /Close 1 line/ }));
    await waitFor(() => expect(api.closeDemandLines).toHaveBeenCalledWith('req-7', [{ line_id: 'line-1', reason: 'Still not coming' }]));
  });

  it('close remainder: tick lines, reason required; cancel: reason required', async () => {
    vi.mocked(api.closeDemandLines).mockResolvedValue(DEMAND);
    vi.mocked(api.cancelDemand).mockResolvedValue({ ...DEMAND, status: 'CANCELLED', status_reason: 'Menu changed' });
    render('MANAGER');
    await userEvent.click(await screen.findByRole('button', { name: 'Close remainder' }));
    let dialog = screen.getByRole('dialog', { name: 'Close remainder — REQ-000007' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Close Chicken' }));
    await userEvent.click(within(dialog).getByRole('button', { name: /Close 1 line/ }));
    expect(within(dialog).getByText('Enter a reason.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Kitchen bought it locally');
    await userEvent.click(within(dialog).getByRole('button', { name: /Close 1 line/ }));
    await waitFor(() => expect(api.closeDemandLines).toHaveBeenCalledWith('req-7', [{ line_id: 'line-2', reason: 'Kitchen bought it locally' }]));

    await userEvent.click(await screen.findByRole('button', { name: 'Cancel demand' }));
    dialog = screen.getByRole('dialog', { name: 'Cancel REQ-000007?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel demand' }));
    expect(within(dialog).getByText('Enter a reason.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Menu changed');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel demand' }));
    await waitFor(() => expect(api.cancelDemand).toHaveBeenCalledWith('req-7', 'Menu changed'));
    expect(await screen.findByText('Demand cancelled')).toBeInTheDocument();
  });
});
