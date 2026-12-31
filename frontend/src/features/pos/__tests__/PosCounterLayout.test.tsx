import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { PosPage } from '../order/PosPage';
import { SHOW_CATEGORIES_KEY } from '../order/SellPanel';
import { createdOrder, json, posStart, stubCounterApi } from './pos2-fixtures';

/* Mahir parity slice 1.1 — Counter layout (docs/engineering/mahir-1.1-counter-layout-contract.md, Must 2–7). */

type User = ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

async function openCounter(role: 'CASHIER' | 'MANAGER' = 'CASHIER') {
  const user = userEvent.setup();
  const view = renderWithAuth(<PosPage />, { role, route: '/pos' });
  await screen.findByTestId('tile-a1');
  return { user, view };
}

const categoriesSwitch = () => screen.getByRole('switch', { name: 'Categories' });
const cart = () => screen.getByRole('complementary', { name: 'Cart' });

async function addPepsi(user: User) {
  await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
  await user.click(screen.getByTestId('tile-a2'));
}

describe('Mahir 1.1: the Categories switch (Must 2)', () => {
  it('is on by default; off hides the categories column and shows every item; the choice is remembered on this device', async () => {
    stubCounterApi();
    const { user, view } = await openCounter();
    expect(categoriesSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('navigation', { name: 'Menu categories' })).toBeInTheDocument();
    // The first category only: the Drinks items are not on the grid.
    expect(screen.queryByTestId('tile-a2')).not.toBeInTheDocument();

    await user.click(categoriesSwitch());
    expect(categoriesSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('navigation', { name: 'Menu categories' })).not.toBeInTheDocument();
    expect(screen.getByTestId('tile-a1')).toBeInTheDocument();
    expect(screen.getByTestId('tile-a2')).toBeInTheDocument();
    expect(screen.getByTestId('tile-a3')).toBeInTheDocument();
    expect(localStorage.getItem(SHOW_CATEGORIES_KEY)).toBe('false');

    // Opened again on the same device: still off.
    view.unmount();
    await openCounter();
    expect(categoriesSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('navigation', { name: 'Menu categories' })).not.toBeInTheDocument();

    await user.click(categoriesSwitch());
    expect(screen.getByRole('navigation', { name: 'Menu categories' })).toBeInTheDocument();
    expect(localStorage.getItem(SHOW_CATEGORIES_KEY)).toBe('true');
  });

  it('with the column off the search still narrows the grid', async () => {
    localStorage.setItem(SHOW_CATEGORIES_KEY, 'false');
    stubCounterApi();
    const { user } = await openCounter();
    await user.type(screen.getByLabelText('Search the menu'), 'pep');
    expect(screen.getByTestId('tile-a2')).toBeInTheDocument();
    expect(screen.queryByTestId('tile-a1')).not.toBeInTheDocument();
    expect(screen.getByTestId('search-count')).toHaveTextContent('Search: 1 item found');
  });
});

describe('Mahir 1.1: item buttons (Must 3)', () => {
  it('show the Urdu name under the English one only when the menu item has one', async () => {
    stubCounterApi();
    const { user } = await openCounter();
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    const pepsi = screen.getByTestId('tile-a2');
    const urdu = pepsi.querySelector('[lang="ur"]');
    expect(urdu).toHaveTextContent('پیپسی');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    expect(screen.getByTestId('tile-a3').querySelector('[lang="ur"]')).toBeNull();
    expect(screen.getByTestId('tile-a3')).toHaveTextContent('7up');
  });
});

