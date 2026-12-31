import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { addDays, karachiToday } from '../../../lib/format';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { CustomerListsPage } from '../pay/CustomerListsPage';
import { CustomerPage } from '../pay/CustomerPage';
import { FollowUpCallsPage } from '../pay/FollowUpCallsPage';
import type { CustomerRow, FollowUpCall, FollowUpCallDetail, FollowUpHistoryRow } from '../types';
import { ALI, customerDetail, json } from './pos3-fixtures';

/* CRM-3 (docs/engineering/crm-3-follow-up-calls-contract.md 5, 7): the calls, making them, "do not contact". */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TODAY = karachiToday();
const TOMORROW = addDays(TODAY, 1);
const NOW = new Date().toISOString();
const CALLS = '/api/pos/follow-up-calls';
const call = (over: Partial<FollowUpCall> = {}): FollowUpCall => ({
  id: 'k1', version: 1, status: 'OPEN', kind: 'WIN_BACK', subject: null, due_date: TODAY, overdue: false, tries: 0, last_try_at: null,
  assigned_to: { id: 'u1', name: 'Manager 1', available: true }, created_by_name: 'Manager 1', created_at: NOW,
  customer: { id: 'cu1', name: 'Ali Traders', phone: '0300-1234567', active: true, blacklisted: false, preference: 'Extra raita', level: null, first_order_at: NOW, last_order_at: NOW },
  ...over,
});
const detail = (over: Partial<FollowUpCallDetail> = {}): FollowUpCallDetail => ({
  ...call(), steps: [{ event_no: 1, at: NOW, action: 'MADE', answer: null, note: null, by_name: 'Manager 1', assigned_to_name: 'Manager 1', due_date: TODAY }], ...over,
});
const answered: FollowUpHistoryRow = {
  id: 'e1', call_id: 'k9', at: NOW, action: 'ANSWERED', kind: 'WIN_BACK', subject: null, answer: 'WILL_ORDER', note: 'Kal aayenge', by_name: 'Manager 1', next_date: null,
  customer: { id: 'cu9', name: 'Hina', phone: '0300-0000009' },
};
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  [`GET ${CALLS}`]: () => json([call()]),
  [`GET ${CALLS}/summary`]: () => json({ due_today: 3, overdue: 1, later: 4, done_today: 1 }),
  [`GET ${CALLS}/history`]: () => json([answered]),
  [`GET ${CALLS}/staff`]: () => json({ items: [{ id: 'u8', name: 'Cashier 2' }, { id: 'u9', name: 'Manager 9' }] }),
  [`GET ${CALLS}/k1`]: () => json(detail()),
  [`POST ${CALLS}/k1/answer`]: () => json(detail({ version: 2 })),
  ...more,
});
function Where() {
  const { pathname, state } = useLocation();
  return <p data-testid="where">{pathname} {JSON.stringify(state)}</p>;
}
const show = (path: string, options: Parameters<typeof renderWithAuth>[1] = {}) => renderWithAuth(
  <Routes>
    <Route path="/pos/follow-up-calls" element={<FollowUpCallsPage />} />
    <Route path="/pos/customer-lists" element={<CustomerListsPage />} />
    <Route path="/pos/customers/:id" element={<CustomerPage />} />
    <Route path="/pos/complaints/new" element={<Where />} />
  </Routes>, { role: 'MANAGER', route: path, ...options });
const query = (api: ReturnType<typeof stubApi>, path: string, at = -1) => Object.fromEntries(api.calls('GET', path).at(at)!.url.searchParams);
const phone = (yes: boolean) => vi.stubGlobal('matchMedia', (text: string) => ({ matches: !yes, media: text, addEventListener: () => undefined, removeEventListener: () => undefined }));

