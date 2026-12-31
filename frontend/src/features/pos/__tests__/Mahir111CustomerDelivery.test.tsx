import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { BLACKLIST_APPROVAL_TEXT as A, CUSTOMER_DELIVERY_TEXT as T, describePosError } from '../messages';
import { Dispatcher } from '../lists/Dispatcher';
import { OrderDetail } from '../order/OrderDetail';
import { PosPage } from '../order/PosPage';
import { blacklistRule, NO_BLACKLIST_RULE } from '../order/send-utils';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import { renderCustomers } from './customer-routes';
import { checkPlan } from '../pay/pay-plan';
import { RegisterBar } from '../pay/RegisterBar';
import { HandoverDialog } from '../riders/HandoverDialog';
import { correctable, planOptions } from '../riders/RiderAreaDialog';
import type { CustomerAddress, CustomerRow, DeliveryCorrection, HandoverCandidate, PosOrder } from '../types';
import { counterCustomer, createdOrder, menuHolder, POS2_MENU, ROW_KITCHEN } from './pos2-fixtures';
import { customer, customerDetail, json, NO_TAX, payRoutes, payStart, shiftDetail } from './pos3-fixtures';
import { ASLAM, DHA, deliveryOrder, GULBERG, IMRAN, ROW_DELIVERY, ROW_DELIVERY_2 } from './pos4-fixtures';

/*
 * Mahir slice 1.11 (docs/engineering/mahir-1.11-customer-delivery-contract.md 6, 9 frontend): the three Register bar
 * buttons, Blacklist, Customer addresses, Rider aur area with the planned rider and the area / address correction,
 * the hand-over preselect, the Dispatcher label, the Counter's blacklist rules and the order detail corrections.
 * Only fetch is stubbed; the API shapes are the contract's section 5.
 */

