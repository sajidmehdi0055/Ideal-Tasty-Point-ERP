import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { stockBaseOf, unitCostPaisa } from '../lines';
import type { BatchRecipeSaveBody, RecipeReview } from '../types';
import {
  BATCH_ROW_MASALA,
  BATCH_ROW_RICE,
  batchDetail,
  CHANGE_V4,
  ITEMS_WITH_BATCH,
  MASALA_LINE,
  PEOPLE,
  rcpRoutes,
  RICE_HEADER,
  RICE_LINE,
  RICE_V1,
  SUMMARY,
  T1,
  TARGET_RICE,
  version,
  withCost,
} from './fixtures';
import { renderRcp } from './render';

/* Mahir 5.3 (docs/engineering/mahir-5.3-batch-recipe-contract.md 4, 6): the batch recipe of a WIP item. */

afterEach(() => vi.unstubAllGlobals());

const MANAGER_NO_COST = userWith(['recipe.view', 'recipe.manage', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view'], 'MANAGER');
const VIEWER_WITH_COST = userWith(['recipe.view', 'purchase.view', 'item.view'], 'MANAGER');

function batchRoutes(routes: Parameters<typeof rcpRoutes>[0] = {}) {
  return rcpRoutes({
    'GET /api/inventory/recipes': () => json([BATCH_ROW_RICE, BATCH_ROW_MASALA]),
    'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail()),
    'GET /api/inventory/batch-recipes/item-rice-batch/versions': () => json([]),
    'GET /api/inventory/batch-recipes/item-masala': () =>
      json(batchDetail({ target: { ...TARGET_RICE, id: 'item-masala', item_id: 'item-masala', item_name: 'Biryani masala' }, recipe_id: null, active: null })),
    'GET /api/inventory/items': () => json(ITEMS_WITH_BATCH),
    ...routes,
  });
}

describe('Batch recipe arithmetic (lines.ts)', () => {
  it('"Stock se kam hoga" = quantity × (1 + waste %), 6 decimals; unit cost = total ÷ output', () => {
    expect(stockBaseOf(8_000_000n, '2')).toBe(8_160_000n);
    expect(stockBaseOf(3_000_000n, '10')).toBe(3_300_000n);
    expect(stockBaseOf(1n, '99.99')).toBe(2n);
    expect(stockBaseOf(5_000_000n, '')).toBe(5_000_000n);
    expect(stockBaseOf(5_000_000n, null)).toBe(5_000_000n);
    expect(stockBaseOf(5_000_000n, '100')).toBeNull();
    expect(unitCostPaisa(287_160n, 20_000_000n)).toBe(14_358n);
    expect(unitCostPaisa(100n, 0n)).toBeNull();
  });
});

describe('Batch recipes list (Mahir 5.3)', () => {
  it('lists WIP items with kind=BATCH, no size tabs or department filter, header from summary.batches; a row opens the batch editor', async () => {
    const api = stubApi(batchRoutes());
    const user = userEvent.setup();
    const { router } = renderRcp(fakeUser('OWNER'), '/stock/batch-recipes');
    expect(await screen.findByRole('heading', { name: 'Batch recipes' })).toBeInTheDocument();
    expect(await screen.findByTestId('recipe-summary')).toHaveTextContent('5 of 8 WIP items have a batch recipe');
    const rice = await screen.findByTestId('recipe-row-item-rice-batch');
    expect(rice).toHaveTextContent('Biryani rice');
    expect(rice).toHaveTextContent('v1 · 2 items');
    expect(screen.getByTestId('output-item-rice-batch')).toHaveTextContent('20 kg');
    expect(screen.getByTestId('output-item-masala')).toHaveTextContent('—');
    expect(screen.getByRole('columnheader', { name: 'Output per batch' })).toBeInTheDocument();
    expect(screen.getByTestId('recipe-row-item-masala')).toHaveTextContent('No recipe');
    expect(screen.queryByRole('tab', { name: 'Sizes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Sold without recipe/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Department')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'WIP item' })).toBeInTheDocument();
    const query = api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams;
    expect(query.get('kind')).toBe('BATCH');
    expect(query.get('department_id')).toBeNull();
    expect(api.calls('GET', '/api/inventory/sales-without-recipe')).toHaveLength(0);
    await user.click(rice);
    expect(router.state.location.pathname).toBe('/stock/batch-recipes/item-rice-batch');
  });

  it('shows the empty, error and no-access states', async () => {
    stubApi(batchRoutes({ 'GET /api/inventory/recipes': () => json([]) }));
    const first = renderRcp(fakeUser('OWNER'), '/stock/batch-recipes');
    expect(await screen.findByText(/WIP \/ semi-finished items appear here/)).toBeInTheDocument();
    first.unmount();

    stubApi(batchRoutes({ 'GET /api/inventory/recipes': () => apiError(500, 'INTERNAL_ERROR', 'Boom') }));
    const second = renderRcp(fakeUser('OWNER'), '/stock/batch-recipes');
    expect(await screen.findByText("Couldn't load recipes")).toBeInTheDocument();
    second.unmount();

    renderRcp(userWith(['item.view']), '/stock/batch-recipes');
    expect(screen.getByText("You don't have access to Batch recipes")).toBeInTheDocument();
  });

  it('the approvals badge counts batch changes too', async () => {
    stubApi(batchRoutes({ 'GET /api/inventory/recipes/summary': () => json({ ...SUMMARY, batches: { total_active: 8, with_recipe: 5, waiting: 2 } }) }));
    renderRcp(fakeUser('OWNER'), '/stock/batch-recipes');
    expect(await screen.findByTestId('recipe-summary')).toHaveTextContent('6 changes waiting');
  });
});

describe('Batch recipe editor (Mahir 5.3)', () => {
  it('first batch recipe: header fields, waste % and "Stock se kam hoga", output item not offered, no menu-only parts, save body to /batch-recipes', async () => {
    let saved: BatchRecipeSaveBody | undefined;
    const api = stubApi(
      batchRoutes({
        'PUT /api/inventory/batch-recipes/item-masala': ({ body }) => {
          saved = body as BatchRecipeSaveBody;
          return json({ outcome: 'ACTIVE', version: RICE_V1, recipe: batchDetail() });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/batch-recipes/item-masala');
    expect(await screen.findByRole('heading', { name: 'Biryani masala (batch)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Batch recipes' })).toHaveAttribute('href', '/stock/batch-recipes');
    expect(screen.getByTestId('batch-item')).toHaveTextContent('Biryani masala');
    // Menu-only parts are hidden.
    // Mahir 5.2: "Copy from…" is offered in batch recipes too.
    expect(screen.getByRole('button', { name: 'Copy from…' })).toBeInTheDocument();
    expect(screen.queryByText('This item uses no stock')).not.toBeInTheDocument();
    expect(screen.queryByText('Kis order type par kam ho')).not.toBeInTheDocument();
    expect(screen.queryByText('Ready par kya kam hoga')).not.toBeInTheDocument();
    expect(screen.getByText(/Recipe ke andar recipe/)).toBeInTheDocument();

    // Validation before sending: output required, waste below 100.
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter how much one batch makes.')).toBeInTheDocument();
    expect(screen.getByText('Add at least one line — a batch recipe uses stock.')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/inventory/batch-recipes/item-masala')).toHaveLength(0);

    await user.type(screen.getByLabelText('Ek batch mein kitna banta hai'), '20');
    const extra = screen.getByLabelText(/Extra cost \(gas, mazdoori\)/);
    await user.clear(extra);
    await user.type(extra, '300');
    await user.type(screen.getByLabelText('Banane ka tareeqa (instructions)'), 'Bhigo do.{Enter}Dum do.');

    // The output item itself (Biryani masala) is not offered.
    const picker = screen.getByRole('combobox', { name: 'Stock item, line 1' });
    await user.type(picker, 'b');
    await screen.findByRole('option', { name: /Basmati rice/ });
    expect(screen.queryByRole('option', { name: /Biryani masala/ })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Biryani rice/ })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /Basmati rice/ }));
    await user.type(screen.getByRole('textbox', { name: 'Quantity, line 1' }), '8');
    const waste = screen.getByRole('textbox', { name: 'Waste %, line 1' });
    await user.clear(waste);
    await user.type(waste, '100');
    expect(await screen.findByText('Waste %: 0 to 99.99, up to 2 decimals.')).toBeInTheDocument();
    await user.clear(waste);
    await user.type(waste, '2');
    expect(screen.getByTestId('stock-0')).toHaveTextContent('8.16 kg');

    // A nested WIP line carries the "batch" tag.
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    const second = screen.getByRole('combobox', { name: 'Stock item, line 2' });
    await user.type(second, 'rice');
    await user.click(await screen.findByRole('option', { name: /Biryani rice/ }));
    await user.type(screen.getByRole('textbox', { name: 'Quantity, line 2' }), '1');
    expect(within(screen.getByTestId('line-1')).getByTestId('batch-tag')).toBeInTheDocument();
    expect(within(screen.getByTestId('line-0')).queryByTestId('batch-tag')).not.toBeInTheDocument();
    // No cost without purchase.view; the extra cost is recipe content.
    expect(screen.queryByTestId('cost-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('batch-cost-unit')).not.toBeInTheDocument();
    expect(screen.getByTestId('batch-cost-extra')).toHaveTextContent('Rs 300');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toEqual({
      base_version_id: null,
      lines: [
        { item_id: 'item-basmati', pack_variant_id: null, quantity: '8', waste_pct: '2' },
        { item_id: 'item-rice-batch', pack_variant_id: null, quantity: '1', waste_pct: '0' },
      ],
      output_quantity: '20',
      extra_cost: '300',
      instructions: 'Bhigo do.\nDum do.',
    });
    const put = api.fetchMock.mock.calls.find(([input, init]) => String(input).includes('/api/inventory/batch-recipes/item-masala') && init?.method === 'PUT');
    expect((put?.[1]?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(api.calls('PUT', '/api/inventory/recipes/item-masala')).toHaveLength(0);
  });

  it('with purchase.view: line costs include waste, nested WIP rate from its batch recipe, "Batch ki qeemat" with total and unit cost', async () => {
    const priced = version({
      ...RICE_V1,
      lines: [withCost(RICE_LINE, '260.00', '2121.60'), { ...withCost(MASALA_LINE, '900.00', '450.00'), cost: { rate: '900.000000', rate_per_base: '900.00', line_cost: '450.00', rate_source: 'BATCH_RECIPE' } }],
      batch_cost: { total: '2871.60', unit_cost: '143.58' },
    });
    stubApi(batchRoutes({ 'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail({ active: priced, save_mode: null })) }));
    renderRcp(VIEWER_WITH_COST, '/stock/batch-recipes/item-rice-batch');
    expect(await screen.findByTestId('cost-0')).toHaveTextContent('Rs 260 / kg');
    expect(screen.getByTestId('cost-0')).toHaveTextContent('Rs 2,121.60');
    expect(screen.getByTestId('cost-1')).toHaveTextContent('(batch)');
    expect(screen.getByTestId('stock-0')).toHaveTextContent('8.16 kg');
    // Read-only header (no recipe.manage).
    expect(screen.getByTestId('batch-output')).toHaveTextContent('20 kg');
    expect(screen.getByTestId('batch-extra')).toHaveTextContent('Rs 300');
    expect(screen.getByTestId('batch-instructions')).toHaveTextContent('Chawal 30 minute bhigo kar.');
    expect(screen.getByTestId('batch-cost-ingredients')).toHaveTextContent('Rs 2,571.60');
    expect(screen.getByTestId('batch-cost-extra')).toHaveTextContent('Rs 300');
    expect(screen.getByTestId('batch-cost-total')).toHaveTextContent('Rs 2,871.60');
    expect(screen.getByText('Kul (20 kg)')).toBeInTheDocument();
    expect(screen.getByTestId('batch-cost-unit')).toHaveTextContent('Rs 143.58 / kg');
    expect(screen.getByText(/Rate = aaj ka average rate \(average na ho to default price\)/)).toBeInTheDocument();
  });

  it('a line without rate: total and unit cost stay unknown, "1 line without rate"', async () => {
    const partly = version({ ...RICE_V1, lines: [withCost(RICE_LINE, '260.00', '2121.60'), withCost(MASALA_LINE, null, null)] });
    stubApi(batchRoutes({ 'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail({ active: partly })) }));
    renderRcp(fakeUser('OWNER'), '/stock/batch-recipes/item-rice-batch');
    expect(await screen.findByTestId('batch-cost-missing')).toHaveTextContent('1 line without rate');
    expect(screen.getByTestId('batch-cost-total')).toHaveTextContent('—');
    expect(screen.getByTestId('batch-cost-unit')).toHaveTextContent('—');
    expect(screen.getByTestId('cost-1')).toHaveTextContent('no rate');
    expect(screen.getByTestId('no-rate-note')).toHaveTextContent('Rate nahi: receiving ya default price chahiye');
  });

  it('a change keeps the header, needs a reason, and maps RECIPE_CYCLE to the offending line', async () => {
    let calls = 0;
    stubApi(
      batchRoutes({
        'PUT /api/inventory/batch-recipes/item-rice-batch': () => {
          calls += 1;
          return apiError(409, 'RECIPE_CYCLE', 'cycle', { line: 1 });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/batch-recipes/item-rice-batch');
    const output = await screen.findByLabelText('Ek batch mein kitna banta hai');
    expect(output).toHaveValue('20');
    expect(screen.getByRole('textbox', { name: 'Waste %, line 1' })).toHaveValue('2');
    expect(within(screen.getByTestId('line-1')).getByTestId('batch-tag')).toBeInTheDocument();
    await user.clear(output);
    await user.type(output, '25');
    await user.type(screen.getByLabelText(/Reason for the change/), 'More rice per batch');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toBe(1));
    expect(await within(screen.getByTestId('line-1')).findByText(/Biryani masala uses Biryani rice itself/)).toBeInTheDocument();
  });

  it('409 RECIPE_CHANGED: "Re-apply my lines" restores the typed header (output, extra cost, instructions) with the lines', async () => {
    let reads = 0;
    const bodies: BatchRecipeSaveBody[] = [];
    stubApi(
      batchRoutes({
        'GET /api/inventory/batch-recipes/item-rice-batch': () => {
          reads += 1;
          return json(reads === 1 ? batchDetail() : batchDetail({ active: version({ ...RICE_V1, id: 'bv2', version_no: 2, base_version_id: 'bv1', base_version_no: 1 }) }));
        },
        'PUT /api/inventory/batch-recipes/item-rice-batch': ({ body }) => {
          bodies.push(body as BatchRecipeSaveBody);
          return bodies.length === 1 ? apiError(409, 'RECIPE_CHANGED', 'changed', { current: batchDetail() }) : apiError(409, 'RECIPE_UNCHANGED');
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/batch-recipes/item-rice-batch');
    const output = await screen.findByLabelText('Ek batch mein kitna banta hai');
    await user.clear(output);
    await user.type(output, '25');
    const extra = screen.getByLabelText('Extra cost (gas, mazdoori)');
    await user.clear(extra);
    await user.type(extra, '450');
    const instructions = screen.getByLabelText(/Banane ka tareeqa/);
    await user.clear(instructions);
    await user.type(instructions, 'Naya tareeqa');
    const waste = screen.getByRole('textbox', { name: 'Waste %, line 1' });
    await user.clear(waste);
    await user.type(waste, '3');
    await user.type(screen.getByLabelText(/Reason for the change/), 'More rice');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone changed this recipe meanwhile.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText(/Your lines are kept aside/)).toBeInTheDocument();
    expect(screen.getByLabelText('Ek batch mein kitna banta hai')).toHaveValue('20');
    await user.click(screen.getByRole('button', { name: 'Re-apply my lines' }));
    expect(await screen.findByLabelText('Ek batch mein kitna banta hai')).toHaveValue('25');
    expect(screen.getByLabelText('Extra cost (gas, mazdoori)')).toHaveValue('450');
    expect(screen.getByLabelText(/Banane ka tareeqa/)).toHaveValue('Naya tareeqa');
    expect(screen.getByRole('textbox', { name: 'Waste %, line 1' })).toHaveValue('3');
    await user.type(screen.getByLabelText(/Reason for the change/), 'More rice');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ base_version_id: 'bv2', output_quantity: '25', extra_cost: '450', instructions: 'Naya tareeqa' });
  });

  it('shows the loading, not-found and no-access states', async () => {
    stubApi(batchRoutes({ 'GET /api/inventory/batch-recipes/item-rice-batch': () => apiError(404, 'RECIPE_TARGET_NOT_FOUND') }));
    const first = renderRcp(fakeUser('OWNER'), '/stock/batch-recipes/item-rice-batch');
    expect(screen.getByText('Loading batch recipe…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the batch recipe")).toBeInTheDocument();
    expect(screen.getByText(/This WIP item no longer exists in your branch/)).toBeInTheDocument();
    first.unmount();
    renderRcp(userWith(['item.view']), '/stock/batch-recipes/item-rice-batch');
    expect(screen.getByText("You don't have access to Batch recipes")).toBeInTheDocument();
  });
});

describe('Batch recipe review (Mahir 5.3)', () => {
  const V2 = version({
    id: 'bv2', recipe_id: 'r-rice', version_no: 2, status: 'PENDING', base_version_id: 'bv1', base_version_no: 1, change_note: 'Less oil',
    proposed_by: PEOPLE.kashif, proposed_at: T1, needs_approval: true, effective_from: null,
    lines: [{ ...RICE_LINE, waste_pct: '3.00', quantity_stock_base: '8.240000' }, MASALA_LINE],
    batch: { ...RICE_HEADER, extra_cost: '350.00' },
    batch_cost: { total: '2928.00', unit_cost: '146.40' },
  });
  const REVIEW: RecipeReview = {
    target: TARGET_RICE, version: V2, base: RICE_V1, in_force: RICE_V1,
    diff: [
      { item_id: 'item-basmati', item_name: 'Basmati rice', base_uom: 'kg', before_base: '8.000000', after_base: '8.000000', before_label: '8 kg', after_label: '8 kg', before_waste_pct: '2.00', after_waste_pct: '3.00' },
      { item_id: 'item-masala', item_name: 'Biryani masala', base_uom: 'kg', before_base: '0.500000', after_base: '0.500000', before_label: '0.5 kg', after_label: '0.5 kg', before_waste_pct: '0.00', after_waste_pct: '0.00' },
    ],
    can_decide: true, can_withdraw: false, server_time: T1,
  };

  it('the approval queue names "<item> · Batch recipe" with "Batch details changed"; the review shows header and waste changes', async () => {
    stubApi(
      batchRoutes({
        'GET /api/inventory/recipe-changes': () => json([{ ...CHANGE_V4, version_id: 'bv2', target: TARGET_RICE, version_no: 2, base_version_no: 1, lines_added: 0, lines_changed: 1, header_changed: true }]),
        'GET /api/inventory/recipe-versions/bv2': () => json(REVIEW),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals');
    const row = await screen.findByTestId('change-bv2');
    expect(row).toHaveTextContent('Biryani rice · Batch recipe');
    expect(row).toHaveTextContent('Batch details changed');
    await user.click(row);
    const review = await screen.findByTestId('recipe-review');
    expect(within(review).getByTestId('batch-diff-extra')).toHaveAttribute('data-kind', 'changed');
    expect(within(review).getByTestId('batch-diff-extra')).toHaveTextContent('Rs 300');
    expect(within(review).getByTestId('batch-diff-extra')).toHaveTextContent('Rs 350');
    expect(within(review).getByTestId('batch-diff-output')).toHaveAttribute('data-kind', 'same');
    expect(within(review).getByTestId('diff-item-basmati')).toHaveAttribute('data-kind', 'changed');
    expect(within(review).getByTestId('diff-waste-item-basmati')).toHaveTextContent('Waste: 2% → 3%');
    expect(within(review).getByTestId('diff-item-masala')).toHaveAttribute('data-kind', 'same');
    expect(within(review).getByTestId('batch-unit-cost')).toHaveTextContent('unit cost Rs 146.40 / kg');
  });
});