describe('Follow-up calls', () => {
  it('a Manager starts on his own calls, sees all or one person\'s; late, tries and a person who left are marked', async () => {
    phone(false);
    const api = stubApi(routes({ [`GET ${CALLS}`]: () => json([call({ overdue: true, due_date: addDays(TODAY, -2), tries: 1, assigned_to: { id: 'u5', name: 'Gone', available: false } })]) }));
    show('/pos/follow-up-calls');
    const user = userEvent.setup();
    const line = await screen.findByRole('row', { name: /Ali Traders/ });
    expect(line).toHaveTextContent('Koshish 2');
    expect(line).toHaveTextContent('Ab calls nahi kar sakta');
    expect(screen.getByLabelText('Khulasa')).toHaveTextContent('Aaj karni hain3Tareekh guzar gayi1Aaj ho chuki1');
    const me = query(api, CALLS).person;
    expect(me).toBeTruthy();
    expect(query(api, CALLS)).toMatchObject({ view: 'DUE' });
    expect(query(api, `${CALLS}/history`)).toMatchObject({ person: me, from: TODAY, to: TODAY });
    expect(within(screen.getByRole('region', { name: 'Aaj ho chuki' })).getByRole('row', { name: /Hina/ })).toHaveTextContent('Baat hui, order karegaKal aayenge');
    await user.selectOptions(screen.getByLabelText('Kis ki calls'), 'Sab ki calls');
    await waitFor(() => expect(query(api, CALLS)).not.toHaveProperty('person'));
    await user.selectOptions(screen.getByLabelText('Kis ki calls'), 'Cashier 2 ki calls');
    await waitFor(() => expect(query(api, CALLS).person).toBe('u8'));
    await user.selectOptions(screen.getByLabelText('Kaunsi calls'), 'Aage ki');
    await waitFor(() => expect(query(api, CALLS).view).toBe('LATER'));
    expect(screen.queryByRole('region', { name: 'Aaj ho chuki' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Kaunsi calls'), 'Ho chuki');
    await waitFor(() => expect(query(api, `${CALLS}/history`)).not.toHaveProperty('from'));
    expect(screen.queryByRole('region', { name: 'Baqi calls' })).not.toBeInTheDocument();
  });

  it('a Cashier gets no choice of persons and asks for none; on a phone the number calls', async () => {
    phone(true);
    const api = stubApi(routes());
    show('/pos/follow-up-calls', { role: 'CASHIER' });
    const list = await screen.findByRole('list', { name: 'Calls' });
    expect(within(list).getByRole('link', { name: '0300-1234567' })).toHaveAttribute('href', 'tel:03001234567');
    expect(await screen.findByRole('list', { name: 'Ho chuki calls' })).toHaveTextContent('HinaBaat hui, order karegaKal aayenge');
    expect(screen.getByText('Yahan sirf aap ke zimme ki calls dikhti hain.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Kis ki calls')).not.toBeInTheDocument();
    expect(query(api, CALLS)).not.toHaveProperty('person');
    expect(api.calls('GET', `${CALLS}/staff`)).toHaveLength(0);
  });

  it('the day only for "no answer"; the save sends it and reads the page again', async () => {
    const api = stubApi(routes());
    show('/pos/follow-up-calls');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Jawab likhein: Ali Traders' }));
    const form = await screen.findByRole('dialog');
    expect(within(form).getByRole('link', { name: '0300-1234567' })).toHaveAttribute('href', 'tel:03001234567');
    expect(form).toHaveTextContent('Pasand: Extra raita');
    expect(within(form).getAllByRole('radio')).toHaveLength(6);
    const save = within(form).getByRole('button', { name: 'Save karein' });
    expect(save).toBeDisabled();
    expect(within(form).queryByLabelText(/Dobara call/)).not.toBeInTheDocument();
    await user.click(within(form).getByLabelText('Rabta na karne ko kaha'));
    expect(form).toHaveTextContent('Us ki koi nayi call nahi banegi');
    await user.click(within(form).getByLabelText('Phone nahi uthaya'));
    expect(within(form).getByLabelText(/Dobara call/)).toHaveValue(TOMORROW);
    await user.type(within(form).getByLabelText(/^Note/), 'Band tha');
    const before = api.calls('GET', CALLS).length;
    await user.click(save);
    await waitFor(() => expect(api.calls('POST', `${CALLS}/k1/answer`)[0]!.body).toEqual({ expected_version: 1, answer: 'NO_ANSWER', note: 'Band tha', next_date: TOMORROW }));
    await waitFor(() => expect(api.calls('GET', CALLS).length).toBeGreaterThan(before));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('"complained" is saved first, then the complaint form opens with name and phone', async () => {
    const api = stubApi(routes());
    show('/pos/follow-up-calls');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Jawab likhein: Ali Traders' }));
    await user.click(await screen.findByLabelText('Shikayat ki'));
    await user.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/pos/complaints/new {"contact":{"name":"Ali Traders","phone":"0300-1234567"}}');
    expect(api.calls('POST', `${CALLS}/k1/answer`)[0]!.body).toEqual({ expected_version: 1, answer: 'COMPLAINED' });
  });

  it('an answer that came second says so and stays open', async () => {
    stubApi(routes({ [`POST ${CALLS}/k1/answer`]: () => apiError(409, 'FOLLOW_UP_CALL_CHANGED', 'Changed') }));
    show('/pos/follow-up-calls');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Jawab likhein: Ali Traders' }));
    await user.click(await screen.findByLabelText('Baat hui, abhi nahi'));
    await user.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByText(/kisi aur ne badal diya/)).toBeInTheDocument();
    expect(screen.getByLabelText('Baat hui, abhi nahi')).toBeChecked();
  });

  it('a Manager gives the call to someone else or cancels it with a reason; a Cashier only looks', async () => {
    const api = stubApi(routes({ [`POST ${CALLS}/k1/change`]: () => json(detail({ version: 2 })), [`POST ${CALLS}/k1/cancel`]: () => json(detail({ version: 2, status: 'CANCELLED' })) }));
    const { unmount } = show('/pos/follow-up-calls');
    const user = userEvent.setup();
    const look = async () => user.click(await screen.findByRole('button', { name: 'Dekhein: Ali Traders' }));
    await look();
    expect(await screen.findByRole('list', { name: 'Call ke qadam' })).toHaveTextContent('Call bani');
    await user.click(screen.getByRole('button', { name: 'Badlein' }));
    const save = screen.getByRole('button', { name: 'Save karein' });
    expect(save).toBeDisabled();
    await screen.findByRole('option', { name: 'Cashier 2' });
    await user.selectOptions(screen.getByLabelText('Kaun karega'), 'Cashier 2');
    await user.click(save);
    await waitFor(() => expect(api.calls('POST', `${CALLS}/k1/change`)[0]!.body).toEqual({ expected_version: 1, assigned_to: 'u8' }));
    await look();
    await user.click(await screen.findByRole('button', { name: 'Cancel karein' }));
    expect(screen.getByRole('button', { name: 'Haan, cancel karein' })).toBeDisabled();
    await user.type(screen.getByLabelText(/Cancel ki wajah/), 'Ghalat customer');
    await user.click(screen.getByRole('button', { name: 'Haan, cancel karein' }));
    await waitFor(() => expect(api.calls('POST', `${CALLS}/k1/cancel`)[0]!.body).toEqual({ expected_version: 1, reason: 'Ghalat customer' }));
    unmount();
    show('/pos/follow-up-calls', { role: 'CASHIER' });
    await look();
    await screen.findByRole('list', { name: 'Call ke qadam' });
    for (const name of ['Badlein', 'Cancel karein']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('no access without the right; the breadcrumbs', () => {
    stubApi({});
    show('/pos/follow-up-calls', { role: 'MANAGER', permissions: ['customer.view'] });
    expect(screen.getByText("You don't have access to Follow-up calls")).toBeInTheDocument();
    expect(getBreadcrumb('/pos/follow-up-calls')).toEqual({ title: 'Follow-up calls', crumbs: ['Customers', 'Follow-up calls'] });
  });
});

const LIMITS = { crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 60, crm_top_days: 90, crm_top_count: 50, crm_complaint_days: 90 };
const person = (id: string, name: string, follow_up: NonNullable<CustomerRow['follow_up']>, over: Partial<CustomerRow> = {}): CustomerRow =>
  ({ ...ALI, id, name, level: null, figures: { order_count: 3, last_order_at: NOW }, follow_up, ...over });
const FREE = { open: false, no_contact: false, last: null };
const PEOPLE = [
  person('a', 'Amna', FREE), person('b', 'Bilal', { ...FREE, last: { at: NOW, answer: 'NOT_NOW' } }), person('c', 'Chand', { ...FREE, open: true }),
  person('d', 'Dua', { ...FREE, no_contact: true }), person('e', 'Ejaz', FREE, { active: false }),
];
const lists = (more: Record<string, RouteHandler> = {}) => routes({
  'GET /api/pos/customer-lists': () => json({ limits: LIMITS, counts: { NEW: 1, REGULAR: 1, NOT_SEEN: 1, LOST: 5, TOP: 1, CREDIT: 1, COMPLAINT: 1 } }),
  'GET /api/pos/customers': () => json(PEOPLE), ...more,
});

describe('making calls from a list', () => {
  it('only who can be called has a tick; all ticked, made with one key, then no ticks', async () => {
    const api = stubApi(lists({ [`POST ${CALLS}`]: () => json({ calls: [{ id: 'k1', customer_id: 'a' }, { id: 'k2', customer_id: 'b' }] }, 201) }));
    show('/pos/customer-lists');
    const user = userEvent.setup();
    const row = async (name: string) => screen.findByRole('row', { name: new RegExp(name) });
    expect(await row('Bilal')).toHaveTextContent('Aaj · Baat hui, abhi nahi');
    expect(await row('Amna')).toHaveTextContent('Koi nahi');
    expect(await row('Chand')).toHaveTextContent('Call pehle se baqi hai');
    expect(await row('Dua')).toHaveTextContent('Rabta na karein');
    for (const name of ['Chand', 'Dua', 'Ejaz']) expect(screen.getByLabelText(`${name} chunein`)).toBeDisabled();
    await user.click(screen.getByLabelText('Sab chunein'));
    expect(screen.getByText('2 customers chune hue')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Call banayein' }));
    const form = await screen.findByRole('dialog');
    expect(form).toHaveTextContent('2 customers: Amna, Bilal');
    await within(form).findByRole('option', { name: 'Cashier 2' });
    await user.selectOptions(within(form).getByLabelText('Kaun karega'), 'Cashier 2');
    await user.type(within(form).getByLabelText(/Baat kya/), 'Naya platter');
    await user.click(within(form).getByRole('button', { name: '2 calls banayein' }));
    await waitFor(() => expect(api.calls('POST', CALLS)[0]!.body).toEqual({ customer_ids: ['a', 'b'], kind: 'WIN_BACK', assigned_to: 'u8', due_date: TOMORROW, subject: 'Naya platter' }));
    await waitFor(() => expect(screen.queryByText(/chune hue/)).not.toBeInTheDocument());
    expect(api.calls('GET', '/api/pos/customers').length).toBeGreaterThan(1);
  });

  it('one blocked meanwhile: nothing made, he is named and loses his tick; the next press sends the rest', async () => {
    let refuse = true;
    const api = stubApi(lists({ [`POST ${CALLS}`]: () => (refuse
      ? json({ error: 'CUSTOMERS_NOT_CALLABLE', message: 'x', customers: [{ id: 'b', name: 'Bilal', reason: 'NO_CONTACT' }] }, 409)
      : json({ calls: [{ id: 'k1', customer_id: 'a' }] }, 201)) }));
    show('/pos/customer-lists');
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText('Amna chunein'));
    await user.click(screen.getByLabelText('Bilal chunein'));
    await user.click(screen.getByRole('button', { name: 'Call banayein' }));
    await user.click(await screen.findByRole('button', { name: '2 calls banayein' }));
    expect(await screen.findByText(/Koi call nahi bani. Bilal: rabta na karein/)).toBeInTheDocument();
    refuse = false;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Call banayein' }));
    await waitFor(() => expect(api.calls('POST', CALLS)[1]!.body).toMatchObject({ customer_ids: ['a'] }));
  });

  it('a Cashier sees neither ticks nor the last call; another list starts without ticks', async () => {
    stubApi(lists({ 'GET /api/pos/customers': () => json(PEOPLE.map(({ follow_up: _f, ...row }) => { void _f; return row; })) }));
    const { unmount } = show('/pos/customer-lists', { role: 'CASHIER' });
    await screen.findByRole('row', { name: /Amna/ });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Aakhri call' })).not.toBeInTheDocument();
    unmount();
    stubApi(lists());
    show('/pos/customer-lists');
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText('Amna chunein'));
    await user.click(screen.getByRole('button', { name: /^Naye/ }));
    await screen.findByRole('region', { name: 'Naye' });
    expect(screen.queryByText(/chune hue/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^60 din/ }));
    expect(await screen.findByLabelText('Amna chunein')).not.toBeChecked();
    expect(screen.queryByText(/chune hue/)).not.toBeInTheDocument();
  });
});

describe('the customer\'s page', () => {
  const BASE = '/api/pos/customers/cu1';
  const page = (more: Record<string, RouteHandler> = {}) => routes({
    'GET /api/pos/customer-labels': () => json({ groups: [], levels: [] }),
    'GET /api/pos/approval-requests': () => json([]),
    [`GET ${BASE}`]: () => json(customerDetail({ no_contact: null, open_call: null })),
    [`GET ${BASE}/addresses`]: () => json({ items: [] }),
    [`GET ${BASE}/summary`]: () => json({ orders: null, complaints: null, reviews: null, bookings: null, calls: { count: 2 } }),
    [`GET ${BASE}/orders`]: () => json([]),
    ...more,
  });

  it('makes one call; the tab shows the open one, then the answers', async () => {
    const api = stubApi(page({ [`POST ${CALLS}`]: () => json({ calls: [{ id: 'k1', customer_id: 'cu1' }] }, 201) }));
    show('/pos/customers/cu1');
    const user = userEvent.setup();
    expect(await screen.findByTestId('customer-contact')).toHaveTextContent('Call kar sakte hain');
    await user.click(await screen.findByRole('tab', { name: 'Calls (2)' }));
    expect(await screen.findByTestId('open-call')).toHaveTextContent('BaqiWapas bulana Aaj tak · Manager 1');
    expect(await screen.findByRole('row', { name: /Kal aayenge/ })).toHaveTextContent('Baat hui, order karega');
    for (const path of [CALLS, `${CALLS}/history`]) expect(query(api, path)).toEqual({ customer_id: 'cu1' });
    await user.click(screen.getByRole('button', { name: 'Call banayein' }));
    const reads = api.calls('GET', BASE).length;
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Call banayein' }));
    await waitFor(() => expect(api.calls('POST', CALLS)[0]!.body).toMatchObject({ customer_ids: ['cu1'] }));
    await waitFor(() => expect(api.calls('GET', BASE).length).toBeGreaterThan(reads));
  });

  it('the mark: asked once more, told that the open call closes; marked: red, with who, and no call button', async () => {
    let mark: unknown = null;
    let open: unknown = { id: 'k1', due_date: TODAY };
    const api = stubApi(page({
      [`GET ${BASE}`]: () => json(customerDetail({ no_contact: mark as never, open_call: open as never })),
      [`PUT ${BASE}/no-contact`]: () => { mark = { at: NOW, by_name: 'Manager 1', via: 'PAGE' }; open = null; return json({ no_contact: mark, stopped_call: true }); },
    }));
    show('/pos/customers/cu1');
    const user = userEvent.setup();
    expect(await screen.findByRole('button', { name: 'Call banayein' })).toBeDisabled();
    expect(screen.getByText('Call pehle se baqi hai')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rabta badlein' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Us ki baqi call bhi band ho jayegi.');
    await user.click(screen.getByRole('button', { name: 'Haan, nishan lagayein' }));
    await waitFor(() => expect(api.calls('PUT', `${BASE}/no-contact`)[0]!.body).toEqual({ no_contact: true }));
    await waitFor(() => expect(screen.getByTestId('customer-contact')).toHaveTextContent(/Rabta na karein.*Manager 1 · page par lagaya/));
    expect(screen.getByRole('button', { name: 'Call banayein' })).toBeDisabled();
  });

  it('a Cashier sees the mark, cannot change it or make a call', async () => {
    stubApi(page({ [`GET ${BASE}`]: () => json(customerDetail({ no_contact: { at: NOW, by_name: 'Cashier 2', via: 'CALL' } })) }));
    show('/pos/customers/cu1', { role: 'CASHIER' });
    expect(await screen.findByTestId('customer-contact')).toHaveTextContent('Cashier 2 · call par kaha');
    for (const name of ['Rabta badlein', 'Call banayein']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Calls (2)' })).toBeInTheDocument();
  });
});
