import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { copiedBatchForm, copiedLines, lineErrors, newLine, scaleBatchForm, scaleLines, SELF_ITEM_ERROR } from '../editor-model';
import { checkScalePercent } from '../lines';
import type { BatchRecipeSaveBody, RecipeSaveBody } from '../types';
import {
  BATCH_ROW_RICE,
  batchDetail,
  CHEESE_015,
  detail,
  DOUGH,
  GROUP_BIRYANI,
  GROUP_OLD,
  GROUP_PIZZA,
  GROUPS,
  line,
  MASALA_LINE,
  rcpRoutes,
  RICE_HEADER,
  RICE_LINE,
  RICE_V1,
  ROW_LARGE,
  ROW_MEDIUM,
  TARGET_MASALA,
  TARGET_RICE,
  version,
} from './fixtures';
import { renderRcp } from './render';

/* Mahir 5.2 (docs/engineering/mahir-5.2-recipe-tools-contract.md 4, 6): recipe groups, Scale %, Copy from any recipe. */

beforeEach(() => {
  sessionStorage.clear();
  stubMatchMedia({ wide: true, hover: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const MANAGER = userWith(['recipe.view', 'recipe.manage', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view'], 'MANAGER');
const VIEWER = userWith(['recipe.view', 'item.view'], 'MANAGER');
const ref = (group: typeof GROUP_BIRYANI) => ({ id: group.id, name: group.name, active: group.active });

describe('Scale % and Copy from arithmetic', () => {
  it('Scale %: 1 … 10 000 with ≤ 2 decimals, 100 refused; multiplier = percent / 100', () => {
    expect(checkScalePercent('120')).toEqual({ value: 1_200_000n });
    expect(checkScalePercent('33.33')).toEqual({ value: 333_300n });
    expect(checkScalePercent('100')).toEqual({ error: '100% is the same recipe — nothing to change.' });
    for (const bad of ['0', '0.5', '10000.01', '12.345', 'abc', '']) expect(checkScalePercent(bad)).toHaveProperty('error');
    expect(checkScalePercent('10000')).toEqual({ value: 100_000_000n });
  });

  it('scales every quantity half up to 6 decimals; blank lines stay; batch output scales, extra cost does not', () => {
    const lines = [newLine({ quantity: '0.18' }), newLine({ quantity: '1' }), newLine({ quantity: '0.000001' }), newLine()];
    expect(scaleLines(lines, 1_200_000n).map(entry => entry.quantity)).toEqual(['0.216', '1.2', '0.000001', '']);
    expect(scaleLines(lines, 333_300n).map(entry => entry.quantity)).toEqual(['0.059994', '0.3333', '0', '']);
    expect(scaleLines([newLine({ quantity: '0.000001' })], 1_500_000n)[0]!.quantity).toBe('0.000002');
    expect(scaleBatchForm({ output: '20', extraCost: '300', instructions: 'x' }, 1_200_000n)).toEqual({ output: '24', extraCost: '300', instructions: 'x' });
  });

  it('a scaled quantity of 0 or above 100 000 shows the usual line error', () => {
    const item = { id: 'i', code: 'C', name: 'Salt', type: 'RAW_MATERIAL' as const, base_uom: 'kg' };
    const [zero] = scaleLines([newLine({ item, quantity: '0.000001' })], 333_300n);
    expect(lineErrors([zero!], { includeEmpty: true })[zero!.key]?.quantity).toBe('Must be above zero.');
    const [big] = scaleLines([newLine({ item, quantity: '60000' })], 2_000_000n);
    expect(lineErrors([big!], { includeEmpty: true })[big!.key]?.quantity).toBe('At most 100,000.');
  });

  it('copy: waste % only batch → batch, order types only menu → menu; batch → batch copies the header × multiplier', () => {
    const typed = line({ order_types: ['DINE_IN'] });
    expect(copiedLines([RICE_LINE], true, false, 1_000_000n)[0]).toMatchObject({ waste: '0', orderTypes: null });
    expect(copiedLines([RICE_LINE], true, true, 1_000_000n)[0]).toMatchObject({ waste: '2', orderTypes: null });
    expect(copiedLines([typed], false, false, 2_000_000n)[0]).toMatchObject({ quantity: '2', orderTypes: ['DINE_IN'] });
    expect(copiedLines([typed], false, true, 1_000_000n)[0]).toMatchObject({ waste: '0', orderTypes: null });
    expect(copiedBatchForm(RICE_HEADER, 1_500_000n)).toEqual({ output: '30', extraCost: '300', instructions: RICE_HEADER.instructions });
  });

  it('a batch recipe line naming the item being made is flagged', () => {
    const own = newLine({ item: { id: 'item-masala', code: 'W', name: 'Biryani masala', type: 'WIP_SEMI_FINISHED', base_uom: 'kg' }, quantity: '1' });
    expect(lineErrors([own], { includeEmpty: true, batch: true, outputItemId: 'item-masala' })[own.key]?.item).toBe(SELF_ITEM_ERROR);
  });
});

describe('Recipe groups on the list (4)', () => {
  it('group filter (All · groups · No group · switched off) sends group_id; Group column; Owner gets the import link', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': () => json([{ ...ROW_LARGE, group: ref(GROUP_PIZZA) }, { ...ROW_MEDIUM, group: ref(GROUP_OLD) }]),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes');
    expect(await screen.findByTestId(`group-${ROW_LARGE.target.id}`)).toHaveTextContent('Pizza');
    expect(screen.getByTestId(`group-${ROW_MEDIUM.target.id}`)).toHaveTextContent('Old menu (off)');
    expect(screen.getByRole('columnheader', { name: 'Group' })).toBeInTheDocument();
    const select = screen.getByLabelText('Recipe group');
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual([
      'All groups',
      'Biryani',
      'Pizza',
      'No group',
      '— Switched off —',
      'Old menu (off)',
    ]);
    await user.selectOptions(select, 'g-biryani');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('group_id')).toBe('g-biryani'));
    await user.selectOptions(select, 'none');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('group_id')).toBe('none'));
    expect(screen.getByRole('link', { name: 'Import (Excel → CSV)' })).toHaveAttribute('href', '/admin/import?kind=menu_recipes');
  });

  it('batch list: group filter too; the import link points at batch recipes; a Manager has no import link', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/inventory/recipes': () => json([{ ...BATCH_ROW_RICE, group: ref(GROUP_BIRYANI) }]) }));
    const user = userEvent.setup();
    const owner = renderRcp(fakeUser('OWNER'), '/stock/batch-recipes');
    expect(await screen.findByTestId(`group-${TARGET_RICE.id}`)).toHaveTextContent('Biryani');
    expect(screen.getByRole('link', { name: 'Import (Excel → CSV)' })).toHaveAttribute('href', '/admin/import?kind=batch_recipes');
    await user.selectOptions(screen.getByLabelText('Recipe group'), 'g-pizza');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('group_id')).toBe('g-pizza'));
    expect(api.calls('GET', '/api/inventory/recipes').at(-1)!.url.searchParams.get('kind')).toBe('BATCH');
    owner.unmount();
    renderRcp(MANAGER, '/stock/batch-recipes');
    await screen.findByTestId(`group-${TARGET_RICE.id}`);
    expect(screen.queryByRole('link', { name: 'Import (Excel → CSV)' })).not.toBeInTheDocument();
  });

  it('a failed group read hides the filter but keeps the list', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipe-groups': () => apiError(500, 'INTERNAL_ERROR', 'Server down') }));
    renderRcp(fakeUser('OWNER'), '/stock/recipes');
    await screen.findByTestId(`recipe-row-${ROW_LARGE.target.id}`);
    expect(screen.queryByLabelText('Recipe group')).not.toBeInTheDocument();
  });

  it('groups dialog: create (taken name on the field), rename, switch off; the list re-reads the groups after closing', async () => {
    let groups = [...GROUPS];
    let attempt = 0;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipe-groups': () => json(groups),
        'POST /api/inventory/recipe-groups': ({ body }) => {
          attempt += 1;
          if (attempt === 1) return apiError(409, 'DUPLICATE_RECIPE_GROUP_NAME', 'taken', { existing_id: 'g-pizza' });
          const created = { ...GROUP_BIRYANI, id: 'g-bbq', name: (body as { name: string }).name, recipe_count: 0 };
          groups = [...groups, created];
          return json(created, 201);
        },
        'PATCH /api/inventory/recipe-groups/g-biryani': ({ body }) => json({ ...GROUP_BIRYANI, ...(body as object) }),
        'PATCH /api/inventory/recipe-groups/g-pizza': ({ body }) => json({ ...GROUP_PIZZA, ...(body as object) }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/recipes');
    await user.click(await screen.findByRole('button', { name: 'Recipe groups' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recipe groups' });
    const table = await within(dialog).findByRole('table', { name: 'Recipe groups' });
    expect(within(table).getByText('Biryani')).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Recipes' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'New recipe group' }));
    const form = await screen.findByRole('dialog', { name: 'New recipe group' });
    await user.type(within(form).getByLabelText(/Name/), 'pizza');
    await user.click(within(form).getByRole('button', { name: 'Create recipe group' }));
    expect(await within(form).findByText('A recipe group with this name already exists in this branch.')).toBeInTheDocument();
    await user.clear(within(form).getByLabelText(/Name/));
    await user.type(within(form).getByLabelText(/Name/), 'BBQ');
    await user.click(within(form).getByRole('button', { name: 'Create recipe group' }));
    expect(await screen.findByText('Recipe group created')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/recipe-groups').at(-1)!.body).toEqual({ name: 'BBQ' });

    await user.click(within(dialog).getByRole('button', { name: 'Edit Biryani' }));
    const edit = await screen.findByRole('dialog', { name: 'Edit recipe group' });
    await user.clear(within(edit).getByLabelText(/Name/));
    await user.type(within(edit).getByLabelText(/Name/), 'Biryani & Pulao');
    await user.click(within(edit).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Recipe group updated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/recipe-groups/g-biryani')[0]!.body).toEqual({ name: 'Biryani & Pulao' });

    await user.click(within(dialog).getByRole('button', { name: 'Deactivate Pizza' }));
    expect(await screen.findByText('Recipe group deactivated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/recipe-groups/g-pizza')[0]!.body).toEqual({ active: false });

    const reads = api.calls('GET', '/api/inventory/recipe-groups').length;
    await user.click(within(dialog).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/recipe-groups').length).toBeGreaterThan(reads));
  });

  it('groups dialog without recipe.manage: list only, no New / Edit', async () => {
    stubApi(rcpRoutes());
    const user = userEvent.setup();
    renderRcp(VIEWER, '/stock/recipes');
    await user.click(await screen.findByRole('button', { name: 'Recipe groups' }));
    const dialog = await screen.findByRole('dialog', { name: 'Recipe groups' });
    await within(dialog).findByRole('table', { name: 'Recipe groups' });
    expect(within(dialog).queryByRole('button', { name: 'New recipe group' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Edit Biryani' })).not.toBeInTheDocument();
  });
});

describe('Recipe group in the editor (4)', () => {
  it('a change saves at once with PUT …/group (no Save, no approval); the off current group stays listed', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ group: ref(GROUP_OLD) })),
        'PUT /api/inventory/recipes/size-tikka-l/group': ({ body }) =>
          json({ group: (body as { group_id: string | null }).group_id ? ref(GROUP_PIZZA) : null }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/recipes/size-tikka-l');
    const select = await screen.findByLabelText('Recipe group');
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue('g-old');
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['No group', 'Biryani', 'Pizza', 'Old menu (off)']);
    await user.selectOptions(select, 'g-pizza');
    expect(await screen.findByText('Group saved — no approval needed')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/inventory/recipes/size-tikka-l/group')[0]!.body).toEqual({ group_id: 'g-pizza' });
    expect(select).toHaveValue('g-pizza');
    expect(api.calls('PUT', '/api/inventory/recipes/size-tikka-l')).toHaveLength(0);
    await user.selectOptions(select, '');
    await waitFor(() => expect(api.calls('PUT', '/api/inventory/recipes/size-tikka-l/group')[1]!.body).toEqual({ group_id: null }));
    await waitFor(() => expect(select).toHaveValue(''));
  });

  it('batch recipe: PUT /batch-recipes/:itemId/group, also while a change waits; a refusal is shown', async () => {
    let first = true;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail({ waiting: version({ ...RICE_V1, id: 'bv2', version_no: 2, status: 'PENDING' }) })),
        'GET /api/inventory/batch-recipes/item-rice-batch/versions': () => json([]),
        'PUT /api/inventory/batch-recipes/item-rice-batch/group': () => {
          if (first) {
            first = false;
            return apiError(409, 'RECIPE_GROUP_INACTIVE', 'off');
          }
          return json({ group: ref(GROUP_BIRYANI) });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/batch-recipes/item-rice-batch');
    expect(await screen.findByTestId('waiting-banner')).toBeInTheDocument();
    const select = screen.getByLabelText('Recipe group');
    await waitFor(() => expect(select).toBeEnabled());
    await user.selectOptions(select, 'g-biryani');
    expect(await screen.findByText(/This recipe group is switched off/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Recipe group'), 'g-biryani');
    expect(await screen.findByText('Group saved — no approval needed')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/inventory/batch-recipes/item-rice-batch/group')).toHaveLength(2);
  });

  it('without recipe.manage the group is read-only text', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ group: ref(GROUP_PIZZA) })) }));
    renderRcp(VIEWER, '/stock/recipes/size-tikka-l');
    expect(await screen.findByTestId('recipe-group')).toHaveTextContent('Recipe group: Pizza');
    expect(screen.queryByLabelText('Recipe group')).not.toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/recipe-groups')).toHaveLength(0);
  });
});

describe('Scale % in the editor (4)', () => {
  it('menu recipe: 120 % scales every quantity; 100 is refused; then a normal save', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [DOUGH, { ...CHEESE_015, quantity: '0.180000', quantity_base: '0.180000' }] }) })),
        'PUT /api/inventory/recipes/size-tikka-l': () => json({ outcome: 'ACTIVE', version: version({ id: 'v5', version_no: 5 }), recipe: detail() }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/recipes/size-tikka-l');
    await user.click(await screen.findByRole('button', { name: 'Scale %' }));
    let dialog = await screen.findByRole('dialog', { name: 'Har miqdar ko % se badlein' });
    await user.type(within(dialog).getByLabelText(/Scale %/), '100');
    await user.click(within(dialog).getByRole('button', { name: 'Scale' }));
    expect(within(dialog).getByText('100% is the same recipe — nothing to change.')).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText(/Scale %/));
    await user.type(within(dialog).getByLabelText(/Scale %/), '120');
    await user.click(within(dialog).getByRole('button', { name: 'Scale' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('1.2');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('0.216');

    await user.click(screen.getByRole('button', { name: 'Scale %' }));
    dialog = await screen.findByRole('dialog', { name: 'Har miqdar ko % se badlein' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.type(screen.getByLabelText(/Reason for the change/), 'Bigger portion');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT', '/api/inventory/recipes/size-tikka-l')).toHaveLength(1));
    const body = api.calls('PUT', '/api/inventory/recipes/size-tikka-l')[0]!.body as RecipeSaveBody;
    expect(body.lines.map(entry => entry.quantity)).toEqual(['1.2', '0.216']);
    expect(body.base_version_id).toBe('v3');
  });

  it('batch recipe: output per batch scales too; extra cost and waste % stay', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail()),
        'GET /api/inventory/batch-recipes/item-rice-batch/versions': () => json([]),
        'PUT /api/inventory/batch-recipes/item-rice-batch': () => json({ outcome: 'ACTIVE', version: RICE_V1, recipe: batchDetail() }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/batch-recipes/item-rice-batch');
    await user.click(await screen.findByRole('button', { name: 'Scale %' }));
    const dialog = await screen.findByRole('dialog', { name: 'Har miqdar ko % se badlein' });
    await user.type(within(dialog).getByLabelText(/Scale %/), '33.33');
    await user.click(within(dialog).getByRole('button', { name: 'Scale' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Ek batch mein kitna banta hai')).toHaveValue('6.666');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('2.6664');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('0.16665');
    await user.type(screen.getByLabelText(/Reason for the change/), 'Smaller batch');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT', '/api/inventory/batch-recipes/item-rice-batch')).toHaveLength(1));
    const body = api.calls('PUT', '/api/inventory/batch-recipes/item-rice-batch')[0]!.body as BatchRecipeSaveBody;
    expect(body.output_quantity).toBe('6.666');
    expect(body.extra_cost).toBe('300');
    expect(body.lines.map(entry => entry.waste_pct)).toEqual(['2', '0']);
  });

  it('no Scale % or Copy from while not editable', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ save_mode: null })) }));
    renderRcp(VIEWER, '/stock/recipes/size-tikka-l');
    await screen.findByTestId('recipe-group');
    expect(screen.queryByRole('button', { name: 'Scale %' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy from…' })).not.toBeInTheDocument();
  });
});

