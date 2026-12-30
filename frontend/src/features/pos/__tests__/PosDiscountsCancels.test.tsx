import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { CancelDialog } from '../approvals/CancelDialog';
import { DiscountDialog } from '../approvals/DiscountDialog';
import { PosPage } from '../order/PosPage';
import { DeliveryChargeDialog } from '../riders/DeliveryChargeDialog';
import type { PosOrder } from '../types';
import { GULBERG } from './pos2-fixtures';
import { orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';
import { approvalRequest, cancellationOf, discountOf, pos5Order, PIZZA_LINE } from './pos5-fixtures';

/* POS-5 discount and cancel dialogs, the unpaid-bill confirmation and the order detail (pos-5-contract 14.2, 14.3, 14.6, 6.16). */

const PRINT = { printed_at: '2026-12-13T16:05:00.000Z', total: '2550.00' };
const dialogOf = (testId: string) => screen.getByTestId(testId).closest('dialog') as HTMLElement;
const headers = (stub: ReturnType<typeof stubApi>, index = 0) => (stub.fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')[index]?.[1] as RequestInit).headers as Record<string, string>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function renderDiscount(mode: 'DIRECT' | 'REQUEST', extra: { knownPrint?: typeof PRINT; order?: PosOrder } = {}) {
  const onDone = vi.fn();
  renderWithAuth(<DiscountDialog order={extra.order ?? pos5Order()} mode={mode} knownPrint={extra.knownPrint ?? null} onDone={onDone} onClose={() => {}} />, {
    role: mode === 'DIRECT' ? 'MANAGER' : 'CASHIER',
  });
  return { onDone, user: userEvent.setup() };
}

describe('Discount dialog (14.2)', () => {
  it('gives 10 % directly: live figures, reason required, expected_amount and an Idempotency-Key', async () => {
    const answer = pos5Order({ figures: { ...pos5Order().figures, discount_total: '255.00', bill_total: '2295.00' } });
    const stub = stubApi({ 'POST /api/pos/orders/o9/discounts': () => json({ discount: discountOf(), order: answer }, 201) });
    const { onDone, user } = renderDiscount('DIRECT');
    const dialog = dialogOf('discount-dialog');
    await user.click(within(dialog).getByRole('button', { name: '10 %' }));
    expect(within(dialog).getByTestId('discount-live')).toHaveTextContent('Discount Rs 255 · New total Rs 2,295');
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    expect(within(dialog).getByText(/Write the reason/)).toBeInTheDocument();
    expect(stub.calls('POST', '/api/pos/orders/o9/discounts')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Regular customer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ kind: 'GIVEN', order: answer, discount: discountOf() }));
    expect(stub.calls('POST', '/api/pos/orders/o9/discounts')[0]?.body).toEqual({ line_id: null, kind: 'PERCENT', value: '10.00', reason: 'Regular customer', expected_amount: '255.00' });
    expect(headers(stub)['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
  });

  it('a Cashier asks for approval on one line in rupees (202)', async () => {
    const stub = stubApi({ 'POST /api/pos/orders/o9/discounts': () => json({ approval_request: approvalRequest(), order: pos5Order({ pending_approval: 'DISCOUNT' }) }, 202) });
    const { onDone, user } = renderDiscount('REQUEST');
    const dialog = dialogOf('discount-dialog');
    expect(within(dialog).queryByRole('button', { name: 'Give discount' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /2 × Pizza Large/ }));
    await user.click(within(dialog).getByRole('radio', { name: 'Rs' }));
    await user.type(within(dialog).getByLabelText('Amount (Rs)'), '100');
    expect(within(dialog).getByTestId('discount-live')).toHaveTextContent('Discount Rs 100 · New total Rs 2,450');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Complaint about taste');
    await user.click(within(dialog).getByRole('button', { name: 'Request bhejein' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ASKED' })));
    expect(stub.calls('POST', '/api/pos/orders/o9/discounts')[0]?.body).toMatchObject({ line_id: 'l1', kind: 'AMOUNT', value: '100.00', expected_amount: '100.00' });
  });

  it('asks the direct giver to confirm after an unpaid-bill print (409 UNPAID_BILL_PRINTED), then sends printed_bill_ack', async () => {
    let first = true;
    const stub = stubApi({
      'POST /api/pos/orders/o9/discounts': () => {
        if (first) {
          first = false;
          return apiError(409, 'UNPAID_BILL_PRINTED', 'printed', PRINT);
        }
        return json({ discount: discountOf(), order: pos5Order() }, 201);
      },
    });
    const { onDone, user } = renderDiscount('DIRECT');
    const dialog = dialogOf('discount-dialog');
    await user.click(within(dialog).getByRole('button', { name: '10 %' }));
    await user.click(within(dialog).getByRole('button', { name: 'Staff meal' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    const confirm = await within(dialog).findByTestId('unpaid-print-confirm');
    expect(confirm).toHaveTextContent('Unpaid bill printed 21:05 for Rs 2,550 — the customer may have this bill. Give the discount anyway?');
    await user.click(within(confirm).getByRole('button', { name: 'Yes, give the discount' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const posts = stub.calls('POST', '/api/pos/orders/o9/discounts');
    expect(posts[1]?.body).toMatchObject({ printed_bill_ack: true });
    expect(headers(stub, 0)['Idempotency-Key']).not.toBe(headers(stub, 1)['Idempotency-Key']);
  });

  it('shows the banner up front when the screen printed the bill, and confirms before sending', async () => {
    const stub = stubApi({ 'POST /api/pos/orders/o9/discounts': () => json({ discount: discountOf(), order: pos5Order() }, 201) });
    const { user } = renderDiscount('DIRECT', { knownPrint: PRINT });
    const dialog = dialogOf('discount-dialog');
    expect(within(dialog).getByTestId('unpaid-print-banner')).toHaveTextContent('Unpaid bill printed 21:05 for Rs 2,550');
    await user.click(within(dialog).getByRole('button', { name: '5 %' }));
    await user.click(within(dialog).getByRole('button', { name: 'Complaint' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    expect(within(dialog).getByTestId('unpaid-print-confirm')).toBeInTheDocument();
    expect(stub.calls('POST', '/api/pos/orders/o9/discounts')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Yes, give the discount' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/orders/o9/discounts')[0]?.body).toMatchObject({ printed_bill_ack: true, value: '5.00' }));
  });

  it('DISCOUNT_CHANGED re-reads the order; DISCOUNT_EXISTS offers to remove the current discount', async () => {
    const existing = discountOf({ id: 'ds9' });
    let call = 0;
    const stub = stubApi({
      'POST /api/pos/orders/o9/discounts': () => (call++ === 0 ? apiError(409, 'DISCOUNT_CHANGED', 'changed') : apiError(409, 'DISCOUNT_EXISTS', 'exists', { discount: existing })),
      'GET /api/pos/orders/o9': () => json(pos5Order()),
      'POST /api/pos/discounts/ds9/remove': () => json({ order: pos5Order() }),
    });
    const { user } = renderDiscount('DIRECT');
    const dialog = dialogOf('discount-dialog');
    await user.click(within(dialog).getByRole('button', { name: '15 %' }));
    await user.click(within(dialog).getByRole('button', { name: 'Regular customer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    expect(await within(dialog).findByText(/The order changed meanwhile/)).toBeInTheDocument();
    await waitFor(() => expect(stub.calls('GET', '/api/pos/orders/o9')).toHaveLength(1));
    await user.click(within(dialog).getByRole('button', { name: 'Give discount' }));
    const remove = await within(dialog).findByTestId('remove-existing');
    await user.type(within(remove).getByLabelText(/Why remove it/), 'Wrong discount');
    await user.click(within(remove).getByRole('button', { name: 'Remove the current discount' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/discounts/ds9/remove')[0]?.body).toEqual({ reason: 'Wrong discount' }));
  });

  it('offers no deal part as a target', () => {
    stubApi({});
    renderDiscount('DIRECT');
    const dialog = dialogOf('discount-dialog');
    expect(within(dialog).queryByRole('radio', { name: /Fajita Pizza/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /1 × Deal 1/ })).toBeInTheDocument();
  });
});

function renderCancel(mode: 'DIRECT' | 'REQUEST', extra: { knownPrint?: typeof PRINT; order?: PosOrder; whole?: boolean } = {}) {
  const onDone = vi.fn();
  renderWithAuth(
    <CancelDialog order={extra.order ?? pos5Order()} mode={mode} whole={extra.whole ?? false} knownPrint={extra.knownPrint ?? null} onDone={onDone} onClose={() => {}} />,
    { role: mode === 'DIRECT' ? 'MANAGER' : 'CASHIER' },
  );
  return { onDone, user: userEvent.setup() };
}

describe('Cancel dialog (14.3)', () => {
  it('steppers up to what is left, the deal whole, the kitchen state, value and new total, Cancel now', async () => {
    const stub = stubApi({ 'POST /api/pos/orders/o9/cancellations': () => json({ cancellation: cancellationOf(), order: pos5Order() }, 201) });
    const { onDone, user } = renderCancel('DIRECT');
    const dialog = dialogOf('cancel-dialog');
    const pizza = within(dialog).getByTestId('cancel-line-l1');
    expect(pizza).toHaveTextContent('Ready — food made, kept as a spare');
    const more = within(pizza).getByRole('button', { name: 'More: Cancel Pizza Large' });
    await user.click(more);
    expect(within(dialog).getByTestId('cancel-live')).toHaveTextContent('Rs 850 · New total Rs 1,700');
    await user.click(more);
    expect(more).toBeDisabled();
    await user.click(within(pizza).getByRole('button', { name: 'Fewer: Cancel Pizza Large' }));
    const deal = within(dialog).getByTestId('cancel-line-l2');
    expect(deal).toHaveTextContent('1 × Fajita Pizza Medium, 1 × Pepsi');
    expect(deal).toHaveTextContent('Ready — food made, kept as a spare');
    await user.click(within(dialog).getByRole('button', { name: 'Wrong item' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel now' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'CANCELLED' })));
    expect(stub.calls('POST', '/api/pos/orders/o9/cancellations')[0]?.body).toEqual({
      scope: 'LINES', lines: [{ line_id: 'l1', quantity: 1 }], reason: 'Wrong item', expected_amount: '850.00',
    });
  });

  it('a discounted line is cancelled only whole ("Its discount is removed")', async () => {
    stubApi({});
    const order = pos5Order({ discounts: [discountOf({ id: 'ds2', line_id: 'l1', line_label: '2 × Pizza Large', kind: 'AMOUNT', value: '100.00', base_amount: '1700.00', amount: '100.00', counted_amount: '100.00' })] });
    const { user } = renderCancel('DIRECT', { order });
    const pizza = within(dialogOf('cancel-dialog')).getByTestId('cancel-line-l1');
    await user.click(within(pizza).getByRole('checkbox'));
    expect(pizza).toHaveTextContent('Its discount is removed');
    expect(within(dialogOf('cancel-dialog')).getByTestId('cancel-live')).toHaveTextContent('Rs 1,700 · New total Rs 850');
  });

  it('after an unpaid-bill print: the amber banner, Cancel now confirms, and 409 UNPAID_BILL_PRINTED re-opens it', async () => {
    let first = true;
    const stub = stubApi({
      'POST /api/pos/orders/o9/cancellations': () => {
        if (first) {
          first = false;
          return apiError(409, 'UNPAID_BILL_PRINTED', 'printed', { printed_at: '2026-12-13T16:05:00.000Z', total: '1050.00' });
        }
        return json({ cancellation: cancellationOf(), order: pos5Order() }, 201);
      },
    });
    const { onDone, user } = renderCancel('DIRECT', { knownPrint: { printed_at: '2026-12-13T15:00:00.000Z', total: '1050.00' } });
    const dialog = dialogOf('cancel-dialog');
    expect(within(dialog).getByTestId('unpaid-print-banner')).toHaveTextContent('Unpaid bill printed 20:00 for Rs 1,050 — the customer may have this bill.');
    await user.click(within(within(dialog).getByTestId('cancel-line-l2')).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: 'Customer left' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel now' }));
    expect(within(dialog).getByTestId('unpaid-print-confirm')).toHaveTextContent('Cancel anyway?');
    // The screen's own print was older: the server names the newest one; the confirmation opens again with it.
    await user.click(within(dialog).getByRole('button', { name: 'Yes, cancel' }));
    expect(await within(dialog).findByText(/Unpaid bill printed 21:05 for Rs 1,050/, { selector: 'p' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Yes, cancel' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(stub.calls('POST', '/api/pos/orders/o9/cancellations').map(call => (call.body as { printed_bill_ack?: boolean }).printed_bill_ack)).toEqual([true, true]);
  });

  it('a Cashier asks; an order out with a rider is cancelled only whole', async () => {
    const stub = stubApi({ 'POST /api/pos/orders/o9/cancellations': () => json({ approval_request: approvalRequest({ kind: 'CANCEL' }), order: pos5Order() }, 202) });
    const { onDone, user } = renderCancel('REQUEST', { order: pos5Order({ payment_state: 'WITH_RIDER', rider_id: 'r1' }) });
    const dialog = dialogOf('cancel-dialog');
    expect(screen.getByRole('heading', { name: 'Cancel order (customer refused)' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: 'Some items' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Customer changed mind' }));
    // 20 c: the food is out with the rider — "Did the food come back to the counter?" must be answered first.
    await user.click(within(dialog).getByRole('button', { name: 'Ask for approval' }));
    expect(within(dialog).getByText('Say whether the food came back.')).toBeInTheDocument();
    expect(stub.calls('POST', '/api/pos/orders/o9/cancellations')).toHaveLength(0);
    await user.click(within(dialog).getByRole('radio', { name: 'No — it stayed with the customer / rider' }));
    await user.click(within(dialog).getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ASKED' })));
    expect(stub.calls('POST', '/api/pos/orders/o9/cancellations')[0]?.body).toEqual({ scope: 'ORDER', reason: 'Customer changed mind', expected_amount: '2550.00', food_came_back: false });
  });

  it('20 c: a Ready (not Done) order is not asked about the food; an unpaid-bill print known from the order shows the banner up front', async () => {
    stubApi({});
    renderCancel('DIRECT', { order: pos5Order({ unpaid_bill_printed: { printed_at: '2026-12-13T16:05:00.000Z', total: '1050.00' } }) });
    const dialog = dialogOf('cancel-dialog');
    expect(within(dialog).queryByTestId('food-came-back')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('unpaid-print-banner')).toHaveTextContent('for Rs 1,050');
  });
});

describe("POS-4's delivery-charge dialog after an unpaid-bill print (6.16, N-1)", () => {
  it('a lower charge answered 409 UNPAID_BILL_PRINTED asks to confirm and resends with printed_bill_ack', async () => {
    let first = true;
    const stub = stubApi({
      'PUT /api/pos/orders/o9/delivery-charge': () => {
        if (first) {
          first = false;
          return apiError(409, 'UNPAID_BILL_PRINTED', 'printed', { printed_at: '2026-12-13T16:05:00.000Z', total: '1000.00' });
        }
        return json(pos5Order());
      },
    });
    const onSaved = vi.fn();
    renderWithAuth(<DeliveryChargeDialog target={{ area: GULBERG, areaCharge: '150.00', current: '150.00' }} orderId="o9" onSaved={onSaved} onClose={() => {}} />, { role: 'CASHIER' });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('New charge (Rs)'), '50');
    await user.click(screen.getByRole('button', { name: 'Near home' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const confirm = await screen.findByTestId('unpaid-print-confirm');
    expect(confirm).toHaveTextContent('Unpaid bill printed 21:05 for Rs 1,000 — the customer may have this bill. Lower the charge anyway?');
    await user.click(within(confirm).getByRole('button', { name: 'Yes, lower the charge' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(stub.calls('PUT', '/api/pos/orders/o9/delivery-charge').map(call => call.body)).toEqual([
      { delivery_charge: '50.00', expected_delivery_charge: '150.00', reason: 'Near home' },
      { delivery_charge: '50.00', expected_delivery_charge: '150.00', reason: 'Near home', printed_bill_ack: true },
    ]);
  });
});

describe('Order detail on the Counter (14.1, 14.6)', () => {
  beforeEach(() => {
    localStorage.setItem('pos.counter_id', 'k1');
    vi.spyOn(window, 'print').mockImplementation(() => {});
  });

  async function openDetail(order: PosOrder, role: 'CASHIER' | 'MANAGER', can: 'DIRECT' | 'REQUEST', routes = {}) {
    const row = orderRow({ id: 'o9', order_number: 1043, token_no: 23, items_total: '2550.00', payment_state: order.payment_state, pending_approval: order.pending_approval,
      // An order marked Done on another screen meanwhile is still on this board; its detail says Done.
      kitchen_status: order.kitchen_status === 'DONE' ? 'IN_KITCHEN' : order.kitchen_status });
    const start = payStart({ board: { in_kitchen: [row], ready: [], truncated: false }, can: { discount: can, cancel: can, refund: can } });
    const stub = stubApi(payRoutes({ 'GET /api/pos/orders/o9': () => json(order), ...routes }, start));
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role, route: '/pos' });
    await user.click(await screen.findByRole('tab', { name: /^Orders/ }));
    await user.click(await screen.findByRole('button', { name: /Open Token 23, order 1043/ }));
    await screen.findByTestId('order-money');
    return { stub, user };
  }

  it('an unpaid order offers Discount, Cancel items and Cancel order; the unpaid bill prints through the recording route', async () => {
    const { stub, user } = await openDetail(pos5Order(), 'MANAGER', 'DIRECT', {
      'POST /api/pos/orders/o9/unpaid-bill/print': () => json({ receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, total: '2550.00', printed_at: '2026-12-13T16:05:00.000Z' }) }),
    });
    const money = screen.getByTestId('order-money');
    expect(within(money).getByRole('button', { name: 'Discount' })).toBeInTheDocument();
    expect(within(money).getByRole('button', { name: 'Cancel items' })).toBeInTheDocument();
    expect(within(money).getByRole('button', { name: 'Cancel order' })).toBeInTheDocument();
    expect(screen.getByTestId('order-total')).toHaveTextContent('2,550');
    await user.click(screen.getByRole('button', { name: /Print bill \(unpaid\)/ }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1));
    expect(stub.calls('GET', '/api/pos/orders/o9/bill')).toHaveLength(0);
    expect(await within(money).findByText('Unpaid bill printed 21:05 for Rs 2,550.')).toBeInTheDocument();
    await user.click(within(money).getByRole('button', { name: 'Cancel items' }));
    expect(within(dialogOf('cancel-dialog')).getByTestId('unpaid-print-banner')).toBeInTheDocument();
  });

  const NOT_KEPT = 'Nothing was kept as a spare: no business day was open. If the food is thrown away, write the wastage by hand.';
  const SEEN = 'The kitchen sees it until it taps Seen.';
  it.each([
    ['the food came back and no spare was kept (no day open)', 'Yes — keep it as a spare', 0, NOT_KEPT, SEEN],
    ['the food came back and is a spare', 'Yes — keep it as a spare', 2, SEEN, NOT_KEPT],
    ['the food stayed with the customer', 'No — it stayed with the customer / rider', 0, SEEN, NOT_KEPT],
  ] as const)('PKQ-356: a served order cancelled, %s: the message says what is true', async (_, choice, kept, shown, hidden) => {
    const served = cancellationOf({
      scope: 'ORDER', amount: '2550.00', kept_as_spare: kept,
      lines: [{ ...cancellationOf().lines[0]!, stage: 'AFTER_DONE', needs_seen: false, spare_id: kept > 0 ? 'sp1' : null }],
    });
    const { user } = await openDetail(pos5Order({ kitchen_status: 'DONE' }), 'MANAGER', 'DIRECT', {
      'POST /api/pos/orders/o9/cancellations': () => json({ cancellation: served, order: pos5Order({ kitchen_status: 'DONE', cancellations: [served] }) }, 201),
    });
    await user.click(within(screen.getByTestId('order-money')).getByRole('button', { name: 'Cancel order' }));
    const dialog = dialogOf('cancel-dialog');
    await user.click(within(dialog).getByRole('radio', { name: choice }));
    await user.click(within(dialog).getByRole('button', { name: 'Customer changed mind' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel now' }));
    expect(await screen.findByText('Order cancelled')).toBeInTheDocument();
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(hidden)).not.toBeInTheDocument();
  });

  it('a Cashier sees "Ask for discount"; a waiting request shows the panel with Withdraw and blocks Pay', async () => {
    const waiting = pos5Order({ pending_approval: 'DISCOUNT', approval_request: approvalRequest() });
    const { stub, user } = await openDetail(waiting, 'CASHIER', 'REQUEST', {
      'POST /api/pos/approval-requests/ar12/withdraw': () => json({ approval_request: approvalRequest({ status: 'WITHDRAWN' }), order: pos5Order() }),
    });
    const panel = screen.getByTestId('waiting-panel');
    expect(panel).toHaveTextContent('Waiting for approval');
    expect(panel).toHaveTextContent('10 % discount (AR-12)');
    expect(within(screen.getByTestId('order-money')).queryByRole('button', { name: /discount/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay' })).toBeDisabled();
    await user.click(within(panel).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/approval-requests/ar12/withdraw')).toHaveLength(1));
    expect(await within(screen.getByTestId('order-money')).findByRole('button', { name: 'Ask for discount' })).toBeInTheDocument();
  });

  it('21.6: another cashier\'s waiting request comes reduced: who asked and when, no amount or reason, no Withdraw; Pay stays blocked', async () => {
    const reduced = { id: 'ar12', request_number: 12, kind: 'DISCOUNT' as const, status: 'PENDING' as const, requested_by_name: 'Bilal', created_at: '2026-12-13T09:00:00.000Z' };
    await openDetail(pos5Order({ pending_approval: 'DISCOUNT', approval_request: reduced }), 'CASHIER', 'REQUEST');
    const panel = screen.getByTestId('waiting-panel');
    expect(panel).toHaveTextContent('Waiting for approval');
    expect(panel).toHaveTextContent('Discount (AR-12)');
    expect(within(panel).getByTestId('waiting-reduced')).toHaveTextContent(/^Asked by Bilal at \d{2}:\d{2}$/);
    expect(panel).not.toHaveTextContent('Regular customer');
    expect(within(panel).queryByRole('button', { name: 'Withdraw' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay' })).toBeDisabled();
  });

  it('shows the outcome: REJECTED with the note, STALE with "Ask again" (the dialog pre-filled)', async () => {
    const stale = pos5Order({ approval_request: approvalRequest({ status: 'STALE', decided_by_name: 'Ahmed', decided_at: '2026-12-13T09:05:00.000Z' }) });
    const { user } = await openDetail(stale, 'CASHIER', 'REQUEST');
    const panel = screen.getByTestId('waiting-panel');
    expect(within(panel).getByTestId('waiting-outcome')).toHaveTextContent('Not approved: the order changed (Ahmed) — ask again');
    await user.click(within(panel).getByRole('button', { name: 'Ask again' }));
    const dialog = dialogOf('discount-dialog');
    expect(within(dialog).getByLabelText('Percent')).toHaveValue('10');
    expect(within(dialog).getByLabelText(/^Reason/)).toHaveValue('Regular customer');
  });

  it('a paid order offers Refund instead of cancel; a cancelled line reads "2 → 1"', async () => {
    const paid = pos5Order({
      payment_state: 'PAID', bill: { id: 'b1201', bill_number: 1201, total: '1700.00', paid_at: '2026-12-13T12:00:02.000Z' },
      figures: { ...pos5Order().figures, cancelled_total: '850.00', bill_total: '1700.00', refundable: '1700.00' },
      lines: [{ ...PIZZA_LINE, cancelled_quantity: 1, left_quantity: 1 }], cancellations: [cancellationOf()],
    });
    await openDetail(paid, 'MANAGER', 'DIRECT', { 'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: receipt() }) });
    const money = screen.getByTestId('order-money');
    expect(within(money).getByRole('button', { name: 'Refund' })).toBeInTheDocument();
    expect(within(money).queryByRole('button', { name: 'Cancel items' })).not.toBeInTheDocument();
    expect(screen.getByTestId('order-detail')).toHaveTextContent('2 → 1 × Pizza Large');
    expect(screen.getByTestId('order-cancelled-line')).toHaveTextContent('−850');
    expect(within(money).getByRole('list', { name: 'Cancellations' })).toHaveTextContent('1 × Pizza Large (Ready — food made, kept as a spare, kitchen not seen yet)');
  });
});
