import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { renderWithAuth } from '../../../test/auth';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { describePosError, REMARK_TEXT_MESSAGE } from '../messages';
import { KitchenSlip } from '../order/KitchenSlip';
import { PosPage } from '../order/PosPage';
import { indexMenu, remarkHasNote, toggleReadyNote } from '../order/cart';
import { repeatOrder } from '../order/repeat-order';
import { BillReceipt } from '../pay/receipt/Receipts';
import { PosReadyNotesPage } from '../setup/PlacesPages';
import type { HistoryOrder, PosStart, ReadyNote, ReadyNoteRow } from '../types';
import { ALL_POS, T1 } from './fixtures';
import { createdOrder, POS2_MENU } from './pos2-fixtures';
import { posError, posJson, stubPosApi } from './pos-fake-api';
import { bill, json, orderRow, paidOrder, payRoutes, payStart, receipt } from './pos3-fixtures';

/*
 * Mahir parity slice 1.5 (docs/engineering/mahir-1.5-remarks-contract.md 9, frontend list): the Ready notes setup
 * list, the note buttons in the item / deal windows and the Remarks window, the order's kitchen and bill remarks
 * sent once with the order, read-only while adding items, and where each one is shown (kitchen slip, order detail,
 * receipt). Only fetch is stubbed.
 */

type User = ReturnType<typeof userEvent.setup>;

const NOTES: ReadyNote[] = [
  { id: 'n1', name: 'Kam mirch', name_ur: 'کم مرچ' },
  { id: 'n2', name: 'No onion', name_ur: null },
];
const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
const remarksButton = () => within(cart()).getByRole('button', { name: /^Remarks/ });

