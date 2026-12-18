import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import { PosItemFormPage } from '../setup/ItemFormPage';
import { dealNormalPaisa, dealSaving, emptyPart, partsToInput, validateParts, type PartDraft } from '../setup/PartsEditor';
import type { CreateDeal, MenuItem } from '../types';
import { ALL_POS, DEAL, PRICE_7UP, PRICE_LARGE, PRICE_MEDIUM, PRICE_PEPSI } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

/* Mahir 3.2 (D-1, D-2, D-3): the new-deal wizard and the extra amount of a choice option in the parts editor. */

const ui = (
  <Routes>
    <Route path="/pos-setup/deals/new" element={<PosItemFormPage />} />
    <Route path="/pos-setup/deals/:id" element={<PosItemFormPage />} />
  </Routes>
);
const open = (route: string, permissions = ALL_POS) => renderWithAuth(ui, { route, permissions });

// 7up is cheaper than Pepsi here: the normal price counts the cheapest option of a choice part.
const SEVEN_UP = { ...PRICE_7UP, price: '100.00' };
const PICKER = [PRICE_MEDIUM, PRICE_LARGE, PRICE_PEPSI, SEVEN_UP];
const pickerRoute = {
  'GET /api/pos/menu/prices': ({ url }: { url: URL }) =>
    posJson(PICKER.filter(row => `${row.parent_name} ${row.name}`.toLowerCase().includes((url.searchParams.get('search') ?? '').toLowerCase()))),
};

async function pick(part: HTMLElement, search: string, option: RegExp) {
  const user = userEvent.setup();
  await user.type(within(part).getByRole('searchbox'), search);
  await user.click(await within(part).findByRole('button', { name: option }));
}

const currentStep = () => screen.getByRole('list', { name: 'Steps' }).querySelector('[aria-current="step"]');

/** Steps 1 and 2 filled: "Deal 1" in Deals; 1 × Medium pizza (fixed), 2 × Drink (Pepsi +50, 7up). */
async function fillDetailsAndParts() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Name\*?$/), 'Deal 1');
  await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
  await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c2');
  await user.click(screen.getByRole('button', { name: 'Next' }));
  const fixed = await screen.findByTestId('deal-part-0');
  await user.type(within(fixed).getByLabelText(/^Label\*?$/), 'Medium pizza');
  await pick(fixed, 'medium', /Chicken Tikka Pizza — Medium/);
  await user.click(screen.getByRole('button', { name: 'Add choice part' }));
  const choice = screen.getByTestId('deal-part-1');
  await user.type(within(choice).getByLabelText(/^Label\*?$/), 'Drink');
  await user.clear(within(choice).getByLabelText('Quantity'));
  await user.type(within(choice).getByLabelText('Quantity'), '2');
  await pick(choice, 'pepsi', /Pepsi — Regular/);
  await pick(choice, '7up', /7up — Regular/);
  const extra = within(choice).getByLabelText('Extra Rs for Pepsi — Regular');
  await user.clear(extra);
  await user.type(extra, '50');
  return { user };
}

