import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { balance, LOCATIONS, LOWER, MAIN } from '../../__tests__/fixtures';
import { CHICKEN, GHEE, ITEMS, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { StockTransfersPage } from '../StockTransfersPage';
import type { StockTransfer, StockTransferSummary } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const T = '2026-12-08T07:30:00Z';

function summary(id: string, number: string, status: StockTransferSummary['status'], lines = 2): StockTransferSummary {
  return {
    id,
    transfer_number: number,
    from_location_id: MAIN.id,
    from_location_name: MAIN.name,
    to_location_id: LOWER.id,
    to_location_name: LOWER.name,
    status,
    line_count: lines,
    created_at: T,
    updated_at: status === 'SENT' ? T : '2026-12-08T10:05:00Z',
    // Mahir 4.5 (issuance contract 4.1a).
    created_by_name: 'Asad Ali',
    status_reason: status === 'CANCELLED' ? 'Ghalat department' : null,
    settled_at: status === 'SENT' ? null : '2026-12-08T10:05:00Z',
  };
}

const TRF_3 = summary('trf-3', 'TRF-000003', 'SENT');
const TRF_2 = summary('trf-2', 'TRF-000002', 'RECEIVED');
const TRF_1 = summary('trf-1', 'TRF-000001', 'CANCELLED', 1);
const TRANSFERS = [TRF_3, TRF_2, TRF_1];

function line(id: string, no: number, itemId: string, sent: string, settled: Partial<StockTransfer['lines'][number]> = {}) {
  return {
    id,
    line_no: no,
    item_id: itemId,
    sent_quantity: sent,
    out_movement_id: `mv-out-${id}`,
    received_quantity: null,
    variance_quantity: null,
    variance_reason: null,
    in_movement_id: null,
    return_movement_id: null,
    excess_quantity: null,
    excess_movement_id: null,
    ...settled,
  };
}

const TRF_3_DETAIL: StockTransfer = {
  id: TRF_3.id,
  transfer_number: TRF_3.transfer_number,
  branch_id: 'branch-main',
  from_location_id: MAIN.id,
  to_location_id: LOWER.id,
  status: 'SENT',
  status_reason: null,
  created_at: T,
  updated_at: T,
  lines: [line('tl-rice', 1, RICE.id, '25.000000'), line('tl-chicken', 2, CHICKEN.id, '10.500000')],
};

const TRF_2_DETAIL: StockTransfer = {
  ...TRF_3_DETAIL,
  id: TRF_2.id,
  transfer_number: TRF_2.transfer_number,
  status: 'RECEIVED',
  updated_at: TRF_2.updated_at,
  lines: [
    line('tl-a', 1, RICE.id, '25.000000', { received_quantity: '25.000000', variance_quantity: '0.000000', in_movement_id: 'mv-in-a' }),
    line('tl-b', 2, CHICKEN.id, '10.500000', {
      received_quantity: '9.500000',
      variance_quantity: '1.000000',
      variance_reason: 'Bag torn',
      in_movement_id: 'mv-in-b',
    }),
  ],
};

const NEGATIVE_LINE = {
  line_no: 1,
  item_id: GHEE.id,
  item_code: GHEE.item_code,
  item_name: GHEE.item_name,
  base_uom: 'KG',
  location_id: MAIN.id,
  location_name: 'Main Store',
  current_balance: '3.000000',
  balance_after: '-2.000000',
};
const NEGATIVE_BODY = { error: 'STOCK_WILL_GO_NEGATIVE', message: 'Stock at Main Store will go below zero', lines: [NEGATIVE_LINE] };

const VIEW_ONLY = ['transfer.view', 'location.view', 'item.view'];
const ALL = [...VIEW_ONLY, 'transfer.send', 'transfer.receive', 'transfer.receive_excess', 'transfer.cancel', 'stock.view'];

/**
 * A fake of `GET /api/inventory/transfers` (ADR-0021 batch 2): status, origin
 * and search run "on the server"; the first page carries the counts.
 */
function serveTransfers(all: StockTransferSummary[]) {
  vi.mocked(api.listTransferPage).mockImplementation(async (query = {}) => {
    const term = (query.search ?? '').toLowerCase();
    const rows = all.filter(
      entry =>
        (!query.status || entry.status === query.status) &&
        (!query.origin || (query.origin === 'demand') === Boolean(entry.requisition_number)) &&
        (!term ||
          [entry.transfer_number, entry.from_location_name, entry.to_location_name, entry.requisition_number ?? ''].some(text =>
            text.toLowerCase().includes(term),
          )),
    );
    const counts = { SENT: 0, RECEIVED: 0, CANCELLED: 0, received_today: 1 };
    for (const entry of all) counts[entry.status] += 1;
    return { rows, nextCursor: null, counts: query.summary ? counts : null };
  });
}

function renderPage(permissions: string[] = ALL) {
  return renderWithAuth(<StockTransfersPage />, { route: '/transfers', permissions });
}

async function pickItem(scope: HTMLElement, search: string, name: string) {
  await userEvent.type(within(scope).getByRole('combobox', { name: 'Item' }), search);
  await userEvent.click(await within(scope).findByRole('option', { name: new RegExp(name) }));
}

describe('Stock Transfers (Phase 2F, ADR-0011)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    serveTransfers(TRANSFERS);
    vi.mocked(api.getTransfer).mockImplementation(async id => (id === TRF_2.id ? TRF_2_DETAIL : TRF_3_DETAIL));
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue([
      balance(RICE.id, RICE.item_name, RICE.item_code, 'KG', MAIN, '120.000000'),
      balance(GHEE.id, GHEE.item_name, GHEE.item_code, 'KG', MAIN, '3.000000'),
    ]);
    vi.mocked(itemsApi.getItem).mockImplementation(async id => ITEMS.find(entry => entry.id === id)!);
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

  it('shows the no-access state without transfer.view and requests nothing', () => {
    renderPage(['stock.view', 'location.view', 'item.view']);
    expect(screen.getByText("You don't have access to Stock Transfers")).toBeInTheDocument();
    expect(api.listTransferPage).not.toHaveBeenCalled();
  });

  it('lists transfers with the three backend statuses, tiles and a status filter; view-only has no actions', async () => {
    renderPage(VIEW_ONLY);
    const table = await screen.findByRole('table', { name: 'Stock transfers' });
    expect(within(table).getByTestId('transfer-row-trf-3')).toHaveTextContent('TRF-000003');
    expect(within(table).getByTestId('transfer-row-trf-3')).toHaveTextContent('Raste mein');
    expect(within(table).getByTestId('transfer-row-trf-2')).toHaveTextContent('Mil gaya');
    expect(within(table).getByTestId('transfer-row-trf-1')).toHaveTextContent('Radd');
    const tiles = screen.getByLabelText('Transfers summary');
    expect(tiles).toHaveTextContent('Raste mein1 transfer');
    expect(screen.queryByRole('button', { name: 'Naya transfer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Receive TRF-000003' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel TRF-000003' })).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Halat' }), 'SENT');
    expect(await within(screen.getByRole('region', { name: 'Stock transfers' })).findByText('1 transfer')).toBeInTheDocument();
    expect(screen.queryByTestId('transfer-row-trf-2')).not.toBeInTheDocument();
    expect(api.listTransferPage).toHaveBeenLastCalledWith({ status: 'SENT', limit: 50, summary: true });
  });

  it('shows Receive / Cancel only for in-transit transfers and only with their permission', async () => {
    renderPage([...VIEW_ONLY, 'transfer.receive']);
    await screen.findByRole('table', { name: 'Stock transfers' });
    expect(screen.getByRole('button', { name: 'Receive TRF-000003' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel TRF-000003' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Receive TRF-000002' })).not.toBeInTheDocument();
  });

  it('P1 notifications: /transfers?open=<id> opens that transfer\'s detail, and closing it drops the parameter', async () => {
    const { router } = renderWithAuth(<StockTransfersPage />, { route: '/transfers?open=trf-2', permissions: ALL });
    const dialog = await screen.findByRole('dialog', { name: 'Transfer TRF-000002' });
    await userEvent.click(within(dialog).getAllByRole('button', { name: /close/i })[0]!);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.queryByRole('dialog', { name: 'Transfer TRF-000002' })).not.toBeInTheDocument();
  });

  it('opens a received transfer with its shortage and reason', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'View TRF-000002' }));
    const dialog = screen.getByRole('dialog', { name: 'Transfer TRF-000002' });
    const lines = await within(dialog).findByRole('table', { name: 'Transfer lines' });
    await waitFor(() => expect(within(lines).getByText('Chicken')).toBeInTheDocument());
    expect(within(lines).getByText('−1 kg')).toBeInTheDocument();
    expect(within(lines).getByText('Bag torn')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Receive' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Cancel transfer' })).not.toBeInTheDocument();
  });

  it('sends a transfer: different locations, base-unit quantities, available hint, exact body', async () => {
    vi.mocked(api.sendTransfer).mockResolvedValue({ ...TRF_3_DETAIL, id: 'trf-4', transfer_number: 'TRF-000004' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    const toOptions = within(within(dialog).getByRole('combobox', { name: 'To (destination)' })).getAllByRole('option');
    expect(toOptions.map(option => option.textContent)).not.toContain('Main Store');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(first, 'rice', 'Basmati Rice');
    expect(await within(first).findByText('120 kg available at Main Store.')).toBeInTheDocument();
    await userEvent.type(within(first).getByLabelText('Quantity (kg)'), '25');
    expect(stockApi.listBalances).toHaveBeenCalledWith({ location_id: MAIN.id });

    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    await waitFor(() => expect(api.sendTransfer).toHaveBeenCalledTimes(1));
    expect(api.sendTransfer).toHaveBeenCalledWith({
      from_location_id: MAIN.id,
      to_location_id: LOWER.id,
      lines: [{ item_id: RICE.id, quantity: '25' }],
    });
    expect(await screen.findByText('TRF-000004 sent')).toBeInTheDocument();
  });

  it('refuses the same item twice and maps 409 NO_STOCK_RECORD to its line in one plain sentence (ADR-0018)', async () => {
    vi.mocked(api.sendTransfer).mockRejectedValue(
      new ApiError(409, 'NO_STOCK_RECORD', 'lines[0]: Enter opening stock for this item at this location first'),
    );
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    await pickItem(within(dialog).getByRole('group', { name: 'Line 1' }), 'chicken', 'Chicken');
    expect(await within(dialog).findByText('No stock entry at Main Store yet.')).toBeInTheDocument();
    await userEvent.type(within(within(dialog).getByRole('group', { name: 'Line 1' })).getByLabelText('Quantity (kg)'), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));
    const second = within(dialog).getByRole('group', { name: 'Line 2' });
    await pickItem(second, 'chicken', 'Chicken');
    await userEvent.type(within(second).getByLabelText('Quantity (kg)'), '1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(within(second).getByText('Chicken is already on line 1 — combine the quantities into one line.')).toBeInTheDocument();
    expect(api.sendTransfer).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove line 2' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    expect(await within(first).findByText('Enter opening stock for this item at Main Store first.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Stock will go below zero' })).not.toBeInTheDocument();
  });

  it('ADR-0018 D-02: a send below zero shows the warning; Go back keeps the form, Save anyway resends with confirmNegative', async () => {
    vi.mocked(api.sendTransfer)
      .mockRejectedValueOnce(new ApiError(409, 'STOCK_WILL_GO_NEGATIVE', 'Stock at Main Store will go below zero', undefined, NEGATIVE_BODY))
      .mockRejectedValueOnce(new ApiError(409, 'STOCK_WILL_GO_NEGATIVE', 'Stock at Main Store will go below zero', undefined, NEGATIVE_BODY))
      .mockResolvedValueOnce({ ...TRF_3_DETAIL, id: 'trf-5', transfer_number: 'TRF-000005' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(first, 'ghee', 'Ghee');
    await userEvent.type(within(first).getByLabelText('Quantity (kg)'), '5');
    expect(await within(first).findByText('More than the 3 kg at Main Store: its balance will go below zero.')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    let warning = await screen.findByRole('dialog', { name: 'Stock will go below zero' });
    expect(within(warning).getByText('Stock at Main Store will go below zero.')).toBeInTheDocument();
    const table = within(warning).getByRole('table', { name: 'Balances below zero' });
    expect(within(table).getByText('Ghee')).toBeInTheDocument();
    expect(within(table).getByText('3 kg')).toBeInTheDocument();
    expect(within(table).getByText('−2 kg')).toHaveClass('text-danger-700');
    await userEvent.click(within(warning).getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog', { name: 'Stock will go below zero' })).not.toBeInTheDocument();
    expect(within(first).getByLabelText('Quantity (kg)')).toHaveValue('5');
    expect(api.sendTransfer).toHaveBeenCalledTimes(1);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    warning = await screen.findByRole('dialog', { name: 'Stock will go below zero' });
    await userEvent.click(within(warning).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.sendTransfer).toHaveBeenCalledTimes(3));
    expect(api.sendTransfer).toHaveBeenLastCalledWith({
      confirmNegative: true,
      from_location_id: MAIN.id,
      to_location_id: LOWER.id,
      lines: [{ item_id: GHEE.id, quantity: '5' }],
    });
    expect(vi.mocked(api.sendTransfer).mock.calls[0]?.[0]).not.toHaveProperty('confirmNegative');
    expect(await screen.findByText('TRF-000005 sent')).toBeInTheDocument();
  });

  it('ADR-0016 D-02: an inactive destination is explained on its field', async () => {
    vi.mocked(api.sendTransfer).mockRejectedValue(new ApiError(409, 'LOCATION_INACTIVE', 'Stock cannot be sent to an inactive location'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(first, 'rice', 'Basmati Rice');
    await userEvent.type(within(first).getByLabelText('Quantity (kg)'), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(
      await within(dialog).findByText('This location is inactive and cannot be used for new records. (409 · LOCATION_INACTIVE)'),
    ).toBeInTheDocument();
    // Only active locations are offered (the inactive Old Store is not).
    const options = within(within(dialog).getByRole('combobox', { name: 'From (source)' })).getAllByRole('option');
    expect(options.map(option => option.textContent)).not.toContain('Old Store');
  });

  it('ADR-0016 D-03: Sent read-only, Received pre-filled, Difference computed, Reason required when not 0', async () => {
    vi.mocked(api.receiveTransfer).mockResolvedValue({ ...TRF_2_DETAIL, id: TRF_3.id, transfer_number: TRF_3.transfer_number });
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const rice = await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    const chicken = within(dialog).getByRole('listitem', { name: 'Line 2: Chicken' });
    await waitFor(() => expect(within(rice).getByLabelText('Sent (kg)')).toHaveValue('25'));
    expect(within(rice).getByLabelText('Sent (kg)')).toHaveAttribute('readonly');
    expect(within(rice).getByLabelText('Received (kg)')).toHaveValue('25');
    expect(within(chicken).getByLabelText('Received (kg)')).toHaveValue('10.5');
    expect(within(rice).getByRole('status', { name: 'Difference for Basmati Rice' })).toHaveTextContent('0');
    expect(within(rice).getByLabelText('Reason')).toBeDisabled();

    await userEvent.clear(within(chicken).getByLabelText('Received (kg)'));
    await userEvent.type(within(chicken).getByLabelText('Received (kg)'), '8.5');
    expect(within(chicken).getByRole('status', { name: 'Difference for Chicken' })).toHaveTextContent('−2 kg');
    expect(within(chicken).getByLabelText('Reason')).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    expect(within(chicken).getByText('A reason is required when the difference is not 0.')).toBeInTheDocument();
    expect(api.receiveTransfer).not.toHaveBeenCalled();

    await userEvent.type(within(chicken).getByLabelText('Reason'), '  Bag torn ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    await waitFor(() => expect(api.receiveTransfer).toHaveBeenCalledTimes(1));
    expect(api.receiveTransfer).toHaveBeenCalledWith(TRF_3.id, {
      lines: [
        { line_id: 'tl-rice', received_quantity: '25' },
        { line_id: 'tl-chicken', received_quantity: '8.5', variance_reason: 'Bag torn' },
      ],
    });
    expect(await screen.findByText('TRF-000003 received')).toBeInTheDocument();
  });

  it('ADR-0018: more than sent shows a positive Difference, needs a reason, and confirms a minus source before saving', async () => {
    const receiveWarning = { lines: [{ ...NEGATIVE_LINE, item_id: RICE.id, item_name: RICE.item_name, item_code: RICE.item_code, current_balance: '0.000000', balance_after: '-1.000000' }] };
    vi.mocked(api.receiveTransfer)
      .mockRejectedValueOnce(new ApiError(409, 'STOCK_WILL_GO_NEGATIVE', 'Stock at Main Store will go below zero', undefined, receiveWarning))
      .mockResolvedValueOnce({
        ...TRF_3_DETAIL,
        status: 'RECEIVED',
        lines: [
          line('tl-rice', 1, RICE.id, '25.000000', { received_quantity: '26.000000', variance_quantity: '0.000000', variance_reason: 'One extra bag', excess_quantity: '1.000000', excess_movement_id: 'mv-ex' }),
          line('tl-chicken', 2, CHICKEN.id, '10.500000', { received_quantity: '10.500000', variance_quantity: '0.000000' }),
        ],
      });
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const rice = await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    await userEvent.clear(within(rice).getByLabelText('Received (kg)'));
    await userEvent.type(within(rice).getByLabelText('Received (kg)'), '26');
    expect(within(rice).getByRole('status', { name: 'Difference for Basmati Rice' })).toHaveTextContent('+1 kg');
    expect(within(rice).getByText(/Extra of 1 kg — taken out of Main Store; its balance may go below zero/)).toBeInTheDocument();
    expect(within(rice).queryByText(/cannot be received yet/)).not.toBeInTheDocument();
    const save = within(dialog).getByRole('button', { name: 'Receive transfer' });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(within(rice).getByText('A reason is required when the difference is not 0.')).toBeInTheDocument();
    expect(api.receiveTransfer).not.toHaveBeenCalled();

    await userEvent.type(within(rice).getByLabelText('Reason'), 'One extra bag');
    await userEvent.click(save);
    const warning = await screen.findByRole('dialog', { name: 'Stock will go below zero' });
    expect(within(warning).getByText('Stock at Main Store will go below zero.')).toBeInTheDocument();
    expect(within(warning).getByText('−1 kg')).toBeInTheDocument();
    await userEvent.click(within(warning).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.receiveTransfer).toHaveBeenCalledTimes(2));
    expect(api.receiveTransfer).toHaveBeenLastCalledWith(TRF_3.id, {
      confirmNegative: true,
      lines: [
        { line_id: 'tl-rice', received_quantity: '26', variance_reason: 'One extra bag' },
        { line_id: 'tl-chicken', received_quantity: '10.5' },
      ],
    });
    expect(await screen.findByText('TRF-000003 received')).toBeInTheDocument();
    expect(screen.getByText(/1 line extra/)).toBeInTheDocument();
  });

  it('without transfer.receive_excess the Received field is capped at Sent, with a hint; nothing is sent', async () => {
    renderPage(ALL.filter(code => code !== 'transfer.receive_excess'));
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const rice = await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    expect(within(rice).getByText('At most the sent quantity.')).toBeInTheDocument();
    await userEvent.clear(within(rice).getByLabelText('Received (kg)'));
    await userEvent.type(within(rice).getByLabelText('Received (kg)'), '26');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    expect(within(rice).getByText('Receiving more than was sent needs a Manager. Enter the quantity sent and report the difference.')).toBeInTheDocument();
    expect(api.receiveTransfer).not.toHaveBeenCalled();
  });

  it('maps a server 403 EXCESS_NOT_ALLOWED to a plain message', async () => {
    vi.mocked(api.receiveTransfer).mockRejectedValueOnce(new ApiError(403, 'EXCESS_NOT_ALLOWED', 'Receiving more than was sent needs a Manager'));
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Receiving more than was sent needs a Manager. Enter the quantity sent and report the difference.');
  });

  it('a minus-stock warning without balances (caller without stock.view) names the location and the items, no quantities', async () => {
    const hidden = { ...NEGATIVE_LINE } as Record<string, unknown>;
    delete hidden.current_balance;
    delete hidden.balance_after;
    const body = { lines: [{ ...hidden, item_id: RICE.id, item_name: RICE.item_name, item_code: RICE.item_code, will_go_negative: true }] };
    vi.mocked(api.receiveTransfer).mockRejectedValueOnce(new ApiError(409, 'STOCK_WILL_GO_NEGATIVE', 'Stock at Main Store will go below zero', undefined, body));
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const rice = await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    await userEvent.clear(within(rice).getByLabelText('Received (kg)'));
    await userEvent.type(within(rice).getByLabelText('Received (kg)'), '26');
    await userEvent.type(within(rice).getByLabelText('Reason'), 'One extra bag');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    const warning = await screen.findByRole('dialog', { name: 'Stock will go below zero' });
    expect(within(warning).getByText('Stock at Main Store will go below zero for: Basmati Rice.')).toBeInTheDocument();
    expect(within(warning).queryByRole('table', { name: 'Balances below zero' })).not.toBeInTheDocument();
    expect(warning.textContent).not.toMatch(/\d+(\.\d+)?\s*kg/);
    expect(within(warning).getByRole('button', { name: 'Save anyway' })).toBeInTheDocument();
  });

  it('shows an extra on a received transfer as a positive difference', async () => {
    vi.mocked(api.getTransfer).mockResolvedValue({
      ...TRF_2_DETAIL,
      lines: [line('tl-a', 1, RICE.id, '25.000000', { received_quantity: '27.000000', variance_quantity: '0.000000', variance_reason: 'Two extra bags', excess_quantity: '2.000000', excess_movement_id: 'mv-ex', in_movement_id: 'mv-in-a' })],
    });
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'View TRF-000002' }));
    const dialog = screen.getByRole('dialog', { name: 'Transfer TRF-000002' });
    const lines = await within(dialog).findByRole('table', { name: 'Transfer lines' });
    await waitFor(() => expect(within(lines).getByText('+2 kg')).toBeInTheDocument());
    expect(within(lines).getByText('Two extra bags')).toBeInTheDocument();
  });

  it('cancels with a mandatory reason; a transfer already settled elsewhere reads that one transfer again', async () => {
    vi.mocked(api.cancelTransfer)
      .mockRejectedValueOnce(new ApiError(409, 'TRANSFER_STATUS_CONFLICT', 'Transfer TRF-000003 is RECEIVED and cannot be cancelled'))
      .mockResolvedValueOnce({ ...TRF_3_DETAIL, status: 'CANCELLED', status_reason: 'Wrong kitchen' });
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel TRF-000003?' });
    expect(within(dialog).getByText(/The full sent quantity goes back/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel transfer' }));
    expect(within(dialog).getByText('A reason is required.')).toBeInTheDocument();
    expect(api.cancelTransfer).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText('Reason (required)'), ' Wrong kitchen ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel transfer' }));
    expect(await within(dialog).findByText(/Someone else has already received or cancelled it/)).toBeInTheDocument();
    // Live data (design 7.3): one record is read again, never the whole list.
    await waitFor(() => expect(api.getTransfer).toHaveBeenCalledTimes(2));
    expect(api.getTransfer).toHaveBeenLastCalledWith(TRF_3.id);
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel transfer' }));
    await waitFor(() => expect(api.cancelTransfer).toHaveBeenLastCalledWith(TRF_3.id, 'Wrong kitchen'));
    expect(await screen.findByText('TRF-000003 cancelled')).toBeInTheDocument();
  });

  it('opens Receive and Cancel from the detail dialog of an in-transit transfer', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'View TRF-000003' }));
    const detail = screen.getByRole('dialog', { name: 'Transfer TRF-000003' });
    await userEvent.click(await within(detail).findByRole('button', { name: 'Receive' }));
    expect(await screen.findByRole('dialog', { name: 'Receive TRF-000003' })).toBeInTheDocument();
  });
});