const BAD: CustomerRow = customer({
  id: 'cu5', name: 'Faraz', phone: '0312 5550001', blacklisted: true, note: null,
  blacklist_reason: '3 dafa order le kar ghaib', blacklisted_by: 'user-manager', blacklisted_by_name: 'Bilal Khan', blacklisted_at: '2026-12-12T09:00:00.000Z',
});
/** Blacklisted before 1.11: no reason / by / when; his note is the reason (D-5). */
const LEGACY: CustomerRow = customer({ id: 'cu6', name: 'Sohail', phone: '0333 7778899', blacklisted: true, note: 'Udhaar wapas nahi kiya' });
const SARA = counterCustomer({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' });

const HOME: CustomerAddress = {
  id: 'ad1', label: 'GHAR', address_text: 'House 12, Block 5', landmark: 'Masjid ke saamne', delivery_area_id: 'ar1', delivery_area_name: 'Gulberg',
  delivery_area_active: true, active: true, created_at: '2026-12-01T09:00:00.000Z',
};

const CAND_1: HandoverCandidate = {
  ...ROW_DELIVERY, planned_rider_id: 'r1', delivery_area_id: 'ar1', delivery_area_name: 'Gulberg', delivery_address: 'House 4, Street 9, Gulberg III', delivery_charge: '150.00',
};
const CAND_2: HandoverCandidate = {
  ...ROW_DELIVERY_2, planned_rider_id: null, delivery_area_id: 'ar2', delivery_area_name: 'DHA', delivery_address: 'Flat 2, DHA', delivery_charge: '200.00',
};
const CAND_PAID: HandoverCandidate = { ...ROW_DELIVERY, id: 'o11', order_number: 1045, token_no: 25, payment_state: 'PAID', planned_rider_id: null, delivery_area_id: 'ar1', delivery_area_name: 'Gulberg', delivery_charge: '150.00' };

const bar = () => screen.getByRole('toolbar', { name: 'Register' });
const dialog = (name: string) => screen.getByRole('dialog', { name });

function barRoutes(routes: Record<string, RouteHandler> = {}) {
  return stubApi({
    'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
    'GET /api/pos/delivery-areas': () => json([GULBERG, DHA]),
    'GET /api/pos/approval-requests': () => json([]),
    ...routes,
  });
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
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

/** An area correction of order o9: Gulberg to DHA. */
const correction: DeliveryCorrection = {
  id: 'dc1', correction_no: 1, old_area_id: 'ar1', old_area_name: 'Gulberg', new_area_id: 'ar2', new_area_name: 'DHA', old_area_charge: '150.00', new_area_charge: '200.00',
  old_delivery_charge: '100.00', old_address: 'House 4, Street 9, Gulberg III', new_address: 'Office 2, Main Boulevard (Bank ke upar)', reason: 'Ghalat area',
  corrected_by: 'user-cashier', corrected_by_name: 'Sana Riaz', corrected_at: '2026-12-13T12:05:00.000Z',
};

describe('F-1: the Register bar buttons', () => {
  it('a Cashier sees Blacklist, Customer addresses and Rider aur area after Register Detail', async () => {
    barRoutes();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    const names = within(bar()).getAllByRole('button').map(button => button.textContent);
    expect(names.slice(-3)).toEqual([T.blacklistButton, T.addressesButton, T.riderAreaButton]);
    expect(names.indexOf('Register Detail')).toBe(names.length - 4);
  });

  it('buttons follow the permissions; the bar shows for a session holding only one of them', () => {
    barRoutes();
    const { unmount } = renderWithAuth(<RegisterBar />, { permissions: ['customer.view'] });
    expect(within(bar()).getByRole('button', { name: T.blacklistButton })).toBeEnabled();
    expect(within(bar()).getByRole('button', { name: T.addressesButton })).toBeEnabled();
    expect(within(bar()).queryByRole('button', { name: T.riderAreaButton })).toBeNull();
    unmount();
    renderWithAuth(<RegisterBar />, { permissions: ['pos.delivery.handover'] });
    expect(within(bar()).getByRole('button', { name: T.riderAreaButton })).toBeEnabled();
    expect(within(bar()).queryByRole('button', { name: T.blacklistButton })).toBeNull();
  });
});

describe('F-2: Blacklist customers', () => {
  it('lists the blacklisted customers (B1); a legacy row shows its note and "—"; a Cashier has no remove', async () => {
    const api = barRoutes({ 'GET /api/pos/customers': () => json([BAD, LEGACY]) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    const row = await within(box).findByTestId('blacklist-row-cu5');
    expect(row).toHaveTextContent('Faraz');
    expect(row).toHaveTextContent('3 dafa order le kar ghaib');
    expect(row).toHaveTextContent('Bilal Khan · ');
    expect(within(box).getByTestId('blacklist-row-cu6')).toHaveTextContent('Udhaar wapas nahi kiya');
    expect(within(box).getByTestId('blacklist-row-cu6')).toHaveTextContent('—');
    expect(within(box).queryByRole('button', { name: T.remove })).toBeNull();
    expect(api.calls('GET', '/api/pos/customers')[0]!.url.searchParams.get('blacklisted')).toBe('true');
    expect(within(box).getByText(T.blacklistNote)).toBeInTheDocument();
  });

  it('search asks B1 again with the text (debounced; the last answer wins); empty and error states', async () => {
    const api = barRoutes({
      'GET /api/pos/customers': ({ url }) => (url.searchParams.get('search') === 'zzz' ? json([]) : url.searchParams.get('search') === 'err' ? apiError(500, 'INTERNAL', 'Server down') : json([BAD])),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    await within(box).findByTestId('blacklist-row-cu5');
    await user.type(within(box).getByRole('searchbox', { name: T.blacklistSearch }), 'zzz');
    expect(await within(box).findByText(T.noMatch)).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/customers').map(call => call.url.searchParams.get('search'))).toEqual([null, 'zzz']);
    await user.clear(within(box).getByRole('searchbox', { name: T.blacklistSearch }));
    await user.type(within(box).getByRole('searchbox', { name: T.blacklistSearch }), 'err');
    expect(await within(box).findByRole('alert')).toHaveTextContent('Server down');
  });

  it('Naya blacklist (Manager, E-4): customer and reason are required; Blacklist karein sends B2 and adds the row in place', async () => {
    const saved = { ...SARA, blacklisted: true, blacklist_reason: 'Fake order', blacklisted_by_name: 'Sana Riaz', blacklisted_at: '2026-12-19T09:00:00.000Z' };
    const api = barRoutes({
      'GET /api/pos/customers': () => json([BAD]),
      'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      'PUT /api/pos/customers/cu7/blacklist': () => json(saved),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    await within(box).findByTestId('blacklist-row-cu5');
    await user.click(within(box).getByRole('button', { name: T.setBlacklist }));
    expect(within(box).getByText(T.pickCustomer)).toBeInTheDocument();
    expect(within(box).getByText(T.reasonRequired)).toBeInTheDocument();
    await user.type(within(box).getByLabelText('Customer naam ya phone'), '0321');
    await user.click(await within(box).findByRole('button', { name: /Sara Ahmed/ }));
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'ab');
    await user.click(within(box).getByRole('button', { name: T.setBlacklist }));
    expect(api.calls('PUT', '/api/pos/customers/cu7/blacklist')).toHaveLength(0);
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'c Fake order');
    await user.clear(within(box).getByLabelText(/^Wajah \(zaroori\)/));
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'Fake order');
    await user.click(within(box).getByRole('button', { name: T.setBlacklist }));
    expect(await within(box).findByTestId('blacklist-row-cu7')).toHaveTextContent('Fake order');
    expect(api.calls('PUT', '/api/pos/customers/cu7/blacklist')[0]!.body).toEqual({ blacklisted: true, reason: 'Fake order' });
    expect(api.calls('GET', '/api/pos/customers')).toHaveLength(1); // no reload
    expect(within(box).queryByRole('button', { name: A.sendRequest })).toBeNull();
    expect(within(box).queryByRole('button', { name: A.passwordNow })).toBeNull();
  });

  it('409 ALREADY_BLACKLISTED shows the current reason and who', async () => {
    barRoutes({
      'GET /api/pos/customers': () => json([]),
      'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      'PUT /api/pos/customers/cu7/blacklist': () =>
        apiError(409, 'ALREADY_BLACKLISTED', 'Already', { customer: { ...SARA, blacklisted: true, blacklist_reason: 'Pehle se', blacklisted_by_name: 'Bilal Khan' } }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    await within(box).findByText(T.noBlacklisted);
    await user.type(within(box).getByLabelText('Customer naam ya phone'), '0321');
    await user.click(await within(box).findByRole('button', { name: /Sara Ahmed/ }));
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'Fake order');
    await user.click(within(box).getByRole('button', { name: A.sendRequest }));
    expect(await within(box).findByRole('alert')).toHaveTextContent('Yeh customer pehle se blacklist mein hai: Pehle se (Bilal Khan).');
    expect(within(box).getByRole('button', { name: A.sendRequest })).toBeDisabled();
  });

  it('a Manager removes a blacklist after the confirm (B2 false); the row goes in place', async () => {
    const api = barRoutes({ 'GET /api/pos/customers': () => json([BAD, LEGACY]), 'PUT /api/pos/customers/cu5/blacklist': () => json({ ...SARA, id: 'cu5', blacklisted: false }) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    const row = await within(box).findByTestId('blacklist-row-cu5');
    await user.click(within(row).getByRole('button', { name: T.remove }));
    expect(within(row).getByText(T.removeConfirm('Faraz'))).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: T.yesRemove }));
    await waitFor(() => expect(within(box).queryByTestId('blacklist-row-cu5')).not.toBeInTheDocument());
    expect(api.calls('PUT', '/api/pos/customers/cu5/blacklist')[0]!.body).toEqual({ blacklisted: false });
    expect(within(box).getByTestId('blacklist-row-cu6')).toBeInTheDocument();
  });

  it('a remove refused (403) stays on the row', async () => {
    barRoutes({ 'GET /api/pos/customers': () => json([BAD]), 'PUT /api/pos/customers/cu5/blacklist': () => apiError(403, 'FORBIDDEN', 'No') });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const row = await within(dialog(T.blacklistTitle)).findByTestId('blacklist-row-cu5');
    await user.click(within(row).getByRole('button', { name: T.remove }));
    await user.click(within(row).getByRole('button', { name: T.yesRemove }));
    expect(await within(row).findByRole('alert')).toBeInTheDocument();
  });
});

describe('F-3: Customer addresses', () => {
  it('search → his addresses with the area charge → a Cashier adds one (A4); no edit for a Cashier', async () => {
    const NEW: CustomerAddress = { ...HOME, id: 'ad2', label: 'DAFTAR', address_text: 'Office 4', landmark: null, delivery_area_id: 'ar2', delivery_area_name: 'DHA' };
    let list = [HOME];
    const api = barRoutes({
      'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      'GET /api/pos/customers/cu7/addresses': () => json({ items: list }),
      'POST /api/pos/customers/cu7/addresses': () => {
        list = [HOME, NEW];
        return json(NEW, 201);
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.addressesButton }));
    const box = dialog(T.addressesTitle);
    expect(within(box).getByRole('button', { name: T.saveAddress })).toBeDisabled();
    await user.type(within(box).getByLabelText('Customer naam ya phone'), '0321');
    await user.click(await within(box).findByRole('button', { name: /Sara Ahmed/ }));
    const home = await within(box).findByTestId('address-ad1');
    expect(home).toHaveTextContent('Ghar · House 12, Block 5 (Masjid ke saamne) · Gulberg');
    await waitFor(() => expect(within(home).getByTestId('address-charge')).toHaveTextContent('Rs 150'));
    expect(within(home).queryByRole('button', { name: 'Change' })).toBeNull();
    await user.click(within(box).getByRole('button', { name: T.saveAddress }));
    expect(within(box).getByText('Address likhein.')).toBeInTheDocument();
    await user.selectOptions(within(box).getByLabelText('Naam'), 'DAFTAR');
    await user.type(within(box).getByLabelText('Address'), 'Office 4');
    await user.selectOptions(within(box).getByLabelText('Area'), 'ar2');
    await user.click(within(box).getByRole('button', { name: T.saveAddress }));
    expect(await within(box).findByTestId('address-ad2')).toHaveTextContent('Daftar · Office 4 · DHA');
    expect(api.calls('POST', '/api/pos/customers/cu7/addresses')[0]!.body).toEqual({ label: 'DAFTAR', address_text: 'Office 4', delivery_area_id: 'ar2' });
  });

  it('a Manager gets Change / Switch off per row; 409 ADDRESS_LIMIT is shown in the window', async () => {
    barRoutes({
      'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      'GET /api/pos/customers/cu7/addresses': () => json({ items: [HOME] }),
      'POST /api/pos/customers/cu7/addresses': () => apiError(409, 'ADDRESS_LIMIT', 'Limit'),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: T.addressesButton }));
    const box = dialog(T.addressesTitle);
    await user.type(within(box).getByLabelText('Customer naam ya phone'), '0321');
    await user.click(await within(box).findByRole('button', { name: /Sara Ahmed/ }));
    const home = await within(box).findByTestId('address-ad1');
    expect(within(home).getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(within(home).getByRole('button', { name: 'Switch off' })).toBeInTheDocument();
    await user.type(within(box).getByLabelText('Address'), 'Flat 9');
    await user.click(within(box).getByRole('button', { name: T.saveAddress }));
    expect(await within(box).findByRole('alert')).toHaveTextContent('ADDRESS_LIMIT');
  });
});

describe('F-4 / F-5: Rider aur area and the correction', () => {
  function riderRoutes(routes: Record<string, RouteHandler> = {}) {
    return barRoutes({ 'GET /api/pos/orders/handover-candidates': () => json([CAND_1, CAND_2, CAND_PAID]), ...routes });
  }
  const delivery = (onHandOver = vi.fn()) => ({ riders: [IMRAN, ASLAM], areas: [GULBERG, DHA], onHandOver });

  it('lists the waiting delivery orders with the plan; Save sends one B3 per changed row; a stale plan stays on its row', async () => {
    const api = riderRoutes({
      'PUT /api/pos/orders/o9/planned-rider': () => apiError(409, 'PLANNED_RIDER_CHANGED', 'Changed', { planned_rider_id: 'r2' }),
      'PUT /api/pos/orders/o10/planned-rider': () => json({ ...ROW_DELIVERY_2, planned_rider_id: 'r1', live_version: '40' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={delivery()} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const box = dialog(T.riderAreaTitle);
    const row1 = await within(box).findByTestId('rider-area-row-o9');
    // Bug 51: on a phone a row stacks, so that its buttons stay on the screen (jsdom has no layout: the class is the guard).
    expect(row1).toHaveClass('max-md:block');
    expect(row1).toHaveTextContent('Ali Khan · Gulberg');
    expect(row1).toHaveTextContent('Ready');
    const plan1 = within(row1).getByRole('combobox');
    expect(plan1).toHaveValue('r1');
    expect(within(plan1).getAllByRole('option').map(option => option.textContent)).toEqual([T.noPlan, 'Imran', 'Aslam']);
    const row2 = within(box).getByTestId('rider-area-row-o10');
    expect(row2).toHaveTextContent('In kitchen');
    expect(within(row2).getByRole('combobox')).toHaveValue('');
    await user.selectOptions(plan1, '');
    await user.selectOptions(within(row2).getByRole('combobox'), 'r1');
    await user.click(within(box).getByRole('button', { name: T.save }));
    expect(await within(row1).findByRole('alert')).toHaveTextContent(T.planNow('Aslam'));
    expect(plan1).toHaveValue('r2');
    expect(within(row2).getByRole('combobox')).toHaveValue('r1');
    expect(api.calls('PUT', '/api/pos/orders/o9/planned-rider')[0]!.body).toEqual({ rider_id: null, expected_rider_id: 'r1' });
    expect(api.calls('PUT', '/api/pos/orders/o10/planned-rider')[0]!.body).toEqual({ rider_id: 'r1', expected_rider_id: null });
    expect(dialog(T.riderAreaTitle)).toBeInTheDocument(); // stays open with the error
  });

  it('nothing changed: Save says so and sends nothing; empty and error states', async () => {
    let fail = true;
    const api = riderRoutes({ 'GET /api/pos/orders/handover-candidates': () => (fail ? apiError(500, 'INTERNAL', 'Server down') : json([])) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={delivery()} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const box = dialog(T.riderAreaTitle);
    expect(await within(box).findByRole('alert')).toHaveTextContent('Server down');
    fail = false;
    await user.click(within(box).getByRole('button', { name: T.tryAgain }));
    expect(await within(box).findByText(T.noWaiting)).toBeInTheDocument();
    expect(api.calls('PUT', '/api/pos/orders/o9/planned-rider')).toHaveLength(0);
  });

  it('live POS_ORDER rows read the list again (no reload); Hand over opens with the shown plan', async () => {
    let rows: HandoverCandidate[] = [CAND_1];
    const onHandOver = vi.fn();
    riderRoutes({ 'GET /api/pos/orders/handover-candidates': () => json(rows) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={delivery(onHandOver)} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const box = dialog(T.riderAreaTitle);
    await within(box).findByTestId('rider-area-row-o9');
    rows = [CAND_1, CAND_2];
    act(() => dispatchLiveData({ type: 'POS_ORDER', id: 'o10', version: '31', op: 'UPSERT', fields: { ...ROW_DELIVERY_2 } }));
    expect(await within(box).findByTestId('rider-area-row-o10', {}, { timeout: 2000 })).toBeInTheDocument();
    await user.selectOptions(within(within(box).getByTestId('rider-area-row-o9')).getByRole('combobox'), 'r2');
    await user.click(within(within(box).getByTestId('rider-area-row-o9')).getByRole('button', { name: T.handOver }));
    expect(onHandOver).toHaveBeenCalledWith(expect.objectContaining({ id: 'o9', planned_rider_id: 'r2' }));
    expect(screen.queryByRole('dialog', { name: T.riderAreaTitle })).toBeNull();
  });

  it("In-kitchen delivery orders come from the board's rows (no extra read): plan saved, correction offered, other rows left out", async () => {
    const kitchen = { ...ROW_DELIVERY_2, id: 'o12', order_number: 1046, token_no: 26, planned_rider_id: 'r2', live_version: '50' };
    const inKitchen = [
      kitchen,
      { ...ROW_KITCHEN }, // takeaway
      { ...ROW_DELIVERY_2, id: 'o13', order_type: 'MARKET_DELIVERY' as const }, // Market Delivery, not paid yet
      { ...ROW_DELIVERY_2, id: 'o14', rider_id: 'r1', payment_state: 'WITH_RIDER' as const },
      { ...ROW_DELIVERY_2, id: 'o15', payment_state: 'APPROVAL_PENDING' as const },
      { ...ROW_DELIVERY_2, id: 'o16', payment_state: 'CANCELLED' as const },
    ];
    const api = riderRoutes({
      'GET /api/pos/orders/handover-candidates': () => json([CAND_1]),
      'GET /api/pos/orders': () => json([{ ...kitchen, area_name: 'Township', delivery_charge: '250.00' }]),
      'PUT /api/pos/orders/o12/planned-rider': () => json({ ...kitchen, planned_rider_id: 'r1', live_version: '51' }),
      'GET /api/pos/orders/o12': () => json(deliveryOrder({ id: 'o12', order_number: 1046, kitchen_status: 'IN_KITCHEN' })),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={{ ...delivery(), inKitchen }} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const box = dialog(T.riderAreaTitle);
    const row = await within(box).findByTestId('rider-area-row-o12');
    expect(row).toHaveTextContent('In kitchen');
    expect(row).toHaveTextContent('Sara');
    // The board row has no area and no charge: they come from the order list (state=IN_KITCHEN).
    await waitFor(() => expect(row).toHaveTextContent('Sara · Township'));
    expect(row).toHaveTextContent('Rs 250');
    expect(within(box).getByTestId('rider-area-row-o9')).toBeInTheDocument();
    for (const id of ['o1', 'o13', 'o14', 'o15', 'o16']) expect(within(box).queryByTestId(`rider-area-row-${id}`)).toBeNull();
    expect(api.calls('GET', '/api/pos/orders/handover-candidates')).toHaveLength(1);
    const plan = within(row).getByRole('combobox');
    expect(plan).toHaveValue('r2');
    await user.selectOptions(plan, 'r1');
    await user.click(within(box).getByRole('button', { name: T.save }));
    expect(api.calls('PUT', '/api/pos/orders/o12/planned-rider')[0]!.body).toEqual({ rider_id: 'r1', expected_rider_id: 'r2' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: T.riderAreaTitle })).toBeNull());
  });

  it('an In-kitchen row offers the correction; the window reads the order', async () => {
    const kitchen = { ...ROW_DELIVERY_2, id: 'o12', planned_rider_id: null };
    const api = riderRoutes({
      'GET /api/pos/orders/handover-candidates': () => json([]),
      'GET /api/pos/orders/o12': () => json(deliveryOrder({ id: 'o12', kitchen_status: 'IN_KITCHEN' })),
      'PUT /api/pos/orders/o12/planned-rider': () => apiError(409, 'PLANNED_RIDER_CHANGED', 'Changed', { planned_rider_id: 'r2' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={{ ...delivery(), inKitchen: [kitchen] }} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const box = dialog(T.riderAreaTitle);
    const row = await within(box).findByTestId('rider-area-row-o12');
    // a stale plan on a board row shows the plan the server sent
    await user.selectOptions(within(row).getByRole('combobox'), 'r1');
    await user.click(within(box).getByRole('button', { name: T.save }));
    expect(await within(row).findByRole('alert')).toHaveTextContent(T.planNow('Aslam'));
    expect(within(row).getByRole('combobox')).toHaveValue('r2');
    await user.click(within(row).getByRole('button', { name: T.fixDelivery }));
    const fix = await screen.findByRole('dialog', { name: T.correctionTitle });
    expect(await within(fix).findByTestId('correction-now')).toHaveTextContent('Gulberg');
    expect(api.calls('GET', '/api/pos/orders/o12')).toHaveLength(1);
  });

  it('the correction button: unpaid orders with an area and pos.delivery.charge.edit only', async () => {
    riderRoutes();
    const user = userEvent.setup();
    const { unmount } = renderWithAuth(<RegisterBar delivery={delivery()} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    let box = dialog(T.riderAreaTitle);
    await within(box).findByTestId('rider-area-row-o9');
    expect(within(within(box).getByTestId('rider-area-row-o9')).getByRole('button', { name: T.fixDelivery })).toBeInTheDocument();
    expect(within(within(box).getByTestId('rider-area-row-o11')).queryByRole('button', { name: T.fixDelivery })).toBeNull();
    unmount();
    renderWithAuth(<RegisterBar delivery={delivery()} />, { permissions: ['pos.delivery.handover', 'pos.rider.view'] });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    box = dialog(T.riderAreaTitle);
    await within(box).findByTestId('rider-area-row-o9');
    expect(within(box).queryByRole('button', { name: T.fixDelivery })).toBeNull();
  });

  it('an order in the kitchen keeps the corrected area when its live row arrives and the area list cannot be read again', async () => {
    let kitchen = { ...ROW_DELIVERY_2, id: 'o9', live_version: '40' };
    let fail = false;
    riderRoutes({
      'GET /api/pos/orders/handover-candidates': () => json([]),
      'GET /api/pos/orders/o9': () => json(deliveryOrder({ kitchen_status: 'IN_KITCHEN', delivery_charge: '100.00' })),
      'GET /api/pos/orders': () => (fail ? apiError(500, 'INTERNAL') : json([{ ...kitchen, area_name: 'Gulberg', delivery_charge: '100.00' }])),
      'PUT /api/pos/orders/o9/delivery': () => json({ order: { ...kitchen, live_version: '41' }, correction, delivery_charge: '200.00' }),
    });
    const user = userEvent.setup();
    let arrive: () => void = () => {};
    function Bar() {
      const [rows, setRows] = useState([kitchen]);
      arrive = () => act(() => setRows([kitchen]));
      return <RegisterBar delivery={{ ...delivery(), inKitchen: rows }} />;
    }
    renderWithAuth(<Bar />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    const row = () => within(dialog(T.riderAreaTitle)).getByTestId('rider-area-row-o9');
    await waitFor(() => expect(row()).toHaveTextContent('Gulberg'));
    await user.click(within(row()).getByRole('button', { name: T.fixDelivery }));
    const fix = await screen.findByRole('dialog', { name: T.correctionTitle });
    await user.selectOptions(await within(fix).findByLabelText(/^Area/), 'ar2');
    await user.type(within(fix).getByLabelText(/^Wajah \(zaroori\)/), 'Ghalat area');
    fail = true;
    await user.click(within(fix).getByRole('button', { name: T.correctionSave }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: T.correctionTitle })).toBeNull());
    kitchen = { ...kitchen, live_version: '42' };
    arrive();
    expect(row()).toHaveTextContent('DHA');
    expect(row()).toHaveTextContent('Rs 200');
  });

  it('correction: an area change shows the new charge (earlier lowering gone); reason required; B4 with expected values; the row updates', async () => {
    const lowered = deliveryOrder({
      customer_id: 'cu7', delivery_charge: '100.00',
      delivery_charge_changes: [{ change_no: 1, old_charge: '150.00', new_charge: '100.00', reason: 'Near home', changed_by_name: 'Sana Riaz', changed_at: '2026-12-13T12:01:00.000Z' }],
    });
    const api = riderRoutes({
      'GET /api/pos/orders/o9': () => json(lowered),
      'GET /api/pos/customers/cu7/addresses': () =>
        json({ items: [{ ...HOME, id: 'ad2', label: 'DAFTAR', address_text: 'Office 2, Main Boulevard', landmark: 'Bank ke upar', delivery_area_id: 'ar2', delivery_area_name: 'DHA' }] }),
      'PUT /api/pos/orders/o9/delivery': () => json({ order: { ...ROW_DELIVERY, live_version: '41' }, correction, delivery_charge: '200.00' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={delivery()} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    await user.click(within(await within(dialog(T.riderAreaTitle)).findByTestId('rider-area-row-o9')).getByRole('button', { name: T.fixDelivery }));
    const box = await screen.findByRole('dialog', { name: T.correctionTitle });
    expect(await within(box).findByTestId('correction-now')).toHaveTextContent('Gulberg · Charge abhi: Rs 100');
    expect(within(box).getByTestId('correction-charge')).toHaveTextContent(`${T.sameCharge}: Rs 100`);
    await user.selectOptions(await within(box).findByLabelText(T.savedAddress), 'ad2');
    expect(within(box).getByLabelText(/^Area/)).toHaveValue('ar2');
    expect(within(box).getByTestId('correction-charge')).toHaveTextContent(`${T.newCharge('Rs 200')} (${T.lowerGone})`);
    await user.click(within(box).getByRole('button', { name: T.correctionSave }));
    expect(within(box).getByText(T.reasonRequired)).toBeInTheDocument();
    expect(api.calls('PUT', '/api/pos/orders/o9/delivery')).toHaveLength(0);
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'Ghalat area');
    await user.click(within(box).getByRole('button', { name: T.correctionSave }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: T.correctionTitle })).toBeNull());
    expect(api.calls('PUT', '/api/pos/orders/o9/delivery')[0]!.body).toEqual({
      delivery_area_id: 'ar2', delivery_address: 'Office 2, Main Boulevard (Bank ke upar)', reason: 'Ghalat area',
      expected: { delivery_area_id: 'ar1', delivery_address: 'House 4, Street 9, Gulberg III', delivery_charge: '100.00' },
      expected_new_area_charge: '200.00',
    });
    const row = within(dialog(T.riderAreaTitle)).getByTestId('rider-area-row-o9');
    expect(row).toHaveTextContent('Ali Khan · DHA');
    expect(row).toHaveTextContent('Rs 200');
  });

  it('correction conflicts: DELIVERY_CHANGED re-reads the order; DELIVERY_CHARGE_CHANGED shows the area charge now; ORDER_ALREADY_PAID closes', async () => {
    let answer: () => Response = () =>
      apiError(409, 'DELIVERY_CHANGED', 'Changed', { delivery_area_id: 'ar1', delivery_address: 'House 4, Street 9, Gulberg III', delivery_charge: '120.00' });
    const order = deliveryOrder();
    let reads = 0;
    const api = riderRoutes({
      // the re-read after DELIVERY_CHANGED fails: the values shown come from the 409's details
      'GET /api/pos/orders/o9': () => (reads++ === 0 ? json(order) : apiError(500, 'INTERNAL', 'Server down')),
      'PUT /api/pos/orders/o9/delivery': () => answer(),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar delivery={delivery()} />, { role: 'CASHIER' });
    await user.click(within(bar()).getByRole('button', { name: T.riderAreaButton }));
    await user.click(within(await within(dialog(T.riderAreaTitle)).findByTestId('rider-area-row-o9')).getByRole('button', { name: T.fixDelivery }));
    const box = await screen.findByRole('dialog', { name: T.correctionTitle });
    await within(box).findByTestId('correction-now');
    await user.selectOptions(within(box).getByLabelText(/^Area/), 'ar2');
    await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'Ghalat area');
    await user.click(within(box).getByRole('button', { name: T.correctionSave }));
    expect(await within(box).findByRole('alert')).toHaveTextContent(T.correctionChanged);
    await waitFor(() => expect(within(box).getByTestId('correction-now')).toHaveTextContent('Rs 120'));
    expect(api.calls('GET', '/api/pos/orders/o9')).toHaveLength(2);

    answer = () => apiError(409, 'DELIVERY_CHARGE_CHANGED', 'Changed', { delivery_charge: '250.00', delivery_area: { ...DHA, delivery_charge: '250.00' } });
    await user.click(within(box).getByRole('button', { name: T.correctionSave }));
    expect(await within(box).findByText(T.areaChargeChanged('Rs 250'))).toBeInTheDocument();
    expect(within(box).getByTestId('correction-charge')).toHaveTextContent(T.newCharge('Rs 250'));

    answer = () => apiError(409, 'ORDER_ALREADY_PAID', 'Paid');
    await user.click(within(box).getByRole('button', { name: T.correctionSave }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: T.correctionTitle })).toBeNull());
    expect(api.calls('PUT', '/api/pos/orders/o9/delivery').at(-1)!.body).toMatchObject({ expected_new_area_charge: '250.00', expected: { delivery_charge: '120.00' } });
  });
});

describe('F-6: hand-over with the plan; Dispatcher label', () => {
  it('the hand-over preselects the active planned rider; the cashier may pick another', async () => {
    stubApi({ 'GET /api/pos/orders/handover-candidates': () => json([]), 'GET /api/pos/orders/o9': () => json(deliveryOrder()) });
    const user = userEvent.setup();
    renderWithAuth(
      <HandoverDialog
        initial={{ ...ROW_DELIVERY, planned_rider_id: 'r2' }}
        initialRiderId="r2"
        candidates={[{ ...ROW_DELIVERY_2, planned_rider_id: 'r1' }]}
        riders={[IMRAN, ASLAM]}
        areas={[GULBERG, DHA]}
        billSettings={NO_TAX}
        myShift={null}
        offsetMs={0}
        onDone={() => undefined}
        print={() => undefined}
        onClose={() => undefined}
      />,
      { role: 'CASHIER' },
    );
    expect(screen.getByTestId('rider-r2')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('handover-order-o10')).toHaveTextContent(T.planLabel('Imran'));
    await user.click(screen.getByTestId('rider-r1'));
    expect(screen.getByTestId('rider-r1')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('rider-r2')).toHaveAttribute('aria-checked', 'false');
  });

  it('an inactive planned rider is not preselected', () => {
    stubApi({ 'GET /api/pos/orders/handover-candidates': () => json([]), 'GET /api/pos/orders/o9': () => json(deliveryOrder()) });
    renderWithAuth(
      <HandoverDialog
        initial={ROW_DELIVERY}
        initialRiderId="r2"
        candidates={[]}
        riders={[IMRAN, { ...ASLAM, active: false }]}
        areas={[GULBERG]}
        billSettings={NO_TAX}
        myShift={null}
        offsetMs={0}
        onDone={() => undefined}
        print={() => undefined}
        onClose={() => undefined}
      />,
      { role: 'CASHIER' },
    );
    expect(screen.getByTestId('rider-r1')).toHaveAttribute('aria-checked', 'false');
  });

  it('the Dispatcher waiting list shows "Rider tay: Asif" and Rider out passes the row with its plan', async () => {
    stubApi({
      'GET /api/pos/dispatcher': () => json({ business_day_id: 'day1', business_date: '2026-12-13', day_open: true, riders: [], avg_delivery_minutes: null, delivered_count: 0, riders_out: 0, riders_back: 0, server_time: '2026-12-13T12:00:00.000Z' }),
      'GET /api/pos/orders/handover-candidates': () => json([CAND_1]),
    });
    const onRiderOut = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <Dispatcher dayId="day1" now={Date.now()} offsetMs={0} canMarkDelivered canReprint={false} print={() => undefined} receiptText={{ header: null, footer: null }} onRiderOut={onRiderOut} onRiderBack={() => undefined} riders={[IMRAN, ASLAM]} />,
      { role: 'CASHIER' },
    );
    const row = await screen.findByTestId('dispatch-waiting-o9');
    expect(within(row).getByTestId('dispatch-plan')).toHaveTextContent(T.planLabel('Imran'));
    await user.click(within(row).getByRole('button', { name: /^Rider out/ }));
    expect(onRiderOut).toHaveBeenCalledWith(expect.objectContaining({ id: 'o9', planned_rider_id: 'r1' }));
  });
});

describe('F-7: the Counter with a blacklisted customer', () => {
  const cart = () => screen.getByRole('complementary', { name: 'Cart' });
  const search = () => within(cart()).getByLabelText('Customer naam ya phone');
  const orderType = () => within(cart()).getByRole('combobox', { name: 'Order type' });
  const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
  const BLACK = counterCustomer({
    id: 'cu5', name: 'Faraz', phone: '0312 5550001', blacklisted: true, note: 'Purana note', blacklist_reason: 'Fake order',
    addresses: [{ ...HOME, id: 'ad5' }],
  });

  async function counter(routes: Record<string, RouteHandler> = {}) {
    const api = stubApi(payRoutes({ 'GET /api/pos/customers/lookup': () => json({ items: [BLACK] }), ...routes }, payStart({ riders: [IMRAN, ASLAM] })));
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(category(/^Drinks/));
    await user.click(screen.getByTestId('tile-a2'));
    return { api, user };
  }
  async function pickBlack(user: ReturnType<typeof userEvent.setup>) {
    await user.type(search(), '0312');
    await user.click(await screen.findByRole('button', { name: /Faraz/ }));
  }

  it('Delivery: the flag shows the blacklist reason; Quick Order and Send & Print disabled with the reason; Pay & Send on; Market Delivery disabled; no Credit in Pay', async () => {
    const { api, user } = await counter();
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickBlack(user);
    expect(screen.getByTestId('customer-flag')).toHaveTextContent('Blacklist: Fake order');
    expect(screen.getByTestId('blacklist-rule')).toHaveTextContent(T.payFirst);
    expect(screen.getByRole('button', { name: /^Quick Order/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Quick Order/ })).toHaveAttribute('title', T.payFirst);
    expect(screen.getByRole('button', { name: /^Send & Print/ })).toBeDisabled();
    expect(within(orderType()).getByRole('option', { name: new RegExp(T.marketBlocked) })).toBeDisabled();
    // Ctrl+Enter is refused as well.
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    const pay = screen.getByRole('button', { name: 'Pay & Send' });
    expect(pay).toBeEnabled();
    await user.click(pay);
    const payBox = screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
    expect(within(payBox).queryByRole('button', { name: 'Credit (udhaar)' })).toBeNull();
    expect(within(within(payBox).getByRole('group', { name: 'Pay by' })).getByRole('button', { name: 'Card' })).toBeInTheDocument();
  });

  it('Takeaway stays open for him (no rule, Quick Order on)', async () => {
    const { user } = await counter();
    await pickBlack(user);
    expect(screen.getByTestId('customer-flag')).toHaveTextContent('Blacklist: Fake order');
    expect(screen.queryByTestId('blacklist-rule')).toBeNull();
    expect(screen.getByRole('button', { name: /^Quick Order/ })).toBeEnabled();
  });

  it('a not-blacklisted delivery sends the planned rider; 409 CUSTOMER_BLACKLISTED marks the customer and disables Quick Order', async () => {
    let refuse = false;
    const api = stubApi(
      payRoutes(
        {
          'GET /api/pos/customers/lookup': () => json({ items: [{ ...BLACK, blacklisted: false, blacklist_reason: null, note: null }] }),
          'POST /api/pos/orders': () =>
            refuse ? apiError(409, 'CUSTOMER_BLACKLISTED', 'Blacklisted', { rule: 'PAY_FIRST', customer_id: 'cu5', blacklist_reason: 'Naya blacklist' }) : json(createdOrder({ order_type: 'DELIVERY' }), 201),
        },
        payStart({ riders: [IMRAN, ASLAM] }),
      ),
    );
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(category(/^Drinks/));
    await user.click(screen.getByTestId('tile-a2'));
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickBlack(user);
    await user.selectOptions(within(cart()).getByTestId('cart-plan'), 'r2');
    await user.click(screen.getByRole('button', { name: /^Quick Order/ }));
    await screen.findByText(/sent$/);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ order_type: 'DELIVERY', customer_id: 'cu5', planned_rider_id: 'r2' });

    refuse = true;
    await user.click(category(/^Drinks/));
    await user.click(screen.getByTestId('tile-a2'));
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickBlack(user);
    expect(within(cart()).getByTestId('cart-plan')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: /^Quick Order/ }));
    await waitFor(() => expect(screen.getByTestId('customer-flag')).toHaveTextContent('Blacklist: Naya blacklist'));
    expect(screen.getByRole('button', { name: /^Quick Order/ })).toBeDisabled();
    expect(screen.getByTestId('blacklist-rule')).toHaveTextContent(T.payFirst);
  });

  it('Market Delivery for him: the rule shows and Send (udhaar) / Quick Order stay disabled', async () => {
    const { user } = await counter({ 'GET /api/pos/customers/cu5': () => json(customer({ id: 'cu5', credit_allowed: true, blacklisted: true })) });
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    await pickBlack(user);
    expect(screen.getByTestId('blacklist-rule')).toHaveTextContent(T.marketBlocked);
    expect(screen.getByRole('button', { name: /^Quick Order/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send (udhaar)' })).toBeDisabled();
  });
});

describe('F-8 and order detail', () => {
  it('the Customers screen shows the blacklist reason, by and when', async () => {
    stubApi({
      'GET /api/pos/customers': () => json([BAD]),
      'GET /api/pos/customers/cu5': () => json(customerDetail({ ...BAD })),
      'GET /api/pos/customers/cu5/addresses': () => json({ items: [] }),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'MANAGER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu5')).getByRole('button', { name: 'Faraz' }));
    const page = await screen.findByRole('region', { name: 'Customer' });
    expect(await within(page).findByTestId('customer-blacklist')).toHaveTextContent('Blacklist: 3 dafa order le kar ghaib · Bilal Khan · ');
  });

  it('the order detail lists the corrections (area with charges; address only)', async () => {
    const corrections: DeliveryCorrection[] = [
      {
        id: 'dc1', correction_no: 1, old_area_id: 'ar1', old_area_name: 'Gulberg', new_area_id: 'ar2', new_area_name: 'DHA', old_area_charge: '150.00', new_area_charge: '250.00',
        old_delivery_charge: '150.00', old_address: 'A', new_address: 'B', reason: 'Ghalat area', corrected_by: 'u', corrected_by_name: 'Ali', corrected_at: '2026-12-13T09:05:00.000Z',
      },
      {
        id: 'dc2', correction_no: 2, old_area_id: 'ar2', old_area_name: 'DHA', new_area_id: 'ar2', new_area_name: 'DHA', old_area_charge: '250.00', new_area_charge: '250.00',
        old_delivery_charge: '250.00', old_address: 'B', new_address: 'C', reason: 'Gali number', corrected_by: 'u', corrected_by_name: 'Ali', corrected_at: '2026-12-13T09:10:00.000Z',
      },
    ];
    const order: PosOrder = deliveryOrder({ delivery_corrections: corrections, delivery_area: { id: 'ar2', name: 'DHA', name_ur: null }, area_delivery_charge: '250.00', delivery_charge: '250.00' });
    stubApi({ 'GET /api/pos/orders/o9': () => json(order) });
    renderWithAuth(
      <OrderDetail
        orderId="o9"
        row={undefined}
        canAddItems={false}
        canHandOver={false}
        handOverBusy={false}
        onAddItems={() => undefined}
        onHandOver={() => undefined}
        onClose={() => undefined}
        delivery={{ canEditCharge: false, onSaved: () => undefined }}
      />,
      { role: 'CASHIER' },
    );
    const lines = await screen.findByTestId('detail-corrections');
    const items = within(lines).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Area Gulberg → DHA · Rs 150 → Rs 250 · Ali · Ghalat area ·');
    expect(items[1]).toHaveTextContent(`${T.correctionAddressLine} · Ali · Gali number ·`);
  });
});

describe('1.11 units', () => {
  it('blacklistRule: nothing for a customer not blacklisted; Delivery pay first; no credit; no Market Delivery', () => {
    expect(blacklistRule(null, 'DELIVERY')).toBe(NO_BLACKLIST_RULE);
    expect(blacklistRule(SARA, 'DELIVERY')).toBe(NO_BLACKLIST_RULE);
    expect(blacklistRule({ blacklisted: true }, 'DELIVERY')).toEqual({ marketDelivery: T.marketBlocked, unpaidSend: T.payFirst, credit: T.noCredit });
    expect(blacklistRule({ blacklisted: true }, 'TAKEAWAY').unpaidSend).toBeNull();
  });

  it('checkPlan refuses a credit part for a blacklisted customer', () => {
    const plan = checkPlan([{ key: 'p1', methodId: 'm-credit', name: 'Credit (udhaar)', kind: 'CREDIT', amount: '850', auto: false, tendered: '', reference: '', referenceRequired: false, customer: BAD }] as never, '850.00');
    expect(plan.valid).toBe(false);
    expect(plan.blocked).toContain(T.noCredit);
  });

  it('planOptions keeps an inactive planned rider by name; correctable is unpaid with an area', () => {
    expect(planOptions([IMRAN, { ...ASLAM, active: false }], 'r2').map(option => option.label)).toEqual([T.noPlan, 'Imran', 'Aslam']);
    expect(correctable(CAND_1)).toBe(true);
    expect(correctable(CAND_PAID)).toBe(false);
    expect(correctable({ ...CAND_1, delivery_area_id: null })).toBe(false);
    expect(correctable({ ...ROW_DELIVERY_2 })).toBe(true); // a board row: area not known, the window reads the order
    expect(correctable({ ...CAND_1, payment_state: 'APPROVAL_PENDING' })).toBe(false);
  });

  it('the 1.11 codes have their own text with the code for support', () => {
    expect(describePosError(new ApiError(409, 'CUSTOMER_BLACKLISTED', 'x', undefined, { rule: 'PAY_FIRST' }))).toBe(`${T.payFirst}. (409 · CUSTOMER_BLACKLISTED)`);
    expect(describePosError(new ApiError(409, 'CUSTOMER_BLACKLISTED', 'x', undefined, { rule: 'NO_MARKET_DELIVERY' }))).toContain(T.marketBlocked);
    expect(describePosError(new ApiError(409, 'CUSTOMER_BLACKLISTED', 'x', undefined, { rule: 'NO_CREDIT' }))).toContain('udhaar band');
    for (const code of ['ALREADY_BLACKLISTED', 'PLANNED_RIDER_CHANGED', 'DELIVERY_CHANGED']) {
      const text = describePosError(new ApiError(409, code, 'raw server text'));
      expect(text).not.toContain('raw server text');
      expect(text).toContain(`(409 · ${code})`);
    }
    expect(describePosError(new ApiError(400, 'NOTHING_TO_CORRECT', 'raw'))).toBe(`${T.nothingToCorrect} (400 · NOTHING_TO_CORRECT)`);
  });
});
