import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { dispatchLiveData, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { summaryOf, summaryText } from '../setup/bulk-price';
import { PosItemFormPage } from '../setup/ItemFormPage';
import { changeValueText } from '../setup/MenuChangesPage';
import { PosPrepTimesPage } from '../setup/PrepTimesPage';
import { posTabsFor } from '../setup/shared';
import type { BulkItem } from '../types';
import { DEAL, PIZZA } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

/** docs/engineering/item-preparation-time-contract.md 1, 4, 5: the page "Preparation time" and the field of the item form. */
const row = (id: string, name: string, prep: number | null, extra: Partial<BulkItem> = {}): BulkItem => ({
  id, kind: 'ITEM', code: null, name, name_ur: null, category_id: 'c1', category_name: 'Pizza', department_id: 'd1', department_name: 'Pizza', active: true, prep_minutes: prep, sizes: [], ...extra,
});
const ROWS = [row('i1', 'Chicken tikka pizza', null), row('i2', 'Fajita pizza', 18), row('i3', 'Mango shake', 4, { active: false, category_name: 'Juice bar' })];
const SETTINGS = { late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 };
const BULK = '/api/pos/menu/bulk';

beforeEach(() => {
  fake.version = '70';
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Preparation time: the page', () => {
  function stub(routes = {}) {
    let rows = ROWS;
    const api = stubPosApi({
      'GET /api/pos/settings': () => posJson(SETTINGS),
      [`GET ${BULK}`]: () => posJson({ rows, truncated: false }),
      [`POST ${BULK}`]: ({ body }: { body: unknown }) => {
        const { cells } = body as { cells: { id: string; value: number | null }[] };
        rows = rows.map(entry => ({ ...entry, prep_minutes: cells.find(cell => cell.id === entry.id) ? cells.find(cell => cell.id === entry.id)!.value : entry.prep_minutes ?? null }));
        return posJson({ menu_version: '71', changed: cells.length, summary: summaryOf(cells.map(() => ({ field: 'prep_minutes' as const }))) }, { menuVersion: '71' });
      },
      ...routes,
    });
    return { ...api, setRows: (next: BulkItem[]) => { rows = next; } };
  }
  const open = (permissions = ['menu.view', 'menu.manage', 'pos.setup']) => renderWithAuth(<PosPrepTimesPage />, { route: '/pos-setup/prep-times', permissions });
  const field = (name: string) => screen.getByRole('textbox', { name: `${name}: minute` });
  const line = (name: string) => field(name).closest('tr')!;
  const footer = () => screen.getByTestId('prep-footer');
  const save = () => screen.getByRole('button', { name: 'Mehfooz karein' });

  it('the tab, the page and its reads need menu.manage; the breadcrumb', async () => {
    const tabs = (permissions: string[]) => posTabsFor({ permissions } as never).map(tab => tab.label);
    expect(tabs(['menu.view', 'pos.setup'])).not.toContain('Preparation time');
    expect(tabs(['menu.manage'])).toContain('Preparation time');
    expect(getBreadcrumb('/pos-setup/prep-times')).toEqual({ title: 'Preparation time', crumbs: ['Settings', 'POS setup', 'Preparation time'] });
    const api = stub();
    open(['menu.view', 'pos.setup']);
    expect(await screen.findByText("You don't have access to Preparation time")).toBeInTheDocument();
    expect(api.calls('GET', BULK)).toHaveLength(0);
  });

  it('lists every item with its time, "aam had" and "(band)"; the general limit from the setting', async () => {
    const api = stub();
    open();
    expect(await screen.findByRole('textbox', { name: 'Fajita pizza: minute' })).toHaveValue('18');
    expect(api.calls('GET', BULK)[0]!.url.searchParams.get('kind')).toBe('ITEM');
    expect(field('Chicken tikka pizza')).toHaveValue('');
    expect(line('Chicken tikka pizza')).toHaveTextContent('aam had');
    expect(line('Fajita pizza')).not.toHaveTextContent('aam had');
    expect(line('Mango shake')).toHaveTextContent('Mango shake (band)');
    expect(await screen.findByText('Har item kitne minute mein tayyar hona chahiye. Khali chhorein to aam had lagti hai (abhi 15 minute, "Time limits" mein badalti hai).')).toBeInTheDocument();
    expect(field('Chicken tikka pizza')).toHaveAttribute('placeholder', '15');
    expect(save()).toBeDisabled();
  });

  it('without pos.setup the setting is not asked and the text names no number', async () => {
    const api = stub();
    open(['menu.view', 'menu.manage']);
    await screen.findByRole('textbox', { name: 'Fajita pizza: minute' });
    expect(screen.getByText('Har item kitne minute mein tayyar hona chahiye. Khali chhorein to aam had lagti hai ("Time limits" mein badalti hai).')).toBeInTheDocument();
    expect(field('Chicken tikka pizza')).not.toHaveAttribute('placeholder');
    expect(api.calls('GET', '/api/pos/settings')).toHaveLength(0);
  });

  it('category and department go to the server, the name filters in the page', async () => {
    const api = stub();
    const user = userEvent.setup();
    open();
    await screen.findByRole('textbox', { name: 'Fajita pizza: minute' });
    await user.type(screen.getByLabelText('Item ka naam'), ' PIZZA');
    expect(screen.getAllByRole('textbox', { name: /: minute$/ })).toHaveLength(2);
    expect(api.calls('GET', BULK)).toHaveLength(1);
    await waitFor(() => expect(within(screen.getByLabelText('Department')).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByLabelText('Department'), 'd1');
    await waitFor(() => expect(api.calls('GET', BULK).at(-1)!.url.searchParams.get('department_id')).toBe('d1'));
    await user.selectOptions(screen.getByLabelText('Category'), 'c1');
    await waitFor(() => expect(api.calls('GET', BULK).at(-1)!.url.searchParams.get('category_id')).toBe('c1'));
  });

  it('"Sab par lagao" fills only the rows shown, as unsaved edits; one save sends every changed time with the one shown before', async () => {
    const api = stub();
    const user = userEvent.setup();
    open();
    await screen.findByRole('textbox', { name: 'Fajita pizza: minute' });
    await user.type(screen.getByLabelText('Item ka naam'), 'pizza');
    const all = screen.getByLabelText('Neeche ke sab items par ek hi waqt (minute)');
    for (const bad of ['', '0', '241', '2.5']) {
      await user.clear(all);
      if (bad) await user.type(all, bad);
      await user.click(screen.getByRole('button', { name: 'Sab par lagao' }));
      expect(screen.getByRole('alert')).toHaveTextContent('1 se 240 tak poora number likhein.');
      expect(footer()).toHaveTextContent('Koi tabdeeli nahi');
    }
    await user.clear(all);
    await user.type(all, '18');
    await user.click(screen.getByRole('button', { name: 'Sab par lagao' }));
    // Fajita has 18 already: no edit.
    expect(footer()).toHaveTextContent('1 item badla hai');
    await user.clear(all);
    await user.type(all, '20');
    await user.click(screen.getByRole('button', { name: 'Sab par lagao' }));
    expect(footer()).toHaveTextContent('2 items badle hain');
    expect(line('Fajita pizza')).toHaveTextContent('badla hua');
    await user.clear(screen.getByLabelText('Item ka naam'));
    expect(field('Mango shake')).toHaveValue('4');
    await user.clear(field('Mango shake'));
    expect(footer()).toHaveTextContent('3 items badle hain');
    expect(api.calls('POST', BULK)).toHaveLength(0);
    await user.click(save());
    await waitFor(() => expect(api.calls('POST', BULK)).toHaveLength(1));
    expect(api.calls('POST', BULK)[0]!.body).toEqual({ tool: 'GRID', cells: [
      { target: 'ITEM', id: 'i1', field: 'prep_minutes', expected: null, value: 20 },
      { target: 'ITEM', id: 'i2', field: 'prep_minutes', expected: 18, value: 20 },
      { target: 'ITEM', id: 'i3', field: 'prep_minutes', expected: 4, value: null },
    ] });
    expect(await screen.findByText('3 items ka waqt save ho gaya')).toBeInTheDocument();
    expect(footer()).toHaveTextContent('Koi tabdeeli nahi');
    await waitFor(() => expect(field('Mango shake')).toHaveValue(''));
  });

  it('a time out of range is said at its row and nothing can be saved; back to the time shown is no edit', async () => {
    stub();
    const user = userEvent.setup();
    open();
    const fajita = await screen.findByRole('textbox', { name: 'Fajita pizza: minute' });
    for (const [text, good] of [['1', true], ['240', true], ['0', false], ['241', false], ['5.5', false], ['das', false]] as const) {
      await user.clear(fajita);
      await user.type(fajita, text);
      expect([text, !save().hasAttribute('disabled'), line('Fajita pizza').textContent!.includes('1 se 240 tak')]).toEqual([text, good, !good]);
    }
    await user.clear(fajita);
    await user.type(fajita, '18');
    expect(footer()).toHaveTextContent('Koi tabdeeli nahi');
  });

  it('409: nothing saved, the list is read again, the changed item is marked and shows its time now, the other edits stay', async () => {
    const api = stub({ [`POST ${BULK}`]: () => posError(409, 'MENU_BULK_CHANGED', {
      rows: [{ target: 'ITEM', id: 'i2', field: 'prep_minutes', expected: 18, current: 25, item_id: 'i2', item_name: 'Fajita pizza', size_name: null }],
    }) });
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole('textbox', { name: 'Chicken tikka pizza: minute' }), '12');
    await user.clear(field('Fajita pizza'));
    await user.type(field('Fajita pizza'), '19');
    api.setRows([ROWS[0]!, row('i2', 'Fajita pizza', 25), ROWS[2]!]);
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Kisi aur ne abhi 1 item ka waqt badla: Fajita pizza. Kuch save nahi hua.');
    await waitFor(() => expect(field('Fajita pizza')).toHaveValue('25'));
    expect(line('Fajita pizza')).toHaveTextContent('kisi aur ne badla');
    expect(field('Chicken tikka pizza')).toHaveValue('12');
    expect(footer()).toHaveTextContent('1 item badla hai');
  });

  it('another failure is said and keeps the edits; more than 1,000 items: said', async () => {
    stub({ [`POST ${BULK}`]: () => posError(500, 'INTERNAL_ERROR'), [`GET ${BULK}`]: () => posJson({ rows: ROWS, truncated: true }) });
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole('textbox', { name: 'Chicken tikka pizza: minute' }), '12');
    expect(screen.getByRole('status')).toHaveTextContent('Sirf pehle 1,000 items dikh rahe hain');
    await user.click(save());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(field('Chicken tikka pizza')).toHaveValue('12');
  });

  it('a menu change elsewhere: the list is read again, the edits stay with the time they started from', async () => {
    const api = stub();
    const user = userEvent.setup();
    open();
    await user.clear(await screen.findByRole('textbox', { name: 'Fajita pizza: minute' }));
    await user.type(field('Fajita pizza'), '19');
    api.setRows([row('i1', 'Chicken tikka pizza', 9), row('i2', 'Fajita pizza', 25)]);
    act(() => dispatchLiveData({ type: 'MENU', id: 'menu', version: '75', op: 'UPSERT', fields: {} } as never));
    await waitFor(() => expect(field('Chicken tikka pizza')).toHaveValue('9'), { timeout: LIVE_RESET_DEBOUNCE_MS + 2000 });
    expect(field('Fajita pizza')).toHaveValue('19');
    await user.clear(field('Fajita pizza'));
    await user.type(field('Fajita pizza'), '22');
    await user.click(save());
    await waitFor(() => expect(api.calls('POST', BULK)).toHaveLength(1));
    expect((api.calls('POST', BULK)[0]!.body as { cells: unknown[] }).cells).toEqual([{ target: 'ITEM', id: 'i2', field: 'prep_minutes', expected: 18, value: 22 }]);
  });
});