describe('Stock Transfers — server pages and row updates (ADR-0021 batch 2)', () => {
  const LABELLED: StockTransfer = {
    ...TRF_3_DETAIL,
    from_location_name: MAIN.name,
    to_location_name: LOWER.name,
    lines: TRF_3_DETAIL.lines.map(entry => ({
      ...entry,
      item_code: entry.item_id === RICE.id ? RICE.item_code : CHICKEN.item_code,
      item_name: entry.item_id === RICE.id ? 'Rice (from the answer)' : 'Chicken (from the answer)',
      base_uom: 'KG',
    })),
  };

  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    serveTransfers(TRANSFERS);
    vi.mocked(api.getTransfer).mockResolvedValue(LABELLED);
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(itemsApi.getItem).mockImplementation(async id => ITEMS.find(entry => entry.id === id)!);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('asks for one page with the tile counts, and shows Load more when the server has more', async () => {
    vi.mocked(api.listTransferPage).mockImplementation(async query =>
      query?.cursor
        ? { rows: [TRF_1], nextCursor: null, counts: null }
        : { rows: [TRF_3, TRF_2], nextCursor: 'c1', counts: { SENT: 1, RECEIVED: 1, CANCELLED: 1 } },
    );
    renderPage(VIEW_ONLY);
    await screen.findByTestId('transfer-row-trf-2');
    expect(api.listTransferPage).toHaveBeenCalledWith({ limit: 50, summary: true });
    expect(screen.getByText('2+ transfers')).toBeInTheDocument();
    expect(screen.getByLabelText('Transfers summary')).toHaveTextContent('Raste mein1 transfer');
    await userEvent.click(screen.getByRole('button', { name: 'Load more transfers' }));
    expect(await screen.findByTestId('transfer-row-trf-1')).toBeInTheDocument();
    expect(api.listTransferPage).toHaveBeenLastCalledWith({ limit: 50, cursor: 'c1' });
    expect(screen.queryByRole('button', { name: 'Load more transfers' })).not.toBeInTheDocument();
  });

  it('the detail uses the names on the lines: no item is read one by one', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'View TRF-000003' }));
    const lines = await within(screen.getByRole('dialog', { name: 'Transfer TRF-000003' })).findByRole('table', { name: 'Transfer lines' });
    expect(within(lines).getByText('Rice (from the answer)')).toBeInTheDocument();
    expect(itemsApi.getItem).not.toHaveBeenCalled();
  });

  it('receive updates its own row and the tiles from the answer, without reading the list again', async () => {
    vi.mocked(api.receiveTransfer).mockResolvedValue({
      ...LABELLED,
      status: 'RECEIVED',
      updated_at: '2026-12-09T09:00:00Z',
      lines: LABELLED.lines.map(entry => ({ ...entry, received_quantity: entry.sent_quantity, variance_quantity: '0.000000' })),
    });
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    await userEvent.click(within(dialog).getByRole('button', { name: /Confirm receipt|Receive/ }));
    expect(await screen.findByText('TRF-000003 received')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('transfer-row-trf-3')).toHaveTextContent('Mil gaya'));
    const tiles = screen.getByLabelText('Transfers summary');
    expect(tiles).toHaveTextContent('Raste mein0 transfers');
    expect(tiles).toHaveTextContent('Aaj mil gaye2 transfers');
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);
  });

  it('a sent transfer is put first and counted in transit, without reading the list again', async () => {
    vi.mocked(stockApi.listBalances).mockResolvedValue([balance(RICE.id, RICE.item_name, RICE.item_code, 'KG', MAIN, '120.000000')]);
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: ITEMS, truncated: false });
    vi.mocked(api.sendTransfer).mockResolvedValue({ ...LABELLED, id: 'trf-4', transfer_number: 'TRF-000004' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(first, 'Bas', RICE.item_name);
    await userEvent.type(within(first).getByRole('textbox', { name: /Quantity/ }), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    expect(await screen.findByText('TRF-000004 sent')).toBeInTheDocument();
    const rows = within(screen.getByRole('table', { name: 'Stock transfers' })).getAllByTestId(/^transfer-row-/);
    expect(rows[0]).toHaveAttribute('data-testid', 'transfer-row-trf-4');
    expect(screen.getByLabelText('Transfers summary')).toHaveTextContent('Raste mein2 transfers');
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);
  });
});

