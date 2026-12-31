import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { trailLine } from '../../activity/trail-text';
import { SETTING_GROUPS } from '../../settings/settings-list';
import { refundTaxTwoRates, returnedItemsRefund, spreadRefund } from '../approvals/discount-math';
import { ApprovalsPage } from '../approvals/ApprovalsPage';
import { RefundDialog } from '../approvals/RefundDialog';
import { searchOrders } from '../feedback/OrderPicker';
import { draftErrors, todayDraft } from '../lists/DoneOrders';
import { billNumberText, isBillNumber } from '../money';
import { BillingSetupPage } from '../pay/BillingSetupPage';
import { PayDialog, type PayDialogProps } from '../pay/PayDialog';
import { BillReceipt } from '../pay/receipt/Receipts';
import { RefundSlip } from '../pay/receipt/RefundSlip';
import { ShiftFiguresView } from '../pay/shift-parts';
import { BillWisePage } from '../reports/BillWisePage';
import { DayReportPage } from '../reports/DayReportPage';
import { DaySummary80 } from '../reports/DaySummary80';
import { ZReportPage } from '../reports/ZReportPage';
import { ZSlip80 } from '../reports/ZSlip80';
import { ReceiveDialog } from '../riders/ReceiveDialog';
import { RiderReceiptPrint } from '../riders/receipt/RiderReceipt';
import { RiderSlipPrint } from '../riders/receipt/RiderSlip';
import { WriteoffDialog } from '../riders/WriteoffDialog';
import type { Bill, BillSettings, PaymentMethod, PosOrder, TaxLine } from '../types';
import { renderCustomers } from './customer-routes';
import { DAY } from './pos2-fixtures';
import { ALI, bill, CARD, CASH, CREDIT, creditRequest, customerDetail, JAZZ, json, NO_TAX, paidOrder, receipt, shiftDetail } from './pos3-fixtures';
import { H1, H2, outstanding, riderReceipt, slip } from './pos4-fixtures';
import { dayReport, NOW_FIGURES, paidPos5Order, refundReceipt, refundRequest } from './pos5-fixtures';
import { zReport } from './sales-report-fixtures';

/* Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 7): the screens with two tax rates, the bill mark and the tax invoice. */

const TWO: BillSettings = { ...NO_TAX, tax: { mode: 'EXCLUSIVE', rate: '15.00', digital_rate: '8.00', label: 'GST' }, bill_mark: null, next_bill_number: 15241, tax_invoice: { on: false, authority: null, registered_name: null, registration_no: null } };
const INCLUDED: BillSettings = { ...TWO, tax: { ...TWO.tax!, mode: 'INCLUSIVE' } };
const BANK: PaymentMethod = { id: 'm-bank', name: 'Meezan', kind: 'BANK', reference_required: false, sort_order: 5, active: true, tax_group: 'DIGITAL' };
const METHODS: PaymentMethod[] = [{ ...CASH, tax_group: 'CASH' }, { ...CARD, reference_required: false, tax_group: 'DIGITAL' }, { ...JAZZ, tax_group: 'DIGITAL' }, BANK, { ...CREDIT, tax_group: 'CASH' }];
const LINES: TaxLine[] = [{ tax_group: 'CASH', rate: '15.00', base: '500.00', amount: '75.00' }, { tax_group: 'DIGITAL', rate: '8.00', base: '500.00', amount: '40.00' }];
const SPLIT_TAX = { mode: 'EXCLUSIVE' as const, rate: '15.00', label: 'GST', amount: '115.00' };

