import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { describeEntry, indexMenu, snapshotPrices, toCartLine, type CartDealEntry } from '../order/cart';
import { DealSheet, type DealChoice } from '../order/DealSheet';
import { KitchenSlip } from '../order/KitchenSlip';
import { BillReceipt } from '../pay/receipt/Receipts';
import { PosPricesPage } from '../setup/PricesPage';
import type { OrderLine, PriceChangeResult, PriceHistoryRow, SellingMenu } from '../types';
import { ALL_POS, priceRow, T1 } from './fixtures';
import { createdOrder, POS2_MENU } from './pos2-fixtures';
import { receipt } from './pos3-fixtures';
import { posJson, stubPosApi } from './pos-fake-api';

/* Mahir 3.2 (D-4, D-5): the choice option's extra amount at the Counter, on the bill, never in the kitchen; the Prices page. */

/** POS2_MENU with extras on the Drink part (e2): Pepsi (b3) and 7up (b4). */
function menuWithExtras(pepsi: string, sevenUp: string): SellingMenu {
  return {
    ...POS2_MENU,
    categories: POS2_MENU.categories.map(category => ({
      ...category,
      items: category.items.map(item =>
        item.deal_parts
          ? {
              ...item,
              deal_parts: item.deal_parts.map(part =>
                part.id === 'e2'
                  ? { ...part, options: part.options.map(option => ({ ...option, extra_price: option.size_id === 'b3' ? pepsi : sevenUp })) }
                  : part,
              ),
            }
          : item,
      ),
    })),
  };
}

const index = indexMenu(menuWithExtras('50.00', '100.00'));

function dealEntry(parts: CartDealEntry['parts'], quantity: number): CartDealEntry {
  const entry = { key: 'k', kind: 'DEAL' as const, itemId: 'de1', quantity, parts };
  return { ...entry, seen: snapshotPrices(entry, index) };
}

describe('cart: deal price × qty + Σ part qty × (extra + add-ons) (D-4)', () => {
  it('qty 2 with several choices in one part and an add-on: 1,500 × 2 + 2 × 150 + 3 × 50 + 1 × 100 = 3,550', () => {
    const entry = dealEntry(
      [
        { partId: 'e1', sizeId: 'b1', quantity: 2, addonIds: ['f2'], instruction: '' },
        { partId: 'e2', sizeId: 'b3', quantity: 3, addonIds: [], instruction: '' },
        { partId: 'e2', sizeId: 'b4', quantity: 1, addonIds: [], instruction: '' },
      ],
      2,
    );
    expect(toCartLine(entry, index).expected_line_total).toBe('3550.00');
    expect(describeEntry(entry, index).total).toBe('3550.00');
  });

  it('no extra (0 or a menu cached before 3.2) adds nothing; a changed extra is marked as a price change', () => {
    const old = indexMenu(POS2_MENU); // options without extra_price
    const entry = { key: 'k', kind: 'DEAL' as const, itemId: 'de1', quantity: 1, parts: [
      { partId: 'e1', sizeId: 'b1', quantity: 1, addonIds: [], instruction: '' },
      { partId: 'e2', sizeId: 'b4', quantity: 2, addonIds: [], instruction: '' },
    ] };
    expect(toCartLine({ ...entry, seen: snapshotPrices(entry, old) }, old).expected_line_total).toBe('1500.00');
    const seenBefore = { ...entry, seen: snapshotPrices(entry, index) };
    expect(toCartLine(seenBefore, index).expected_line_total).toBe('1700.00');
    const raised = indexMenu(menuWithExtras('50.00', '120.00'));
    expect(describeEntry(seenBefore, raised).priceNote).toBe('Price changed: 1,700 → 1,740');
  });
});