describe('Deal wizard (Mahir 3.2 D-1)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('4 steps: each step is checked before Next; Back keeps the data; one POST with options and extras', async () => {
    const created: MenuItem = { ...DEAL };
    const api = stubPosApi({ ...pickerRoute, 'POST /api/pos/menu/items': () => posJson(created, { status: 201, menuVersion: '59' }) });
    const user = userEvent.setup();
    open('/pos-setup/deals/new');
    expect(await screen.findByRole('heading', { name: 'New deal' })).toBeInTheDocument();
    expect(currentStep()).toHaveTextContent('Details');

    // Step 1: nothing typed — Next stays here with the field problems.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(currentStep()).toHaveTextContent('Details');
    expect(screen.getByText('Choose a category.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Department/ })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Name\*?$/), 'Deal 1');
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c2');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(currentStep()).toHaveTextContent('Parts');
    expect(screen.getByRole('list', { name: 'Steps' }).querySelector('[data-state="done"]')).toHaveTextContent('Details');

    // Step 2: an empty part cannot go on.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await within(screen.getByTestId('deal-part-0')).findByText('Enter a label (e.g. "Drink").')).toBeInTheDocument();
    expect(currentStep()).toHaveTextContent('Parts');

    const fixed = screen.getByTestId('deal-part-0');
    await user.type(within(fixed).getByLabelText(/^Label\*?$/), 'Medium pizza');
    await pick(fixed, 'medium', /Chicken Tikka Pizza — Medium/);
    // A fixed part has no extra amount.
    expect(within(fixed).queryByLabelText(/^Extra Rs/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add choice part' }));
    const choice = screen.getByTestId('deal-part-1');
    await user.type(within(choice).getByLabelText(/^Label\*?$/), 'Drink');
    await user.clear(within(choice).getByLabelText('Quantity'));
    await user.type(within(choice).getByLabelText('Quantity'), '2');
    await pick(choice, 'pepsi', /Pepsi — Regular/);
    await pick(choice, '7up', /7up — Regular/);
    const extra = within(choice).getByLabelText('Extra Rs for Pepsi — Regular');
    await user.clear(extra);
    await user.type(extra, '12.345');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(within(screen.getByTestId('deal-part-1')).getByRole('alert')).toHaveTextContent(/Extra amount/);
    await user.clear(within(screen.getByTestId('deal-part-1')).getByLabelText('Extra Rs for Pepsi — Regular'));
    await user.type(within(screen.getByTestId('deal-part-1')).getByLabelText('Extra Rs for Pepsi — Regular'), '50');

    // Back to step 1 and forward again: everything is still there.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText(/^Name\*?$/)).toHaveValue('Deal 1');
    expect(screen.getByRole('combobox', { name: /Category/ })).toHaveValue('c2');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(within(screen.getByTestId('deal-part-1')).getByLabelText('Extra Rs for Pepsi — Regular')).toHaveValue('50');
    expect(within(screen.getByTestId('deal-part-1')).getByLabelText('Quantity')).toHaveValue('2');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    // Step 3: normal price = 1 × 1,200 + 2 × 100 (the cheapest drink, 7up) = 1,400.
    expect(currentStep()).toHaveTextContent('Price');
    expect(screen.getByTestId('price-part-1')).toHaveTextContent('2 × Drink');
    expect(screen.getByTestId('normal-part-0')).toHaveTextContent('Rs 1,200');
    expect(screen.getByTestId('normal-part-1')).toHaveTextContent('Rs 200');
    expect(screen.getByTestId('normal-price')).toHaveTextContent('Rs 1,400');
    expect(screen.getByText(/Pepsi Regular \(Rs 120\) \+Rs 50/)).toBeInTheDocument();
    expect(screen.getByText(/the cheapest option is counted/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Enter a price.')).toBeInTheDocument();
    const price = screen.getByLabelText(/^Deal price \(Rs\)/);
    await user.type(price, '1500');
    // No saving above the normal price.
    expect(screen.queryByTestId('customer-saves')).not.toBeInTheDocument();
    await user.clear(price);
    await user.type(price, '1300');
    expect(screen.getByTestId('customer-saves')).toHaveTextContent('Customer saves Rs 100 (7%)');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    // Step 4: the summary, then ONE create call.
    expect(currentStep()).toHaveTextContent('Check and save');
    expect(screen.getByTestId('deal-summary')).toHaveTextContent('Deal 1');
    expect(screen.getByTestId('deal-summary')).toHaveTextContent('Deals');
    expect(screen.getByTestId('deal-summary')).toHaveTextContent('Rs 1,300');
    expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save deal' }));
    await screen.findByRole('heading', { name: 'Deal 1' });
    expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(1);
    const body = api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateDeal;
    expect(body).toEqual({
      kind: 'DEAL', code: null, name: 'Deal 1', name_ur: null, category_id: 'c2', sort_order: 0, price: '1300.00',
      parts: [
        { label: 'Medium pizza', label_ur: null, quantity: 1, kind: 'FIXED', options: [{ size_id: 'b1', extra_price: '0.00' }] },
        { label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE', options: [{ size_id: 'b3', extra_price: '50.00' }, { size_id: 'b4', extra_price: '0.00' }] },
      ],
    });
    expect('department_id' in body).toBe(false);
  });

  it('a name taken on the server goes back to step 1 with the field marked; a refused option back to step 2', async () => {
    let answer = () => posError(409, 'DUPLICATE_MENU_ITEM_NAME', { existing_id: 'de1' });
    stubPosApi({ ...pickerRoute, 'POST /api/pos/menu/items': () => answer() });
    open('/pos-setup/deals/new');
    await screen.findByRole('heading', { name: 'New deal' });
    const { user } = await fillDetailsAndParts();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByLabelText(/^Deal price \(Rs\)/), '1300');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save deal' }));
    await waitFor(() => expect(currentStep()).toHaveTextContent('Details'));
    expect(screen.getByLabelText(/^Name\*?$/)).toHaveAttribute('aria-invalid', 'true');

    answer = () => posError(400, 'DEAL_PART_OPTIONS_INVALID', { parts: [1] });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save deal' }));
    await waitFor(() => expect(currentStep()).toHaveTextContent('Parts'));
    expect(screen.getByTestId('deal-part-1')).toHaveAttribute('aria-invalid', 'true');
  });

  it('a refusal for another reason (403) stays on step 4 with the message; nothing is shown as saved', async () => {
    stubPosApi({ ...pickerRoute, 'POST /api/pos/menu/items': () => posError(403, 'FORBIDDEN') });
    open('/pos-setup/deals/new');
    await screen.findByRole('heading', { name: 'New deal' });
    const { user } = await fillDetailsAndParts();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByLabelText(/^Deal price \(Rs\)/), '1300');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save deal' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(currentStep()).toHaveTextContent('Check and save');
    expect(screen.queryByRole('heading', { name: 'Deal 1' })).not.toBeInTheDocument();
  });

  it('leaving with unsaved data asks first; with nothing typed it just leaves', async () => {
    stubPosApi(pickerRoute);
    const first = open('/pos-setup/deals/new');
    await screen.findByRole('heading', { name: 'New deal' });
    await act(() => first.router.navigate('/elsewhere'));
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
    first.unmount();

    const user = userEvent.setup();
    const { router } = open('/pos-setup/deals/new');
    await screen.findByRole('heading', { name: 'New deal' });
    await user.type(screen.getByLabelText(/^Name\*?$/), 'Deal 2');
    await act(() => router.navigate('/elsewhere'));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText(/^Name\*?$/)).toHaveValue('Deal 2');
    await act(() => router.navigate('/elsewhere'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
  });

  it('without menu.price a new deal cannot be made', async () => {
    stubPosApi();
    open('/pos-setup/deals/new', ['menu.view', 'menu.manage']);
    expect(await screen.findByText("You can't add deals")).toBeInTheDocument();
  });
});

describe('normal price and saving maths (D-1)', () => {
  const part = (kind: 'FIXED' | 'CHOICE', quantity: string, prices: string[], extras: string[] = []): PartDraft => ({
    ...emptyPart(kind),
    label: 'x',
    quantity,
    options: prices.map((price, index) => ({ size_id: `s${index}`, item_name: 'I', size_name: 'S', price, offered: null, extra: extras[index] ?? '0' })),
  });

  it('Σ part quantity × the cheapest option (extras are not part of the normal price); saving and whole percent half up', () => {
    const parts = [part('FIXED', '1', ['1200.00']), part('CHOICE', '3', ['120.00', '99.50', '150.00'], ['0', '20', '100'])];
    expect(dealNormalPaisa(parts)).toBe(120000n + 3n * 9950n);
    expect(dealSaving(148850n, '1400.00')).toEqual({ amount: 8850n, percent: 6n });
    expect(dealSaving(100000n, '995.00')).toEqual({ amount: 500n, percent: 1n }); // 0.5 % → 1 %
    expect(dealSaving(100000n, '1000.00')).toBeNull();
    expect(dealSaving(100000n, null)).toBeNull();
  });

  it('extras: CHOICE only, "" = 0, at most 999,999 and 2 decimals; FIXED always sends 0', () => {
    const fixed = part('FIXED', '1', ['1200.00'], ['75']);
    const choice = part('CHOICE', '2', ['120.00', '120.00'], ['', '99.5']);
    expect(validateParts([fixed, choice]).parts).toEqual({});
    expect(partsToInput([fixed, choice]).map(entry => entry.options)).toEqual([
      [{ size_id: 's0', extra_price: '0.00' }],
      [{ size_id: 's0', extra_price: '0.00' }, { size_id: 's1', extra_price: '99.50' }],
    ]);
    expect(validateParts([part('CHOICE', '1', ['1.00', '2.00'], ['1000000', '0'])]).parts[0]).toMatch(/Extra amount/);
    expect(validateParts([part('CHOICE', '1', ['1.00', '2.00'], ['-5', '0'])]).parts[0]).toMatch(/Extra amount/);
    expect(validateParts([part('CHOICE', '1', ['1.00', '2.00'], ['999999', '0'])]).parts).toEqual({});
  });
});

describe('PartsEditor extra column on the deal edit page (D-3)', () => {
  const WITH_EXTRA: MenuItem = {
    ...DEAL,
    deal_parts: DEAL.deal_parts!.map(part =>
      part.kind === 'CHOICE' ? { ...part, options: part.options.map(option => (option.size_id === 'b4' ? { ...option, extra_price: '50.00' } : option)) } : part,
    ),
  };
  afterEach(() => vi.unstubAllGlobals());

  it('choice options get an "Extra Rs" input, fixed parts none; a changed extra is saved in options', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/items/de1': () => posJson(WITH_EXTRA),
      'PUT /api/pos/menu/items/de1/deal-parts': () => posJson(WITH_EXTRA, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    open('/pos-setup/deals/de1');
    const choice = await screen.findByTestId('deal-part-1');
    expect(within(screen.getByTestId('deal-part-0')).queryByLabelText(/^Extra Rs/)).not.toBeInTheDocument();
    expect(within(choice).getByLabelText('Extra Rs for 7up — Regular')).toHaveValue('50');
    expect(within(choice).getByLabelText('Extra Rs for Pepsi — Regular')).toHaveValue('0');
    const save = screen.getByRole('button', { name: 'Save parts' });
    expect(save).toBeDisabled();
    // "50" and "50.00" are the same amount: nothing to save.
    await user.type(within(choice).getByLabelText('Extra Rs for 7up — Regular'), '.00');
    expect(save).toBeDisabled();
    await user.clear(within(choice).getByLabelText('Extra Rs for 7up — Regular'));
    await user.type(within(choice).getByLabelText('Extra Rs for 7up — Regular'), '80');
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')[0]!.body).toEqual({
      parts: [
        { id: 'e1', label: 'Medium pizza', label_ur: null, quantity: 1, kind: 'FIXED', options: [{ size_id: 'b1', extra_price: '0.00' }] },
        { id: 'e2', label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE', options: [{ size_id: 'b3', extra_price: '0.00' }, { size_id: 'b4', extra_price: '80.00' }] },
      ],
    });
  });

  it('without menu.price the extra cannot be typed (shown only) and a parts save keeps it unchanged', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/items/de1': () => posJson(WITH_EXTRA),
      'PUT /api/pos/menu/items/de1/deal-parts': () => posJson(WITH_EXTRA, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    open('/pos-setup/deals/de1', ['menu.view', 'menu.manage']);
    const choice = await screen.findByTestId('deal-part-1');
    expect(within(choice).queryByLabelText(/^Extra Rs/)).not.toBeInTheDocument();
    expect(choice).toHaveTextContent('+Rs 50');
    await user.type(within(choice).getByLabelText(/^Label\*?$/), 's');
    await user.click(screen.getByRole('button', { name: 'Save parts' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')).toHaveLength(1));
    const sent = api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')[0]!.body as { parts: { options: unknown[] }[] };
    expect(sent.parts[1]!.options).toEqual([{ size_id: 'b3', extra_price: '0.00' }, { size_id: 'b4', extra_price: '50.00' }]);
  });
});
