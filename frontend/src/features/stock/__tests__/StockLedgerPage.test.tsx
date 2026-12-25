import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { stubMatchMedia } from '../../../test/media';
import * as adjustmentApi from '../adjustments/api';
import { OPEN_REASONS, posted, line as adjustmentLine, pending as pendingDocument, R_COUNT_DOWN, R_OTHER, R_RETURNED } from '../adjustments/__tests__/fixtures';
import * as stockApi from '../api';
import { StockLedgerPage } from '../ledger/StockLedgerPage';
import type { MovementType, StockQuery } from '../types';
import {
  BALANCES,
  CHICKEN_F1,
  FREEZER_1,
  LOCATIONS,
  LOWER,
  MAIN,
  OIL_LOWER,
  OIL_MAIN,
  movement,
  movementPage,
  renderWithProviders,
} from './fixtures';
import type { Role } from '../../../lib/auth-types';

vi.mock('../api');
vi.mock('../adjustments/api');
// Mahir 4.6: the Adjust dialog reads the reasons when it opens.
beforeEach(() => {
  vi.mocked(adjustmentApi.listAdjustmentReasons).mockResolvedValue(OPEN_REASONS);
});

const MOVEMENTS = [
  movement('m1', 'item-oil', LOWER, 'TRANSFER_IN', '10.000000', null, '2026-10-03T05:12:00Z'),
  movement('m2', 'item-oil', MAIN, 'TRANSFER_OUT', '-10.000000', null, '2026-10-03T05:05:00Z'),
  movement('m3', 'item-oil', MAIN, 'RECEIPT', '32.000000', null, '2026-09-27T09:05:00Z'),
  movement('m4', 'item-oil', MAIN, 'ADJUSTMENT', '-2.500000', 'Spilled tin', '2026-09-26T13:40:00Z'),
  movement('m5', 'item-oil', MAIN, 'OPENING', '52.500000', null, '2026-09-26T04:00:00Z'),
  movement('m6', 'item-chicken', FREEZER_1, 'TRANSFER_RETURN', '1.000000', null, '2026-09-25T04:00:00Z'),
];

// Mahir 4.6: m4 was written by an adjustment document; its row names the document beside the reason.
MOVEMENTS[3]!.adjustment = { id: 'a31', number: 'ADJ-000031', reason_name: 'Doosri wajah', note: 'Spilled tin' };

function filterBy<T extends { item_id: string; location_id: string }>(rows: T[], query: StockQuery = {}) {
  return rows.filter(
    row => (!query.item_id || row.item_id === query.item_id) && (!query.location_id || row.location_id === query.location_id),
  );
}

function renderPage(now?: Date, role: Role = 'OWNER') {
  return renderWithProviders(<StockLedgerPage now={now} />, role);
}