describe('the item form', () => {
  const ui = (
    <Routes>
      <Route path="/pos-setup/menu/new" element={<PosItemFormPage />} />
      <Route path="/pos-setup/menu/:id" element={<PosItemFormPage />} />
      <Route path="/pos-setup/deals/:id" element={<PosItemFormPage />} />
    </Routes>
  );
  const ALL = ['menu.view', 'menu.manage', 'menu.price', 'pos.setup'];
  const open = (route: string, permissions = ALL) => renderWithAuth(ui, { route, permissions });
  const LABEL = 'Kitne minute mein tayyar ho';
  const section = async () => within(await screen.findByRole('region', { name: 'Preparation time' }));

  it('an edit sends only the time, and only when it changed; empty removes it; out of range is not sent', async () => {
    let stored: number | null = 20;
    const api = stubPosApi({
      'GET /api/pos/settings': () => posJson(SETTINGS),
      'GET /api/pos/menu/items/a1': () => posJson({ ...PIZZA, prep_minutes: stored }),
      'PATCH /api/pos/menu/items/a1': ({ body }) => {
        stored = (body as { prep_minutes: number | null }).prep_minutes;
        return posJson({ ...PIZZA, prep_minutes: stored }, { menuVersion: '71' });
      },
    });
    const user = userEvent.setup();
    open('/pos-setup/menu/a1');
    const box = await section();
    const input = box.getByLabelText(LABEL);
    const button = box.getByRole('button', { name: 'Save waqt' });
    expect(input).toHaveValue('20');
    expect(button).toBeDisabled();
    expect(await box.findByText(/Khali chhorein to aam had lagti hai \(abhi 15 minute\)\. Deal mein item ka apna waqt chalta hai\./)).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, '241');
    await user.click(button);
    expect(box.getByText('1 se 240 tak poora number likhein.')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/pos/menu/items/a1')).toHaveLength(0);
    await user.clear(input);
    await user.type(input, '25');
    await user.click(button);
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a1').map(call => call.body)).toEqual([{ prep_minutes: 25 }]));
    await waitFor(() => expect(button).toBeDisabled());
    await user.clear(input);
    await user.click(button);
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a1').at(-1)!.body).toEqual({ prep_minutes: null }));
  });

  it('read-only without menu.manage; a deal has no such field', async () => {
    stubPosApi({ 'GET /api/pos/menu/items/a1': () => posJson({ ...PIZZA, prep_minutes: 20 }), 'GET /api/pos/menu/items/de1': () => posJson({ ...DEAL, prep_minutes: null }) });
    const item = open('/pos-setup/menu/a1', ['menu.view']);
    const box = await section();
    expect(box.getByLabelText(LABEL)).toBeDisabled();
    expect(box.queryByRole('button')).not.toBeInTheDocument();
    item.unmount();
    open('/pos-setup/deals/de1');
    expect(await screen.findByRole('region', { name: 'Timing' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Preparation time' })).not.toBeInTheDocument();
  });

  it('a new item: the time goes with it, or no key when empty; out of range is not sent', async () => {
    const api = stubPosApi({ 'GET /api/pos/settings': () => posJson(SETTINGS), 'POST /api/pos/menu/items': () => posError(500, 'INTERNAL_ERROR') });
    const user = userEvent.setup();
    open('/pos-setup/menu/new');
    await user.type(await screen.findByLabelText(/^Name\*?$/), 'Zinger');
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
    await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
    await user.type(screen.getByLabelText(/^Price\*?$/), '650');
    const add = () => user.click(screen.getByRole('button', { name: 'Add item' }));
    const bodies = () => api.calls('POST', '/api/pos/menu/items').map(call => (call.body as { prep_minutes?: number }).prep_minutes);
    await user.type(screen.getByLabelText(LABEL), '0');
    await add();
    expect(await screen.findByText('1 se 240 tak poora number likhein.')).toBeInTheDocument();
    expect(bodies()).toEqual([]);
    await user.clear(screen.getByLabelText(LABEL));
    await add();
    await waitFor(() => expect(bodies()).toEqual([undefined]));
    expect(api.calls('POST', '/api/pos/menu/items')[0]!.body).not.toHaveProperty('prep_minutes');
    await user.type(screen.getByLabelText(LABEL), '12');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add item' })).toBeEnabled());
    await add();
    await waitFor(() => expect(bodies()).toEqual([undefined, 12]));
  });
});

it('the names of the change in "Menu changes" and in a bulk summary', () => {
  const change = { field: 'prep_minutes', old: null, new: 20, old_label: null, new_label: null };
  expect([changeValueText(change, 'old'), changeValueText(change, 'new')]).toEqual(['Aam had', '20 minute']);
  expect(summaryText(summaryOf([{ field: 'prep_minutes' }, { field: 'prep_minutes' }]))).toBe('2 tayyari ke waqt');
});
