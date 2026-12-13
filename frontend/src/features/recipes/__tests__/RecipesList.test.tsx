import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { DEPT_DRINKS, DEPT_PIZZA } from '../../pos/__tests__/fixtures';
import { CHANGE_V4, rcpRoutes, ROW_CHEESE, ROW_LARGE, ROW_MEDIUM, ROW_SMALL_MISSING, SUMMARY } from './fixtures';
import { renderRcp } from './render';

/* RCP-1 12.1 / 12.3 (docs/engineering/rcp-1-prd-0-contract.md): the recipe list, its chips, filters, paging and My changes. */

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Recipes list (12.1)', () => {
  it('shows the header counts; "No recipe" is the first-visit default while sizes are missing; Owner gets Review', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/pos/departments': () => json([DEPT_PIZZA, DEPT_DRINKS]) }));
    renderRcp(fakeUser('OWNER'), '/stock/recipes');
    expect(await screen.findByTestId('recipe-summary')).toHaveTextContent('212 of 600 sizes have no recipe · 12 of 40 add-ons have one · 4 changes waiting');
    expect(screen.getByRole('link', { name: 'Review' })).toHaveAttribute('href', '/stock/recipe-approvals');
    expect(screen.getByRole('button', { name: 'No recipe' })).toHaveAttribute('aria-pressed', 'true');
    await screen.findByTestId(`recipe-row-${ROW_LARGE.target.id}`);
    expect(api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams.get('state')).toBe('MISSING');
    expect(api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams.get('kind')).toBe('SIZE');
    // The Owner never proposes (his changes never wait): no "My changes".
    expect(screen.queryByRole('button', { name: 'My changes' })).not.toBeInTheDocument();
  });

  it('rows show the state badges; chips, department, search and switched-off items ask the server', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/pos/departments': () => json([DEPT_PIZZA, DEPT_DRINKS]) }));
    const user = userEvent.setup();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes');
    const large = await screen.findByTestId(`recipe-row-${ROW_LARGE.target.id}`);
    expect(large).toHaveTextContent('v3 · 2 items');
    expect(large).toHaveTextContent('Waiting approval');
    expect(screen.getByTestId(`recipe-row-${ROW_SMALL_MISSING.target.id}`)).toHaveTextContent('No recipe');
    expect(screen.getByTestId(`recipe-row-${ROW_MEDIUM.target.id}`)).toHaveTextContent('Pizza');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('state')).toBe('DONE'));
    await user.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.has('state')).toBe(false));
    await user.selectOptions(await screen.findByLabelText('Department'), 'd2');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('department_id')).toBe('d2'));
    await user.type(screen.getByLabelText('Search recipes'), 'tikka');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('search')).toBe('tikka'));
    await user.click(screen.getByLabelText('Show switched-off items'));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('active')).toBe('false'));
    // The chip choice is remembered for this session.
    expect(sessionStorage.getItem('itp-recipes-chip')).toBe('ALL');
  });

  it('pages with Load more (X-Next-Cursor) and opens the editor with Enter; ↓ moves to the next row', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': ({ url }) =>
          url.searchParams.get('cursor')
            ? json([ROW_SMALL_MISSING])
            : new Response(JSON.stringify([ROW_LARGE, ROW_MEDIUM]), { headers: { 'Content-Type': 'application/json', 'X-Next-Cursor': 'c2' } }),
      }),
    );
    const user = userEvent.setup();
    const { router } = renderRcp(userWith(['recipe.view', 'item.view'], 'MANAGER'), '/stock/recipes');
    await screen.findByTestId(`recipe-row-${ROW_LARGE.target.id}`);
    expect(api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams.get('limit')).toBe('50');
    await user.click(screen.getByRole('button', { name: /Load more/ }));
    await screen.findByTestId(`recipe-row-${ROW_SMALL_MISSING.target.id}`);
    expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('cursor')).toBe('c2');
    screen.getByTestId(`recipe-row-${ROW_LARGE.target.id}`).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId(`recipe-row-${ROW_MEDIUM.target.id}`)).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe('/stock/recipes/size-tikka-m');
  });

  it('add-ons have their own tab (not counted as missing); no department filter without menu.view', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/inventory/recipes': ({ url }) => json(url.searchParams.get('kind') === 'ADDON' ? [ROW_CHEESE] : [ROW_LARGE]) }));
    const user = userEvent.setup();
    renderRcp(userWith(['recipe.view', 'item.view'], 'MANAGER'), '/stock/recipes');
    await screen.findByTestId(`recipe-row-${ROW_LARGE.target.id}`);
    expect(screen.queryByLabelText('Department')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Add-ons' }));
    expect(await screen.findByTestId(`recipe-row-${ROW_CHEESE.target.id}`)).toHaveTextContent('Extra cheese');
    expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('kind')).toBe('ADDON');
  });

  it('no access without recipe.view; "All" is the default when nothing is missing', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/summary': () => json({ ...SUMMARY, sizes: { total_active: 600, missing: 0, waiting: 0 } }) }));
    const { unmount } = renderRcp(userWith(['item.view'], 'KITCHEN'), '/stock/recipes');
    expect(screen.getByText("You don't have access to Recipes")).toBeInTheDocument();
    unmount();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes');
    await screen.findByTestId('recipe-summary');
    await waitFor(() => expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true'));
  });
});

describe('My changes (12.3, PKQ-74)', () => {
  it('a Manager sees his changes with their outcome, who decided and the note, and opens one', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipe-changes': ({ url }) =>
          json(
            url.searchParams.get('status') === 'DECIDED'
              ? [{ ...CHANGE_V4, status: 'REJECTED', decided_by_name: 'Imran Ahmed', decision_note: 'Cheese too high' }]
              : [CHANGE_V4],
          ),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes');
    await user.click(await screen.findByRole('button', { name: 'My changes' }));
    const change = await screen.findByTestId('change-v4');
    expect(change).toHaveTextContent('Tikka Pizza · Large');
    expect(change).toHaveTextContent('v4 ← v3');
    expect(change).toHaveTextContent('Waiting');
    expect(change).toHaveTextContent('+1 −0 ~1');
    expect(within(change).queryByTestId('change-decision')).not.toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/recipe-changes')[0]!.url.searchParams.get('mine')).toBe('true');
    await user.click(screen.getByRole('tab', { name: 'Decided' }));
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(screen.getByTestId('change-decision')).toHaveTextContent('Rejected by Imran Ahmed: Cheese too high');
    await user.click(screen.getByTestId('change-v4'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('recipe-review')).toBeInTheDocument();
  });
});