describe('StockLedgerPage (UI-STOCK-002, desktop)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(MOVEMENTS, query));
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('opens on Balances, grouped by location in tree order with the parent path; zero balances hidden by default (G1)', async () => {
    renderPage();
    expect(await screen.findByRole('tab', { name: 'Balances' })).toHaveAttribute('aria-selected', 'true');
    await screen.findByRole('table');
    // Location group rows: icon, name/path, type badge, "N items" (freezers indented under their store).
    const groups = screen.getAllByTestId('balance-group');
    expect(groups.map(group => group.textContent)).toEqual([
      'Lower KitchenKitchen1 item',
      'Main StoreStore2 items',
      'Main Store › Freezer 1Freezer1 item',
    ]);
    expect(within(groups[2]!).getByText('Freezer').className).toContain('bg-info-50');
    expect(within(groups[2]!).getByText('Main Store › Freezer 1').parentElement).toHaveClass('pl-6');
    expect(within(groups[1]!).getByText('Main Store').parentElement).not.toHaveClass('pl-6');
    expect(screen.queryByText('Sugar')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Hide zero balances' })).toBeChecked();
    expect(screen.getByText(/4 balances shown · 1 zero balance hidden\./)).toBeInTheDocument();
    expect(screen.getByText(/quantity only — no value or cost \(ADR-0008\)/i)).toBeInTheDocument();
    // Unit label after the number (LITER → "L", KG → "kg").
    expect(screen.getAllByText('L')).toHaveLength(2);
    expect(screen.getByText('38.5')).toBeInTheDocument();
    expect(screen.getByText('38.5').nextElementSibling).toHaveTextContent('kg');
  });

  it('shows zero balances when unticked and filters by item name or code on the client', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Hide zero balances' }));
    expect(screen.getByText('Sugar')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search item name or code' }), 'ch-0');
    expect(screen.getByText('Chicken Breast')).toBeInTheDocument();
    expect(screen.queryByText('Basmati Rice')).not.toBeInTheDocument();
    expect(stockApi.listBalances).toHaveBeenCalledTimes(1);
  });

  it('uses the server location filter (location_id)', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
    expect(stockApi.listBalances).toHaveBeenLastCalledWith({ location_id: MAIN.id });
    await waitFor(() => expect(screen.queryByText('Chicken Breast')).not.toBeInTheDocument());
    expect(screen.getByText('Basmati Rice')).toBeInTheDocument();
    const options = within(screen.getByRole('combobox', { name: 'Location' })).getAllByRole('option');
    expect(options.map(option => option.textContent)).toContain('Main Store › Freezer 1');
    expect(options.map(option => option.textContent)).toContain('Old Store (inactive)');
  });

  it('enables Opening stock now that the item search exists — no "not available" explanation (G4, G-1 closed)', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: 'Opening stock' });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/not available yet/i)).not.toBeInTheDocument();
  });

  it('History opens Movements for that item across all locations, as in the G2 frame', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
    await userEvent.click(await screen.findByRole('button', { name: 'History of Cooking Oil at Main Store' }));

    expect(screen.getByRole('tab', { name: 'Movements' })).toHaveAttribute('aria-selected', 'true');
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ item_id: 'item-oil' });
    expect(await screen.findByText('Cooking Oil (CO-001)')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Location' })).toHaveValue('');
    expect(await screen.findByText('Balance now: 86.5 L (2 locations)')).toBeInTheDocument();

    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'Item' })).not.toBeInTheDocument();
    // Movement rows only (day group rows are separate, see the day-grouping test).
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .filter(row => row.getAttribute('data-testid') !== 'movement-day');
    expect(rows).toHaveLength(5);
    expect(within(rows[0]!).getByText('10:12')).toHaveAttribute('title', '03 Oct 2026, 10:12');
    expect(within(rows[0]!).getByText('Transfer in')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Lower Kitchen')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('\u221210')).toHaveClass('text-danger-700');
    expect(within(rows[2]!).getByText('+32')).toHaveClass('text-success-700');
    expect(within(rows[3]!).getByText('Spilled tin')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('ADJ-000031')).toBeInTheDocument();
    expect(rows[2]).not.toHaveTextContent('ADJ-');
    expect(within(rows[4]!).getByText('Opening')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ item_id: 'item-oil', location_id: MAIN.id });
    expect(await screen.findByText('Balance now: 72 L (1 location)')).toBeInTheDocument();
  });

  it('without an item filter shows every movement with an Item column; the chip can be cleared', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'History of Chicken Breast at Main Store › Freezer 1' }));
    await screen.findByText('Chicken Breast (CH-003)');
    await userEvent.click(screen.getByRole('button', { name: 'Clear item filter' }));
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({});

    const table = await screen.findByRole('table');
    await within(table).findByText('Transfer return');
    expect(within(table).getByRole('columnheader', { name: 'Item' })).toBeInTheDocument();
    expect(within(table).getAllByText('Cooking Oil')).toHaveLength(5);
    expect(within(table).getAllByText('CO-001')).toHaveLength(5);
    expect(within(table).getByText('Main Store › Freezer 1')).toBeInTheDocument();
    expect(screen.queryByText(/balance now/i)).not.toBeInTheDocument();
  });

  it('supports arrow keys between the tabs', async () => {
    renderPage();
    const balancesTab = await screen.findByRole('tab', { name: 'Balances' });
    balancesTab.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Movements' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', screen.getByRole('tab', { name: 'Movements' }).id);
  });

  it('shows the empty state when no stock exists at all (G6)', async () => {
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('No stock in the ledger yet')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Opening stock' })).toBeEnabled();
    // What to do next: add opening stock (opens the dialog) or manage locations.
    expect(screen.getByRole('link', { name: 'Manage locations' })).toHaveAttribute('href', '/stock/locations');
    await userEvent.click(screen.getByRole('button', { name: 'Add opening stock' }));
    expect(screen.getByRole('dialog', { name: 'Opening stock' })).toBeInTheDocument();
  });

  it('shows the access-denied state for other roles, and a 401 read as "not signed in"', async () => {
    const { unmount } = renderPage(undefined, 'STORE_KEEPER');
    expect(screen.getByText("You don't have access to the Stock Ledger")).toBeInTheDocument();
    expect(stockApi.listLocations).not.toHaveBeenCalled();
    unmount();

    window.localStorage.clear();
    vi.mocked(stockApi.listLocations).mockRejectedValue(new ApiError(401, 'UNAUTHENTICATED', 'x'));
    renderPage();
    expect(await screen.findByText(/not signed in — your session has ended/i)).toBeInTheDocument();
  });

  it('shows a balances read error with Try again that re-reads', async () => {
    vi.mocked(stockApi.listBalances).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
    renderPage();
    expect(await screen.findByText('Operation failed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});

/** The one-line document the dialog's save answers with (Mahir 4.6). */
const oilDocument = (direction: 'DOWN' | 'UP', quantity: string, balanceAfter: string) =>
  posted({
    id: 'a31', number: 'ADJ-000031', location: { id: MAIN.id, name: MAIN.name },
    lines: [adjustmentLine({ item: { id: 'item-oil', code: 'CO-001', name: 'Cooking Oil' }, unit: 'LITER', direction, quantity, quantity_base: quantity, balance_after: balanceAfter })],
  });

describe('Adjust stock dialog (G3 / G5; Mahir 4.6 reason picker)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(MOVEMENTS, query));
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function openAdjust(name = 'Adjust Cooking Oil at Main Store') {
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name }));
    return screen.getByRole('dialog', { name: 'Adjust stock' });
  }

  it('summarises the row and previews the balance after saving with exact decimals', async () => {
    const dialog = await openAdjust();
    expect(within(dialog).getByText('Cooking Oil · CO-001')).toBeInTheDocument();
    expect(within(dialog).getByText('72 L', { selector: 'dd' })).toBeInTheDocument();
    const preview = within(dialog).getByTestId('adjust-preview');
    expect(preview).toHaveTextContent('72 L—');
    // Owner decision 2026-10-08: display label in the dialog, never the stored code.
    expect(dialog).not.toHaveTextContent('LITER');

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '2.5');
    expect(preview).toHaveTextContent('72 L69.5 L');
    expect(preview).toHaveClass('bg-canvas-sunken');

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Zyada karein' }));
    expect(preview).toHaveTextContent('74.5 L');

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await userEvent.clear(within(dialog).getByLabelText('Miqdar (L)'));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '80');
    expect(preview).toHaveTextContent('−8 L');
    expect(preview).toHaveClass('bg-danger-50');
  });

  it('offers only the open reasons of the chosen direction, and drops a reason of the other direction', async () => {
    const dialog = await openAdjust();
    const reason = within(dialog).getByLabelText('Wajah');
    // No free text any more, and no reason before the direction.
    expect(within(dialog).queryByLabelText('Reason (required)')).toBeNull();
    expect(reason).toBeDisabled();

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await waitFor(() => expect(reason).toBeEnabled());
    const names = () => within(reason).getAllByRole('option').map(option => option.textContent);
    expect(names()).toEqual(['Chunein…', 'Ginti mein kam nikla', 'Staff ka khana', 'Doosri wajah']);
    await userEvent.selectOptions(reason, R_COUNT_DOWN.id);

    await userEvent.click(within(dialog).getByRole('radio', { name: 'Zyada karein' }));
    expect(names()).toEqual(['Chunein…', 'Wapas aaya', 'Purana maal mil gaya', 'Doosri wajah']);
    expect(reason).toHaveValue('');
    // A reason of both directions is kept.
    await userEvent.selectOptions(reason, R_OTHER.id);
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    expect(reason).toHaveValue(R_OTHER.id);
  });

  it('validates on the client: direction, quantity shape, reason required, note required where the reason says so', async () => {
    const dialog = await openAdjust();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Kam ya zyada chunein.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter a quantity.')).toBeInTheDocument();
    expect(within(dialog).getByText('Wajah chunein.')).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '1.1234567');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText(/up to 6 decimals, e\.g\. 2\.5/)).toBeInTheDocument();

    await userEvent.clear(within(dialog).getByLabelText('Miqdar (L)'));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Quantity must be above zero.')).toBeInTheDocument();

    await userEvent.clear(within(dialog).getByLabelText('Miqdar (L)'));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '1');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    expect(within(dialog).getByLabelText('Note (marzi)')).toBeInTheDocument();
    await userEvent.selectOptions(within(dialog).getByLabelText('Wajah'), R_OTHER.id);
    const note = within(dialog).getByLabelText('Note ("Doosri wajah" par lazmi)');
    await userEvent.type(note, '   ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Note is required (1 to 500 characters).')).toBeInTheDocument();

    await userEvent.clear(note);
    await userEvent.click(note);
    await userEvent.paste('x'.repeat(501));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Note: 1 to 500 characters.')).toBeInTheDocument();
    expect(adjustmentApi.createAdjustment).not.toHaveBeenCalled();
  });

  it('writes a one-line document (direction, quantity, reason id, trimmed note; no note key when empty), then updates only that row and confirms (no reload)', async () => {
    // Someone else added 1.5 L meanwhile: the server's balance after the save is 71, not 72 − 2.5.
    vi.mocked(adjustmentApi.createAdjustment).mockResolvedValue(oilDocument('DOWN', '2.500000', '71.000000'));
    const dialog = await openAdjust();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), ' 2.5 ');
    await userEvent.selectOptions(within(dialog).getByLabelText('Wajah'), R_COUNT_DOWN.id);
    await userEvent.type(within(dialog).getByLabelText('Note (marzi)'), '  Spilled tin  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));

    expect(adjustmentApi.createAdjustment).toHaveBeenCalledWith(
      { location_id: MAIN.id, lines: [{ item_id: 'item-oil', direction: 'DOWN', quantity: '2.5', reason_id: R_COUNT_DOWN.id, note: 'Spilled tin' }] },
      expect.stringMatching(/^[A-Za-z0-9_-]{1,128}$/),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Success feedback is a toast (Figma R5): what happened + record and change, no codes.
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('Adjustment saved');
    expect(toast).toHaveTextContent('ADJ-000031 · Cooking Oil · Main Store · 72 → 71 L');
    // ADR-0021 D-01.1: the row shows the server's balance after the save (other users' movements
    // included), not "old + delta"; the list is not read again.
    const row = screen.getByRole('button', { name: 'Adjust Cooking Oil at Main Store' }).closest('tr')!;
    expect(within(row).getByText('71')).toBeInTheDocument();
    expect(within(row).queryByText('69.5')).not.toBeInTheDocument();
    expect(stockApi.listBalances).toHaveBeenCalledTimes(1);
  });

  it('an empty note is not sent; a posted answer without balance_after (no stock.view figure) still confirms and leaves the row alone', async () => {
    const answer = oilDocument('UP', '1.000000', '73.000000');
    delete answer.lines[0]!.balance_after;
    vi.mocked(adjustmentApi.createAdjustment).mockResolvedValue(answer);
    const dialog = await openAdjust();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Zyada karein' }));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '1');
    await userEvent.selectOptions(within(dialog).getByLabelText('Wajah'), R_RETURNED.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(vi.mocked(adjustmentApi.createAdjustment).mock.calls[0]![0].lines[0]).toEqual({ item_id: 'item-oil', direction: 'UP', quantity: '1', reason_id: R_RETURNED.id });
    expect(screen.getByRole('status')).toHaveTextContent('ADJ-000031 · Cooking Oil · Main Store · + zyada 1 L');
    const row = screen.getByRole('button', { name: 'Adjust Cooking Oil at Main Store' }).closest('tr')!;
    expect(within(row).getByText('72')).toBeInTheDocument();
  });

  it('a document that waits for approval (D-4) says so and does not change the balance', async () => {
    vi.mocked(adjustmentApi.createAdjustment).mockResolvedValue(pendingDocument({ number: 'ADJ-000032' }));
    const dialog = await openAdjust();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await userEvent.type(within(dialog).getByLabelText('Miqdar (L)'), '2');
    await userEvent.selectOptions(within(dialog).getByLabelText('Wajah'), R_COUNT_DOWN.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('ADJ-000032 likh diya');
    expect(toast).toHaveTextContent('Owner ya Manager ki OK ke baad stock badlega.');
    const row = screen.getByRole('button', { name: 'Adjust Cooking Oil at Main Store' }).closest('tr')!;
    expect(within(row).getByText('72')).toBeInTheDocument();
  });

  async function fillValid(dialog: HTMLElement, unit = 'L') {
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await userEvent.type(within(dialog).getByLabelText(`Miqdar (${unit})`), '80');
    await userEvent.selectOptions(within(dialog).getByLabelText('Wajah'), R_COUNT_DOWN.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
  }

  it('shows 409 NEGATIVE_BALANCE inline under the quantity (G5); a Retry of the same body keeps its Idempotency-Key', async () => {
    vi.mocked(adjustmentApi.createAdjustment).mockRejectedValue(new ApiError(409, 'NEGATIVE_BALANCE', 'x'));
    const dialog = await openAdjust();
    await fillValid(dialog);
    expect(
      await within(dialog).findByText(
        'Not enough stock: Main Store has 72 L of Cooking Oil. A balance cannot go below zero. (409 · NEGATIVE_BALANCE)',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Miqdar (L)')).toHaveAttribute('aria-invalid', 'true');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(adjustmentApi.createAdjustment).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(adjustmentApi.createAdjustment).mock.calls;
    expect(second![1]).toBe(first![1]);
  });

  it.each([
    ['LOCATION_INACTIVE', /Main Store is inactive — stock cannot be recorded there\. \(409 · LOCATION_INACTIVE\)/],
    ['ITEM_INACTIVE', /Cooking Oil is inactive — stock cannot be recorded for it\. \(409 · ITEM_INACTIVE\)/],
    ['OPENING_REQUIRED', /Record opening stock or a receipt for this item here before adjusting it\. \(409 · OPENING_REQUIRED\)/],
    ['ADJUSTMENT_REASON_CLOSED', /was closed \(band\)\. Choose another reason\. \(409 · ADJUSTMENT_REASON_CLOSED\)/],
    ['NOT_FOUND', /no longer exists — refresh the page/],
  ])('shows %s as a form-level message', async (code, text) => {
    vi.mocked(adjustmentApi.createAdjustment).mockRejectedValue(new ApiError(code === 'NOT_FOUND' ? 404 : 409, code, 'x'));
    const dialog = await openAdjust();
    await fillValid(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
  });

  it('maps a 400 VALIDATION_ERROR of the line to its field', async () => {
    vi.mocked(adjustmentApi.createAdjustment).mockRejectedValue(
      new ApiError(400, 'VALIDATION_ERROR', 'The request was invalid.', [{ path: ['lines', 0, 'note'], message: 'Too long' }]),
    );
    const dialog = await openAdjust('Adjust Chicken Breast at Main Store › Freezer 1');
    expect(within(dialog).getByText('Main Store › Freezer 1')).toBeInTheDocument();
    await fillValid(dialog, 'kg');
    expect(await within(dialog).findByText('Too long')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Note (marzi)')).toHaveAttribute('aria-invalid', 'true');
    expect(CHICKEN_F1.location_id).toBe(FREEZER_1.id);
  });

  it('a failed read of the reasons is shown with Retry, and nothing can be saved meanwhile', async () => {
    vi.mocked(adjustmentApi.listAdjustmentReasons).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
    const dialog = await openAdjust();
    expect(await within(dialog).findByText(/Operation failed/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Wajah')).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Kam karein' }));
    await waitFor(() => expect(within(dialog).getByLabelText('Wajah')).toBeEnabled());
  });
});

describe('StockLedgerPage (UI-STOCK-002, mobile G7)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: false });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(MOVEMENTS, query));
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows balance cards with History / Adjust in a ⋮ menu, and movements as cards', async () => {
    renderPage();
    const menuButton = await screen.findByRole('button', { name: 'Actions for Cooking Oil at Lower Kitchen' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Opening stock' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Main Store › Freezer 1' })).toBeInTheDocument();

    await userEvent.click(menuButton);
    await userEvent.click(screen.getByRole('menuitem', { name: 'History' }));
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ item_id: OIL_LOWER.item_id });
    // Scoped to the cards: the "All types" select also lists "Transfer in".
    const cards = await screen.findAllByRole('listitem');
    expect(within(cards[0]!).getByText('Transfer in')).toBeInTheDocument();
    expect(screen.getByText('+10')).toBeInTheDocument();
    expect(OIL_MAIN.location_id).toBe(MAIN.id);
  });

  it('applies the movements search and type filter to the cards too (UI-REFRESH-001-FIGMA-ALIGN)', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    expect(await screen.findAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByText(/^Showing 6 movements, newest first/)).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search item name or code' }), 'oil');
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(5));
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ search: 'oil' });

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Movement type' }), 'RECEIPT');
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    const cards = screen.getAllByRole('listitem');
    expect(within(cards[0]!).getByText('Receipt')).toBeInTheDocument();
    expect(within(cards[0]!).getByText('+32')).toBeInTheDocument();
    expect(screen.getByText(/^Showing 1 movement, newest first/)).toBeInTheDocument();
  });
});

