import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { karachiDayStart, rangeQuery } from '../../stock/sales-usage/range';
import { rcpRoutes, SOLD, SOLD_ADDON, SOLD_EMPTY, SOLD_NO_LOCATION, SOLD_NO_RECIPE } from './fixtures';
import { renderRcp } from './render';

/* POS-6 F-1 (docs/engineering/pos-6-contract.md 7.1, 11, 12.3): Recipes → "Sold without recipe". */

const NOW = new Date('2026-12-15T10:00:00.000Z'); // 15:00 in Karachi
const PATH = '/api/inventory/sales-without-recipe';
/** "now" as sent (the test clock runs on). */
const nearNow = (iso: string | null) => iso !== null && Math.abs(Date.parse(iso) - NOW.getTime()) < 60_000;

beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Sold without recipe (F-1)', () => {
  it('tab badge shows total_lines; the tab lists the rows (7 days, fixed hidden by default) and opens the recipe', async () => {
    const api = stubApi(rcpRoutes({ [`GET ${PATH}`]: () => json(SOLD) }));
    const user = userEvent.setup();
    const { router } = renderRcp(fakeUser('MANAGER'), '/stock/recipes');
    expect(await screen.findByTestId('sold-badge')).toHaveTextContent('12');
    await user.click(screen.getByRole('tab', { name: /Sold without recipe/ }));
    expect(router.state.location.search).toBe('?tab=sold');
    const table = await screen.findByRole('table', { name: 'Sold without recipe' });
    const query = api.calls('GET', PATH).at(-1)!.url.searchParams;
    expect(query.get('from')).toBe(karachiDayStart('2026-12-09'));
    expect(nearNow(query.get('to'))).toBe(true);
    expect(query.has('include_fixed')).toBe(false);
    expect(query.has('kind')).toBe(false);
    const small = within(table).getByTestId(`sold-row-NO_RECIPE-${SOLD_NO_RECIPE.target_id}`);
    expect(small).toHaveTextContent('Tikka Pizza');
    expect(small).toHaveTextContent('Small');
    expect(small).toHaveTextContent('Pizza');
    expect(small).toHaveTextContent('No recipe');
    expect(small).toHaveTextContent('7');
    expect(within(table).getByTestId(`sold-row-NO_RECIPE-${SOLD_ADDON.target_id}`)).toHaveTextContent('Extra cheese(add-on)');
    expect(within(table).getByTestId(`sold-row-NO_RECIPE-${SOLD_ADDON.target_id}`)).toHaveTextContent('Has a recipe now');
    expect(within(table).getByTestId(`sold-row-NO_LOCATION-${SOLD_NO_LOCATION.target_id}`)).toHaveTextContent('Department not linked');
    expect(screen.getByTestId('sold-total')).toHaveTextContent('12 Ready lines reduced no stock · 3 sizes and add-ons');
    // A Manager (recipe.manage) opens the editor of the target.
    expect(small).toHaveAccessibleName('Open recipe: Tikka Pizza · Small');
    await user.click(small);
    expect(router.state.location.pathname).toBe('/stock/recipes/size-tikka-s');
  });

  it('filters: range Today / custom (≤ 31 days), reason and "Show fixed" ask the server; rows stay while reading', async () => {
    const api = stubApi(rcpRoutes({ [`GET ${PATH}`]: () => json(SOLD) }));
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes?tab=sold');
    await screen.findByRole('table', { name: 'Sold without recipe' });
    // The open tab reads its own answer: no separate badge read.
    expect(api.calls('GET', PATH)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(api.calls('GET', PATH).at(-1)!.url.searchParams.get('from')).toBe(karachiDayStart('2026-12-15')));
    expect(screen.getByRole('table', { name: 'Sold without recipe' })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Reason'), 'NO_LOCATION');
    await waitFor(() => expect(api.calls('GET', PATH).at(-1)!.url.searchParams.get('kind')).toBe('NO_LOCATION'));
    await user.click(screen.getByLabelText('Show fixed'));
    await waitFor(() => expect(api.calls('GET', PATH).at(-1)!.url.searchParams.get('include_fixed')).toBe('true'));

    await user.click(screen.getByRole('button', { name: 'Custom' }));
    const count = api.calls('GET', PATH).length;
    await user.clear(screen.getByLabelText('From day'));
    await user.type(screen.getByLabelText('From day'), '2026-10-01');
    expect(await screen.findByText('Choose at most 31 days.')).toBeInTheDocument();
    expect(api.calls('GET', PATH)).toHaveLength(count);
    await user.clear(screen.getByLabelText('From day'));
    await user.type(screen.getByLabelText('From day'), '2026-12-01');
    await waitFor(() => expect(api.calls('GET', PATH).at(-1)!.url.searchParams.get('from')).toBe(karachiDayStart('2026-12-01')));
    expect(nearNow(api.calls('GET', PATH).at(-1)!.url.searchParams.get('to'))).toBe(true);
  });

  it('empty state; no badge when nothing is listed; error with Try again', async () => {
    let fail = true;
    stubApi(rcpRoutes({ [`GET ${PATH}`]: () => (fail ? apiError(400, 'VALIDATION_ERROR', 'Bad range') : json(SOLD_EMPTY)) }));
    const user = userEvent.setup();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes?tab=sold');
    expect(await screen.findByText("Couldn't load sales without recipe")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Nothing sold without a recipe')).toBeInTheDocument();
    expect(screen.queryByTestId('sold-badge')).not.toBeInTheDocument();
  });

  it('a viewer without recipe.manage sees the rows read-only (the recipe opens read-only)', async () => {
    stubApi(rcpRoutes({ [`GET ${PATH}`]: () => json(SOLD) }));
    renderRcp(userWith(['recipe.view', 'item.view'], 'MANAGER'), '/stock/recipes?tab=sold');
    expect(await screen.findByTestId(`sold-row-NO_RECIPE-${SOLD_NO_RECIPE.target_id}`)).toHaveAccessibleName('View recipe: Tikka Pizza · Small');
  });

  it('is hidden without recipe.view (no request)', () => {
    const api = stubApi(rcpRoutes());
    renderRcp(userWith(['stock.view', 'item.view', 'location.view'], 'STORE_KEEPER'), '/stock/recipes?tab=sold');
    expect(screen.getByText("You don't have access to Recipes")).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Sold without recipe/ })).not.toBeInTheDocument();
    expect(api.calls('GET', PATH)).toHaveLength(0);
  });

  it('rangeQuery: Today starts at 00:00 Karachi; custom ends at the end of its last day or now', () => {
    expect(rangeQuery({ preset: 'TODAY', fromDay: '', toDay: '' }, NOW)).toEqual({ from: '2026-12-14T19:00:00.000Z', to: NOW.toISOString() });
    expect(rangeQuery({ preset: 'CUSTOM', fromDay: '2026-12-01', toDay: '2026-12-02' }, NOW)).toEqual({ from: '2026-11-30T19:00:00.000Z', to: '2026-12-02T19:00:00.000Z' });
    expect(rangeQuery({ preset: 'CUSTOM', fromDay: '2026-12-03', toDay: '2026-12-02' }, NOW)).toEqual({ error: 'The first day must be on or before the last day.' });
    expect(rangeQuery({ preset: 'CUSTOM', fromDay: '2026-11-14', toDay: '2026-12-14' }, NOW)).toEqual({ from: '2026-11-13T19:00:00.000Z', to: '2026-12-14T19:00:00.000Z' });
    expect(rangeQuery({ preset: 'CUSTOM', fromDay: '2026-11-13', toDay: '2026-12-14' }, NOW)).toEqual({ error: 'Choose at most 31 days.' });
  });
});