async function openCounter() {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: User) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart({ ready_notes: NOTES })) {
  return stubApi(payRoutes(routes, start));
}
/** Opens the Remarks window, fills it and saves. */
async function setRemarks(user: User, kitchen: string, bill: string) {
  await user.click(remarksButton());
  const dialog = screen.getByRole('dialog', { name: 'Remarks' });
  const kitchenBox = within(dialog).getByLabelText(/^Kitchen remarks/);
  await user.clear(kitchenBox);
  if (kitchen) await user.type(kitchenBox, kitchen);
  const billBox = within(dialog).getByLabelText(/^Bill remarks/);
  await user.clear(billBox);
  if (bill) await user.type(billBox, bill);
  await user.click(within(dialog).getByRole('button', { name: 'Remarks save karein' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remarks' })).not.toBeInTheDocument());
}

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 1.5: toggleReadyNote (F-4) and the messages (5.5)', () => {
  it('adds to an empty remark and after text; removes a middle part; matches in any case', () => {
    expect(toggleReadyNote('', 'Kam mirch')).toEqual({ text: 'Kam mirch' });
    expect(toggleReadyNote('  ', 'Kam mirch')).toEqual({ text: 'Kam mirch' });
    expect(toggleReadyNote('Well done', 'No onion')).toEqual({ text: 'Well done, No onion' });
    expect(toggleReadyNote('Well done,', 'No onion')).toEqual({ text: 'Well done, No onion' });
    expect(toggleReadyNote('Well done, Kam mirch, No onion', 'Kam mirch')).toEqual({ text: 'Well done, No onion' });
    expect(toggleReadyNote('kam MIRCH', 'Kam mirch')).toEqual({ text: '' });
    expect(remarkHasNote('Well done, kam mirch', 'Kam mirch')).toBe(true);
    expect(remarkHasNote('Kam mirch wala', 'Kam mirch')).toBe(false);
  });

  it('refuses a note that would pass 140 characters', () => {
    const long = 'x'.repeat(135);
    expect(toggleReadyNote(long, 'No onion')).toEqual({ error: 'Remarks 140 huroof tak.' });
    expect(toggleReadyNote('x'.repeat(128), 'No onion')).toEqual({ text: `${'x'.repeat(128)}, No onion` });
  });

  it('the error messages of contract 5.5', () => {
    const error = (status: number, code: string, issues?: { path: string[]; message: string }[]) => new ApiError(status, code, `${code} message`, issues);
    expect(describePosError(error(404, 'POS_READY_NOTE_NOT_FOUND'))).toMatch(/^Note nahi mila; list dobara kholein\. /);
    expect(describePosError(error(409, 'DUPLICATE_READY_NOTE_NAME'))).toMatch(/^Yeh note pehle se list mein hai\. /);
    for (const path of ['kitchen_remark', 'bill_remark']) {
      expect(describePosError(error(400, 'VALIDATION_ERROR', [{ path: [path], message: 'String must contain at most 140 character(s)' }]))).toMatch(
        new RegExp(`^${REMARK_TEXT_MESSAGE.replace(/\./g, '\\.')} `),
      );
    }
  });
});

describe('Mahir 1.5: ready-note buttons in the item and deal windows (F-3, 7.2)', () => {
  it('the item window: a tap adds the note to the instruction, another tap removes it; typing still works', async () => {
    stub();
    const user = await openCounter();
    await user.click(category(/^Pizza/));
    await user.click(screen.getByTestId('tile-a1'));
    const sheet = screen.getByRole('dialog', { name: 'Chicken Tikka Pizza' });
    const box = within(sheet).getByLabelText(/Instruction for the kitchen/);
    const kam = within(sheet).getByRole('button', { name: 'Kam mirch' });
    expect(kam).toHaveAttribute('aria-pressed', 'false');
    expect(kam).toHaveTextContent('کم مرچ');
    await user.click(kam);
    expect(box).toHaveValue('Kam mirch');
    expect(kam).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(sheet).getByRole('button', { name: 'No onion' }));
    expect(box).toHaveValue('Kam mirch, No onion');
    await user.click(kam);
    expect(box).toHaveValue('No onion');
    await user.type(box, ', well done');
    expect(within(sheet).getByText('19 / 140')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Large 1,650' }));
    await user.click(within(sheet).getByRole('button', { name: 'Add' }));
    expect(within(cart()).getAllByTestId(/^cart-line-/)[0]).toHaveTextContent('“No onion, well done”');
  });

  it('no notes set up: the item window looks as before (no note buttons)', async () => {
    stub({}, payStart());
    const user = await openCounter();
    await user.click(category(/^Pizza/));
    await user.click(screen.getByTestId('tile-a1'));
    const sheet = screen.getByRole('dialog', { name: 'Chicken Tikka Pizza' });
    expect(within(sheet).queryByTestId('ready-notes')).not.toBeInTheDocument();
    expect(within(sheet).getByLabelText(/Instruction for the kitchen/)).toBeInTheDocument();
  });

  it('the deal window: each chosen option offers the note buttons', async () => {
    stub();
    const user = await openCounter();
    await user.click(category(/^Deals/));
    await user.click(screen.getByTestId('tile-de1'));
    const deal = screen.getByRole('dialog', { name: 'Deal 1' });
    const group = within(deal).getAllByTestId('ready-notes')[0]!;
    await user.click(within(group).getByRole('button', { name: 'No onion' }));
    expect(within(deal).getByLabelText(/^Instruction: Chicken Tikka Pizza/)).toHaveValue('No onion');
    await user.click(within(group).getByRole('button', { name: 'No onion' }));
    expect(within(deal).getByLabelText(/^Instruction: Chicken Tikka Pizza/)).toHaveValue('');
  });
});

describe('Mahir 1.5: the Remarks window and the order body (F-5 … F-7, 5.2)', () => {
  it('saves both remarks: a dot on the button, one line each in the cart; Send carries them and empties the cart', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder({ kitchen_remark: 'Kam mirch, Jaldi', bill_remark: 'Office ka bill' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    expect(within(cart()).queryByTestId('remarks-dot')).not.toBeInTheDocument();
    await user.click(remarksButton());
    const dialog = screen.getByRole('dialog', { name: 'Remarks' });
    expect(within(dialog).getByTestId('remarks-hint')).toHaveTextContent('Order bhejne ke baad remarks nahi badalte.');
    // Ready-note buttons on the kitchen remark only; the bill remark is free text.
    await user.click(within(dialog).getByRole('button', { name: 'Kam mirch' }));
    await user.type(within(dialog).getByLabelText(/^Kitchen remarks/), ', Jaldi');
    await user.type(within(dialog).getByLabelText(/^Bill remarks/), '  Office ka bill ');
    expect(within(dialog).getAllByTestId('ready-notes')).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Remarks save karein' }));

    expect(within(cart()).getByTestId('remarks-dot')).toBeInTheDocument();
    expect(within(cart()).getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Kam mirch, Jaldi');
    expect(within(cart()).getByTestId('cart-remark-bill')).toHaveTextContent('Bill: Office ka bill');
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await screen.findByText('Token 23 · #1043 sent');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ kitchen_remark: 'Kam mirch, Jaldi', bill_remark: 'Office ka bill' });
    // A successful send empties them.
    expect(within(cart()).queryByTestId('cart-remarks')).not.toBeInTheDocument();
    expect(within(cart()).queryByTestId('remarks-dot')).not.toBeInTheDocument();
  });

  it('Pay & Send carries the remarks in the order body', async () => {
    const api = stub({
      'POST /api/pos/orders/pay-and-send': () =>
        json({ order: paidOrder({ kitchen_remark: 'No onion' }), bill: bill(), receipt: receipt({ bill_remark: 'Office ka bill' }) }, 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await setRemarks(user, 'No onion', 'Office ka bill');
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    const pay = screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
    await user.type(within(pay).getByLabelText('Amount given'), '500{Enter}');
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')[0]!.body).toMatchObject({ kitchen_remark: 'No onion', bill_remark: 'Office ka bill' });
    expect(within(cart()).queryByTestId('cart-remarks')).not.toBeInTheDocument();
  });

  it('the body has no remark keys when none are set (or only spaces)', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await setRemarks(user, '   ', '');
    expect(within(cart()).queryByTestId('cart-remarks')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await screen.findByText('Token 23 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('kitchen_remark');
    expect(body).not.toHaveProperty('bill_remark');
  });

  it('refuses 141 characters in either box (nothing saved)', async () => {
    stub();
    const user = await openCounter();
    await user.click(remarksButton());
    const dialog = screen.getByRole('dialog', { name: 'Remarks' });
    await user.click(within(dialog).getByLabelText(/^Bill remarks/));
    await user.paste('b'.repeat(141));
    expect(within(dialog).getByText('Use at most 140 characters.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remarks save karein' }));
    expect(screen.getByRole('dialog', { name: 'Remarks' })).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText(/^Bill remarks/));
    await user.paste('b'.repeat(140));
    await user.click(within(dialog).getByLabelText(/^Kitchen remarks/));
    await user.paste('k'.repeat(141));
    await user.click(within(dialog).getByRole('button', { name: 'Remarks save karein' }));
    expect(screen.getByRole('dialog', { name: 'Remarks' })).toBeInTheDocument();
    // A note that would pass 140 is refused with the Roman Urdu message.
    await user.clear(within(dialog).getByLabelText(/^Kitchen remarks/));
    await user.paste('k'.repeat(135));
    await user.click(within(dialog).getByRole('button', { name: 'No onion' }));
    expect(within(dialog).getByText('Remarks 140 huroof tak.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Kitchen remarks/)).toHaveValue('k'.repeat(135));
  });

  it('Cancel keeps the earlier remarks; Clear empties them; a change of order type keeps them', async () => {
    stub();
    const user = await openCounter();
    await setRemarks(user, 'Kam mirch', 'Bill note');
    // Clear is offered with remarks only (nothing else in the cart).
    await user.selectOptions(within(cart()).getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
    expect(within(cart()).getByTestId('cart-remark-kitchen')).toHaveTextContent('Kam mirch');
    await user.click(remarksButton());
    const dialog = screen.getByRole('dialog', { name: 'Remarks' });
    await user.type(within(dialog).getByLabelText(/^Kitchen remarks/), ' xyz');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const discard = screen.queryByRole('button', { name: 'Discard' });
    if (discard) await user.click(discard);
    expect(within(cart()).getByTestId('cart-remark-kitchen')).toHaveTextContent(/^Kitchen: Kam mirch$/);
    await user.click(within(cart()).getByRole('button', { name: 'Clear' }));
    expect(within(cart()).queryByTestId('cart-remarks')).not.toBeInTheDocument();
    await user.click(remarksButton());
    expect(within(screen.getByRole('dialog', { name: 'Remarks' })).getByLabelText(/^Kitchen remarks/)).toHaveValue('');
  });
});

describe('Mahir 1.5: a sent order — read-only remarks, detail and prints (D-8, F-7 … F-11)', () => {
  const TAKE = orderRow({ id: 'o6', order_number: 1046, token_no: 26 });
  const order = () => createdOrder({ ...TAKE, id: 'o6', kitchen_remark: 'Kam mirch', bill_remark: 'Office ka bill' });

  it('the order detail shows both remarks; "Add items" shows them read-only and the add body has no remark key', async () => {
    const api = stub(
      { 'GET /api/pos/orders/o6': () => json(order()), 'POST /api/pos/orders/o6/lines': () => json({ ...order(), last_batch_no: 2 }, 201) },
      payStart({ ready_notes: NOTES, board: { in_kitchen: [TAKE], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 26, order 1046' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 26 · #1046' });
    expect(await within(detail).findByTestId('detail-kitchen-remark')).toHaveTextContent('Kam mirch');
    expect(within(detail).getByTestId('detail-bill-remark')).toHaveTextContent('Office ka bill');
    await user.click(within(detail).getByRole('button', { name: 'Add items' }));
    await addPepsi(user);
    expect(within(cart()).getByTestId('remarks-dot')).toBeInTheDocument();
    await user.click(remarksButton());
    const dialog = screen.getByRole('dialog', { name: 'Remarks' });
    expect(within(dialog).getByTestId('remarks-read-only')).toHaveTextContent('Bhejne ke baad remarks nahi badalte');
    expect(within(dialog).getByTestId('remarks-kitchen-text')).toHaveTextContent('Kam mirch');
    expect(within(dialog).getByTestId('remarks-bill-text')).toHaveTextContent('Office ka bill');
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Remarks save karein' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Band karein' }));
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText('Added to Token 26 · #1046');
    const body = api.calls('POST', '/api/pos/orders/o6/lines')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('kitchen_remark');
    expect(body).not.toHaveProperty('bill_remark');
  });

  it('the kitchen slip shows the kitchen remark, never the bill remark', () => {
    const sent = order();
    render(<KitchenSlip order={sent} ticket={sent.tickets[0]!} />);
    expect(screen.getByTestId('slip-kitchen-remark')).toHaveTextContent('Remarks: Kam mirch');
    expect(screen.getByTestId('kitchen-slip')).not.toHaveTextContent('Office ka bill');
  });

  it('the receipt and the unpaid bill show the bill remark, never a kitchen remark; none without one', () => {
    const paid = render(<BillReceipt receipt={receipt({ bill_remark: 'Office ka bill' })} />);
    expect(screen.getByTestId('receipt-bill-remark')).toHaveTextContent('Remarks: Office ka bill');
    expect(screen.getByTestId('receipt')).not.toHaveTextContent('Kam mirch');
    paid.unmount();
    const unpaid = render(<BillReceipt receipt={receipt({ kind: 'UNPAID_BILL', bill_number: null, paid_at: null, payments: [], bill_remark: 'Office ka bill' })} />);
    expect(screen.getByTestId('receipt-bill-remark')).toHaveTextContent('Remarks: Office ka bill');
    unpaid.unmount();
    render(<BillReceipt receipt={receipt()} />);
    expect(screen.queryByTestId('receipt-bill-remark')).not.toBeInTheDocument();
  });

  it('repeat order (D-10) copies the line remarks, not the order remarks', () => {
    const history = {
      order_id: 'o70', order_number: 1001, created_at: T1, order_type: 'TAKEAWAY', items_total: '120.00', bill_total: '0.00', cancelled_whole: false, order_reference: null,
      // Even if a server sent them, the repeat never reads order remarks.
      kitchen_remark: 'Kam mirch', bill_remark: 'Office ka bill',
      lines: [
        {
          line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, parent_line_id: null,
          item_name: 'Pepsi', size_name: 'Regular', quantity: 1, unit_price: '120.00', addons: [], instruction: 'Thanda',
        },
      ],
    } as HistoryOrder;
    const result = repeatOrder(history, indexMenu(POS2_MENU));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ instruction: 'Thanda' });
    expect(JSON.stringify(result)).not.toContain('Kam mirch');
    expect(JSON.stringify(result)).not.toContain('Office ka bill');
  });
});

describe('Mahir 1.5: Setup → Ready notes (contract 5.1, F-1)', () => {
  const KAM: ReadyNoteRow = { id: 'n1', name: 'Kam mirch', name_ur: 'کم مرچ', sort_order: 1, active: true, created_at: T1, updated_at: T1 };

  it('lists notes with their Urdu text; add with Urdu; edit clears the Urdu text; switch off — no list reload', async () => {
    const api = stubPosApi({
      'GET /api/pos/ready-notes': () => posJson([KAM], { menuVersion: null }),
      'POST /api/pos/ready-notes': ({ body }) => {
        const sent = body as { name: string; name_ur?: string };
        return posJson({ ...KAM, id: 'n2', name: sent.name, name_ur: sent.name_ur ?? null, sort_order: 0 }, { status: 201, menuVersion: null });
      },
      'PATCH /api/pos/ready-notes/n1': ({ body }) => posJson({ ...KAM, ...(body as object) }, { menuVersion: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosReadyNotesPage />, { route: '/pos-setup/ready-notes', permissions: ALL_POS });
    const row = await screen.findByTestId('place-row-n1');
    expect(row).toHaveTextContent('Kam mirch');
    expect(row).toHaveTextContent('کم مرچ');
    expect(screen.getByText(/Free: anything with a price is an add-on\./)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add note' }));
    const create = screen.getByRole('dialog', { name: 'New note' });
    await user.type(within(create).getByLabelText(/^Name$|^Name\s*\*/), 'No onion');
    await user.type(within(create).getByLabelText(/Name \(Urdu\)/), 'پیاز نہیں');
    await user.click(within(create).getByRole('button', { name: 'Add note' }));
    expect(await screen.findByTestId('place-row-n2')).toHaveTextContent('No onion');
    expect(api.calls('POST', '/api/pos/ready-notes')[0]!.body).toEqual({ name: 'No onion', name_ur: 'پیاز نہیں', sort_order: 0 });

    await user.click(screen.getByRole('button', { name: 'Edit Kam mirch' }));
    const edit = screen.getByRole('dialog', { name: 'Edit Kam mirch' });
    await user.clear(within(edit).getByLabelText(/Name \(Urdu\)/));
    await user.click(within(edit).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('place-row-n1')).not.toHaveTextContent('کم مرچ'));
    expect(api.calls('PATCH', '/api/pos/ready-notes/n1')[0]!.body).toEqual({ name_ur: null });

    await user.click(screen.getByRole('button', { name: 'Switch off Kam mirch' }));
    await waitFor(() => expect(screen.getByTestId('place-row-n1')).toHaveTextContent('Off'));
    expect(api.calls('PATCH', '/api/pos/ready-notes/n1')[1]!.body).toEqual({ active: false });
    expect(api.calls('GET', '/api/pos/ready-notes')).toHaveLength(1);
  });

  it('empty state, a duplicate note and the error / permission states', async () => {
    let fail = true;
    stubPosApi({
      'GET /api/pos/ready-notes': () => (fail ? posError(500, 'INTERNAL_ERROR') : posJson([], { menuVersion: null })),
      'POST /api/pos/ready-notes': () => posError(409, 'DUPLICATE_READY_NOTE_NAME', { existing_id: 'n1' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosReadyNotesPage />, { route: '/pos-setup/ready-notes', permissions: ALL_POS });
    expect(await screen.findByText("Couldn't load ready notes")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No ready notes yet — add Kam mirch, No onion …')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    const dialog = screen.getByRole('dialog', { name: 'New note' });
    await user.type(within(dialog).getByLabelText(/^Name$|^Name\s*\*/), 'kam mirch');
    await user.click(within(dialog).getByRole('button', { name: 'Add note' }));
    expect(await within(dialog).findByText(/Yeh note pehle se list mein hai\./)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Open the existing one' })).toBeInTheDocument();
  });

  it('needs pos.setup', () => {
    stubPosApi();
    renderWithAuth(<PosReadyNotesPage />, { route: '/pos-setup/ready-notes', permissions: ['menu.view'] });
    expect(screen.getByText("You don't have access to Ready notes")).toBeInTheDocument();
  });
});
