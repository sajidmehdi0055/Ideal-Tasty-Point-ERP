import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import type { RecipeSaveBody } from '../types';
import {
  BOX_LINE,
  CHEESE_015,
  detail,
  DOUGH,
  line,
  PACK_BOX10,
  rcpRoutes,
  ROW_MEDIUM,
  TARGET_MEDIUM,
  TARGET_SMALL,
  V4_PENDING,
  version,
  withCost,
} from './fixtures';
import { renderRcp } from './render';

/* RCP-1 12.2 (docs/engineering/rcp-1-prd-0-contract.md): the recipe editor. */

afterEach(() => vi.unstubAllGlobals());

const MANAGER_NO_COST = userWith(['recipe.view', 'recipe.manage', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view'], 'MANAGER');

function headerOf(api: ReturnType<typeof stubApi>, method: string, path: string, name: string): string | undefined {
  const call = api.fetchMock.mock.calls.find(([input, init]) => new URL(String(input), 'http://localhost').pathname === path && init?.method === method);
  return (call?.[1]?.headers as Record<string, string> | undefined)?.[name];
}

async function pickItem(user: ReturnType<typeof userEvent.setup>, lineIndex: number, search: string, name: RegExp) {
  const input = screen.getByRole('combobox', { name: `Stock item, line ${lineIndex}` });
  await user.clear(input);
  await user.type(input, search);
  await user.click(await screen.findByRole('option', { name }));
}

describe('Recipe editor (12.2)', () => {
  it('first recipe: picker with type badges (WIP highlighted), units with packs, base preview, duplicate flag, Save (DIRECT) with an Idempotency-Key', async () => {
    let saved: RecipeSaveBody | undefined;
    const api = stubApi(
      rcpRoutes({
        'PUT /api/inventory/recipes/size-tikka-s': ({ body }) => {
          saved = body as RecipeSaveBody;
          return json({ outcome: 'ACTIVE', version: version({ id: 'v1', version_no: 1, base_version_id: null, base_version_no: null }), recipe: detail({ target: TARGET_SMALL }) });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-s');
    expect(await screen.findByText('No recipe yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByText('Takes effect at once.')).toBeInTheDocument();
    expect(screen.getByText(/choose the prepared item \(WIP\)/)).toBeInTheDocument();

    const input = screen.getByRole('combobox', { name: 'Stock item, line 1' });
    // The list hangs on the window under the box: inside the table that scrolls sideways it was cut with one line.
    input.getBoundingClientRect = () => ({ left: 40, top: 100, right: 340, bottom: 136, width: 300, height: 36, x: 40, y: 100, toJSON: () => ({}) });
    await user.type(input, 'd');
    expect(screen.getByTestId('item-list')).toHaveClass('fixed');
    expect(screen.getByTestId('item-list')).toHaveStyle({ left: '40px', width: '300px', top: '140px' });
    const options = await within(await screen.findByRole('listbox', { name: 'Stock items' })).findAllByRole('option');
    expect(within(options[0]!).getByTestId('type-WIP_SEMI_FINISHED')).toHaveClass('bg-primary-600');
    await user.click(screen.getByRole('option', { name: /Pizza box/ }));
    // A long name is readable: a wider column, the type badge under the box (the box keeps the whole width), the whole text as its tooltip.
    expect(screen.getByRole('columnheader', { name: 'Stock item' })).toHaveClass('min-w-72');
    expect(input.parentElement).toHaveClass('flex-col');
    expect(input.nextElementSibling).toHaveAttribute('data-testid', expect.stringMatching(/^type-/));
    expect((input as HTMLInputElement).value).toMatch(/^Pizza box/);
    expect(input).toHaveAttribute('title', (input as HTMLInputElement).value);
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Unit, line 1' }), 'pv-box10');
    await user.type(screen.getByRole('textbox', { name: 'Quantity, line 1' }), '0.1');
    expect(screen.getByTestId('base-0')).toHaveTextContent('= 1 pcs');
    // Enter in the quantity adds a row and puts the cursor in its item picker (QA M3).
    await user.keyboard('{Enter}');
    expect(screen.getByRole('combobox', { name: 'Stock item, line 2' })).toHaveFocus();
    await pickItem(user, 2, 'box', /Pizza box/);
    expect(await screen.findByText(/already on line 1/)).toBeInTheDocument();
    await pickItem(user, 2, 'chee', /Mozzarella cheese/);
    await user.type(screen.getByRole('textbox', { name: 'Quantity, line 2' }), '0.18');
    expect(screen.getByTestId('base-1')).toHaveTextContent('= 0.18 kg');
    // No cost column without purchase.view.
    expect(screen.queryByTestId('cost-0')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toEqual({
      base_version_id: null,
      lines: [
        { item_id: 'item-box', pack_variant_id: 'pv-box10', quantity: '0.1', order_types: null },
        { item_id: 'item-cheese', pack_variant_id: null, quantity: '0.18', order_types: null },
      ],
    });
    expect(headerOf(api, 'PUT', '/api/inventory/recipes/size-tikka-s', 'Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(api.calls('GET', '/api/inventory/recipe-rates')).toHaveLength(0);
  });

  it('a change needs a reason; NEEDS_APPROVAL says "Send for approval"; the PENDING answer shows the waiting banner', async () => {
    let body: RecipeSaveBody | undefined;
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ save_mode: 'NEEDS_APPROVAL' })),
        'PUT /api/inventory/recipes/size-tikka-l': ({ body: sent }) => {
          body = sent as RecipeSaveBody;
          return json({ outcome: 'PENDING', version: V4_PENDING, recipe: detail({ save_mode: null, waiting: V4_PENDING, can_withdraw: true }) });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-l');
    const quantity = await screen.findByRole('textbox', { name: 'Quantity, line 2' });
    expect(screen.getByText('v3 since 04 Dec 2026, by Owner')).toBeInTheDocument();
    await user.clear(quantity);
    await user.type(quantity, '0.18');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText(/Reason for the change is required/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Reason for the change/), '  More cheese\u{FE0F}  ');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body).toEqual({
      base_version_id: 'v3',
      lines: [
        { item_id: 'item-dough', pack_variant_id: null, quantity: '1', order_types: null },
        { item_id: 'item-cheese', pack_variant_id: null, quantity: '0.18', order_types: null },
      ],
      change_note: 'More cheese',
    });
    expect(await screen.findByTestId('waiting-banner')).toHaveTextContent('Change v4 by Kashif (Manager)');
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    // Read-only while it waits (3.9).
    expect(screen.queryByRole('textbox', { name: 'Quantity, line 1' })).not.toBeInTheDocument();
  });

  it('a note with a hidden character is refused before sending (POS text rules)', async () => {
    const api = stubApi(rcpRoutes());
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    await screen.findByRole('textbox', { name: 'Quantity, line 1' });
    await user.type(screen.getByLabelText(/Reason for the change/), 'abc\u202Edef');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Reason for the change has a hidden or special character; please retype it.')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/inventory/recipes/size-tikka-l')).toHaveLength(0);
  });

  it('"uses no stock": zero lines need the tick; the body says uses_no_stock', async () => {
    let body: RecipeSaveBody | undefined;
    stubApi(
      rcpRoutes({
        'PUT /api/inventory/recipes/size-tikka-s': ({ body: sent }) => {
          body = sent as RecipeSaveBody;
          return json({ outcome: 'ACTIVE', version: version({ id: 'v1', version_no: 1, lines: [], uses_no_stock: true }), recipe: detail({ target: TARGET_SMALL }) });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-s');
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/tick "This item uses no stock"/)).toBeInTheDocument();
    await user.click(screen.getByLabelText('This item uses no stock'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(body).toEqual({ base_version_id: null, lines: [], uses_no_stock: true }));
  });

  it('Copy from another size with a multiplier fills the lines (5.4)', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': () => json([ROW_MEDIUM]),
        'GET /api/inventory/recipes/size-tikka-m': () => json(detail({ target: TARGET_MEDIUM, active: version({ lines: [DOUGH, CHEESE_015, BOX_LINE] }) })),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-s');
    await user.click(await screen.findByRole('button', { name: 'Copy from…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: /Tikka Pizza · Medium/ }));
    expect(api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams.get('state')).toBe('DONE');
    const multiplier = within(dialog).getByLabelText('Multiply quantities by');
    await user.clear(multiplier);
    await user.type(multiplier, '200');
    expect(within(dialog).getByText('A number from 0.01 to 100, e.g. 1.5.')).toBeInTheDocument();
    await user.clear(multiplier);
    await user.type(multiplier, '1.5');
    await user.click(within(dialog).getByRole('button', { name: 'Replace recipe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('1.5');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('0.225');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 3' })).toHaveValue('0.15');
    expect(screen.getByTestId('base-2')).toHaveTextContent('= 1.5 pcs');
    expect(screen.getByTestId('base-1')).toHaveTextContent('= 0.225 kg');
  });

  it('waiting banner: Owner → Review (approve inside), proposer → Withdraw, others → View', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ waiting: V4_PENDING, save_mode: 'DIRECT', can_decide: true })) }));
    const user = userEvent.setup();
    const owner = renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    expect(await screen.findByTestId('waiting-banner')).toHaveTextContent('waiting for the Owner');
    expect(screen.queryByRole('textbox', { name: 'Quantity, line 1' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    owner.unmount();

    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ waiting: V4_PENDING, save_mode: null, can_withdraw: true })) }));
    const proposer = renderRcp(fakeUser('MANAGER'), '/stock/recipes/size-tikka-l');
    expect(await screen.findByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    proposer.unmount();

    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ waiting: V4_PENDING, save_mode: null })) }));
    renderRcp(fakeUser('MANAGER'), '/stock/recipes/size-tikka-l');
    expect(await screen.findByRole('button', { name: 'View' })).toBeInTheDocument();
  });

  it('409 RECIPE_CHANGED: Reload keeps my lines aside to re-apply; RECIPE_UNCHANGED: "Nothing changed"', async () => {
    let reads = 0;
    let puts = 0;
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => {
          reads += 1;
          return json(reads === 1 ? detail() : detail({ active: version({ id: 'v5', version_no: 5, lines: [DOUGH] }) }));
        },
        'PUT /api/inventory/recipes/size-tikka-l': () => {
          puts += 1;
          return puts === 1 ? apiError(409, 'RECIPE_CHANGED', 'changed', { current: detail() }) : apiError(409, 'RECIPE_UNCHANGED');
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    const quantity = await screen.findByRole('textbox', { name: 'Quantity, line 2' });
    await user.clear(quantity);
    await user.type(quantity, '0.2');
    await user.type(screen.getByLabelText(/Reason for the change/), 'More');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone changed this recipe meanwhile.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText(/Your lines are kept aside/)).toBeInTheDocument();
    expect(screen.getByText('v5 since 04 Dec 2026, by Owner')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Quantity, line 2' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Re-apply my lines' }));
    expect(await screen.findByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('0.2');
    await user.type(screen.getByLabelText(/Reason for the change/), 'More');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Nothing changed/)).toBeInTheDocument();
  });

  it('409 RECIPE_CHANGE_PENDING re-reads the recipe and shows the waiting banner', async () => {
    let reads = 0;
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => {
          reads += 1;
          return json(reads === 1 ? detail() : detail({ waiting: V4_PENDING, save_mode: null }));
        },
        'PUT /api/inventory/recipes/size-tikka-l': () => apiError(409, 'RECIPE_CHANGE_PENDING', 'pending', { waiting: { id: 'v4' } }),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    await screen.findByRole('textbox', { name: 'Quantity, line 2' });
    await user.type(screen.getByLabelText(/Reason for the change/), 'More');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('waiting-banner')).toBeInTheDocument();
  });

  it('a network error keeps the Idempotency-Key for the retry; a changed form gets a new one; line errors land on their line', async () => {
    let puts = 0;
    const api = stubApi(
      rcpRoutes({
        'PUT /api/inventory/recipes/size-tikka-l': () => {
          puts += 1;
          if (puts <= 2) throw new TypeError('offline');
          return apiError(409, 'RECIPE_ITEM_INACTIVE', 'inactive', { line: 1 });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    await screen.findByRole('textbox', { name: 'Quantity, line 2' });
    await user.type(screen.getByLabelText(/Reason for the change/), 'More');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toBe(2));
    const keys = api.fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    await user.type(screen.getByLabelText(/Reason for the change/), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/A stock item on a line is switched off/)).toBeInTheDocument();
    const third = api.fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key'])[2];
    expect(third).not.toBe(keys[0]);
    expect(within(screen.getByTestId('line-1')).getByRole('alert')).toHaveTextContent('switched off');
  });

  it('cost panel with purchase.view: saved rates, "no price" with the reason, rates asked once for an added item; total of the known part', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [withCost(DOUGH, null, null), withCost(CHEESE_015, '1450.00', '217.50')] }) })),
        'GET /api/inventory/recipe-rates': () => json([{ item_id: 'item-box', rate: '25.333333', rate_per_base: '25.33', rate_source: 'DEFAULT' }]),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    expect(await screen.findByTestId('cost-1')).toHaveTextContent('Rs 1,450 / kg → Rs 217.50');
    expect(screen.getByTestId('cost-0')).toHaveTextContent('no price');
    expect(screen.getByTestId('cost-total')).toHaveTextContent('Total Rs 217.50 known · 1 line without price');
    expect(screen.getByTestId('no-rate-note')).toHaveTextContent('Rate nahi: receiving ya default price chahiye');
    const quantity = screen.getByRole('textbox', { name: 'Quantity, line 2' });
    await user.clear(quantity);
    await user.type(quantity, '0.2');
    expect(screen.getByTestId('cost-1')).toHaveTextContent('→ Rs 290');
    await user.click(screen.getByRole('button', { name: 'Add line' }));
    await pickItem(user, 3, 'box', /Pizza box/);
    await user.type(screen.getByRole('textbox', { name: 'Quantity, line 3' }), '3');
    // Counted with the 6-decimal rate (76.00), as the server does; 3 × 25.33 would be 75.99.
    expect(await screen.findByTestId('cost-2')).toHaveTextContent('Rs 25.33 / pcs (default) → Rs 76');
    expect(api.calls('GET', '/api/inventory/recipe-rates')).toHaveLength(1);
    expect(api.calls('GET', '/api/inventory/recipe-rates')[0]!.url.searchParams.get('item_ids')).toBe('item-box');
    expect(screen.getByTestId('cost-total')).toHaveTextContent('Total Rs 366 known · 1 line without price');
  });

  it('history: versions newest first; Open shows the version with its differences to the previous one', async () => {
    stubApi(rcpRoutes());
    const user = userEvent.setup();
    renderRcp(fakeUser('MANAGER'), '/stock/recipes/size-tikka-l');
    await user.click(await screen.findByRole('tab', { name: 'History' }));
    const v4 = await screen.findByTestId('version-4');
    expect(v4).toHaveTextContent('Waiting approval');
    expect(v4).toHaveTextContent('Kashif (Manager)');
    expect(screen.getByTestId('version-3')).toHaveTextContent('In force');
    await user.click(within(v4).getByRole('button', { name: 'Open v4' }));
    const diff = await screen.findByTestId('recipe-diff');
    expect(within(diff).getByTestId('diff-item-cheese')).toHaveAttribute('data-kind', 'changed');
    expect(within(diff).getByTestId('diff-item-box')).toHaveAttribute('data-kind', 'added');
  });

  it('QA M1: a pack whose factor changed since the version keeps the stored base quantity; saving another edit leaves it unchanged', async () => {
    // v3 holds cheese as 0.1 block of 2 kg = 0.2 kg; the block is now 2.5 kg.
    const cheeseBlock = line({
      line_no: 2, item_id: 'item-cheese', item_code: 'RM-010', item_name: 'Mozzarella cheese', item_type: 'RAW_MATERIAL', base_uom: 'KG',
      pack_variant_id: 'pv-block', pack_label: 'BLOCK of 2 kg', quantity: '0.100000', conversion_factor: '2.000000', quantity_base: '0.200000',
    });
    const block25 = { ...PACK_BOX10, id: 'pv-block', item_id: 'item-cheese', item_code: 'RM-010', item_name: 'Mozzarella cheese', base_uom: 'KG', pack_uom_name: 'BLOCK', conversion_factor: '2.500000' };
    const bodies: RecipeSaveBody[] = [];
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [DOUGH, cheeseBlock] }) })),
        'GET /api/inventory/pack-variants': ({ url }) => json(url.searchParams.get('item_id') === 'item-cheese' ? [block25] : []),
        'PUT /api/inventory/recipes/size-tikka-l': ({ body }) => {
          bodies.push(body as RecipeSaveBody);
          return apiError(409, 'RECIPE_UNCHANGED', 'Nothing changed');
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-l');
    expect(await screen.findByTestId('pack-changed-1')).toHaveTextContent('Pack changed since this version (was 2, now 2.5) — quantity kept as 0.2 kg base');
    expect(screen.getByTestId('base-1')).toHaveTextContent('= 0.2 kg');
    // Edit only the dough line and save: the cheese line goes in its base unit with the stored 0.2 kg.
    const dough = screen.getByRole('textbox', { name: 'Quantity, line 1' });
    await user.clear(dough);
    await user.type(dough, '2');
    await user.type(screen.getByLabelText(/Reason for the change/), 'Bigger dough');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.lines).toEqual([
      { item_id: 'item-dough', pack_variant_id: null, quantity: '2', order_types: null },
      { item_id: 'item-cheese', pack_variant_id: null, quantity: '0.2', order_types: null },
    ]);
    // Editing the cheese line itself takes the pack at its current factor (the warning goes).
    const cheese = screen.getByRole('textbox', { name: 'Quantity, line 2' });
    await user.clear(cheese);
    await user.type(cheese, '0.1');
    expect(screen.queryByTestId('pack-changed-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('base-1')).toHaveTextContent('= 0.25 kg');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]!.lines[1]).toEqual({ item_id: 'item-cheese', pack_variant_id: 'pv-block', quantity: '0.1', order_types: null });
  });
});