describe('Stock Ledger — Direction A refresh (UI-REFRESH-001)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(MOVEMENTS, query));
    vi.mocked(stockApi.countTransfersInTransit).mockResolvedValue(2);
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function tile(label: string) {
    const summary = screen.getByLabelText('Stock summary');
    return within(summary).getByText(label).parentElement!;
  }

  it('shows the page intro and summary tiles computed from the loaded data', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.getByRole('heading', { name: 'Balances by location' })).toBeInTheDocument();
    expect(screen.getByText(/Current quantity of every item at every store, kitchen and freezer/)).toBeInTheDocument();
    // 3 distinct items above zero (Cooking Oil counts once) at 3 locations; Sugar is the zero balance.
    expect(tile('Items in stock')).toHaveTextContent('Items in stock3across 3 locations');
    // Active locations only: Main Store, Freezer 1, Freezer 2, Lower Kitchen.
    expect(tile('Locations')).toHaveTextContent('Locations41 store · 1 kitchen · 2 freezers');
    expect(tile('Zero balances')).toHaveTextContent('Zero balances1hidden by filter');
    await waitFor(() =>
      expect(tile('Transfers in transit')).toHaveTextContent('Transfers in transit2not counted until received'),
    );
        expect(stockApi.countTransfersInTransit).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Hide zero balances' }));
    expect(tile('Zero balances')).toHaveTextContent('Zero balances1shown in the list');
    expect(screen.getByText('5 balances')).toBeInTheDocument();
  });

  it('shows "—" for transfers in transit when that read fails, without breaking the page', async () => {
    vi.mocked(stockApi.countTransfersInTransit).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'x'));
    renderPage();
    await screen.findByRole('table');
    await waitFor(() =>
      expect(tile('Transfers in transit')).toHaveTextContent('Transfers in transit—Could not load transfers'),
    );
    expect(screen.getByText('Basmati Rice')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the result count, and the "/" shortcut focuses the balances search', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.getByText('4 balances · 1 zero hidden')).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Search item name or code' });
    expect(search).not.toHaveFocus();
    await userEvent.keyboard('/');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
  });

  it('row actions: History icon button with a "History" tooltip, and an Adjust button', async () => {
    renderPage();
    await screen.findByRole('table');
    const history = screen.getByRole('button', { name: 'History of Basmati Rice at Main Store' });
    expect(history).toHaveAccessibleDescription('History');
    expect(screen.getByRole('button', { name: 'Adjust Basmati Rice at Main Store' })).toHaveTextContent('Adjust');
  });

  it('Compact density puts the item code on the name line; Comfortable stacks it', async () => {
    renderPage();
    await screen.findByRole('table');
    expect(screen.getByText('RC-001').parentElement).toHaveAttribute('data-item-layout', 'stacked');
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByText('RC-001').parentElement).toHaveAttribute('data-item-layout', 'inline');
    expect(screen.getByRole('table')).toHaveAttribute('data-density', 'compact');
  });

  it('required columns cannot be hidden on Balances (Item, Quantity, Actions) or Movements (Item, Quantity)', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    let menu = screen.getByRole('dialog', { name: 'Show columns' });
    for (const name of ['Item', 'Quantity', 'Actions']) {
      expect(within(menu).getByRole('checkbox', { name: `${name} (required, cannot be hidden)` })).toBeDisabled();
    }
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('tab', { name: 'Movements' }));
    const table = await screen.findByRole('table', { name: 'Stock movements' });
    await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    menu = screen.getByRole('dialog', { name: 'Show columns' });
    expect(within(menu).getByRole('checkbox', { name: 'Item (required, cannot be hidden)' })).toBeDisabled();
    expect(within(menu).getByRole('checkbox', { name: 'Quantity (required, cannot be hidden)' })).toBeDisabled();
    const time = within(menu).getByRole('checkbox', { name: /^Time/ });
    expect(time).toBeEnabled();
    await userEvent.click(time);
    expect(within(table).queryByRole('columnheader', { name: 'Time' })).not.toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Item' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Quantity' })).toBeInTheDocument();
  });

  it('groups movements by Asia/Karachi day: Today / Yesterday / older, split at Karachi midnight', async () => {
    const now = new Date('2026-10-07T10:00:00Z'); // 15:00 in Karachi, Wed 07 Oct
    vi.mocked(stockApi.listMovementPage).mockResolvedValue({ nextCursor: null, rows: [
      movement('a', 'item-oil', MAIN, 'ADJUSTMENT', '-2.500000', 'Spilled tin', '2026-10-07T09:32:00Z'), // 14:32 PKT
      movement('b', 'item-oil', MAIN, 'RECEIPT', '1000.000000', null, '2026-10-06T19:00:00Z'), // 00:00 PKT 07 Oct
      movement('c', 'item-oil', MAIN, 'TRANSFER_OUT', '-6.000000', null, '2026-10-06T18:59:00Z'), // 23:59 PKT 06 Oct
      movement('d', 'item-oil', MAIN, 'OPENING', '52.500000', null, '2026-10-05T05:00:00Z'), // 10:00 PKT 05 Oct
    ] });
    renderPage(now);
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('tab', { name: 'Movements' }));
    const table = await screen.findByRole('table', { name: 'Stock movements' });
    await within(table).findByText('14:32');
    const rows = within(table).getAllByRole('row').slice(1);
    const summary = rows.map(row =>
      row.getAttribute('data-testid') === 'movement-day'
        ? `# ${row.textContent}`
        : within(row).getAllByRole('cell')[0]!.textContent,
    );
    expect(summary).toEqual([
      '# Today · Wed 07 Oct 2026',
      '14:32',
      '00:00',
      '# Yesterday · Tue 06 Oct 2026',
      '23:59',
      '# Mon 05 Oct 2026',
      '10:00',
    ]);
    // Thousands separator, and the sign is always shown.
    expect(within(table).getByText('+1,000')).toHaveClass('text-success-700');
  });

  it('shows signed, coloured quantities with the unit after, and type badges with the approved tones', async () => {
    vi.mocked(stockApi.listMovementPage).mockResolvedValue({ nextCursor: null, rows: [
      ...MOVEMENTS,
      movement('m7', 'item-oil', MAIN, 'WRITE_OFF' as MovementType, '-1.000000', null, '2026-09-24T04:00:00Z'),
    ] });
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('tab', { name: 'Movements' }));
    const table = await screen.findByRole('table', { name: 'Stock movements' });
    await within(table).findByText('Transfer return');

    const plus = within(table).getByText('+32');
    expect(plus).toHaveClass('text-success-700');
    expect(plus.nextElementSibling).toHaveTextContent('L');
    expect(within(table).getByText('−2.5')).toHaveClass('text-danger-700');

    const tones: [string, string][] = [
      ['Opening', 'bg-neutral-50'],
      ['Receipt', 'bg-success-50'],
      ['Transfer in', 'bg-info-50'],
      ['Transfer out', 'bg-neutral-50'],
      ['Adjustment', 'bg-warning-50'],
      ['Transfer return', 'bg-neutral-50'],
      ['WRITE_OFF', 'bg-neutral-50'],
    ];
    for (const [label, tone] of tones) {
      expect(within(table).getByText(label)).toHaveClass(tone);
    }
  });

  it('Adjust is a small (440px) dialog with an unsaved-changes guard on Wapas', async () => {
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Adjust Cooking Oil at Main Store' }));
    let dialog = screen.getByRole('dialog', { name: 'Adjust stock' });
    expect(dialog).toHaveAttribute('data-size', 'small');
    expect(dialog).toHaveClass('md:max-w-[440px]');
    // Nothing typed: Wapas closes straight away.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    expect(screen.queryByRole('dialog', { name: 'Adjust stock' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Adjust Cooking Oil at Main Store' }));
    dialog = screen.getByRole('dialog', { name: 'Adjust stock' });
    await userEvent.type(within(dialog).getByLabelText('Note (marzi)'), 'Recount');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    expect(within(dialog).getByText('Discard unsaved changes?')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(within(dialog).getByLabelText('Note (marzi)')).toHaveValue('Recount');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog', { name: 'Adjust stock' })).not.toBeInTheDocument();
    expect(adjustmentApi.createAdjustment).not.toHaveBeenCalled();
  });

  it('shows a loading skeleton while the ledger loads', () => {
    vi.mocked(stockApi.listLocations).mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getAllByTestId('skeleton-row').length).toBeGreaterThan(0);
    expect(screen.getByText('Loading stock ledger…')).toBeInTheDocument();
  });

  it('shows a plain error with "your data is safe", and Try again re-reads', async () => {
    vi.mocked(stockApi.listLocations).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'The server did not answer.'));
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server did not answer.');
    expect(alert).toHaveTextContent('Your data is safe — nothing was changed.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(stockApi.listLocations).toHaveBeenCalledTimes(2);
  });

  it('shows the no-access state without stock.view (Store Keeper default), without any API call', () => {
    renderPage(undefined, 'STORE_KEEPER');
    expect(
      screen.getByText("You don't have permission for this. An Owner can give it to you in Administration → Roles & permissions."),
    ).toBeInTheDocument();
    expect(stockApi.listLocations).not.toHaveBeenCalled();
    expect(stockApi.countTransfersInTransit).not.toHaveBeenCalled();
  });
});