describe('Mahir 1.1: the cart (Must 4–7)', () => {
  it('empty cart text, the order type select (Mahir 1.3: four types while Car Service is off), the discount / subtotal row and GRAND TOTAL', async () => {
    stubCounterApi();
    const { user } = await openCounter();
    expect(within(cart()).getByText('Abhi koi item nahi: item search kar ke add karein')).toBeInTheDocument();
    const type = within(cart()).getByRole('combobox', { name: 'Order type' });
    expect(within(type).getAllByRole('option').map(option => option.textContent)).toEqual(['Takeaway', 'Dine-in', 'Delivery', 'Market Delivery']);
    expect(type).toHaveValue('TAKEAWAY');

    await addPepsi(user);
    expect(within(cart()).getByText('GRAND TOTAL')).toBeInTheDocument();
    expect(screen.getByTestId('cart-total')).toHaveTextContent('120');
    expect(screen.getByTestId('cart-subtotal')).toHaveTextContent('120');
    expect(screen.getByTestId('cart-discount')).toHaveTextContent('DISCOUNT (RS):0');

    // Dine-in: the table select joins the top row; delivery: address, area and the read-only charge.
    await user.selectOptions(type, 'DINE_IN');
    expect(within(cart()).getByLabelText(/^Table/)).toBeInTheDocument();
    // CRM-6 (R-1): the customer is offered on Dine-in too (optional); the handle stays visible.
    expect(within(cart()).getByLabelText('Customer naam ya phone')).toBeInTheDocument();
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Dine-in · Token');
    await user.selectOptions(type, 'DELIVERY');
    expect(within(cart()).getByLabelText(/^Delivery address/)).toBeInTheDocument();
    expect(within(cart()).getByLabelText(/^Delivery area/)).toBeInTheDocument();
    const charge = within(cart()).getByLabelText(/^Delivery charge/);
    expect(charge).toHaveAttribute('readonly');
    await user.selectOptions(within(cart()).getByLabelText(/^Delivery area/), 'ar1');
    expect(charge).toHaveValue('Rs 150');
  });

  it('the cart is bounded on wide screens: the lines scroll inside it, while the customer search, GRAND TOTAL and the buttons stay outside the scrolling part', async () => {
    stubCounterApi();
    const { user } = await openCounter();
    await addPepsi(user);
    await user.selectOptions(within(cart()).getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
    // UI Counter 1: the cart is the right column, as tall as the window under the thin header.
    expect(cart()).toHaveClass('xl:sticky', 'xl:h-[calc(100vh-70px)]');
    const lines = screen.getByTestId('cart-lines');
    expect(lines).toHaveClass('flex-1', 'overflow-y-auto');
    const middle = lines.parentElement!;
    expect(middle).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(middle).toContainElement(within(cart()).getByLabelText(/^Delivery area/));
    expect(middle).not.toContainElement(within(cart()).getByLabelText('Customer naam ya phone'));
    expect(middle).not.toContainElement(screen.getByTestId('cart-total'));
    expect(middle).not.toContainElement(within(cart()).getByRole('button', { name: 'Quick Order' }));
  });

  it('UI Counter 1: New order has two columns (Register bar, menu and status bar left; the cart right); the other views have one', async () => {
    stubCounterApi();
    const { user } = await openCounter();
    const columns = screen.getByTestId('counter-columns');
    const left = columns.firstElementChild as HTMLElement;
    expect(columns).toHaveClass('xl:grid', 'xl:grid-cols-[minmax(0,1fr)_500px]');
    expect(left).toContainElement(screen.getByTestId('register-bar'));
    expect(left).toContainElement(screen.getByRole('contentinfo', { name: 'Status bar' }));
    expect(left).not.toContainElement(cart());
    expect(columns).toContainElement(cart());
    // One line per cart item: the size sits on the name's row, and the whole text is the tooltip.
    await addPepsi(user);
    const line = within(cart()).getByRole('button', { name: /^Change / });
    expect(line).toHaveClass('flex', 'items-baseline');
    expect(line).toHaveAttribute('title');
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(screen.getByTestId('counter-columns')).not.toHaveClass('xl:grid');
    expect(screen.queryByRole('complementary', { name: 'Cart' })).toBeNull();
    expect(screen.getByTestId('register-bar')).toBeInTheDocument();
  });

  it('Clear empties the cart and starts the order again (nothing is sent)', async () => {
    const api = stubCounterApi();
    const { user } = await openCounter();
    await addPepsi(user);
    await user.type(within(cart()).getByLabelText('Customer naam ya phone'), 'Ali');
    await user.click(within(cart()).getByRole('button', { name: 'Clear' }));
    expect(within(cart()).getByText('Abhi koi item nahi: item search kar ke add karein')).toBeInTheDocument();
    expect(within(cart()).getByLabelText('Customer naam ya phone')).toHaveValue('');
    expect(within(cart()).getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('Discount opens the existing cart discount dialog for whom it is offered today; it is absent otherwise', async () => {
    stubCounterApi({ 'GET /api/pos/start': () => json(posStart({ can: { discount: 'DIRECT', cancel: 'DIRECT', refund: 'DIRECT' } })) });
    const { user } = await openCounter('MANAGER');
    const discount = within(cart()).getByRole('button', { name: 'Discount' });
    expect(discount).toBeDisabled();
    await addPepsi(user);
    await user.click(discount);
    expect(await screen.findByRole('dialog', { name: 'Discount on this order' })).toBeInTheDocument();
  });

  it('without the discount right the Discount button is not shown', async () => {
    // Mahir 1.8 (F-3): a Cashier (REQUEST) now has it too; no discount right at all = no button.
    stubCounterApi({ 'GET /api/pos/start': () => json(posStart({ can: { discount: null, cancel: null, refund: null } })) });
    await openCounter();
    expect(within(cart()).queryByRole('button', { name: 'Discount' })).not.toBeInTheDocument();
    expect(within(cart()).getByRole('button', { name: 'Clear' })).toBeInTheDocument();
  });

  it('does not show what later slices bring: Images (customer "+", history and stats came with 1.2; the reference with 1.3; the waiter on Dine-in with 1.4; Remarks with 1.5; Hold order with 1.6; Pay in Bank with 1.9)', async () => {
    stubCounterApi({ 'GET /api/pos/start': () => json(posStart({ can: { discount: 'DIRECT', cancel: 'DIRECT', refund: 'DIRECT' } })) });
    const { user } = await openCounter('MANAGER');
    await addPepsi(user);
    for (const type of ['TAKEAWAY', 'DINE_IN', 'DELIVERY']) {
      await user.selectOptions(within(cart()).getByRole('combobox', { name: 'Order type' }), type);
      // Mahir 1.5: Remarks is the first button of the cart's first row.
      expect(within(cart()).getByRole('button', { name: 'Remarks' })).toBeInTheDocument();
      // Mahir 1.6: Hold order is in the cart's first row.
      expect(within(cart()).getByRole('button', { name: 'Hold order' })).toBeInTheDocument();
      // Mahir 1.9 (F-4): Pay in Bank is in the cart's last row on every type but Market Delivery.
      expect(within(cart()).getByRole('button', { name: /pay in bank/i })).toBeInTheDocument();
      // Mahir 1.4: the waiter came with the Dine-in row (only on Dine-in).
      if (type === 'DINE_IN') expect(within(cart()).getByLabelText('Waiter')).toBeInTheDocument();
      else expect(screen.queryByLabelText(/waiter/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: 'Images' })).not.toBeInTheDocument();
    }
  });

  it('Clear while adding to a sent order empties only the new lines and keeps "Adding to"', async () => {
    const api = stubCounterApi({
      'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })),
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Clear' }));
    expect(within(cart()).getByText('Abhi koi item nahi: item search kar ke add karein')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Adding to Token 21 · #1041');
    expect(api.calls('POST', '/api/pos/orders/o1/lines')).toHaveLength(0);
  });

  it('Clear is disabled while a failed send waits for Retry', async () => {
    stubCounterApi({ 'POST /api/pos/orders': () => { throw new TypeError('Failed to fetch'); } });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    expect(await screen.findByRole('button', { name: 'Retry sending' })).toBeInTheDocument();
    expect(within(cart()).getByRole('button', { name: 'Clear' })).toBeDisabled();
  });
});