describe('Copy from any recipe (4)', () => {
  it('batch → batch copies lines with waste % and the header × multiplier; a line naming the item being made is flagged', async () => {
    const source = batchDetail({
      target: TARGET_MASALA,
      active: version({ ...RICE_V1, id: 'mv1', lines: [RICE_LINE, MASALA_LINE], batch: { ...RICE_HEADER, output_quantity: '10.000000', extra_cost: '120.00' } }),
    });
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': ({ url }) =>
          json(url.searchParams.get('kind') === 'BATCH' ? [{ ...BATCH_ROW_RICE, target: TARGET_MASALA, recipe_id: 'r-masala' }] : [ROW_MEDIUM]),
        'GET /api/inventory/batch-recipes/item-rice-batch': () => json(batchDetail({ target: { ...TARGET_RICE, id: 'item-masala-2' } })),
        'GET /api/inventory/batch-recipes/item-rice-batch/versions': () => json([]),
        'GET /api/inventory/batch-recipes/item-masala': () => json(source),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/batch-recipes/item-rice-batch');
    await user.click(await screen.findByRole('button', { name: 'Copy from…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Copy from another recipe' });
    expect(within(dialog).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Sizes', 'Add-ons', 'Batch recipes']);
    await user.click(within(dialog).getByRole('tab', { name: 'Batch recipes' }));
    await user.click(await within(dialog).findByRole('button', { name: /Biryani masala · Batch recipe/ }));
    const multiplier = within(dialog).getByLabelText('Multiply quantities by');
    await user.clear(multiplier);
    await user.type(multiplier, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Replace recipe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Ek batch mein kitna banta hai')).toHaveValue('20');
    expect(screen.getByLabelText('Extra cost (gas, mazdoori)')).toHaveValue('120');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('16');
    expect(screen.getByRole('textbox', { name: 'Waste %, line 1' })).toHaveValue('2');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('1');
  });

  it('copying a recipe that uses the batch item itself flags that line before save', async () => {
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': () => json([ROW_LARGE]),
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [line({ item_id: 'item-masala', item_name: 'Biryani masala', base_uom: 'kg' })] }) })),
        'GET /api/inventory/batch-recipes/item-masala': () => json(batchDetail({ target: TARGET_MASALA, recipe_id: null, active: null })),
        'GET /api/inventory/batch-recipes/item-masala/versions': () => json([]),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER, '/stock/batch-recipes/item-masala');
    await user.click(await screen.findByRole('button', { name: 'Copy from…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Copy from another recipe' });
    await user.click(await within(dialog).findByRole('button', { name: /Tikka Pizza · Large/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Replace recipe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(SELF_ITEM_ERROR)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Waste %, line 1' })).toHaveValue('0');
  });
});