describe('Stock Transfers — kitchen demand and approval items (ADR-0019 S2)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    serveTransfers([{ ...TRF_3, requisition_number: 'REQ-000007' }, TRF_2, TRF_1]);
    vi.mocked(api.getTransfer).mockImplementation(async id => (id === TRF_2.id ? TRF_2_DETAIL : TRF_3_DETAIL));
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);
    vi.mocked(itemsApi.getItem).mockImplementation(async id => {
      const found = ITEMS.find(entry => entry.id === id)!;
      return id === CHICKEN.id ? { ...found, needs_kitchen_approval: true } : found;
    });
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

  it('shows the demand a transfer was sent from', async () => {
    renderPage();
    const row = await screen.findByTestId('transfer-row-trf-3');
    expect(within(row).getByText('REQ-000007')).toBeInTheDocument();
    expect(within(screen.getByTestId('transfer-row-trf-2')).getByText('—', { selector: 'td' })).toBeInTheDocument();
  });

  it('filters by demand (from a demand / direct) and finds a transfer by its demand number', async () => {
    renderPage();
    await screen.findByTestId('transfer-row-trf-3');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Demand' }), 'demand');
    expect(await within(screen.getByRole('region', { name: 'Stock transfers' })).findByText('1 transfer')).toBeInTheDocument();
    expect(screen.queryByTestId('transfer-row-trf-2')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Demand' }), 'direct');
    expect(await within(screen.getByRole('region', { name: 'Stock transfers' })).findByText('2 transfers')).toBeInTheDocument();
    expect(screen.queryByTestId('transfer-row-trf-3')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Demand' }), 'all');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search transfers' }), 'req-000007');
    expect(await within(screen.getByRole('region', { name: 'Stock transfers' })).findByText('1 transfer')).toBeInTheDocument();
    expect(screen.getByTestId('transfer-row-trf-3')).toBeInTheDocument();
    expect(api.listTransferPage).toHaveBeenLastCalledWith({ search: 'req-000007', limit: 50, summary: true });
  });

  it('a direct send of an approval item to a kitchen shows APPROVAL_REQUIRED with a link to create a demand', async () => {
    vi.mocked(api.sendTransfer).mockRejectedValue(new ApiError(409, 'APPROVAL_REQUIRED', 'Chicken needs approval', undefined, {
      lines: [{ line_no: 1, item_id: CHICKEN.id, item_code: CHICKEN.item_code, item_name: CHICKEN.item_name }],
    }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Naya transfer' }));
    const dialog = screen.getByRole('dialog', { name: 'Send transfer' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'From (source)' }), MAIN.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'To (destination)' }), LOWER.id);
    const first = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(first, 'chi', 'Chicken');
    await userEvent.type(within(first).getByLabelText('Quantity (kg)'), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send transfer' }));
    const alert = await within(dialog).findByText(/Chicken needs approval before it can be sent to a kitchen/);
    expect(alert).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Create a demand' })).toHaveAttribute('href', '/stock/demands');
  });

  it('receiving more than was sent of an approval item into a kitchen is refused inline, for everyone', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const chicken = await within(dialog).findByRole('listitem', { name: 'Line 2: Chicken' });
    await userEvent.clear(within(chicken).getByLabelText('Received (kg)'));
    await userEvent.type(within(chicken).getByLabelText('Received (kg)'), '11');
    await userEvent.type(within(chicken).getByLabelText('Reason'), 'Extra pack');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    expect(await within(chicken).findByText(/needs approval for a kitchen: no more than was sent/)).toBeInTheDocument();
    expect(api.receiveTransfer).not.toHaveBeenCalled();
  });

  it('maps a server 409 EXCESS_NOT_ALLOWED_APPROVAL_ITEM to the same message', async () => {
    vi.mocked(itemsApi.getItem).mockImplementation(async id => ITEMS.find(entry => entry.id === id)!);
    vi.mocked(api.receiveTransfer).mockRejectedValue(new ApiError(409, 'EXCESS_NOT_ALLOWED_APPROVAL_ITEM', 'x'));
    renderPage();
    await screen.findByRole('table', { name: 'Stock transfers' });
    await userEvent.click(screen.getByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    const rice = await within(dialog).findByRole('listitem', { name: 'Line 1: Basmati Rice' });
    await userEvent.clear(within(rice).getByLabelText('Received (kg)'));
    await userEvent.type(within(rice).getByLabelText('Received (kg)'), '26');
    await userEvent.type(within(rice).getByLabelText('Reason'), 'Extra bag');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Receive transfer' }));
    expect(await within(dialog).findByText(/needs approval for a kitchen: no more than was sent.*409 · EXCESS_NOT_ALLOWED_APPROVAL_ITEM/)).toBeInTheDocument();
  });
});
