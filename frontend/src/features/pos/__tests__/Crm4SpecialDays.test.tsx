import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { addDays, karachiToday } from '../../../lib/format';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { daysDraftOf, daysValues, validateDays } from '../pay/CustomerDays';
import { CustomerPage } from '../pay/CustomerPage';
import { SpecialDaysPage } from '../pay/SpecialDaysPage';
import { dayMonth } from '../reports/sales-format';
import type { SpecialDayRow } from '../types';
import { ALI, customerDetail, json } from './pos3-fixtures';

/* CRM-4 (docs/engineering/crm-4-special-days-contract.md 5, 7): the list, the call of a day, the days of a customer. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TODAY = karachiToday();
const NOW = new Date().toISOString();
const short = (day: string) => dayMonth(`${day}T07:00:00.000Z`);
const row = (id: string, name: string, over: Partial<SpecialDayRow> = {}, person: Partial<SpecialDayRow['customer']> = {}): SpecialDayRow => ({
  date: TODAY, in_days: 0, what: 'BIRTHDAY', name: null, age: null, open_call: false, answered: null, ...over,
  customer: { id, name, phone: '0300-0000008', blacklisted: false, level: null, last_order_at: NOW, ...person },
});
const ROWS = [
  row('c1', 'Hina', { age: 35 }),
  row('c2', 'Wali', { open_call: true }),
  row('c3', 'Parveen', { date: addDays(TODAY, 1), in_days: 1, what: 'NAMED', name: 'Shadi ki salgirah', answered: { at: NOW, answer: 'WILL_ORDER' } }),
  row('c4', 'Bilal', { date: addDays(TODAY, 2), in_days: 2, answered: { at: NOW, answer: 'WRONG_NUMBER' } }, { blacklisted: true, last_order_at: null }),
];
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/special-days': () => json(ROWS),
  'GET /api/pos/follow-up-calls/staff': () => json({ items: [{ id: 'u8', name: 'Cashier 2' }] }),
  ...more,
});
function Where() {
  const { pathname, state } = useLocation();
  return <p data-testid="where">{pathname} {JSON.stringify(state)}</p>;
}
const show = (page: 'days' | 'customer', options: Parameters<typeof renderWithAuth>[1] = {}) => renderWithAuth(
  <Routes>
    <Route path="/pos/special-days" element={<SpecialDaysPage />} />
    <Route path="/pos/customers/:id" element={page === 'days' ? <Where /> : <CustomerPage />} />
  </Routes>, { role: 'MANAGER', route: page === 'days' ? '/pos/special-days' : `/pos/customers/${ALI.id}`, ...options });
const phone = (yes: boolean) => vi.stubGlobal('matchMedia', (text: string) => ({ matches: !yes, media: text, addEventListener: () => undefined, removeEventListener: () => undefined }));

describe('Special days', () => {
  it('shows each day with what was done for it; the button only where a call may be made', async () => {
    phone(false);
    const api = stubApi(routes());
    show('days');
    const user = userEvent.setup();
    const line = async (name: RegExp) => screen.findByRole('row', { name });
    expect(await line(/Hina/)).toHaveTextContent(/AajHina0300-0000008Salgirah35 saal/);
    expect(within(await line(/Wali/)).queryByRole('button')).not.toBeInTheDocument();
    expect(await line(/Wali/)).toHaveTextContent('Call pehle se baqi hai');
    expect(await line(/Parveen/)).toHaveTextContent(`Kal${short(addDays(TODAY, 1))}`);
    expect(await line(/Parveen/)).toHaveTextContent('Baat ho chuki');
    expect(within(await line(/Parveen/)).queryByRole('button')).not.toBeInTheDocument();
    expect(await line(/Bilal/)).toHaveTextContent(/Blacklist.*Koi nahi.*Number ghalat ya band/);
    expect(within(await line(/Bilal/)).getByRole('button')).toBeInTheDocument();
    expect(screen.getByText(/Customer ko koi message nahi jata/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Muddat'), 'Agle 30 din');
    await waitFor(() => expect(api.calls('GET', '/api/pos/special-days').at(-1)!.url.searchParams.get('days')).toBe('30'));
    await user.click(await screen.findByRole('link', { name: 'Hina' }));
    expect(screen.getByTestId('where')).toHaveTextContent('"backTo":"Special days"');
  });

  it('one tap opens the dialog filled in; the day goes along only as a special day', async () => {
    phone(true);
    const api = stubApi(routes({ 'POST /api/pos/follow-up-calls': () => json({ calls: [{ id: 'k1', customer_id: 'c1' }] }, 201) }));
    show('days');
    const user = userEvent.setup();
    expect((await screen.findAllByRole('link', { name: '0300-0000008' }))[0]).toHaveAttribute('href', 'tel:03000000008');
    const open = async () => {
      await user.click(await screen.findByRole('button', { name: 'Call banayein: Hina, Salgirah' }));
      return within(await screen.findByRole('dialog', { name: 'Call banayein' }));
    };
    let dialog = await open();
    expect(dialog.getByLabelText(/Kab tak/)).toHaveValue(TODAY);
    await user.click(dialog.getByRole('button', { name: 'Call banayein' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/special-days')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/follow-up-calls')[0]!.body).toMatchObject({
      customer_ids: ['c1'], kind: 'SPECIAL_DAY', due_date: TODAY, subject: `Salgirah, ${short(TODAY)}`, special_date: TODAY,
    });
    dialog = await open();
    await user.selectOptions(dialog.getByLabelText('Call ki qisam'), 'Doosri');
    await user.click(dialog.getByRole('button', { name: 'Call banayein' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/follow-up-calls')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/follow-up-calls')[1]!.body).not.toHaveProperty('special_date');
  });

  it('empty, an error, and no access for a Cashier', async () => {
    phone(false);
    let answer: RouteHandler = () => apiError(500, 'INTERNAL_ERROR', 'x');
    const api = stubApi(routes({ 'GET /api/pos/special-days': request => answer(request) }));
    const { unmount } = show('days');
    await screen.findByText('Khaas din nahi khul sake');
    answer = () => json([]);
    await userEvent.setup().click(screen.getByRole('button', { name: /again|retry|dobara/i }));
    await screen.findByText('In dinon mein kisi ka khaas din nahi');
    unmount();
    const before = api.calls('GET', '/api/pos/special-days').length;
    show('days', { role: 'CASHIER' });
    expect(screen.getByText("You don't have access to Special days")).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/special-days')).toHaveLength(before);
    expect(getBreadcrumb('/pos/special-days')).toEqual({ title: 'Special days', crumbs: ['Customers', 'Special days'] });
  });
});

describe('the days of a customer', () => {
  const path = `/api/pos/customers/${ALI.id}`;
  const shadi = { name: 'Shadi ki salgirah', day: addDays(TODAY, 1).slice(5) };

  // Never today or tomorrow, so no mark stands in between.
  const [month, monthName] = ['03', '04'].includes(TODAY.slice(5, 7)) ? ['09', 'September'] : ['03', 'March'];

  it('his page shows them; Edit sends only what changed and reads the record again', async () => {
    const saved = customerDetail({ date_of_birth: `1990-${month}-14`, birthday: null, special_days: [shadi] });
    const api = stubApi({ [`GET ${path}`]: () => json(saved), [`PATCH ${path}`]: () => json(ALI) });
    show('customer');
    const user = userEvent.setup();
    const card = await screen.findByTestId('customer-days');
    expect(card).toHaveTextContent(`Salgirah14 ${monthName} 1990`);
    expect(card).toHaveTextContent(/Shadi ki salgirahKal/);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Edit/ }));
    const birthday = within(dialog.getByRole('group', { name: 'Salgirah' }));
    expect(dialog.queryByLabelText('Date of birth')).not.toBeInTheDocument();
    expect(birthday.getByLabelText('Mahina')).toHaveValue(month);
    await user.clear(birthday.getByLabelText('Din'));
    expect(dialog.getByRole('alert')).toHaveTextContent('Din aur mahina dono likhein.');
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.type(birthday.getByLabelText('Din'), '15');
    await user.clear(birthday.getByLabelText('Saal (marzi se)'));
    await user.type(dialog.getByLabelText('Khaas din 2 ka naam'), 'Dukan');
    const second = within(dialog.getByRole('group', { name: /Khaas din 2/ }));
    await user.type(second.getByLabelText('Din'), '29');
    await user.selectOptions(second.getByLabelText('Mahina'), 'February');
    const reads = api.calls('GET', path).length;
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('GET', path)).toHaveLength(reads + 1));
    expect(api.calls('PATCH', path)[0]!.body).toEqual({ date_of_birth: null, birthday: `${month}-15`, special_days: [shadi, { name: 'Dukan', day: '02-29' }] });
  });

  it('who may edit but not manage calls writes the birthday only', async () => {
    stubApi({ [`GET ${path}`]: () => json(customerDetail({ birthday: '02-29' })) });
    show('customer', { role: 'CASHIER', permissions: ['customer.view', 'customer.credit.manage'] });
    expect(await screen.findByTestId('customer-days')).toHaveTextContent('Khaas dinSalgirah');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('group', { name: 'Salgirah' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Khaas din 1 ka naam')).not.toBeInTheDocument();
  });

  it('checks and splits the fields', () => {
    const draft = (day: string, month: string, year = '') => ({ ...daysDraftOf(null), birthday: { name: '', day, month, year } });
    const errorOf = (...args: Parameters<typeof draft>) => validateDays(draft(...args), '2026-12-31').birthday;
    for (const good of [['', ''], ['29', '02'], ['1', '01', '2000'], ['31', '12', '2026'], ['29', '02', '2024']] as [string, string, string?][]) expect(errorOf(...good)).toBeUndefined();
    for (const bad of [['30', '02'], ['31', '04'], ['0', '01'], ['x', '01'], ['', '01'], ['5', ''], ['', '', '1990'], ['29', '02', '2023'], ['1', '01', '1899'], ['1', '01', '2027'], ['1', '01', '90']] as [string, string, string?][]) expect([bad, errorOf(...bad)]).not.toEqual([bad, undefined]);
    expect(daysValues(draft('5', '03', '1990'))).toEqual({ date_of_birth: '1990-03-05', birthday: null, special_days: [] });
    expect(daysValues(draft('5', '03'))).toEqual({ date_of_birth: null, birthday: '03-05', special_days: [] });
  });
});
