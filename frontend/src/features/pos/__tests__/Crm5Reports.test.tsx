import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { karachiToday } from '../../../lib/format';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { CrmReportsPage, rangeError, startOf } from '../pay/CrmReportsPage';
import { timeText } from '../pay/crm-report-parts';
import type { CallsReport, CrmMonthCustomer, FeedbackReport, ListsReport, ReturningReport, TopReport } from '../pay/crm-report-types';
import { json } from './pos3-fixtures';

/* CRM-5 (docs/engineering/crm-5-reports-contract.md 2, 5): the five reports, their filters and the calls from the first. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const BASE = '/api/pos/crm-reports';
const AT = '2026-11-01T07:00:00.000000Z';
const person = (id: string, name: string) => ({ id, name, phone: `0300-000000${id}`, active: true, blacklisted: false, level: null, order_count: 4, last_order_at: AT });
const RETURNING: ReturningReport = { lost_days: 45, months: [
  { month: '2026-11', new: 0, returned: 0, total: 0, lost: 47, running: false }, { month: '2026-12', new: 38, returned: 326, total: 364, lost: 0, running: true }] };
const PEOPLE: CrmMonthCustomer[] = [
  { ...person('1', 'Hina'), follow_up: { open: false, no_contact: false } }, { ...person('2', 'Wali'), follow_up: { open: true, no_contact: false } },
  { ...person('3', 'Bilal'), follow_up: { open: false, no_contact: true } }, { ...person('4', 'Purana'), active: false, follow_up: { open: false, no_contact: false } }];
const TOP: TopReport = { rows: [{ ...person('1', 'Hina'), spend: '58400.00', average: '1883.87' }, { ...person('2', 'Wali'), blacklisted: true, spend: '100.00', average: null }] };
const CALLS: CallsReport = {
  answers: (['WILL_ORDER', 'NOT_NOW', 'NO_ANSWER', 'WRONG_NUMBER', 'COMPLAINED', 'NO_CONTACT'] as const).map((answer, index) => ({ answer, count: 6 - index, ordered: index === 0 ? 3 : 0 })),
  people: [{ id: 'u1', name: 'Manager 1', count: 21, talked: 14, no_answer: 4, ordered: 3 }], total: { count: 21, talked: 14, no_answer: 4, ordered: 3 },
};
const FEEDBACK: FeedbackReport = {
  complaints: { categories: [{ category: 'LATE_DELIVERY', count: 9, solved: 8, open: 1, minutes: 180 }], total: { count: 9, solved: 8, open: 1, minutes: 180 },
    repeated: [{ id: '1', name: 'Hina', phone: '0300-0000001', count: 3, last_at: AT }] },
  reviews: { food: { average: '4.4', count: 61 }, delivery: { average: null, count: 0 }, staff: { average: '4.0', count: 1 } },
};
const LISTS: ListsReport = { limits: { crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 45 }, weeks: [
  { day: '2026-12-27', new: 38, regular: 64, not_seen: 118, lost: 87, change: { new: -3, regular: 2, not_seen: 0, lost: 3 } },
  { day: '2026-12-20', new: 41, regular: 62, not_seen: 118, lost: 84, change: { new: 0, regular: 0, not_seen: 0, lost: 0 } }] };
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  [`GET ${BASE}/returning`]: () => json(RETURNING), [`GET ${BASE}/returning/customers`]: () => json(PEOPLE), [`GET ${BASE}/top`]: () => json(TOP),
  [`GET ${BASE}/calls`]: () => json(CALLS), [`GET ${BASE}/feedback`]: () => json(FEEDBACK), [`GET ${BASE}/lists`]: () => json(LISTS),
  'GET /api/pos/follow-up-calls/staff': () => json({ items: [{ id: 'u8', name: 'Cashier 2' }] }), ...more,
});
function Where() {
  const { pathname, search, state } = useLocation();
  return <p data-testid="where">{pathname}{search} {JSON.stringify(state)}</p>;
}
const show = (search = '', options: Parameters<typeof renderWithAuth>[1] = {}) => renderWithAuth(
  <Routes>
    <Route path="/pos/crm-reports" element={<><CrmReportsPage /><Where /></>} />
    <Route path="/pos/customers/:id" element={<Where />} />
  </Routes>, { role: 'OWNER', route: `/pos/crm-reports${search}`, ...options });
const phone = (yes: boolean) => vi.stubGlobal('matchMedia', (text: string) => ({ matches: !yes, media: text, addEventListener: () => undefined, removeEventListener: () => undefined }));
const asked = (api: ReturnType<typeof stubApi>, report: string) => Object.fromEntries(api.calls('GET', `${BASE}/${report}`).at(-1)!.url.searchParams);

describe('CRM reports', () => {
  it('opens on six months; a number opens its customers, and a call is made there', async () => {
    phone(false);
    const api = stubApi(routes({ 'POST /api/pos/follow-up-calls': () => json({ calls: [{ id: 'k1', customer_id: '1' }] }, 201) }));
    show();
    const user = userEvent.setup();
    const december = await screen.findByRole('row', { name: /Dec 2026/ });
    expect(asked(api, 'returning')).toEqual({ from: startOf(karachiToday()), to: karachiToday() });
    expect(december).toHaveTextContent('Dec 2026mahina chal raha hai38326364090%');
    expect(screen.getByRole('row', { name: /Nov 2026/ })).toHaveTextContent(/47—$/);
    expect(screen.getByRole('columnheader', { name: 'Kho gaye (45 din)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Kho gaye, Dec/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Kho gaye, Nov 2026: 47' }));
    const people = await screen.findByRole('region', { name: 'Kho gaye, Nov 2026' });
    await within(people).findByRole('row', { name: /Hina/ });
    expect(people).toHaveTextContent('47 customers · ');
    expect(asked(api, 'returning/customers')).toMatchObject({ month: '2026-11', group: 'LOST' });
    expect(within(people).getByRole('row', { name: /Wali/ })).toHaveTextContent('Call pehle se baqi hai');
    expect(within(people).getByRole('row', { name: /Bilal/ })).toHaveTextContent('Rabta na karein');
    expect(within(people).getByRole('row', { name: /Purana/ })).toHaveTextContent('Band');
    expect(within(people).getAllByRole('button')).toHaveLength(1);
    await user.click(within(people).getByRole('button', { name: 'Call banayein: Hina' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Call banayein' })).getByRole('button', { name: 'Call banayein' }));
    await waitFor(() => expect(api.calls('GET', `${BASE}/returning/customers`)).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/follow-up-calls')[0]!.body).toMatchObject({ customer_ids: ['1'], kind: 'WIN_BACK' });
    // The address keeps the report for the way back.
    expect(screen.getByTestId('where')).toHaveTextContent('?month=2026-11&group=LOST');
    await user.click(await screen.findByRole('link', { name: 'Hina' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/pos/customers/1 {"fromList":true,"backTo":"CRM reports"}');
  });

  it('top customers: order type and order; without the right to Rs neither Rs nor the order by it', async () => {
    phone(false);
    const api = stubApi(routes());
    const { unmount } = show('?report=top&from=2026-10-01&to=2026-12-31');
    const user = userEvent.setup();
    expect(await screen.findByRole('row', { name: /Hina/ })).toHaveTextContent('1Hina0300-0000001—458,4001,883.87');
    expect(screen.getByRole('row', { name: /Wali/ })).toHaveTextContent('Blacklist');
    expect(asked(api, 'top')).toEqual({ from: '2026-10-01', to: '2026-12-31', sort: 'spend' });
    await user.selectOptions(screen.getByLabelText('Order ki qisam'), 'Delivery');
    await user.selectOptions(screen.getByLabelText('Tarteeb'), 'Orders se');
    await waitFor(() => expect(asked(api, 'top')).toEqual({ from: '2026-10-01', to: '2026-12-31', sort: 'orders', order_type: 'DELIVERY' }));
    unmount();
    show('?report=top&sort=spend', { role: 'MANAGER', permissions: ['customer.view', 'crm.followup.view', 'crm.followup.manage'] });
    await screen.findByRole('row', { name: /Hina/ });
    expect(asked(api, 'top').sort).toBe('orders');
    expect(screen.queryByText('Khareedari (Rs)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Tarteeb')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
  });

  it('calls, feedback and the lists over time', async () => {
    phone(false);
    const api = stubApi(routes());
    show('?report=calls');
    const user = userEvent.setup();
    expect(await screen.findByRole('row', { name: /order karega/ })).toHaveTextContent('Baat hui, order karega63');
    expect(screen.getByRole('row', { name: /Manager 1/ })).toHaveTextContent('Manager 1211443');
    await user.selectOptions(screen.getByLabelText('Call ki qisam'), 'Wapas bulana');
    await waitFor(() => expect(asked(api, 'calls').kind).toBe('WIN_BACK'));
    await user.click(screen.getByRole('tab', { name: 'Shikayat aur reviews' }));
    expect(await screen.findByRole('row', { name: /Dair se delivery/ })).toHaveTextContent('Dair se delivery9813 ghante');
    expect(asked(api, 'feedback')).not.toHaveProperty('kind');
    expect(screen.getByRole('group', { name: 'Khana' })).toHaveTextContent('4.4 / 561 reviews');
    expect(screen.getByRole('group', { name: 'Delivery' })).toHaveTextContent('Delivery—0 reviews');
    await user.click(screen.getByRole('tab', { name: 'Lists waqt ke saath' }));
    expect(await screen.findByRole('row', { name: /27 Dec/ })).toHaveTextContent('27 Dec38 −364 +2118 087 +3');
    expect(screen.getByRole('img', { name: 'Rozana wale, har hafte: 20 Dec ko 62, 27 Dec ko 64' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Kaunsi list'), '45 din se nahi aaye');
    expect(screen.getByRole('img', { name: /^45 din se nahi aaye.*20 Dec ko 84/ })).toBeInTheDocument();
  });

  it('on a phone the reports are a list and the months are cards; a wrong range asks nothing', async () => {
    phone(true);
    const api = stubApi(routes());
    show('?from=2026-10-01&to=2026-12-31');
    const cards = within(await screen.findByRole('list', { name: 'Mahine' })).getAllByRole('listitem');
    expect(cards[0]).toHaveTextContent(/^Dec 2026/);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    // A half-typed date asks nothing and stays out of the address; the field keeps what is typed.
    fireEvent.change(screen.getByLabelText('Se'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Dono tareekhein chunein.');
    expect(screen.getByLabelText('Se')).toHaveValue('');
    expect(screen.getByTestId('where')).toHaveTextContent('from=2026-10-01');
    fireEvent.change(screen.getByLabelText('Se'), { target: { value: '2027-01-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('pehle honi chahiye');
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
    expect(api.calls('GET', `${BASE}/returning`)).toHaveLength(1);
    await userEvent.setup().selectOptions(screen.getByLabelText('Report'), 'Follow-up calls');
    expect(api.calls('GET', `${BASE}/calls`)).toHaveLength(0);
  });

  it('empty parts, an error, and no access for a Cashier', async () => {
    phone(false);
    let feedback: RouteHandler = () => apiError(500, 'INTERNAL_ERROR', 'x');
    const api = stubApi(routes({ [`GET ${BASE}/feedback`]: request => feedback(request), [`GET ${BASE}/lists`]: () => json({ ...LISTS, weeks: [] }), [`GET ${BASE}/top`]: () => json({ rows: [] }) }));
    const { unmount } = show('?report=feedback');
    const user = userEvent.setup();
    await screen.findByText('Report nahi ban saki');
    feedback = () => json({ complaints: { categories: [], total: { count: 0, solved: 0, open: 0, minutes: null }, repeated: [] }, reviews: null });
    await user.click(screen.getByRole('button', { name: /again|retry|dobara/i }));
    await screen.findByText('Is muddat mein koi shikayat nahi');
    expect(screen.queryByRole('group', { name: 'Khana' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Lists waqt ke saath' }));
    await screen.findByText('Is muddat mein koi hafta poora nahi hua');
    await user.click(screen.getByRole('tab', { name: 'Zyada khareedne wale' }));
    await screen.findByText('Is muddat mein kisi customer ka order nahi');
    unmount();
    const before = api.calls('GET', `${BASE}/returning`).length;
    show('', { role: 'CASHIER' });
    expect(screen.getByText("You don't have access to CRM reports")).toBeInTheDocument();
    expect(api.calls('GET', `${BASE}/returning`)).toHaveLength(before);
    expect(getBreadcrumb('/pos/crm-reports')).toEqual({ title: 'CRM reports', crumbs: ['Customers', 'CRM reports'] });
  });

  it('dates and times in words', () => {
    expect([startOf('2026-12-31'), startOf('2027-03-01'), startOf('2027-05-31'), startOf('2027-06-01')]).toEqual(['2026-07-01', '2026-10-01', '2026-12-01', '2027-01-01']);
    expect(rangeError({ from: '2026-01-01', to: '2027-01-01' })).toBeNull();
    for (const [from, to] of [['2026-01-01', '2027-01-02'], ['', '2026-01-01'], ['2026-02-30', '2026-03-01'], ['2026-02-02', '2026-02-01']] as const) expect(rangeError({ from, to })).not.toBeNull();
    expect([null, 0, 59, 60, 180, 2880, 10_000].map(timeText)).toEqual(['—', '0 minute', '59 minute', '1 ghanta', '3 ghante', '2 din', '7 din']);
  });
});