beforeEach(() => {
  vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Billing setup (7.1)', () => {
  async function open(settings: BillSettings, routes: Record<string, RouteHandler> = {}) {
    const api = stubApi({ 'GET /api/pos/bill-settings': () => json(settings), 'GET /api/pos/payment-methods': () => json(METHODS), 'PUT /api/pos/bill-settings': () => json(settings), ...routes });
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    await screen.findByRole('radio', { name: /No tax/ });
    return { api, user: userEvent.setup(), sent: () => api.calls('PUT', '/api/pos/bill-settings').at(-1)?.body };
  }
  const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Save billing settings' }));

  it('two rates and the table of payments: Cash fixed, a moved method goes with the save, after the confirmation', async () => {
    const { user, sent, api } = await open({ ...TWO, tax: null });
    expect(screen.queryByRole('table', { name: 'Kaunsa payment kis rate par' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Added to the price/ }));
    await user.type(screen.getByLabelText(/^Cash rate/), '15');
    expect(screen.getByLabelText(/^Digital rate/)).toHaveValue('15'); // one rate for all until another is typed
    await user.clear(screen.getByLabelText(/^Digital rate/));
    await user.type(screen.getByLabelText(/^Digital rate/), '8');
    const cash = screen.getByTestId('rate-m-cash');
    expect(cash).toHaveTextContent('Cash par hamesha cash rate lagta hai');
    expect(within(cash).queryByRole('radio')).not.toBeInTheDocument();
    expect(cash).toHaveTextContent('15%');
    expect(screen.getByTestId('rate-m-card')).toHaveTextContent('8%');
    await user.click(within(screen.getByRole('radiogroup', { name: 'Credit (udhaar) ka rate' })).getByRole('radio', { name: 'Digital rate' }));
    expect(within(screen.getByTestId('receipt-preview')).getByText('GST 8%')).toBeInTheDocument();
    await save(user);
    expect(screen.getByTestId('tax-confirm')).toHaveTextContent('GST 15% (cash) and 8% (digital) will be added to every new bill.');
    expect(api.calls('PUT', '/api/pos/bill-settings')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, save' }));
    await waitFor(() =>
      expect(sent()).toEqual({
        tax: { mode: 'EXCLUSIVE', rate: '15.00', digital_rate: '8.00', label: 'GST' }, receipt_header: NO_TAX.receipt_header, receipt_footer: NO_TAX.receipt_footer,
        method_groups: [{ method_id: 'm-credit', tax_group: 'DIGITAL' }],
      }),
    );
  });

  it('the bill mark: capital letters, the next bill, no tax question; a wrong mark is not saved', async () => {
    const { user, sent } = await open(TWO);
    expect(screen.getByTestId('next-bill')).toHaveTextContent(/^15241$/);
    await user.type(screen.getByLabelText('Nishan (marzi ho to)'), '1A');
    expect(screen.getByRole('button', { name: 'Save billing settings' })).toBeDisabled();
    await user.clear(screen.getByLabelText('Nishan (marzi ho to)'));
    await user.type(screen.getByLabelText('Nishan (marzi ho to)'), 'itp');
    expect(screen.getByTestId('next-bill')).toHaveTextContent('ITP-15241');
    await save(user);
    await waitFor(() => expect(sent()).toMatchObject({ bill_mark: 'ITP' }));
    expect(sent()).not.toHaveProperty('tax_invoice');
    expect(sent()).not.toHaveProperty('method_groups');
  });

  it('the tax invoice goes on only with tax and three texts, and says that nothing goes to the authority', async () => {
    const { user, sent } = await open(TWO);
    const invoice = screen.getByRole('switch', { name: 'Tax invoice' });
    expect(screen.getByTestId('tax-invoice-note')).toHaveTextContent('Is switch se bill idaray ko nahi jata.');
    expect(invoice).toBeDisabled();
    await user.type(screen.getByLabelText('Idara'), 'SRB');
    await user.type(screen.getByLabelText('Registered naam'), 'Ideal Tasty Point');
    expect(invoice).toBeDisabled();
    await user.type(screen.getByLabelText('Registration number'), '0000000-0');
    await user.click(invoice);
    expect(within(screen.getByTestId('receipt-preview')).getByTestId('receipt-tax-invoice')).toHaveTextContent('TAX INVOICEIdeal Tasty PointRegistration no (SRB): 0000000-0');
    await user.click(screen.getByRole('radio', { name: /No tax/ }));
    expect(screen.getByText(/Tax invoice on hai: tax chalu rakhein/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save billing settings' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /Added to the price/ }));
    await save(user);
    await waitFor(() => expect(sent()).toMatchObject({ tax_invoice: { on: true, authority: 'SRB', registered_name: 'Ideal Tasty Point', registration_no: '0000000-0' } }));
  });

  it('409 TAX_LOCKED_RIDERS_OUT in plain words; All settings lead to the sections', async () => {
    const { user } = await open(TWO, { 'PUT /api/pos/bill-settings': () => apiError(409, 'TAX_LOCKED_RIDERS_OUT', 'x', { count: 1 }) });
    await user.click(within(screen.getByRole('radiogroup', { name: 'Card ka rate' })).getByRole('radio', { name: 'Cash rate' }));
    await save(user);
    await user.click(screen.getByRole('button', { name: 'Yes, save' }));
    expect(await screen.findByText(/unpaid bills are out with riders. Receive the riders' money first/)).toBeInTheDocument();
    const links = SETTING_GROUPS[0]!.items.map(entry => entry.to).filter(to => to.startsWith('/pos/billing#'));
    expect(links).toEqual(expect.arrayContaining(['/pos/billing#tax', '/pos/billing#bill-number', '/pos/billing#tax-invoice']));
    for (const link of links) expect(document.getElementById(link.split('#')[1]!), link).not.toBeNull();
  });
});

describe('the payment window (7.2)', () => {
  function open(props: Partial<PayDialogProps> = {}, routes: Record<string, RouteHandler> = {}) {
    const api = stubApi({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill({ bill_label: 'ITP-1201' }), receipt: receipt() }, 201), ...routes });
    const onStartChanged = vi.fn();
    const all: PayDialogProps = {
      target: { kind: 'CART', label: 'Takeaway', subtotal: '1000.00', orderBody: { order_type: 'TAKEAWAY' } as never },
      methods: METHODS, billSettings: TWO, canCredit: true, owner: { userId: 'u', branchId: 'b' }, liveRowOf: () => undefined,
      onOrder: vi.fn(), onCartSent: vi.fn(), onCartRefusal: vi.fn(), onStartChanged, onWatch: vi.fn(), print: vi.fn(), onClose: vi.fn(), ...props,
    };
    const view = renderWithAuth(<PayDialog {...all} />, { role: 'CASHIER' });
    return { api, user: userEvent.setup(), onStartChanged, view, sent: () => api.calls('POST', '/api/pos/orders/pay-and-send').at(-1)?.body as { payment: { expected_bill_total: string; parts: { method_id: string; amount: string }[] } } };
  }
  type User = ReturnType<typeof userEvent.setup>;
  const total = () => screen.getByTestId('pay-total').textContent;
  const taxes = () => screen.getAllByTestId('pay-tax').map(line => line.textContent);
  const by = (user: User, name: string) => user.click(within(screen.getByRole('group', { name: 'Pay by' })).getByRole('button', { name }));
  async function add(user: User, name: string) {
    await user.click(screen.getByRole('button', { name: '+ Add method' }));
    await user.click(within(screen.getByRole('group', { name: 'Add method' })).getByRole('button', { name }));
  }
  async function type(user: User, label: string, value: string) {
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), value);
  }
  const sentParts = (body: { payment: { expected_bill_total: string; parts: { method_id: string; amount: string }[] } }) => [body.payment.expected_bill_total, ...body.payment.parts.map(part => `${part.method_id} ${part.amount}`)];

  it('starts with cash; the total follows the method (1,150 / 1,080)', async () => {
    const { user, sent } = open();
    expect([total(), taxes()]).toEqual(['Rs 1,150', ['GST 15%150']]);
    await by(user, 'Card');
    expect([total(), taxes()]).toEqual(['Rs 1,080', ['GST 8%80']]);
    await user.click(screen.getByRole('button', { name: 'Pay Rs 1,080 & Send' }));
    expect(await screen.findByTestId('pay-result')).toHaveTextContent('Paid · Bill ITP-1201');
    expect(sentParts(sent())).toEqual(['1080.00', 'm-card 1080.00']);
  });

  it('card 540 typed: the cash is 575, both tax lines, total 1,115; cash typed instead makes the card the rest', async () => {
    const { user, sent } = open();
    await add(user, 'Card');
    expect(total()).toBe('Rs 1,080');
    await type(user, 'Card amount', '540');
    expect([total(), taxes()]).toEqual(['Rs 1,115', ['GST 8% (500 par)40', 'GST 15% (500 par)75']]);
    expect(screen.getByLabelText('Cash amount')).toHaveValue('575');
    await type(user, 'Cash amount', '500');
    expect(screen.getByLabelText('Card amount')).toHaveValue('610.44');
    expect(total()).toBe('Rs 1,110.44');
    await type(user, 'Card amount', '540');
    await user.click(screen.getByRole('button', { name: 'Exact' }));
    await user.click(screen.getByRole('button', { name: 'Pay Rs 1,115 & Send' }));
    await screen.findByTestId('pay-result');
    expect(sentParts(sent())).toEqual(['1115.00', 'm-cash 575.00', 'm-card 540.00']);
  });

  it('two digital parts share one rate; removing a part gives the rest to who is left; more than the bill cannot be paid', async () => {
    const { user } = open();
    await by(user, 'Card');
    await add(user, 'JazzCash');
    await type(user, 'Card amount', '300');
    expect(screen.getByLabelText('JazzCash amount')).toHaveValue('780');
    expect(total()).toBe('Rs 1,080');
    await type(user, 'Card amount', '1080.01');
    expect(screen.getByRole('button', { name: /^Pay Rs/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove JazzCash' }));
    expect(screen.getByLabelText('Card amount')).toHaveValue('1080');
  });

  it('tax inside the prices: the total stays 1,000, the taxes follow', async () => {
    const { user } = open({ billSettings: INCLUDED });
    expect([total(), taxes()]).toEqual(['Rs 1,000', ['Includes GST 15%130.43']]);
    await add(user, 'Card');
    await type(user, 'Card amount', '540');
    expect([total(), taxes()]).toEqual(['Rs 1,000', ['Includes GST 8% (500 par)40', 'Includes GST 15% (400 par)60']]);
  });

  it('Cash & Send and Pay in Bank take the total of their rate', async () => {
    const quick = open({ quick: 'CONFIRM' });
    expect(screen.getByLabelText('Amount given')).toHaveValue('1150');
    quick.view.unmount();
    const { user, sent } = open({ quick: 'BANK' });
    expect(total()).toBe('Rs 1,080');
    await user.keyboard('{Enter}');
    await screen.findByTestId('pay-result');
    expect(sentParts(sent())).toEqual(['1080.00', 'm-bank 1080.00']);
  });

  it('credit only (Market Delivery): the whole bill at the rate of Credit, also when the Owner moved it', () => {
    const first = open({ creditOnly: { customerId: 'cu1', customer: ALI } });
    expect(screen.getByRole('button', { name: 'Send (udhaar) Rs 1,150' })).toBeEnabled();
    expect(screen.getByTestId('over-limit-warning')).toHaveTextContent('Over the limit by Rs 750');
    first.view.unmount();
    open({ creditOnly: { customerId: 'cu1', customer: ALI }, methods: METHODS.map(method => (method.kind === 'CREDIT' ? { ...method, tax_group: 'DIGITAL' } : method)) });
    expect(screen.getByRole('button', { name: 'Send (udhaar) Rs 1,080' })).toBeEnabled();
  });

  it('over the limit with a card part: the approval is asked with the same split; without credit the cash takes the rest', async () => {
    let refuse = true;
    const { user, sent } = open({}, {
      'GET /api/pos/customers': () => json([ALI]),
      'POST /api/pos/orders/pay-and-send': () => {
        if (refuse) return apiError(409, 'CREDIT_LIMIT_EXCEEDED', 'over', { customer: ALI, credit_amount: '575.00', over_by: '175.00', can_request_approval: true });
        return json({ order: paidOrder({ payment_state: 'APPROVAL_PENDING', bill: null }), bill: null, receipt: null, credit_request: creditRequest() }, 201);
      },
    });
    await by(user, 'Card');
    await add(user, 'Credit (udhaar)');
    await type(user, 'Card amount', '540');
    expect(screen.getByLabelText('Credit (udhaar) amount')).toHaveValue('575');
    await user.type(screen.getByLabelText('Credit customer (phone or name)'), '0300');
    await user.click(await screen.findByRole('button', { name: /Ali Traders/ }));
    await user.click(screen.getByRole('button', { name: 'Pay Rs 1,115 & Send' }));
    await screen.findByTestId('over-limit-panel');
    await user.click(screen.getByRole('button', { name: 'Pay by cash / card instead' }));
    expect(screen.getByLabelText('Cash amount')).toHaveValue('575');
    await add(user, 'Credit (udhaar)');
    await user.click(screen.getByRole('button', { name: 'Remove Cash' }));
    await user.type(screen.getByLabelText('Credit customer (phone or name)'), '0300');
    await user.click(await screen.findByRole('button', { name: /Ali Traders/ }));
    await user.click(screen.getByRole('button', { name: 'Pay Rs 1,115 & Send' }));
    await screen.findByTestId('over-limit-panel');
    refuse = false;
    await user.click(screen.getByRole('button', { name: 'Ask for approval' }));
    await screen.findByTestId('waiting-panel');
    expect(sent().payment).toMatchObject({ expected_bill_total: '1115.00', credit_over_limit: 'REQUEST_APPROVAL', parts: expect.arrayContaining([expect.objectContaining({ amount: '540.00' }), expect.objectContaining({ amount: '575.00', customer_id: 'cu1' })]) });
  });

  it('409 with other rates: the new figures from the setting of the server, the typed card kept, a new key; from one rate to two as well', async () => {
    const changed: BillSettings = { ...TWO, tax: { ...TWO.tax!, rate: '16.00', digital_rate: '5.00' } };
    for (const before of [TWO, { ...TWO, tax: null }]) {
      let attempt = 0;
      const { user, sent, onStartChanged, view } = open({ billSettings: before }, {
        'POST /api/pos/orders/pay-and-send': () => {
          attempt += 1;
          if (attempt > 1) return json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201);
          return apiError(409, 'BILL_TOTAL_CHANGED', 'changed', { subtotal: '1000.00', delivery_charge: '0.00', cancelled_total: '0.00', discount_total: '0.00', total: '1103.42', tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST', amount: '103.42' }, bill_settings: changed });
        },
      });
      await add(user, 'Card');
      await type(user, 'Card amount', '540');
      await user.type(screen.getByLabelText('Amount given'), '1000');
      await user.click(screen.getByRole('button', { name: /^Pay Rs/ }));
      expect(await screen.findByTestId('pay-error')).toHaveTextContent('The bill total changed');
      expect([total(), taxes()]).toEqual(['Rs 1,103.42', ['GST 5% (514.29 par)25.71', 'GST 16% (485.71 par)77.71']]);
      expect(screen.queryByText('Cancelled items')).not.toBeInTheDocument();
      expect(onStartChanged).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole('button', { name: 'Pay Rs 1,103.42 & Send' }));
      await screen.findByTestId('pay-result');
      expect(sentParts(sent())).toEqual(['1103.42', 'm-cash 563.42', 'm-card 540.00']);
      view.unmount();
    }
  });

  it('a lost answer: Retry sends the very same payment', async () => {
    let attempt = 0;
    const { user, api } = open({}, {
      'POST /api/pos/orders/pay-and-send': () => {
        attempt += 1;
        if (attempt === 1) throw new TypeError('Failed to fetch');
        return json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201);
      },
    });
    await by(user, 'Card');
    await user.click(screen.getByRole('button', { name: 'Pay Rs 1,080 & Send' }));
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByTestId('pay-result');
    const [first, second] = api.calls('POST', '/api/pos/orders/pay-and-send');
    expect(second!.body).toEqual(first!.body);
  });

  it('an unpaid order: its discount and delivery charge are in the base; another setting than known is read again', async () => {
    const unpaid = receipt({
      kind: 'UNPAID_BILL', bill_number: null, payments: [], subtotal: '1100.00', discount_total: '250.00', delivery_charge: '150.00', delivery_area_name: 'Gulberg',
      tax: { mode: 'EXCLUSIVE', rate: '15.00', label: 'GST', amount: '150.00' }, total: '1150.00', digital_total: '1080.00',
    });
    const target = { kind: 'ORDER' as const, orderId: 'o1', label: 'Token 1' };
    const routes = { 'GET /api/pos/orders/o1/bill': () => json({ bill: null, receipt: unpaid }) };
    const known = open({ target }, routes);
    expect(await screen.findByTestId('pay-total')).toHaveTextContent('Rs 1,150');
    await by(known.user, 'Card');
    expect(total()).toBe('Rs 1,080');
    expect(known.onStartChanged).not.toHaveBeenCalled();
    known.view.unmount();
    const stale = open({ target, billSettings: { ...TWO, tax: { ...TWO.tax!, digital_rate: '9.00' } } }, routes);
    await screen.findByTestId('pay-total');
    expect(stale.onStartChanged).toHaveBeenCalledTimes(1);
  });

  it.each([['tax off', { ...TWO, tax: null }, 'Rs 1,000'], ['one rate', { ...TWO, tax: { ...TWO.tax!, digital_rate: '15.00' } }, 'Rs 1,150']] as [string, BillSettings, string][])('%s: exactly the window before this slice', async (_name, settings, expected) => {
    const html = async (billSettings: BillSettings, methods: PaymentMethod[]) => {
      const { user, view } = open({ billSettings, methods });
      const steps = [view.container.innerHTML];
      await by(user, 'Card');
      steps.push(view.container.innerHTML);
      expect(total()).toBe(expected);
      await add(user, 'JazzCash');
      expect(screen.getByLabelText('JazzCash amount')).toHaveValue('');
      expect(screen.queryByText('(takes the rest)')).not.toBeInTheDocument();
      steps.push(view.container.innerHTML);
      view.unmount();
      return steps.map(text => text.replace(/_r_[a-z0-9]+_|«[^»]*»/g, ''));
    };
    // The same with the keys of the slice and with an answer that has none of them.
    const { tax } = settings;
    const old: BillSettings = { ...NO_TAX, tax: tax && { mode: tax.mode, rate: tax.rate, label: tax.label } };
    expect(await html(settings, METHODS)).toEqual(await html(old, METHODS.map(method => Object.fromEntries(Object.entries(method).filter(([key]) => key !== 'tax_group')) as unknown as PaymentMethod)));
  });
});

describe('slips (7.3)', () => {
  const unpaid = receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], paid_at: null, subtotal: '1000.00', total: '1150.00', tax: { mode: 'EXCLUSIVE', rate: '15.00', label: 'GST', amount: '150.00' }, tax_lines: [], digital_total: '1080.00', digital_rate: '8.00' });

  it('an unpaid bill has both totals and the tax in each; with the tax inside one total; with one rate as before', () => {
    const { rerender } = render(<BillReceipt receipt={unpaid} />);
    expect(screen.getByTestId('receipt-two-totals')).toHaveTextContent('Cash dein toRs 1,150Card / onlineRs 1,080GST shamil: 150 cash (15%), 80 card / online (8%)');
    expect(screen.queryByText('TOTAL')).not.toBeInTheDocument();
    rerender(<BillReceipt receipt={{ ...unpaid, total: '1000.00', digital_total: '1000.00', tax: { mode: 'INCLUSIVE', rate: '15.00', label: 'GST', amount: '130.43' } }} />);
    expect(screen.queryByTestId('receipt-two-totals')).not.toBeInTheDocument();
    expect(screen.getByTestId('receipt')).toHaveTextContent('Includes GST 15% (cash)130.43Includes GST 8% (card / online)74.07');
    rerender(<BillReceipt receipt={{ ...unpaid, digital_total: null, digital_rate: null }} />);
    expect(screen.getByText('GST 15%')).toBeInTheDocument();
    expect(screen.getByText('TOTAL')).toBeInTheDocument();
  });

  it('a paid bill: one tax line per rate, its number with the mark, the tax invoice of the bill or nothing', () => {
    const paid = receipt({ subtotal: '1000.00', total: '1115.00', tax: SPLIT_TAX, tax_lines: LINES, bill_label: 'ITP-1201', tax_invoice: { authority: 'SRB', registered_name: 'Ideal Tasty Point', registration_no: '0000000-0' } });
    const { rerender } = render(<BillReceipt receipt={paid} />);
    const text = screen.getByTestId('receipt').textContent;
    expect(text).toContain('GST 8% (500 par)40GST 15% (500 par)75TOTAL1,115');
    expect(text).toContain('Bill ITP-1201 · Order #1043');
    expect(screen.getByTestId('receipt-tax-invoice')).toHaveTextContent('Registration no (SRB): 0000000-0');
    rerender(<BillReceipt receipt={{ ...paid, tax_invoice: null, bill_label: '1201' }} />);
    expect(screen.queryByTestId('receipt-tax-invoice')).not.toBeInTheDocument();
    expect(screen.getByTestId('receipt')).toHaveTextContent('Bill 1201 ·');
  });

  it('the rider slip has both totals and he brings the cash total; the rider receipt what was received', () => {
    const { unmount } = render(<RiderSlipPrint slip={slip({ handovers: [{ ...H1, digital_total: '1737.39' }, H2] })} />);
    expect(screen.getAllByTestId('rider-slip-digital')).toHaveLength(1);
    expect(screen.getByTestId('rider-slip-digital')).toHaveTextContent('Card / online: Rs 1,737.39');
    expect(screen.getByTestId('rider-slip-bring-back')).toHaveTextContent('Rs 3,900');
    unmount();
    const [cash, jazz, before] = riderReceipt().lines;
    render(<RiderReceiptPrint receipt={riderReceipt({ lines: [cash!, { ...jazz!, received: '986.09', bill_label: `ITP-${jazz!.bill_number}` }, before!] })} />);
    expect(screen.getAllByTestId('rider-receipt-line')[1]).toHaveTextContent('986.09');
    expect(screen.getAllByTestId('rider-receipt-line')[1]).toHaveTextContent(`Bill ITP-${jazz!.bill_number}`);
  });

  it('the refund slip has one tax line per rate when money of both went back, else the one line as before', () => {
    const { rerender } = render(<RefundSlip receipt={refundReceipt({ tax_amount: '81.50', bill_label: 'ITP-1201', tax_lines: [{ tax_group: 'CASH', rate: '15.00', base: '326.09', amount: '48.91' }, { tax_group: 'DIGITAL', rate: '8.00', base: '407.41', amount: '32.59' }] })} />);
    expect(screen.getByTestId('refund-slip')).toHaveTextContent('Includes GST 15%Rs 48.91Includes GST 8%Rs 32.59');
    expect(screen.getByTestId('refund-slip')).toHaveTextContent('Bill ITP-1201');
    rerender(<RefundSlip receipt={refundReceipt({ tax_amount: '26.09', tax_lines: [{ tax_group: 'CASH', rate: '15.00', base: '173.91', amount: '26.09' }] })} />);
    expect(screen.getByTestId('refund-slip')).toHaveTextContent('Includes GSTRs 26.09');
  });
});

