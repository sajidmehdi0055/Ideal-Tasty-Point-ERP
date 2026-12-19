import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import type { RecipeSaveBody } from '../types';
import { BOX_LINE, CHEESE_015, detail, DOUGH, REVIEW_V4, rcpRoutes, ROW_MEDIUM, TARGET_MEDIUM, V3, V4_PENDING, version, withCost } from './fixtures';
import { renderRcp } from './render';

/* Mahir 5.1 (docs/engineering/mahir-5.1-packing-order-type-contract.md 1.5, 4): recipe lines limited to order types. */

afterEach(() => vi.unstubAllGlobals());

const MANAGER_NO_COST = userWith(['recipe.view', 'recipe.manage', 'item.view', 'pack_variant.view', 'brand.view', 'uom.view'], 'MANAGER');
const BOX_TAKEAWAY = { ...BOX_LINE, order_types: ['TAKEAWAY' as const, 'DELIVERY' as const] };

describe('Recipe line order types (Mahir 5.1)', () => {
  it('the picker sets and clears the types; the chip says All or the chosen types; the save body carries order_types', async () => {
    const bodies: RecipeSaveBody[] = [];
    stubApi(
      rcpRoutes({
        'PUT /api/inventory/recipes/size-tikka-l': ({ body }) => {
          bodies.push(body as RecipeSaveBody);
          return json({ outcome: 'ACTIVE', version: version({ id: 'v5', version_no: 5 }), recipe: detail() });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    expect(await screen.findByText('Kis order type par kam ho')).toBeInTheDocument();
    const chip = screen.getByRole('button', { name: 'Order types, line 2: All' });
    await user.click(chip);
    const picker = screen.getByRole('group', { name: 'Line 2: kis order type par kam ho?' });
    expect(within(picker).getByRole('radio', { name: 'Sab order types' })).toBeChecked();
    await user.click(within(picker).getByRole('radio', { name: 'Sirf yeh:' }));
    // All five POS order types, Car Service included even while it is switched off.
    for (const label of ['Dine-in', 'Takeaway', 'Delivery', 'Market Delivery', 'Car Service']) {
      expect(within(picker).getByRole('checkbox', { name: label })).not.toBeChecked();
    }
    // "Sirf yeh:" with nothing ticked is refused before sending.
    await user.type(screen.getByLabelText(/Reason for the change/), 'Box for delivery');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Choose at least one order type/)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
    // A click outside closed the picker; the chip opens it again.
    expect(screen.queryByRole('group', { name: /kis order type/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('order-types-1')).toHaveTextContent('None chosen');
    await user.click(screen.getByRole('button', { name: /Order types, line 2/ }));
    const again = screen.getByRole('group', { name: 'Line 2: kis order type par kam ho?' });
    await user.click(within(again).getByRole('checkbox', { name: 'Delivery' }));
    await user.click(within(again).getByRole('checkbox', { name: 'Takeaway' }));
    expect(screen.getByTestId('order-types-1')).toHaveTextContent('Takeaway, Delivery');
    expect(screen.queryByText(/Choose at least one order type/)).not.toBeInTheDocument();
    await user.click(within(again).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('group', { name: /kis order type/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('order-types-0')).toHaveTextContent('All');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.lines).toEqual([
      { item_id: 'item-dough', pack_variant_id: null, quantity: '1', order_types: null },
      { item_id: 'item-cheese', pack_variant_id: null, quantity: '0.15', order_types: ['TAKEAWAY', 'DELIVERY'] },
    ]);
  });

  it('clearing back to "Sab order types" sends null; ticking all five is the same as all', async () => {
    const bodies: RecipeSaveBody[] = [];
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [DOUGH, BOX_TAKEAWAY] }) })),
        'PUT /api/inventory/recipes/size-tikka-l': ({ body }) => {
          bodies.push(body as RecipeSaveBody);
          return json({ outcome: 'ACTIVE', version: version({ id: 'v5', version_no: 5 }), recipe: detail() });
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    await user.click(await screen.findByRole('button', { name: 'Order types, line 2: Takeaway, Delivery' }));
    const picker = screen.getByRole('group', { name: /Line 2/ });
    expect(within(picker).getByRole('radio', { name: 'Sirf yeh:' })).toBeChecked();
    expect(within(picker).getByRole('checkbox', { name: 'Takeaway' })).toBeChecked();
    for (const label of ['Dine-in', 'Market Delivery', 'Car Service']) await user.click(within(picker).getByRole('checkbox', { name: label }));
    expect(screen.getByTestId('order-types-1')).toHaveTextContent('All');
    await user.click(within(picker).getByRole('radio', { name: 'Sab order types' }));
    expect(within(picker).queryByRole('checkbox')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Reason for the change/), 'Box for every order');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.lines[1]).toEqual({ item_id: 'item-box', pack_variant_id: 'pv-box10', quantity: '0.1', order_types: null });
  });

  it('"Ready par kya kam hoga": each order type tab lists the lines it deducts, with the cost for a caller who sees rates', async () => {
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes/size-tikka-l': () =>
          json(detail({ active: version({ lines: [withCost(DOUGH, null, null), withCost(CHEESE_015, '1450.00', '217.50'), withCost(BOX_TAKEAWAY, '25.00', '25.00')] }) })),
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/recipes/size-tikka-l');
    const card = await screen.findByRole('region', { name: 'Ready par kya kam hoga' });
    expect(within(card).getByRole('tab', { name: 'Dine-in' })).toHaveAttribute('aria-selected', 'true');
    const list = within(card).getByTestId('ready-preview');
    expect(list).toHaveTextContent('Dough ball');
    expect(list).toHaveTextContent('Mozzarella cheese');
    expect(list).not.toHaveTextContent('Pizza box');
    expect(within(card).getByTestId('ready-preview-cost')).toHaveTextContent('Rs 217.50 known · 1 line without price');
    await user.click(within(card).getByRole('tab', { name: 'Takeaway' }));
    expect(within(card).getByTestId('ready-preview')).toHaveTextContent('Pizza box');
    expect(within(card).getByTestId('ready-preview-cost')).toHaveTextContent('Rs 242.50 known');
    await user.click(within(card).getByRole('tab', { name: 'Car Service' }));
    expect(within(card).getByTestId('ready-preview')).not.toHaveTextContent('Pizza box');
  });

  it('without rates (no purchase.view) the card shows the lines but no money', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ save_mode: 'NEEDS_APPROVAL', active: version({ lines: [DOUGH, BOX_TAKEAWAY] }) })) }));
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-l');
    const card = await screen.findByRole('region', { name: 'Ready par kya kam hoga' });
    expect(within(card).getByTestId('ready-preview')).toHaveTextContent('Dough ball');
    expect(within(card).queryByTestId('ready-preview-cost')).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent('Rs');
  });

  it('read-only (a change waits): the chip shows the types and opens nothing', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/recipes/size-tikka-l': () => json(detail({ active: version({ lines: [DOUGH, BOX_TAKEAWAY] }), waiting: V4_PENDING })) }));
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-l');
    expect(await screen.findByTestId('order-types-1')).toHaveTextContent('Takeaway, Delivery');
    expect(screen.getByTestId('order-types-0')).toHaveTextContent('All');
    expect(screen.queryByRole('button', { name: /Order types, line/ })).not.toBeInTheDocument();
  });

  it('Copy from keeps the order types of the copied lines', async () => {
    stubApi(
      rcpRoutes({
        'GET /api/inventory/recipes': () => json([ROW_MEDIUM]),
        'GET /api/inventory/recipes/size-tikka-m': () => json(detail({ target: TARGET_MEDIUM, active: version({ lines: [DOUGH, BOX_TAKEAWAY] }) })),
      }),
    );
    const user = userEvent.setup();
    renderRcp(MANAGER_NO_COST, '/stock/recipes/size-tikka-s');
    await user.click(await screen.findByRole('button', { name: 'Copy from…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: /Tikka Pizza · Medium/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Replace recipe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Order types, line 2: Takeaway, Delivery' })).toBeInTheDocument();
  });

  it('review: a line whose only change is its order types shows as changed, with the before and after types', async () => {
    const review = {
      ...REVIEW_V4,
      version: { ...V4_PENDING, lines: [DOUGH, { ...CHEESE_015, order_types: ['DINE_IN' as const] }] },
      base: V3,
      diff: [
        { ...REVIEW_V4.diff[0]! },
        {
          item_id: 'item-cheese', item_name: 'Mozzarella cheese', base_uom: 'KG', before_base: '0.150000', after_base: '0.150000', before_label: '0.15 kg', after_label: '0.15 kg',
          before_order_types: null, after_order_types: ['DINE_IN' as const],
        },
      ],
    };
    stubApi(rcpRoutes({ 'GET /api/inventory/recipe-versions/v4': () => json(review) }));
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals?open=v4');
    const panel = await within(await screen.findByRole('dialog')).findByTestId('recipe-review');
    expect(within(panel).getByTestId('diff-item-cheese')).toHaveAttribute('data-kind', 'changed');
    expect(within(panel).getByTestId('diff-order-types-item-cheese')).toHaveTextContent('Order types: All → Dine-in');
    expect(within(panel).getByTestId('diff-item-dough')).toHaveAttribute('data-kind', 'same');
  });

  it('review: without the diff fields the change is read from the two versions\' lines', async () => {
    const review = {
      ...REVIEW_V4,
      version: { ...V4_PENDING, lines: [DOUGH, { ...CHEESE_015, order_types: ['DELIVERY' as const] }] },
      base: V3,
      diff: [REVIEW_V4.diff[0]!, { ...REVIEW_V4.diff[1]!, after_base: '0.150000', after_label: '0.15 kg' }],
    };
    stubApi(rcpRoutes({ 'GET /api/inventory/recipe-versions/v4': () => json(review) }));
    renderRcp(fakeUser('OWNER'), '/stock/recipe-approvals?open=v4');
    const panel = await within(await screen.findByRole('dialog')).findByTestId('recipe-review');
    expect(within(panel).getByTestId('diff-item-cheese')).toHaveAttribute('data-kind', 'changed');
    expect(within(panel).getByTestId('diff-order-types-item-cheese')).toHaveTextContent('Order types: All → Delivery');
  });
});