describe('Counter deal window (D-5)', () => {
  it('shows "+Rs 100" on an option with an extra (none on 0); the total and the cart line include the extras', async () => {
    const zeroPepsi = indexMenu(menuWithExtras('0.00', '100.00'));
    const onAdd = vi.fn<(choice: DealChoice) => void>();
    const user = userEvent.setup();
    render(<DealSheet deal={zeroPepsi.items.get('de1')!} index={zeroPepsi} onAdd={onAdd} onClose={() => undefined} />);
    const drink = screen.getByTestId('deal-part-e2');
    expect(drink).toHaveTextContent('+Rs 100');
    expect(drink).not.toHaveTextContent('+Rs 0');
    expect(screen.getByTestId('sheet-total')).toHaveTextContent('1,500');
    await user.click(within(drink).getByRole('button', { name: 'More: Drink: 7up' }));
    await user.click(within(drink).getByRole('button', { name: 'More: Drink: Pepsi' }));
    expect(screen.getByTestId('sheet-total')).toHaveTextContent('1,600');
    // Two deals need 4 drinks: 2 more 7up → 2 × 1,500 + 3 × 100 (7up) + 1 × 0 (Pepsi) = 3,300.
    await user.click(screen.getByRole('button', { name: 'More: Number of deals' }));
    await user.click(within(drink).getByRole('button', { name: 'More: Drink: 7up' }));
    await user.click(within(drink).getByRole('button', { name: 'More: Drink: 7up' }));
    expect(screen.getByTestId('sheet-total')).toHaveTextContent('3,300');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const choice = onAdd.mock.calls[0]![0];
    const entry = { key: 'k', kind: 'DEAL' as const, itemId: 'de1', ...choice, seen: {} };
    expect(toCartLine(entry, zeroPepsi).expected_line_total).toBe('3300.00');
  });
});

describe('bill and kitchen (D-5)', () => {
  it('the receipt shows "+Rs 100" on a deal part with an extra, nothing on a part without', () => {
    render(
      <BillReceipt
        receipt={receipt({
          lines: [
            { kind: 'DEAL', quantity: 1, name: 'Deal 1', name_ur: null, size_name: 'Regular', size_name_ur: null, part_label: null, addons: [], unit_price: '1500.00', line_total: '1700.00' },
            { kind: 'DEAL_PART', quantity: 1, name: 'Chicken Tikka Pizza', name_ur: null, size_name: 'Medium', size_name_ur: null, part_label: 'Pizza', addons: [], unit_price: '0.00', line_total: '0.00' },
            { kind: 'DEAL_PART', quantity: 2, name: '7up', name_ur: null, size_name: 'Regular', size_name_ur: null, part_label: 'Drink', addons: [], unit_price: '100.00', line_total: '200.00' },
          ],
        })}
      />,
    );
    const parts = screen.getByTestId('receipt-lines').querySelectorAll('[data-kind="DEAL_PART"]');
    expect(parts[0]).not.toHaveTextContent('Rs');
    expect(parts[1]).toHaveTextContent('2 × Drink: 7up');
    expect(parts[1]).toHaveTextContent('+Rs 100');
    expect(screen.getByTestId('receipt-lines').querySelector('[data-kind="DEAL"]')).toHaveTextContent('1,700');
  });

  it('the kitchen slip never shows a price, even for a part with an extra', () => {
    const base = createdOrder();
    const part: OrderLine & { cancelled_quantity: number; left_quantity: number } = {
      ...base.lines[1]!, id: 'l3', line_no: 3, kind: 'DEAL_PART', parent_line_id: 'l9', deal_part_id: 'e2', item_name: '7up', item_name_ur: null,
      part_label: 'Drink', quantity: 2, unit_price: '100.00', addons_unit_total: '0.00', line_total: '200.00',
    };
    const order = createdOrder({ lines: [...base.lines, part] });
    render(<KitchenSlip order={order} ticket={order.tickets[1]!} />);
    const slip = document.body.textContent ?? '';
    expect(slip).toContain('2 × 7up');
    expect(slip).not.toMatch(/Rs|100|200/);
  });
});