describe('Movements — item search and type filter (UI-REFRESH-001-FIGMA-ALIGN, Figma R6)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(MOVEMENTS, query));
    vi.mocked(stockApi.countTransfersInTransit).mockResolvedValue(0);
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function openMovements() {
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    return screen.findByRole('table', { name: 'Stock movements' });
  }

  function movementRows(table: HTMLElement) {
    return within(table)
      .getAllByRole('row')
      .slice(1)
      .filter(row => row.getAttribute('data-testid') !== 'movement-day');
  }

  it('shows location, search and "All types" filters, and the Figma footer without the G-2 sentence', async () => {
    const table = await openMovements();
    const toolbarControls = [
      screen.getByRole('combobox', { name: 'Location' }),
      screen.getByRole('searchbox', { name: 'Search item name or code' }),
      screen.getByRole('combobox', { name: 'Movement type' }),
    ];
    // Same order as Figma R6: location, search, type.
    expect(toolbarControls[0]!.compareDocumentPosition(toolbarControls[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toolbarControls[1]!.compareDocumentPosition(toolbarControls[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search item name or code' })).toHaveAttribute(
      'placeholder',
      'Search item name or code',
    );

    const typeSelect = screen.getByRole('combobox', { name: 'Movement type' });
    expect(typeSelect).toHaveValue('');
    expect(within(typeSelect).getAllByRole('option').map(option => option.textContent)).toEqual([
      'All types',
      'Opening',
      'Adjustment',
      'Receipt',
      'Transfer out',
      'Transfer in',
      'Transfer return',
      'Transfer extra out',
      'Production made',
      'Production reversed',
      // Mahir 5.4.
      'Used in production',
      'Production reversed (input back)',
      'Sale',
      'Sale taken back',
      // Mahir 5.5.
      'Wastage',
      // Mahir 4.3.
      'Purchase return',
    ]);

    expect(movementRows(table)).toHaveLength(6);
    expect(screen.getByText('6 movements')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Showing 6 movements, newest first · quantities in each item’s base unit · times in Pakistan time (PKT)',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/G-2/)).not.toBeInTheDocument();
    expect(screen.queryByText(/GRN \/ TRF/)).not.toBeInTheDocument();
  });

  it('sends the item search to the server once typing pauses, and shows its answer', async () => {
    const table = await openMovements();
    expect(stockApi.listMovementPage).toHaveBeenCalledTimes(1);
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({});
    const search = screen.getByRole('searchbox', { name: 'Search item name or code' });

    await userEvent.type(search, 'ch-0');
    await waitFor(() => expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ search: 'ch-0' }));
    // One request for the whole word, not one per letter.
    expect(stockApi.listMovementPage).toHaveBeenCalledTimes(2);
    let rows = movementRows(await screen.findByRole('table', { name: 'Stock movements' }));
    await waitFor(() => expect(movementRows(screen.getByRole('table', { name: 'Stock movements' }))).toHaveLength(1));
    rows = movementRows(screen.getByRole('table', { name: 'Stock movements' }));
    expect(within(rows[0]!).getByText('Chicken Breast')).toBeInTheDocument();
    expect(screen.getByText('1 movement')).toBeInTheDocument();
    expect(screen.getByText(/^Showing 1 movement, newest first/)).toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, 'COOKING');
    await waitFor(() => expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ search: 'COOKING' }));
    await waitFor(() => expect(movementRows(screen.getByRole('table', { name: 'Stock movements' }))).toHaveLength(5));
    rows = movementRows(screen.getByRole('table', { name: 'Stock movements' }));
    expect(rows.every(row => within(row).queryByText('Cooking Oil') !== null)).toBe(true);
    expect(screen.getByText('5 movements')).toBeInTheDocument();
    expect(table).toBeTruthy();
  });

  it('filters by movement type on the server, combines with the search, and explains an empty result', async () => {
    await openMovements();
    const typeSelect = screen.getByRole('combobox', { name: 'Movement type' });

    await userEvent.selectOptions(typeSelect, 'RECEIPT');
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ movement_type: 'RECEIPT' });
    await waitFor(() => expect(movementRows(screen.getByRole('table', { name: 'Stock movements' }))).toHaveLength(1));
    let rows = movementRows(screen.getByRole('table', { name: 'Stock movements' }));
    expect(within(rows[0]!).getByText('Receipt')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('+32')).toBeInTheDocument();
    expect(screen.getByText('1 movement')).toBeInTheDocument();

    await userEvent.selectOptions(typeSelect, 'TRANSFER_RETURN');
    await waitFor(() => expect(within(movementRows(screen.getByRole('table', { name: 'Stock movements' }))[0]!).queryByText('Chicken Breast')).not.toBeNull());

    // Transfer return + "oil": nothing matches both.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search item name or code' }), 'oil');
    expect(await screen.findByText('No movements match your search.')).toBeInTheDocument();
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ movement_type: 'TRANSFER_RETURN', search: 'oil' });
    expect(screen.queryByRole('table', { name: 'Stock movements' })).not.toBeInTheDocument();
    expect(screen.getByText('0 movements')).toBeInTheDocument();

    // Type only, at a location without that type.
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Search item name or code' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), LOWER.id);
    expect(await screen.findByText('No movements of this type.')).toBeInTheDocument();
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ location_id: LOWER.id, movement_type: 'TRANSFER_RETURN' });

    await userEvent.selectOptions(typeSelect, '');
    const lowerRows = movementRows(await screen.findByRole('table', { name: 'Stock movements' }));
    expect(lowerRows).toHaveLength(1);
    expect(screen.getByText('1 movement')).toBeInTheDocument();
    rows = lowerRows;
    expect(rows).toHaveLength(1);
  });

  it('loads the next page with the cursor and appends it, keeping the rows already shown', async () => {
    const first = MOVEMENTS.slice(0, 4);
    const second = MOVEMENTS.slice(4);
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query =>
      query?.cursor === 'c2' ? { rows: second, nextCursor: null } : { rows: first, nextCursor: 'c2' },
    );
    const table = await openMovements();
    expect(movementRows(table)).toHaveLength(4);
    expect(screen.getByText('4+ movements')).toBeInTheDocument();
    expect(screen.getByText(/^Showing the newest 4 movements, newest first/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more movements' }));
    await waitFor(() => expect(movementRows(screen.getByRole('table', { name: 'Stock movements' }))).toHaveLength(6));
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith({ cursor: 'c2' });
    expect(screen.queryByRole('button', { name: 'Load more movements' })).not.toBeInTheDocument();
    expect(screen.getByText('6 movements')).toBeInTheDocument();
  });

  it('a failed next page keeps the rows and offers Try again', async () => {
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => {
      if (query?.cursor) throw new ApiError(500, 'INTERNAL_ERROR', 'Operation failed');
      return { rows: MOVEMENTS.slice(0, 2), nextCursor: 'c2' };
    });
    const table = await openMovements();
    await userEvent.click(screen.getByRole('button', { name: 'Load more movements' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more movements.');
    expect(movementRows(table)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('"/" focuses the movements search and Esc clears it', async () => {
    await openMovements();
    const search = screen.getByRole('searchbox', { name: 'Search item name or code' });
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard('/');
    expect(search).toHaveFocus();
    await userEvent.keyboard('sug');
    expect(search).toHaveValue('sug');
    await userEvent.keyboard('{Escape}');
    expect(search).toHaveValue('');
  });

  it('History from Balances clears an earlier movements search and type filter', async () => {
    await openMovements();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search item name or code' }), 'chicken');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Movement type' }), 'TRANSFER_RETURN');

    await userEvent.click(screen.getByRole('tab', { name: 'Balances' }));
    await userEvent.click(await screen.findByRole('button', { name: 'History of Cooking Oil at Main Store' }));

    expect(screen.getByRole('searchbox', { name: 'Search item name or code' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Movement type' })).toHaveValue('');
    const table = await screen.findByRole('table', { name: 'Stock movements' });
    expect(movementRows(table)).toHaveLength(5);
  });
});

describe('StockLedgerPage: count adjustments (ADR-0019 D-04)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => filterBy(BALANCES, query));
    vi.mocked(stockApi.listMovementPage).mockResolvedValue({ nextCursor: null, rows: [
      movement('mc', 'item-oil', MAIN, 'ADJUSTMENT', '-2.000000', 'Stock count CNT-000007', '2026-12-10T07:00:00Z'),
      movement('mm', 'item-oil', MAIN, 'ADJUSTMENT', '-1.000000', 'Spilled tin', '2026-12-10T06:00:00Z'),
    ] });
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('an adjustment "Stock count CNT-…" links to that count; other reasons stay plain text', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    const link = await screen.findByRole('link', { name: 'Stock count CNT-000007' });
    expect(link).toHaveAttribute('href', '/stock/counts?q=CNT-000007');
    expect(screen.queryByRole('link', { name: 'Spilled tin' })).not.toBeInTheDocument();
  });
});
