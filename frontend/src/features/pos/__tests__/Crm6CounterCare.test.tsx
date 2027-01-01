import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { withoutApplied } from '../order/applied-remarks';
import { CUSTOMER_NOT_PICKED, validateCustomer } from '../order/cart';
import { appendRemark, CARE_TEXT, CustomerCareStrip } from '../order/CustomerCare';
import { HOLD_TEXT } from '../messages';
import { lastSaid } from '../order/CustomerHistory';
import { KitchenSlip } from '../order/KitchenSlip';
import { PosPage } from '../order/PosPage';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import { BillReceipt, TokenSlip } from '../pay/receipt/Receipts';
import { RiderSlipPrint } from '../riders/receipt/RiderSlip';
import type { CounterCustomer, CustomerHistory, DraftSnapshot, HistoryOrder, PosDraft } from '../types';
import { counterCustomer, createdOrder, json, menuHolder, POS2_MENU } from './pos2-fixtures';
import { NO_TAX, orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';
import { slip } from './pos4-fixtures';

/*
 * CRM-6 "Counter and kitchen" (docs/engineering/crm-6-counter-kitchen-contract.md 2, 4, 5, AC-14; boards Crm6DineIn,
 * Crm6Later, Crm6Pasand, Crm6Likhna, Crm6Slip): the optional customer of a dine-in order (new and sent), the allergy /
 * "Pichli dafa kaha tha" / "Hamesha ki pasand" strip with "Lagayein", the Cashier's allergy-and-preference window, the
 * two new fields of "Naya customer", and the kept allergy on the order detail and the kitchen slip — never on the
 * bill, the token slip or the rider slip. The kitchen card is in kitchen-screen/__tests__/Crm6KitchenAllergy.test.tsx.
 */

type User = ReturnType<typeof userEvent.setup>;

const ALLERGY = 'Mungphali (peanut)';
/** Ali with an allergy and a preference (the lookup of pos2-fixtures finds "0300"). */
const ALI_CARE: CounterCustomer = counterCustomer({
  allergy: ALLERGY, preference: 'Extra chutney',
  stats: { first_order_at: '2026-08-03T09:00:00.000Z', last_order_at: '2026-12-26T09:00:00.000Z', order_count: 48 },
});
const ALI_PLAIN: CounterCustomer = counterCustomer({ allergy: null, preference: null });

function historyOrder(overrides: Partial<HistoryOrder> = {}): HistoryOrder {
  return {
    order_id: 'h1', order_number: 1001, created_at: '2026-12-26T09:00:00.000Z', order_type: 'TAKEAWAY', items_total: '1240.00', cancelled_whole: false,
    order_reference: null, kitchen_remark: null,
    lines: [
      { line_kind: 'ITEM', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null, parent_line_id: null, item_name: 'Chicken Karahi', size_name: 'Half', quantity: 1, unit_price: '1240.00', addons: [], instruction: 'kam mirch' },
    ],
    ...overrides,
  };
}
function history(orders: HistoryOrder[], customer: CounterCustomer = ALI_CARE): CustomerHistory {
  return { stats: customer.stats, last_orders: orders };
}

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const search = () => within(cart()).getByLabelText('Customer naam ya phone');
const orderType = () => within(cart()).getByRole('combobox', { name: 'Order type' });
const sendButton = () => screen.getByRole('button', { name: 'Quick Order' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });

/** The Counter with a shift open; Ali as `customer` in the lookup and his history. */
function stub(customer: CounterCustomer = ALI_CARE, routes: Record<string, RouteHandler> = {}, start = payStart()) {
  return stubApi(
    payRoutes(
      {
        'GET /api/pos/customers/lookup': () => json({ items: [customer] }),
        'GET /api/pos/customers/cu1/history': () => json(history([historyOrder()], customer)),
        ...routes,
      },
      start,
    ),
  );
}
async function openCounter(permissions?: string[]): Promise<User> {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', ...(permissions ? { permissions: permissions as never } : {}) });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: User) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
async function pickAli(user: User, within_: HTMLElement = cart()) {
  await user.type(within(within_).getByLabelText('Customer naam ya phone'), '0300');
  await user.click(await screen.findByRole('button', { name: /Ali Khan/ }));
}

beforeEach(() => {
  menuHolder.menu = POS2_MENU;
  localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => {});
  resetReadySound();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('CRM-6 R-1: the optional customer of a new dine-in order (board "Dine-in")', () => {
  it('A: left empty, the order goes as today — no customer_id, name or phone; the handle stays visible beside the Customer box', async () => {
    const api = stub(ALI_CARE, { 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    expect(search()).toHaveValue('');
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Dine-in · Token');
    await user.selectOptions(within(cart()).getByLabelText('Table'), 't4');
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Table T4');
    await user.click(sendButton());
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DINE_IN', pos_table_id: 't4' });
    for (const key of ['customer_id', 'customer_name', 'customer_phone', 'customer_allergy']) expect(body).not.toHaveProperty(key);
    expect(screen.queryByTestId('customer-not-picked')).not.toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/customers/cu1/history')).toHaveLength(0);
  });

  it('B: a picked customer is sent by id (never his name, phone or allergy); the stats row, History and the handle show', async () => {
    const api = stub(ALI_CARE, { 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await pickAli(user);
    expect(search()).toHaveValue('Ali Khan · 0300 1234567');
    expect(within(cart()).getByTestId('dine-in-handle')).toBeInTheDocument();
    expect(within(cart()).getByTestId('customer-stats')).toHaveTextContent('NO OF ORDERS 48');
    expect(within(cart()).getByRole('button', { name: 'Customer ke pichle orders' })).toBeInTheDocument();
    expect(within(cart()).getByLabelText('Waiter')).toBeInTheDocument();
    await user.click(sendButton());
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DINE_IN', customer_id: 'cu1' });
    for (const key of ['customer_name', 'customer_phone', 'customer_allergy', 'delivery_address']) expect(body).not.toHaveProperty(key);
  });

  it('C: a typed number without a picked customer asks at Send and at Pay & Send and sends nothing; "Khali karein" empties it, "Naya customer" opens the form with the number', async () => {
    const api = stub(ALI_CARE, {
      'GET /api/pos/customers/lookup': () => json({ items: [] }),
      'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN' }), 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.type(search(), '03215550000');
    expect(screen.queryByTestId('customer-not-picked')).not.toBeInTheDocument();

    await user.click(sendButton());
    const ask = screen.getByTestId('customer-not-picked');
    expect(ask).toHaveAttribute('role', 'alert');
    expect(ask).toHaveTextContent('Is number ka customer chuna nahi gaya');
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);

    // "Naya customer": the Counter's form, the number in Mobile.
    await user.click(within(ask).getByRole('button', { name: 'Naya customer' }));
    const form = await screen.findByRole('dialog', { name: 'Naya customer' });
    expect(within(form).getByLabelText(/^Mobile/)).toHaveValue('03215550000');
    await user.click(within(form).getByRole('button', { name: 'Cancel' }));

    // Pay & Send asks the same and opens no pay window.
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    expect(screen.getByTestId('customer-not-picked')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(0);

    await user.click(within(screen.getByTestId('customer-not-picked')).getByRole('button', { name: 'Khali karein' }));
    expect(search()).toHaveValue('');
    expect(screen.queryByTestId('customer-not-picked')).not.toBeInTheDocument();
    await user.click(sendButton());
    await screen.findByText(/sent$/);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('customer_id');
  });

  it('the rule itself: dine-in with typed text and no customer is an error; with a customer, or empty, it is not; other types keep a walk-in name', () => {
    const fields = { tableId: '', name: '', phone: '', address: '' };
    expect(validateCustomer('DINE_IN', { ...fields, phone: '0321 5550000' })).toEqual({ customerId: CUSTOMER_NOT_PICKED });
    expect(validateCustomer('DINE_IN', { ...fields, name: 'Sara' })).toEqual({ customerId: CUSTOMER_NOT_PICKED });
    expect(validateCustomer('DINE_IN', { ...fields, name: 'Ali Khan', phone: '0300 1234567', customerId: 'cu1' })).toEqual({});
    expect(validateCustomer('DINE_IN', fields)).toEqual({});
    expect(validateCustomer('TAKEAWAY', { ...fields, name: 'Sara' })).toEqual({});
  });

  it('a held dine-in order keeps its customer: Hold sends customer_id, "Wapas laayen" picks him again', async () => {
    const T = '2026-12-13T11:30:00.000Z';
    const snapshot: DraftSnapshot = {
      v: 1, order_type: 'DINE_IN', customer_id: 'cu1', customer_name: 'Ali Khan', customer_phone: '0300 1234567', delivery_address_id: null, delivery_address: null,
      delivery_area_id: null, pos_table_id: 't4', waiter_id: null, covers: null, order_reference: null, kitchen_remark: null, bill_remark: null,
      lines: [{ line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, item_name: 'Pepsi', size_name: 'Regular', quantity: 1, unit_price: '120.00', addons: [], instruction: null }],
    };
    const held: PosDraft = { id: 'dr1', pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: T, ended_by_name: null, ended_at: null, snapshot };
    const list: PosDraft[] = [];
    const api = stub(ALI_CARE, {
      'GET /api/pos/drafts': () => json({ items: list }),
      'POST /api/pos/drafts': () => {
        list.push(held);
        return json(held, 201);
      },
      'POST /api/pos/drafts/dr1/resume': () => json({ ...held, status: 'RESUMED', ended_by_name: 'Sana Riaz', ended_at: T }),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.selectOptions(within(cart()).getByLabelText('Table'), 't4');
    await pickAli(user);
    await user.click(within(cart()).getByRole('button', { name: 'Hold order' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/drafts')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/drafts')[0]!.body).toMatchObject({ order_type: 'DINE_IN', customer_id: 'cu1', pos_table_id: 't4' });
    await waitFor(() => expect(search()).toHaveValue(''));

    await user.click(await screen.findByTestId('hold-orders-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Hold orders' });
    expect(within(dialog).getByTestId('draft-dr1')).toHaveTextContent(/T4 · Ali Khan · Dine-in · /);
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    await waitFor(() => expect(orderType()).toHaveValue('DINE_IN'));
    await waitFor(() => expect(search()).toHaveValue('Ali Khan · 0300 1234567'));
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Table T4');
    expect(await within(cart()).findByTestId('care-allergy')).toHaveTextContent(ALLERGY);
  });
});

describe('CRM-6 R-5: allergy, "Pichli dafa kaha tha" and "Hamesha ki pasand" in the cart (board "Pasand")', () => {
  it('A / B: the strip on any order type; "Lagayein" appends to the kitchen remark, the button turns "Lag gaya", and the remark is sent with the order', async () => {
    const api = stub(ALI_CARE, { 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await pickAli(user);
    const strip = await within(cart()).findByTestId('customer-care');
    const allergy = within(strip).getByTestId('care-allergy');
    expect(allergy).toHaveTextContent(`ALLERGY${ALLERGY}Yeh khud kitchen ko jayegi`);
    expect(allergy).toHaveAccessibleName(`Allergy: ${ALLERGY}`);
    const last = await within(strip).findByTestId('care-last');
    expect(last).toHaveTextContent('Pichli dafa kaha tha (26 Dec 2026)');
    expect(last).toHaveTextContent('Chicken Karahi: kam mirch');
    const preference = within(strip).getByTestId('care-preference');
    expect(preference).toHaveTextContent('Hamesha ki pasandExtra chutney');
    expect(within(strip).getByText('Pehle customer se poochein')).toBeInTheDocument();
    // Nothing goes by itself.
    expect(screen.queryByTestId('cart-remarks')).not.toBeInTheDocument();

    await user.click(within(last).getByRole('button', { name: 'Lagayein: Pichli dafa kaha tha (26 Dec 2026)' }));
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Chicken Karahi: kam mirch');
    expect(within(last).getByRole('status')).toHaveTextContent('Lag gaya');
    expect(within(last).queryByRole('button')).not.toBeInTheDocument();
    expect(within(preference).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' })).toBeInTheDocument();
    expect(within(strip).queryByText('Pehle customer se poochein')).not.toBeInTheDocument();

    await user.click(within(preference).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Chicken Karahi: kam mirch, Extra chutney');

    // The remarks stay the cashier's: the Remarks window shows the same text.
    await user.click(within(cart()).getByRole('button', { name: /^Remarks/ }));
    const remarks = await screen.findByRole('dialog', { name: 'Remarks' });
    expect(within(remarks).getByLabelText(/^Kitchen remarks/)).toHaveValue('Chicken Karahi: kam mirch, Extra chutney');
    await user.click(within(remarks).getByRole('button', { name: 'Cancel' }));

    await user.click(sendButton());
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ customer_id: 'cu1', kitchen_remark: 'Chicken Karahi: kam mirch, Extra chutney' });
    expect(body).not.toHaveProperty('customer_allergy');
  });

  it('"Lagayein" never cuts: past 140 characters nothing is added and the cart says so', async () => {
    const long = 'x'.repeat(100);
    stub(counterCustomer({ allergy: null, preference: long }));
    const user = await openCounter();
    await addPepsi(user);
    await pickAli(user);
    const last = await within(cart()).findByTestId('care-last');
    await user.click(within(last).getByRole('button', { name: /^Lagayein/ }));
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Chicken Karahi: kam mirch');
    const preference = within(cart()).getByTestId('care-preference');
    // 25 + 2 + 100 = 127 fits; a second customer text of 100 more would not.
    expect(appendRemark('Chicken Karahi: kam mirch', long)).toHaveLength(127);
    expect(appendRemark('y'.repeat(41), long)).toBeNull();
    expect(appendRemark('', 'y'.repeat(141))).toBeNull();
    expect(appendRemark('  ', ' Kam mirch ')).toBe('Kam mirch');

    // Fill the remark by hand, then "Lagayein": refused, unchanged.
    await user.click(within(cart()).getByRole('button', { name: /^Remarks/ }));
    const remarks = await screen.findByRole('dialog', { name: 'Remarks' });
    const field = within(remarks).getByLabelText(/^Kitchen remarks/);
    await user.clear(field);
    await user.type(field, 'y'.repeat(41));
    await user.click(within(remarks).getByRole('button', { name: 'Remarks save karein' }));
    await user.click(within(preference).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
    expect(within(preference).getByRole('alert')).toHaveTextContent(CARE_TEXT.noRoom);
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent(`Kitchen: ${'y'.repeat(41)}`);
    expect(screen.getByTestId('cart-remark-kitchen').textContent).not.toContain('x');
    expect(within(preference).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' })).toBeInTheDocument();
  });

  it('a small screen (PKQ-371): the suggestions are one line, opened and closed by pressing it; the allergy stays in full', async () => {
    stubMatchMedia({ low: true });
    stub(ALI_CARE);
    const user = await openCounter();
    await addPepsi(user);
    await pickAli(user);
    expect(await within(cart()).findByTestId('care-allergy')).toHaveTextContent(ALLERGY);
    const toggle = within(cart()).getByTestId('care-toggle');
    await waitFor(() => expect(toggle).toHaveTextContent('Pasand:Chicken Karahi: kam mirch · Extra chutney'));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('care-last')).not.toBeInTheDocument();
    expect(screen.queryByTestId('care-preference')).not.toBeInTheDocument();
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(cart()).getByTestId('care-last')).toBeInTheDocument();
    await user.click(within(cart()).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Extra chutney');
    await user.click(toggle);
    expect(screen.queryByTestId('care-preference')).not.toBeInTheDocument();
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Extra chutney');
  });

  it('a small screen: another customer starts closed; a failed read of the last orders stays visible while closed', async () => {
    stubMatchMedia({ low: true });
    stubApi({ 'GET /api/pos/customers/cu1/history': () => apiError(500, 'INTERNAL_ERROR', 'Server down'), 'GET /api/pos/customers/cu2/history': () => json(history([], ALI_CARE)) });
    const user = userEvent.setup();
    const strip = (customer: CounterCustomer) => (
      <ToastProvider>
        <CustomerCareStrip customer={customer} canRead onEdit={null} kitchenRemark="" onKitchenRemark={() => {}} />
      </ToastProvider>
    );
    const { rerender } = render(strip(ALI_CARE));
    expect(await screen.findByTestId('care-last-error')).toHaveTextContent('Pichli dafa ki baat nahi mili');
    expect(screen.getByTestId('care-toggle')).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByTestId('care-toggle'));
    expect(screen.getByTestId('care-preference')).toBeInTheDocument();
    rerender(strip({ ...ALI_CARE, id: 'cu2' }));
    expect(screen.getByTestId('care-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('care-preference')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('care-last-error')).not.toBeInTheDocument());
  });

  describe('R-12 (PKQ-373): another customer takes the "Lagayein" texts out of the kitchen remark', () => {
    const SARA = counterCustomer({ id: 'cu2', name: 'Sara Ahmed', phone: '0301 7654321', allergy: null, preference: 'Kam namak' });
    const twoCustomers = (routes: Record<string, RouteHandler> = {}) =>
      stub(ALI_CARE, {
        'GET /api/pos/customers/lookup': () => json({ items: [ALI_CARE, SARA] }),
        'GET /api/pos/customers/cu2/history': () => json(history([], SARA)),
        ...routes,
      });
    async function pick(user: User, name: RegExp) {
      await user.type(search(), '0300');
      await user.click(await screen.findByRole('button', { name }));
    }
    async function writeRemark(user: User, text: string) {
      await user.click(within(cart()).getByRole('button', { name: /^Remarks/ }));
      const remarks = await screen.findByRole('dialog', { name: 'Remarks' });
      const field = within(remarks).getByLabelText(/^Kitchen remarks/);
      await user.clear(field);
      await user.type(field, text);
      await user.click(within(remarks).getByRole('button', { name: 'Remarks save karein' }));
    }
    const removeCustomer = (user: User) => user.click(within(cart()).getByRole('button', { name: 'Customer hatayen' }));

    it("the earlier customer's texts go, the cashier's own words stay; the order carries only these and the new customer's", async () => {
      const api = twoCustomers({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
      const user = await openCounter();
      await addPepsi(user);
      await writeRemark(user, 'Jaldi chahiye');
      await pick(user, /Ali Khan/);
      await user.click(await within(cart()).findByRole('button', { name: /^Lagayein: Pichli dafa/ }));
      await user.click(within(cart()).getByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
      expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kitchen: Jaldi chahiye, Chicken Karahi: kam mirch, Extra chutney');
      await removeCustomer(user);
      expect(screen.getByTestId('cart-remark-kitchen').textContent).toBe('Kitchen: Jaldi chahiye');
      await pick(user, /Sara Ahmed/);
      await user.click(await within(cart()).findByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
      await user.click(sendButton());
      await screen.findByText(/sent$/);
      expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ customer_id: 'cu2', kitchen_remark: 'Jaldi chahiye, Kam namak' });
    });

    it('a text the cashier wrote himself stays, also when it is the same as the preference', async () => {
      twoCustomers();
      const user = await openCounter();
      await addPepsi(user);
      await writeRemark(user, 'Extra chutney');
      await pick(user, /Ali Khan/);
      await within(cart()).findByTestId('care-last');
      await removeCustomer(user);
      expect(screen.getByTestId('cart-remark-kitchen').textContent).toBe('Kitchen: Extra chutney');
    });

    it.each([['picked again and removed', false], ['gone: another name is typed over his', 'type'], ['gone: "Khali karein" at Send', 'empty'], ['gone, then the same one picked: the text stays', 'same']])('a held order that comes back still knows which text was added; its customer %s', async (_case, gone) => {
      const T = '2026-12-13T11:30:00.000Z';
      const list: PosDraft[] = [];
      let held: PosDraft | null = null;
      let back = false;
      twoCustomers({
        'GET /api/pos/customers/lookup': () => json({ items: gone && held && !back ? [{ ...ALI_CARE, active: false }] : [ALI_CARE, SARA] }),
        'GET /api/pos/drafts': () => json({ items: list }),
        'POST /api/pos/drafts': ({ body }: { body?: unknown }) => {
          const { lines, ...fields } = body as Record<string, unknown> & { lines: Record<string, unknown>[] };
          held = {
            id: 'dr1', pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: T, ended_by_name: null, ended_at: null,
            snapshot: { v: 1, ...fields, lines: lines.map(line => ({ ...line, item_name: 'Pepsi', size_name: 'Regular', unit_price: '120.00', addons: [] })) } as unknown as DraftSnapshot,
          };
          list.push(held);
          return json(held, 201);
        },
        'POST /api/pos/drafts/dr1/resume': () => json({ ...held, status: 'RESUMED', ended_by_name: 'Sana Riaz', ended_at: T }),
      });
      const user = await openCounter();
      await addPepsi(user);
      await writeRemark(user, 'Jaldi chahiye');
      await pick(user, /Ali Khan/);
      await user.click(await within(cart()).findByRole('button', { name: 'Lagayein: Hamesha ki pasand' }));
      await user.click(within(cart()).getByRole('button', { name: 'Hold order' }));
      await waitFor(() => expect(search()).toHaveValue(''));
      await user.click(await screen.findByTestId('hold-orders-button'));
      await user.click(await within(await screen.findByRole('dialog', { name: 'Hold orders' })).findByRole('button', { name: 'Wapas laayen' }));
      if (gone) await screen.findByText(new RegExp(HOLD_TEXT.customerGone.slice(0, 20)));
      else await waitFor(() => expect(search()).toHaveValue('Ali Khan · 0300 1234567'));
      expect(screen.getByTestId('cart-remark-kitchen').textContent).toBe('Kitchen: Jaldi chahiye, Extra chutney');
      if (gone === 'same') {
        back = true;
        await user.click(search());
        await user.click(await screen.findByRole('button', { name: /Ali Khan/ }));
        expect(screen.getByTestId('cart-remark-kitchen').textContent).toBe('Kitchen: Jaldi chahiye, Extra chutney');
      }
      if (gone === 'type') await user.type(search(), 'x');
      else if (gone === 'empty') {
        await user.selectOptions(orderType(), 'DINE_IN');
        await user.click(sendButton());
        await user.click(await within(cart()).findByRole('button', { name: 'Khali karein' }));
      } else await removeCustomer(user);
      expect(screen.getByTestId('cart-remark-kitchen').textContent).toBe('Kitchen: Jaldi chahiye');
    });

    it('withoutApplied: only a text standing on its own goes; longest first; words written on to it are the cashier\'s', () => {
      expect(withoutApplied('Extra chutney', ['Extra chutney'])).toBe('');
      expect(withoutApplied('Jaldi, Extra chutney, no onion', ['Extra chutney'])).toBe('Jaldi, no onion');
      expect(withoutApplied('Extra chutney. Jaldi', ['Extra chutney'])).toBe('Jaldi');
      expect(withoutApplied('Jaldi\nExtra chutney\nno onion', ['Extra chutney'])).toBe('Jaldi, no onion');
      expect(withoutApplied('Extra chutney zyada', ['Extra chutney'])).toBe('Extra chutney zyada');
      expect(withoutApplied('Karahi ke sath: Extra chutney', ['Extra chutney'])).toBe('Karahi ke sath: Extra chutney');
      expect(withoutApplied('No. Extra chutney', ['Extra chutney'])).toBe('No. Extra chutney');
      expect(withoutApplied('kam mirch, jaldi, kam mirch', ['kam mirch'])).toBe('kam mirch, jaldi');
      expect(withoutApplied('جلدی، کم مرچ، پیاز نہیں', ['کم مرچ'])).toBe('جلدی, پیاز نہیں');
      expect(withoutApplied('Karahi: kam mirch, Extra chutney', ['Extra chutney', 'Karahi: kam mirch, Extra chutney'])).toBe('');
      expect(withoutApplied('Extra chutney, Karahi: kam mirch, Extra chutney', ['Extra chutney', 'Karahi: kam mirch, Extra chutney'])).toBe('');
    });
  });

  it('C: a customer with no allergy, preference or last-time text gets no box, only "+ Allergy ya pasand likhein"', async () => {
    stub(ALI_PLAIN, { 'GET /api/pos/customers/cu1/history': () => json(history([historyOrder({ lines: [{ ...historyOrder().lines[0]!, instruction: null }] })], ALI_PLAIN)) });
    const user = await openCounter();
    await pickAli(user);
    expect(await within(cart()).findByRole('button', { name: '+ Allergy ya pasand likhein' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('customer-care')).not.toBeInTheDocument());
    expect(screen.queryByTestId('care-allergy')).not.toBeInTheDocument();
    expect(screen.queryByText('Pehle customer se poochein')).not.toBeInTheDocument();
  });

  it('"Pichli dafa" states: nothing while the orders load; an error is said with "Dobara koshish"; the allergy shows without waiting', async () => {
    let fail = true;
    let release: (response: Response) => void = () => {};
    stub(ALI_CARE, {
      'GET /api/pos/customers/cu1/history': () => {
        if (fail) return apiError(500, 'INTERNAL_ERROR', 'Server down');
        return new Promise<Response>(resolve => {
          release = resolve;
        });
      },
    });
    const user = await openCounter();
    await pickAli(user);
    expect(await within(cart()).findByTestId('care-allergy')).toBeInTheDocument();
    const problem = await within(cart()).findByTestId('care-last-error');
    expect(problem).toHaveTextContent('Pichli dafa ki baat nahi mili');
    expect(screen.queryByTestId('care-last')).not.toBeInTheDocument();
    fail = false;
    await user.click(within(problem).getByRole('button', { name: 'Dobara koshish' }));
    // Loading: no last-time box, no error; the allergy and the preference stay.
    await waitFor(() => expect(screen.queryByTestId('care-last-error')).not.toBeInTheDocument());
    expect(screen.queryByTestId('care-last')).not.toBeInTheDocument();
    expect(within(cart()).getByTestId('care-preference')).toBeInTheDocument();
    release(json(history([historyOrder()])));
    expect(await within(cart()).findByTestId('care-last')).toHaveTextContent('Chicken Karahi: kam mirch');
  });

  it('lastSaid (R-5): the newest order with a remark or an instruction — the remark, then "item: instruction" per line; a cancelled order counts; none → null', () => {
    const plain = historyOrder({ order_id: 'h0', created_at: '2026-12-28T09:00:00.000Z', lines: [{ ...historyOrder().lines[0]!, instruction: null }] });
    const both = historyOrder({
      order_id: 'h2', created_at: '2026-12-27T09:00:00.000Z', kitchen_remark: 'Jaldi', cancelled_whole: true,
      lines: [
        { ...historyOrder().lines[0]!, instruction: 'kam mirch' },
        { ...historyOrder().lines[0]!, item_name: 'Naan', instruction: '  ' },
        { ...historyOrder().lines[0]!, item_name: 'Raita', instruction: 'thanda' },
      ],
    });
    const older = historyOrder({ order_id: 'h3', created_at: '2026-12-20T09:00:00.000Z', kitchen_remark: 'Purana' });
    expect(lastSaid([plain, both, older])).toEqual({ at: '2026-12-27T09:00:00.000Z', text: 'Jaldi, Chicken Karahi: kam mirch, Raita: thanda' });
    // Whatever order the server lists them in.
    expect(lastSaid([older, both, plain])?.text).toBe('Jaldi, Chicken Karahi: kam mirch, Raita: thanda');
    expect(lastSaid([historyOrder({ kitchen_remark: 'Sirf remark', lines: [] })])?.text).toBe('Sirf remark');
    expect(lastSaid([plain])).toBeNull();
    expect(lastSaid([])).toBeNull();
    // An older server without `kitchen_remark`: the instructions alone.
    const old = historyOrder();
    delete old.kitchen_remark;
    expect(lastSaid([old])?.text).toBe('Chicken Karahi: kam mirch');
  });

  it('permission: without the right to write, the strip shows the texts but no "Badlein"; without customer.view no orders are read', () => {
    const api = stubApi({});
    render(
      <ToastProvider>
        <CustomerCareStrip customer={ALI_CARE} canRead={false} onEdit={null} kitchenRemark="" onKitchenRemark={() => {}} />
      </ToastProvider>,
    );
    expect(screen.getByTestId('care-allergy')).toHaveTextContent(ALLERGY);
    expect(screen.queryByRole('button', { name: /Badlein/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('care-preference')).toBeInTheDocument();
    expect(screen.queryByTestId('care-last')).not.toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });
});

describe('CRM-6 R-6, R-7: writing the allergy and the preference at the Counter (board "Likhna")', () => {
  it('B: "+ Allergy ya pasand likhein" opens "<name>: allergy aur pasand"; Save sends only the changed text and the cart shows it', async () => {
    const api = stub(ALI_PLAIN, {
      'GET /api/pos/customers/cu1/history': () => json(history([], ALI_PLAIN)),
      'PATCH /api/pos/customers/cu1/allergy-preference': ({ body }) => json({ ...ALI_PLAIN, ...(body as object) }),
    });
    const user = await openCounter();
    await pickAli(user);
    await user.click(await within(cart()).findByRole('button', { name: '+ Allergy ya pasand likhein' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ali Khan: allergy aur pasand' });
    expect(within(dialog).getByText('Naam, number, udhaar aur baqi record yahan se nahi badalta.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Hamesha ki pasand (sirf Counter par)')).toHaveValue('');
    await user.type(within(dialog).getByLabelText('Allergy (kitchen ko jati hai)'), ` ${ALLERGY} `);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('PATCH', '/api/pos/customers/cu1/allergy-preference')[0]!.body).toEqual({ allergy: ALLERGY });
    expect(await within(cart()).findByTestId('care-allergy')).toHaveTextContent(ALLERGY);
    expect(within(cart()).queryByRole('button', { name: '+ Allergy ya pasand likhein' })).not.toBeInTheDocument();
    // The customer stays picked, with his id.
    expect(search()).toHaveValue('Ali Khan · 0300 1234567');
  });

  it('"Badlein": both texts prefilled; an emptied text is sent as null; a refusal stays in the window; over the limit is not sent', async () => {
    let refuse = true;
    const api = stub(ALI_CARE, {
      'PATCH /api/pos/customers/cu1/allergy-preference': ({ body }) =>
        refuse ? apiError(409, 'CUSTOMER_INACTIVE', 'Customer is inactive') : json({ ...ALI_CARE, ...(body as object) }),
    });
    const user = await openCounter();
    await pickAli(user);
    await user.click(await within(cart()).findByRole('button', { name: 'Badlein: allergy aur pasand' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ali Khan: allergy aur pasand' });
    const allergy = within(dialog).getByLabelText('Allergy (kitchen ko jati hai)');
    const preference = within(dialog).getByLabelText('Hamesha ki pasand (sirf Counter par)');
    expect(allergy).toHaveValue(ALLERGY);
    expect(preference).toHaveValue('Extra chutney');

    await user.clear(preference);
    await user.type(preference, 'p'.repeat(201));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('At most 200 characters.')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/pos/customers/cu1/allergy-preference')).toHaveLength(0);

    await user.clear(preference);
    await user.clear(allergy);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/switched off/);
    expect(api.calls('PATCH', '/api/pos/customers/cu1/allergy-preference')[0]!.body).toEqual({ allergy: null, preference: null });
    expect(within(cart()).getByTestId('care-allergy')).toHaveTextContent(ALLERGY);

    refuse = false;
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId('care-allergy')).not.toBeInTheDocument());
    expect(within(cart()).getByRole('button', { name: '+ Allergy ya pasand likhein' })).toBeInTheDocument();
  });

  it('A: "Naya customer" has Allergy (100) and Pasand (200), both optional, sent only when written', async () => {
    const created = counterCustomer({ id: 'cu9', name: 'Sara', phone: '0321 5550000', allergy: 'Anda', preference: 'Mirch kam' });
    const api = stub(ALI_PLAIN, {
      'GET /api/pos/customers/lookup': () => json({ items: [] }),
      'POST /api/pos/customers/counter': () => json({ ...created, blacklist_request: null }, 201),
      'GET /api/pos/customers/cu9/history': () => json(history([], created)),
    });
    const user = await openCounter();
    await user.click(within(cart()).getByRole('button', { name: 'Naya customer' }));
    const form = await screen.findByRole('dialog', { name: 'Naya customer' });
    await user.type(within(form).getByRole('textbox', { name: /^Naam/ }), 'Sara');
    await user.type(within(form).getByLabelText(/^Mobile/), '0321 5550000');
    const allergy = within(form).getByLabelText('Allergy (kitchen ko jati hai)');
    await user.type(allergy, 'a'.repeat(101));
    await user.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(within(form).getByText('At most 100 characters.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/customers/counter')).toHaveLength(0);

    await user.clear(allergy);
    await user.type(allergy, 'Anda');
    await user.type(within(form).getByLabelText('Pasand (sirf Counter par)'), 'Mirch kam');
    await user.click(within(form).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/customers/counter')[0]!.body).toMatchObject({ name: 'Sara', phone: '0321 5550000', allergy: 'Anda', preference: 'Mirch kam' });
    expect(await within(cart()).findByTestId('care-allergy')).toHaveTextContent('Anda');
  });

  it('"Naya customer" without the two texts sends neither key', async () => {
    const api = stub(ALI_PLAIN, {
      'GET /api/pos/customers/lookup': () => json({ items: [] }),
      'POST /api/pos/customers/counter': () => json({ ...ALI_PLAIN, blacklist_request: null }, 201),
      'GET /api/pos/customers/cu1/history': () => json(history([], ALI_PLAIN)),
    });
    const user = await openCounter();
    await user.click(within(cart()).getByRole('button', { name: 'Naya customer' }));
    const form = await screen.findByRole('dialog', { name: 'Naya customer' });
    await user.type(within(form).getByRole('textbox', { name: /^Naam/ }), 'Ali Khan');
    await user.type(within(form).getByLabelText(/^Mobile/), '0300 1234567');
    await user.click(within(form).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/customers/counter')).toHaveLength(1));
    const body = api.calls('POST', '/api/pos/customers/counter')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('allergy');
    expect(body).not.toHaveProperty('preference');
  });
});

describe('CRM-6 R-2: the customer of a sent dine-in order, with "Add items" (board "Later")', () => {
  const DINE = orderRow({ id: 'o5', order_number: 1045, token_no: null, order_type: 'DINE_IN', table_name: 'T4' });
  const plain = () => createdOrder({ ...DINE, customer_allergy: null });
  const withAli = () => createdOrder({ ...DINE, customer_id: 'cu1', customer_name: 'Ali Khan', customer_phone: '0300 1234567', customer_allergy: ALLERGY });

  async function openAdd(order: ReturnType<typeof createdOrder>, routes: Record<string, RouteHandler> = {}) {
    const row = orderRow({ ...DINE, id: order.id, order_type: order.order_type, table_name: order.table_name, token_no: order.token_no, customer_id: order.customer_id, customer_name: order.customer_name });
    const api = stub(
      ALI_CARE,
      {
        [`GET /api/pos/orders/${order.id}`]: () => json(order),
        [`POST /api/pos/orders/${order.id}/lines`]: () => json({ ...order, last_batch_no: 2 }, 201),
        ...routes,
      },
      payStart({ board: { in_kitchen: [row], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByTestId(`board-row-${order.id}`).querySelector('button')!);
    const detail = await screen.findByRole('dialog');
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await within(cart()).findByText(/^Adding to/);
    return { api, user };
  }
  const box = () => within(cart()).getByTestId('order-customer');
  const boxSearch = () => within(box()).getByLabelText('Customer naam ya phone');

  it('A: with new lines the picked customer goes in the Add-items request; untouched, no customer_id key is sent', async () => {
    const { api, user } = await openAdd(plain());
    expect(boxSearch()).toHaveValue('');
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText(/^Added to/);
    expect(api.calls('POST', '/api/pos/orders/o5/lines')[0]!.body).not.toHaveProperty('customer_id');
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')).toHaveLength(0);
  });

  it('A: a customer picked with a new line is sent as customer_id with the lines (no PUT)', async () => {
    const { api, user } = await openAdd(plain());
    await pickAli(user, box());
    expect(boxSearch()).toHaveValue('Ali Khan · 0300 1234567');
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText(/^Added to/);
    const body = api.calls('POST', '/api/pos/orders/o5/lines')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ customer_id: 'cu1' });
    expect(body).not.toHaveProperty('customer_allergy');
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')).toHaveLength(0);
  });

  it('B: with no new line the button reads "Save" and calls the PUT; the allergy of the picked customer shows with "Save karte hi…"', async () => {
    const { api, user } = await openAdd(plain(), { 'PUT /api/pos/orders/o5/customer': () => json({ ...withAli(), live_version: '30' }) });
    const save = () => within(cart()).getByRole('button', { name: 'Save' });
    expect(save()).toBeDisabled();
    expect(within(cart()).queryByRole('button', { name: 'Send added items' })).not.toBeInTheDocument();
    await pickAli(user, box());
    expect(within(box()).getByTestId('order-customer-allergy')).toHaveTextContent(`ALLERGY${ALLERGY}Save karte hi kitchen ke khule card par bhi aa jayegi`);
    expect(save()).toBeEnabled();
    await user.click(save());
    await screen.findByText('Table T4 · #1045: customer lag gaya');
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')[0]!.body).toEqual({ customer_id: 'cu1' });
    expect(api.calls('POST', '/api/pos/orders/o5/lines')).toHaveLength(0);
    // The cart stays on the order, now with its customer and the allergy it kept; nothing more to save.
    expect(boxSearch()).toHaveValue('Ali Khan · 0300 1234567');
    expect(within(box()).getByTestId('order-customer-allergy')).toHaveTextContent('Order bhejte waqt yeh likhi thi');
    expect(save()).toBeDisabled();
  });

  it('B: the order\'s own customer is shown and removed with × and Save (customer_id null); the same customer again is nothing to save', async () => {
    const { api, user } = await openAdd(withAli(), { 'PUT /api/pos/orders/o5/customer': () => json({ ...plain(), live_version: '30' }) });
    expect(boxSearch()).toHaveValue('Ali Khan · 0300 1234567');
    expect(within(box()).getByTestId('order-customer-allergy')).toHaveTextContent(ALLERGY);
    const save = () => within(cart()).getByRole('button', { name: 'Save' });
    expect(save()).toBeDisabled();
    await user.click(within(box()).getByRole('button', { name: 'Customer hatayen' }));
    expect(within(box()).queryByTestId('order-customer-allergy')).not.toBeInTheDocument();
    expect(save()).toBeEnabled();
    // Picking the same customer again: unchanged.
    await pickAli(user, box());
    expect(save()).toBeDisabled();
    await user.click(within(box()).getByRole('button', { name: 'Customer hatayen' }));
    await user.click(save());
    await screen.findByText('Table T4 · #1045: customer hat gaya');
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')[0]!.body).toEqual({ customer_id: null });
    expect(boxSearch()).toHaveValue('');
  });

  it('a number typed without a picked customer is asked about, never sent as a removal', async () => {
    const { api, user } = await openAdd(withAli(), { 'GET /api/pos/customers/lookup': () => json({ items: [] }), 'PUT /api/pos/orders/o5/customer': () => json(plain()) });
    await user.click(within(box()).getByRole('button', { name: 'Customer hatayen' }));
    await user.type(boxSearch(), '03215550000');
    await user.click(within(cart()).getByRole('button', { name: 'Save' }));
    expect(within(box()).getByTestId('customer-not-picked')).toHaveTextContent('Is number ka customer chuna nahi gaya');
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')).toHaveLength(0);
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    expect(api.calls('POST', '/api/pos/orders/o5/lines')).toHaveLength(0);
    await user.click(within(box()).getByRole('button', { name: 'Khali karein' }));
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText(/^Added to/);
    expect(api.calls('POST', '/api/pos/orders/o5/lines')[0]!.body).toMatchObject({ customer_id: null });
  });

  it('a refused Save says why and changes nothing', async () => {
    const { api, user } = await openAdd(plain(), { 'PUT /api/pos/orders/o5/customer': () => apiError(409, 'CUSTOMER_INACTIVE', 'Customer is inactive') });
    await pickAli(user, box());
    await user.click(within(cart()).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Customer save nahi hua')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/pos/orders/o5/customer')).toHaveLength(1);
    expect(boxSearch()).toHaveValue('Ali Khan · 0300 1234567');
    expect(within(cart()).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('not offered on another order type: no Customer box, the button stays "Send added items"', async () => {
    const takeaway = createdOrder({ ...orderRow({ id: 'o6', order_number: 1046, token_no: 31 }), customer_allergy: null });
    await openAdd(takeaway);
    expect(within(cart()).queryByTestId('order-customer')).not.toBeInTheDocument();
    expect(within(cart()).getByRole('button', { name: 'Send added items' })).toBeDisabled();
    expect(within(cart()).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('not offered once the order is paid or Done: the order detail has no "Add items"', async () => {
    const paid = createdOrder({ ...DINE, payment_state: 'PAID', customer_allergy: null });
    stub(ALI_CARE, { 'GET /api/pos/orders/o5': () => json(paid) }, payStart({ board: { in_kitchen: [orderRow({ ...DINE, payment_state: 'PAID' })], ready: [], truncated: false } }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByTestId('board-row-o5').querySelector('button')!);
    const detail = await screen.findByRole('dialog');
    await within(detail).findByTestId('order-detail');
    expect(within(detail).queryByRole('button', { name: 'Add items' })).not.toBeInTheDocument();
  });
});

describe('CRM-6 R-4: the kept allergy on the order detail and the kitchen slip, never on the bill or the rider slip (board "Slip")', () => {
  const ORDER = createdOrder({ customer_id: 'cu1', customer_name: 'Ali Khan', customer_allergy: ALLERGY, kitchen_remark: 'Chicken Karahi: kam mirch' });

  it('B: the order detail shows the box with "Order bhejte waqt yeh likhi thi"; none on an order without one', async () => {
    const row = orderRow({ id: 'o9', order_number: 1043, token_no: 23 });
    let order = ORDER;
    stub(ALI_CARE, { 'GET /api/pos/orders/o9': () => json(order) }, payStart({ board: { in_kitchen: [row], ready: [], truncated: false } }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByTestId('board-row-o9').querySelector('button')!);
    const detail = await screen.findByRole('dialog');
    const allergy = await within(detail).findByTestId('detail-allergy');
    expect(allergy).toHaveTextContent(`ALLERGY${ALLERGY}Order bhejte waqt yeh likhi thi`);
    expect(allergy.compareDocumentPosition(within(detail).getByTestId('detail-kitchen-remark')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(detail).getAllByRole('button', { name: 'Close' })[0]!);

    order = createdOrder({ customer_allergy: null });
    await user.click(screen.getByTestId('board-row-o9').querySelector('button')!);
    await within(await screen.findByRole('dialog')).findByTestId('order-detail');
    expect(screen.queryByTestId('detail-allergy')).not.toBeInTheDocument();
  });

  it('A: the kitchen slip prints "ALLERGY:" boxed above the remarks; nothing without an allergy (also from an older server)', () => {
    const { unmount } = render(<KitchenSlip order={ORDER} ticket={ORDER.tickets[0]!} />);
    const allergy = screen.getByTestId('slip-allergy');
    expect(allergy).toHaveTextContent(`ALLERGY:${ALLERGY}`);
    expect(allergy.style.border).toContain('solid');
    expect(allergy.compareDocumentPosition(screen.getByTestId('slip-kitchen-remark')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    const old = { ...ORDER };
    delete old.customer_allergy;
    render(<KitchenSlip order={old} ticket={old.tickets[0]!} />);
    expect(screen.queryByTestId('slip-allergy')).not.toBeInTheDocument();
  });

  it('the bill, the token slip and the rider slip show no allergy, even when the data carried one', () => {
    const extra = { customer_allergy: ALLERGY, allergy: ALLERGY };
    const bill = render(<BillReceipt receipt={{ ...receipt({ customer_name: 'Ali Khan' }), ...extra }} />);
    expect(bill.container.textContent).not.toMatch(/allergy|mungphali/i);
    bill.unmount();
    const token = render(<TokenSlip token={{ token_no: 23, table_name: null, order_number: 1043, order_type: 'TAKEAWAY', created_at: '2026-12-13T12:00:01.000Z', ...extra }} />);
    expect(token.container.textContent).not.toMatch(/allergy|mungphali/i);
    token.unmount();
    const base = slip();
    const rider = render(
      <RiderSlipPrint slip={{ ...base, ...extra, handovers: base.handovers.map(handover => ({ ...handover, ...extra })) }} header={NO_TAX.receipt_header} footer={NO_TAX.receipt_footer} />,
    );
    expect(rider.container.textContent).not.toMatch(/allergy|mungphali/i);
  });
});