describe('riders (7.4)', () => {
  const handovers = [{ ...H1, amount_due: '1150.00', digital_total: '1080.00' }, { ...H2, amount_due: '1150.00', digital_total: '1080.00' }];

  it('the amount follows the method of each order; another total from the server reads the methods again', async () => {
    const api = stubApi({
      'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers, change: [] })),
      'GET /api/pos/payment-methods': () => json(METHODS.map(method => (method.id === 'm-jazz' ? { ...method, tax_group: 'CASH' } : method))),
      'POST /api/pos/riders/r1/receipts': () => apiError(409, 'RIDER_TOTAL_CHANGED', 'x', { outstanding: outstanding({ handovers, change: [] }) }),
    });
    const user = userEvent.setup();
    renderWithAuth(
      <ReceiveDialog riderId="r1" riderName="Imran" methods={METHODS} hasShift canReceive openDate="2026-12-13" offsetMs={0} receiptText={{ header: null, footer: null }} onReceived={vi.fn()} print={vi.fn()} onClose={vi.fn()} />,
      { role: 'CASHIER' },
    );
    expect(await screen.findByTestId('receive-cash')).toHaveTextContent('Take Rs 2,300 cash from Imran');
    await user.click(within(screen.getByRole('radiogroup', { name: `Method for order ${H2.order_number}` })).getByRole('radio', { name: 'JazzCash' }));
    expect(screen.getByTestId('receive-totals')).toHaveTextContent('OrdersRs 2,230');
    expect(screen.getByTestId('receive-cash')).toHaveTextContent('Take Rs 1,150 cash from Imran');
    expect(screen.getByTestId('receive-non-cash')).toHaveTextContent('Rs 1,080');
    await user.click(screen.getByRole('button', { name: 'Receive & print' }));
    await waitFor(() => expect(screen.getByTestId('receive-totals')).toHaveTextContent('OrdersRs 2,300'));
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')[0]!.body).toMatchObject({ expected_total: '2230.00' });
  });

  it('a write-off takes the cash total', async () => {
    stubApi({ 'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers, change: [] })) });
    renderWithAuth(<WriteoffDialog rider={{ id: 'r1', name: 'Imran' }} onDone={vi.fn()} onClose={vi.fn()} />, { role: 'MANAGER' });
    await userEvent.click(await screen.findByLabelText(`Write off order #${H1.order_number}`));
    expect(screen.getByTestId('writeoff-total')).toHaveTextContent('Rs 1,150 will be written off');
  });
});

describe('a refund of a two-rate bill (7.4)', () => {
  const payment = (id: string, kind: 'CASH' | 'CARD', amount: string, refunded = '0.00'): Bill['payments'][number] => ({
    id, refunded, part_no: kind === 'CASH' ? 1 : 2, method_id: `m-${id}`, method_name: kind === 'CASH' ? 'Cash' : 'Card', method_kind: kind, amount, reference: null, tendered: null, change_due: null, tax_group: kind === 'CASH' ? 'CASH' : 'DIGITAL',
  });
  /** Of the refunds before only their taxes count here. */
  const before = (...taxes: [string, string][]): Bill['refunds'] => taxes.map(([tax_amount, digital_tax_amount], index) => (
    { id: `r${index}`, refund_number: index + 1, amount: '0.00', tax_amount, digital_tax_amount, reason: '', refunded_by_name: '', approved_by_name: null, created_at: '', business_date: '' }));
  const split = (cashBack = '0.00', cardBack = '0.00', refunds: Bill['refunds'] = []) => ({ refunds, tax: SPLIT_TAX, tax_lines: LINES, payments: [payment('cash', 'CASH', '575.00', cashBack), payment('card', 'CARD', '540.00', cardBack)] });
  const amounts = (cash: bigint, card: bigint) => new Map([['cash', cash], ['card', card]]);

  it('card 100, cash 200, then the rest: 7.41, 26.09, 81.50; the rest of the card alone: 32.59, also after both', () => {
    expect(refundTaxTwoRates(split(), amounts(0n, 10_000n))).toBe('7.41');
    expect(refundTaxTwoRates(split('0.00', '100.00', before(['7.41', '7.41'])), amounts(20_000n, 0n))).toBe('26.09');
    expect(refundTaxTwoRates(split('200.00', '100.00', before(['7.41', '7.41'], ['26.09', '0.00'])), amounts(37_500n, 44_000n))).toBe('81.50');
    expect(refundTaxTwoRates(split('0.00', '100.00', before(['7.41', '7.41'])), amounts(0n, 44_000n))).toBe('32.59');
    expect(refundTaxTwoRates(split('200.00', '100.00', before(['7.41', '7.41'], ['26.09', '0.00'])), amounts(0n, 44_000n))).toBe('32.59');
  });

  it('spreads an amount over the parts in proportion, never more than is left, to the paisa', () => {
    const parts = [{ payment_id: 'cash', method_kind: 'CASH' as const, left: 57_500n }, { payment_id: 'card', method_kind: 'CARD' as const, left: 54_000n }];
    expect([...spreadRefund(parts, 72_475n).values()]).toEqual([37_375n, 35_100n]);
    expect([...spreadRefund(parts, 999_999n).values()]).toEqual([57_500n, 54_000n]);
    for (const amount of [1n, 2n, 3n, 111_499n]) expect([...spreadRefund(parts, amount).values()].reduce((sum, take) => sum + take, 0n)).toBe(amount);
  });

  it('a returned item: its value × bill total / base, in the dialog spread over both parts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
    const base = paidPos5Order();
    const line = { ...base.lines[0]!, kind: 'ITEM' as const, quantity: 1, left_quantity: 1, cancelled_quantity: 0, unit_price: '650.00', addons_unit_total: '0.00', line_total: '650.00', parent_line_id: null };
    const order: PosOrder = {
      ...base, lines: [line], discounts: [],
      figures: { items_total: '1000.00', cancelled_total: '0.00', discount_total: '0.00', delivery_charge: '0.00', tax: SPLIT_TAX, bill_total: '1115.00', refunded_total: '0.00', refundable: '1115.00' },
    };
    expect(returnedItemsRefund(order, [{ line_id: line.id, quantity: 1 }], true)).toBe('724.75');
    stubApi({
      [`GET /api/pos/orders/${order.id}/bill`]: () => json({ bill: bill({ ...split(), subtotal: '1000.00', total: '1115.00', bill_label: 'ITP-1201', paid_at: '2026-12-13T11:00:00.000Z' }), receipt: {} }),
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
    });
    const user = userEvent.setup({ advanceTimers: () => {} });
    renderWithAuth(<RefundDialog order={order} mode="DIRECT" hasShift openDate="2026-12-13" print={vi.fn()} onDone={vi.fn()} onClose={vi.fn()} />, { role: 'MANAGER' });
    expect(await screen.findByTestId('refund-dialog')).toHaveTextContent('Bill ITP-1201 · Rs 1,115');
    await user.click(screen.getByText('Items returned (optional)'));
    await user.click(screen.getByRole('button', { name: /^More/ }));
    expect(screen.getAllByLabelText('Refund (Rs)').map(input => (input as HTMLInputElement).value)).toEqual(['373.75', '351.00']);
    expect(screen.getByTestId('refund-total')).toHaveTextContent('Refund Rs 724.75 · includes tax Rs 74.75');
  });
});

describe('reports (7.5)', () => {
  const report = dayReport();
  const taxed = { ...report, money: { ...report.money, tax_collected: '15480.00', tax_by_rate: [{ tax_group: 'CASH' as const, rate: '15.00', sale_before_tax: '84000.00', tax: '12600.00' }, { tax_group: 'DIGITAL' as const, rate: '8.00', sale_before_tax: '36000.00', tax: '2880.00' }] } };

  it.each([['with two rates', taxed, true], ['without tax', { ...report, money: { ...report.money, tax_by_rate: [] } }, false]] as const)('the tax table of the day report %s', async (_name, answer, shown) => {
    stubApi({ 'GET /api/pos/reports/day': () => json(answer), 'GET /api/pos/days': () => json([DAY]), 'GET /api/pos/bill-settings': () => json(NO_TAX) });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    await screen.findByTestId('report-money');
    const table = screen.queryByRole('table', { name: 'Tax' });
    if (!shown) expect(table).not.toBeInTheDocument();
    else expect(within(table!).getAllByRole('row').map(row => row.textContent)).toEqual(['RateTax se pehle ki saleTax', 'Cash rate 15%84,00012,600', 'Digital rate 8%36,0002,880', 'Kul120,00015,480']);
  });

  it('the 80 mm summary has the same lines', () => {
    render(<DaySummary80 report={taxed} printedBy="Ahmed" printedAt="2026-12-13T18:58:00.000Z" />);
    expect(screen.getByTestId('day-summary-80')).toHaveTextContent('Tax collected15,480 Cash rate 15% (84,000 par)12,600 Digital rate 8% (36,000 par)2,880');
  });

  it('the Z-report names the tax difference and does not count its bill twice', async () => {
    const z = zReport();
    const payments = [{ kind: 'METHOD' as const, name: 'Cash', method_kind: 'CASH' as const, count: z.total.orders, amount: '199930.00' }, { kind: 'TAX_DIFFERENCE' as const, name: null, method_kind: null, count: 1, amount: '70.00' }];
    stubApi({ 'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]), 'GET /api/pos/reports/z': () => json({ ...z, payments }) });
    renderWithAuth(<ZReportPage />, { role: 'MANAGER', route: '/pos/reports/z' });
    expect(await screen.findByRole('rowheader', { name: 'Tax ka farq (rider ya Due, digital payment)' })).toBeInTheDocument();
    expect(screen.queryByText(/do tareeqon se paid hua/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('slip-tax-note')).not.toBeInTheDocument();
  });

  it('the Z-report over several days says, on the page and the slip, by how much its tax is above the bills\'', async () => {
    const report = { ...zReport(), slip_tax_difference: '56.36' };
    stubApi({ 'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]), 'GET /api/pos/reports/z': () => json(report) });
    renderWithAuth(<ZReportPage />, { role: 'MANAGER', route: '/pos/reports/z' });
    expect(await screen.findByTestId('slip-tax-note')).toHaveTextContent('Tax mein Rs 56.36 bills se zyada hai: rider ki slip ya Due cash rate par tha, paisa baad ke din digital rate par aaya. Dene wala tax Day report ki tax table mein hai.');
    const slip = (shown: typeof report) => render(<ZSlip80 report={shown} shift="sab" cashier="Sab" printedBy="Ahmed" printedAt="2026-12-13T18:58:00.000Z" />);
    slip(report);
    expect(screen.getByTestId('z-slip-80')).toHaveTextContent('Tax bills se Rs 56.36 zyada (slip ka rate). Dene wala tax Day report mein.');
    cleanup();
    slip(zReport());
    expect(screen.getByTestId('z-slip-80')).not.toHaveTextContent('Tax bills se');
  });
});

describe('the bill number where it is listed and searched', () => {
  it('with its mark, else as each screen wrote it before', () => {
    expect(billNumberText({ bill_number: 981, bill_label: 'ITP-981' }, 'B-')).toBe('ITP-981');
    expect(billNumberText({ bill_number: 981, bill_label: '981' }, 'B-')).toBe('B-981');
    expect(billNumberText({ bill_number: 981 })).toBe('981');
    const paid = (bill_label: string) => trailLine({ kind: 'PAID', at: '2026-12-13T12:00:00.000Z', by_name: 'Ali', counter_name: null, department_name: null, details: { bill_number: 981, bill_label, parts: [] } } as never, []).detail;
    expect([paid('ITP-981'), paid('981')]).toEqual(['Bill ITP-981', 'Bill #981']);
  });

  it('is shown on the approval request, in the shift and in the customer account', async () => {
    const request = refundRequest({ bill_number: 1201, bill_label: 'ITP-1201' });
    stubApi({
      'GET /api/pos/approval-requests': () => json([request]),
      [`GET /api/pos/approval-requests/${request.id}`]: () => json({ ...request, now: NOW_FIGURES }),
      'GET /api/pos/customers': () => json([ALI]),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ ledger: customerDetail().ledger.map(entry => (entry.bill_number === null ? entry : { ...entry, bill_label: `ITP-${entry.bill_number}` })) })),
    });
    const list = renderWithAuth(<ApprovalsPage />, { role: 'MANAGER', route: '/pos/approvals' });
    const row = await screen.findByTestId(`approval-${request.id}`);
    expect(row).toHaveTextContent('Bill ITP-1201');
    await userEvent.click(within(row).getByRole('button', { name: `Open AR-${request.request_number}` }));
    expect(await screen.findByTestId('decision-panel')).toHaveTextContent('Bill ITP-1201');
    list.unmount();
    const shift = shiftDetail();
    const drawer = render(<ShiftFiguresView shift={{ ...shift, entries: shift.entries.map(entry => (entry.bill_number === null ? entry : { ...entry, bill_label: `ITP-${entry.bill_number}` })) }} />);
    expect(drawer.container).toHaveTextContent('Bill ITP-1201');
    drawer.unmount();
    renderCustomers({ role: 'MANAGER', route: '/pos/customers' });
    await userEvent.click(within(await screen.findByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Udhaar ka khata' }));
    expect(screen.getByTestId('ledger-2')).toHaveTextContent('Bill ITP-1188');
  });

  it('Bill wise takes it with its mark', async () => {
    const api = stubApi({ 'GET /api/pos/days': () => json([DAY]), 'GET /api/pos/reports/bills': () => json({ from: '2026-12-13', to: '2026-12-13', rows: [], total: { bills: 0, items: '0.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', total: '0.00' }, next_cursor: null, cashier_options: [], method_options: [], server_time: '2026-12-13T12:00:00.000Z' }) });
    renderWithAuth(<BillWisePage />, { role: 'MANAGER', route: '/pos/reports/bills?from=2026-12-13&to=2026-12-13' });
    await userEvent.type(await screen.findByLabelText('Bill ya order number'), '#ITP-41');
    await waitFor(() => expect(api.calls('GET', '/api/pos/reports/bills').at(-1)!.url.searchParams.get('number')).toBe('ITP-41'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('is asked with or without the mark', async () => {
    expect(['15240', '#15240', 'ITP-15240', 'itp15240', 'A1-5'].every(isBillNumber)).toBe(true);
    expect(['', 'ITP-', 'Ali', '1A-5', '15 240'].some(isBillNumber)).toBe(false);
    expect(draftErrors({ ...todayDraft(), billNo: 'ITP-15240' }).billNo).toBeUndefined();
    expect(draftErrors({ ...todayDraft(), billNo: 'ITP' }).billNo).toBe('A number like 15240 or ITP-15240.');
    const api = stubApi({ 'GET /api/pos/orders': () => json([]) });
    await searchOrders('itp-15240');
    expect(api.calls('GET', '/api/pos/orders').map(call => [call.url.searchParams.get('bill_no'), call.url.searchParams.get('customer')])).toEqual([['itp-15240', null], [null, 'itp-15240']]);
  });
});