describe('Prices page: Deal options (DEAL_OPTION)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const OPTION = priceRow({
    id: 'o3', target: 'DEAL_OPTION', parent_id: 'de1', parent_name: 'Deal 1', item_kind: 'DEAL', category_name: 'Deals',
    name: 'Drink: 7up Regular', price: '100.00',
  });

  it('lists choice options with their extra; one PUT with target DEAL_OPTION; an extra above 999,999 is refused; history is the deal\'s', async () => {
    const result: PriceChangeResult = {
      menu_version: '59', changed: [{ target: 'DEAL_OPTION', id: 'o3', old_price: '100.00', new_price: '150.00' }], unchanged: [],
      rows: [{ ...OPTION, price: '150.00', last_changed_at: T1 }],
    };
    const history: PriceHistoryRow[] = [
      { id: 'h9', target: 'DEAL_OPTION', target_id: 'o3', parent_name: 'Deal 1', name: 'Drink: 7up Regular', old_price: '0.00', new_price: '100.00', source: 'SCREEN', changed_by: 'u1', changed_by_name: 'Imran Ahmed', changed_at: T1 },
      { id: 'h8', target: 'SIZE', target_id: 'b0de', parent_name: 'Deal 1', name: 'Regular', old_price: null, new_price: '1500.00', source: 'SCREEN', changed_by: 'u1', changed_by_name: 'Imran Ahmed', changed_at: T1 },
    ];
    const api = stubPosApi({
      'GET /api/pos/menu/prices': ({ url }) => posJson(url.searchParams.get('target') === 'DEAL_OPTION' ? [OPTION] : []),
      'PUT /api/pos/menu/prices': () => posJson(result, { menuVersion: '59' }),
      'GET /api/pos/menu/price-history': () => posJson(history),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosPricesPage />, { route: '/pos-setup/prices', permissions: ALL_POS });
    await user.click(await screen.findByRole('tab', { name: 'Deal options' }));
    const row = await screen.findByTestId('price-row-o3');
    const list = api.calls('GET', '/api/pos/menu/prices').at(-1)!;
    expect(new URL(list.url, 'http://x').searchParams.get('target')).toBe('DEAL_OPTION');
    expect(new URL(list.url, 'http://x').searchParams.has('item_kind')).toBe(false);
    expect(screen.getByRole('columnheader', { name: 'Extra (Rs)' })).toBeInTheDocument();
    expect(row).toHaveTextContent('Drink: 7up Regular');
    const input = within(row).getByLabelText('Deal 1 Drink: 7up Regular extra');
    await user.clear(input);
    await user.type(input, '1000000');
    expect(within(row).getByRole('alert')).toHaveTextContent(/up to 999,999/);
    expect(screen.getByRole('button', { name: 'Save changes (1)' })).toBeDisabled();
    await user.clear(input);
    await user.type(input, '150');
    await user.click(screen.getByRole('button', { name: 'Save changes (1)' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/prices')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/menu/prices')[0]!.body).toEqual({ changes: [{ target: 'DEAL_OPTION', id: 'o3', price: '150.00', expected_price: '100.00' }] });
    await waitFor(() => expect(within(screen.getByTestId('price-row-o3')).getByLabelText('Deal 1 Drink: 7up Regular extra')).toHaveValue('150.00'));

    await user.click(within(screen.getByTestId('price-row-o3')).getByRole('button', { name: /Price history of Deal 1/ }));
    const dialog = await screen.findByRole('dialog', { name: /Deal 1 \(deal price and option extras\)/ });
    await within(dialog).findByTestId('history-h9');
    const call = api.calls('GET', '/api/pos/menu/price-history').at(-1)!;
    expect(new URL(call.url, 'http://x').searchParams.get('item_id')).toBe('de1');
    expect(within(dialog).getByTestId('history-h9')).toHaveTextContent('Drink: 7up Regular (extra)');
    expect(within(dialog).getByTestId('history-h8')).toHaveTextContent('Deal price (Regular)');
  });
});
