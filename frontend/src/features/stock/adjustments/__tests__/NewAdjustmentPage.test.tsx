import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiError, json, stubApi } from '../../../catalog-settings/__tests__/fetch-routes';
import { adjustmentRoutes, BASE, pending, posted, R_COUNT_DOWN, R_OTHER, R_RETURNED } from './fixtures';
import { cashier, keeper, kitchen, owner, renderAt } from './helpers';

/* Mahir 4.6 frontend: "Naya adjustment" (docs/engineering/mahir-4.6-adjustment-contract.md 1.2, 3 D-5 / D-10, 5 `POST /`). */

afterEach(() => vi.unstubAllGlobals());

const NEW = '/stock/adjustments/new';
const lineBox = (number: number) => within(screen.getByTestId(`adjustment-line-${number}`));

async function pickItem(number: number, name: RegExp) {
  await userEvent.click(lineBox(number).getByRole('combobox', { name: `Item ${number}` }));
  await userEvent.click(await lineBox(number).findByRole('option', { name }));
}

async function fillLine(number: number, item: RegExp, direction: '− kam' | '+ zyada', quantity: string, reasonId: string) {
  await pickItem(number, item);
  await userEvent.click(lineBox(number).getByRole('button', { name: direction }));
  await userEvent.type(lineBox(number).getByLabelText('Miqdar'), quantity);
  await userEvent.selectOptions(lineBox(number).getByLabelText('Wajah'), reasonId);
}

const keyOf = (api: ReturnType<typeof stubApi>, index: number) =>
  new Headers(api.fetchMock.mock.calls.filter(([input, init]) => String(input) === BASE && init?.method === 'POST')[index]![1]?.headers).get('Idempotency-Key');

describe('Naya adjustment', () => {
  it('shows no page, and asks the server nothing, without stock.adjust or stock.adjust.request', () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(cashier(), NEW);
    expect(screen.getByText("You don't have access to Stock Adjustments")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('Owner: one location, two lines; reasons follow the direction (closed ones never offered); "Ab hai" is the server\'s; the save posts once and opens the document', async () => {
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}`]: () => json(posted({ id: 'a31', number: 'ADJ-000031' }), 201), [`GET ${BASE}/a31`]: () => json(posted({ id: 'a31', number: 'ADJ-000031' })) }));
    const { router } = renderAt(owner(), NEW);
    const location = await screen.findByLabelText('Location');
    // Every active location for an Owner; the inactive store is not offered.
    expect(within(location).getAllByRole('option').map(option => option.textContent)).toEqual(['Chunein…', 'Main Store', 'Upper Kitchen', 'Upper Freezer', 'Lower Kitchen', 'Lower Freezer']);
    expect((screen.getByLabelText('Tareekh') as HTMLInputElement).value).toMatch(/^Aaj, \d/);
    expect(screen.getByLabelText('Save ke baad')).toHaveTextContent('stock foran badal jata hai');
    await userEvent.selectOptions(location, 'loc-store');

    await pickItem(1, /Basmati rice/);
    expect(await lineBox(1).findByTestId('stock-now')).toHaveTextContent('Ab hai: 118 kg');
    const reason = lineBox(1).getByLabelText('Wajah');
    expect(reason).toBeDisabled();
    await userEvent.click(lineBox(1).getByRole('button', { name: '− kam' }));
    expect(within(reason).getAllByRole('option').map(option => option.textContent)).toEqual(['Chunein…', 'Ginti mein kam nikla', 'Staff ka khana', 'Doosri wajah']);
    await userEvent.selectOptions(reason, R_COUNT_DOWN.id);
    // The other direction drops a reason that does not fit it.
    await userEvent.click(lineBox(1).getByRole('button', { name: '+ zyada' }));
    expect(reason).toHaveValue('');
    expect(within(reason).getAllByRole('option').map(option => option.textContent)).toEqual(['Chunein…', 'Wapas aaya', 'Purana maal mil gaya', 'Doosri wajah']);
    await userEvent.click(lineBox(1).getByRole('button', { name: '− kam' }));
    await userEvent.selectOptions(reason, R_COUNT_DOWN.id);
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), ' 4 ');
    // "Baad mein" beside the server's "Ab hai" (the ledger dialog's base-unit helper); below zero is warned.
    expect(lineBox(1).getByTestId('stock-now')).toHaveTextContent('Ab hai: 118 kgBaad mein: 114 kg');
    expect(lineBox(1).getByTestId('stock-now')).not.toHaveTextContent('Minus ho jayega');
    await userEvent.clear(lineBox(1).getByLabelText('Miqdar'));
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), '400.5');
    expect(lineBox(1).getByTestId('stock-now')).toHaveTextContent('Ab hai: 118 kgBaad mein: −282.5 kgMinus ho jayega');
    await userEvent.clear(lineBox(1).getByLabelText('Miqdar'));
    expect(lineBox(1).getByTestId('stock-now')).toHaveTextContent(/^Ab hai: 118 kg$/);
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), ' 4 ');

    await userEvent.click(screen.getByRole('button', { name: /Item jodein/ }));
    await fillLine(2, /Cooking oil/, '+ zyada', '1.5', R_OTHER.id);
    // No stock history for the pair: said so, not shown as 0.
    expect(await lineBox(2).findByTestId('stock-now')).toHaveTextContent('yahan koi stock entry nahi');
    // The note is required where the reason says so.
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(lineBox(2).getByText('Note is required (1 to 500 characters).')).toBeInTheDocument();
    expect(api.calls('POST', BASE)).toHaveLength(0);
    await userEvent.type(lineBox(2).getByLabelText('Note ("Doosri wajah" par lazmi)'), '  Bonus  ');
    // No Rs before the save.
    expect(screen.getByLabelText('Kul')).toHaveTextContent('Kam: 1 lineZyada: 1 lineRs save ke baad document par dikhte hain.');

    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.calls('POST', BASE)).toHaveLength(1));
    expect(api.calls('POST', BASE)[0]!.body).toEqual({
      location_id: 'loc-store',
      lines: [
        { item_id: 'item-rice', direction: 'DOWN', quantity: '4', reason_id: R_COUNT_DOWN.id },
        { item_id: 'item-oil', direction: 'UP', quantity: '1.5', reason_id: R_OTHER.id, note: 'Bonus' },
      ],
    });
    expect(keyOf(api, 0)).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/stock/adjustments?open=a31'));
    expect(await screen.findByText('ADJ-000031 lag gaya')).toBeInTheDocument();
    expect(await screen.findByRole('dialog', { name: 'ADJ-000031' })).toBeInTheDocument();
  });

  it('Store Keeper: stores only, no "Ab hai" without stock.view (D-10), and the save waits for the OK', async () => {
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}`]: () => json(pending({ id: 'a32', number: 'ADJ-000032' }), 201), [`GET ${BASE}/a32`]: () => json(pending({ id: 'a32', number: 'ADJ-000032' })) }));
    renderAt(keeper(), NEW);
    const location = await screen.findByLabelText('Location');
    expect(within(location).getAllByRole('option').map(option => option.textContent)).toEqual(['Chunein…', 'Main Store']);
    expect(screen.getByLabelText('Save ke baad')).toHaveTextContent('Owner ya Manager ki OK ke baad stock badalta hai');
    expect(screen.getByLabelText('Kul')).not.toHaveTextContent('Rs');
    await userEvent.selectOptions(location, 'loc-store');
    await fillLine(1, /Basmati rice/, '− kam', '2', R_COUNT_DOWN.id);
    expect(lineBox(1).getByLabelText('Note (marzi)')).toHaveValue('');
    expect(screen.queryByTestId('stock-now')).toBeNull();
    expect(api.calls('GET', '/api/inventory/stock/balances')).toHaveLength(0);
    // No pack_variant.view: the base unit only, and no pack is read or sent.
    expect(within(lineBox(1).getByLabelText('Unit')).getAllByRole('option').map(option => option.textContent)).toEqual(['kg']);
    expect(api.calls('GET', '/api/inventory/pack-variants')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByText('ADJ-000032 likh diya')).toBeInTheDocument();
    expect(screen.getByText('Owner ya Manager ki OK ke baad stock badlega.')).toBeInTheDocument();
    expect(api.calls('POST', BASE)[0]!.body).toEqual({ location_id: 'loc-store', lines: [{ item_id: 'item-rice', direction: 'DOWN', quantity: '2', reason_id: R_COUNT_DOWN.id }] });
  });

  it('Kitchen: its own kitchen is chosen, with that kitchen\'s freezers only; without a kitchen nothing can be written', async () => {
    stubApi(adjustmentRoutes());
    const first = renderAt(kitchen(), NEW);
    const location = await screen.findByLabelText('Location');
    expect(location).toHaveValue('loc-upper-kitchen');
    expect(within(location).getAllByRole('option').map(option => option.textContent)).toEqual(['Chunein…', 'Upper Kitchen', 'Upper Freezer']);
    first.unmount();
    renderAt({ ...kitchen(), kitchen_location: null }, NEW);
    expect(await screen.findByText('No kitchen is set for your login')).toBeInTheDocument();
  });

  it('checks every line before sending: location, item, direction, quantity shape, reason', async () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(owner(), NEW);
    await screen.findByLabelText('Location');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(screen.getByText('Location chunein.')).toBeInTheDocument();
    for (const text of ['Item chunein.', 'Kam ya zyada chunein.', 'Miqdar likhein.', 'Wajah chunein.']) expect(lineBox(1).getByText(text)).toBeInTheDocument();
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), '1.1234567');
    expect(lineBox(1).getByText('Sada number, 6 decimal tak, maslan 2.5.')).toBeInTheDocument();
    await userEvent.clear(lineBox(1).getByLabelText('Miqdar'));
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), '0');
    expect(lineBox(1).getByText('Miqdar zero se zyada ho.')).toBeInTheDocument();
    expect(api.calls('POST', BASE)).toHaveLength(0);
    // A second line can be taken off again; the last one cannot.
    await userEvent.click(screen.getByRole('button', { name: /Item jodein/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Line 2 hatayein' }));
    expect(screen.queryByTestId('adjustment-line-2')).toBeNull();
    expect(screen.queryByRole('button', { name: /hatayein/ })).toBeNull();
  });

  it('a refusal names its lines and nothing is lost; Retry keeps the Idempotency-Key, a changed body gets a new one', async () => {
    let refuse = true;
    const api = stubApi(
      adjustmentRoutes({
        [`POST ${BASE}`]: () => (refuse ? apiError(409, 'NEGATIVE_BALANCE', 'below zero', { details: { line_nos: [1] } }) : json(posted({ id: 'a33', number: 'ADJ-000033' }), 201)),
        [`GET ${BASE}/a33`]: () => json(posted({ id: 'a33', number: 'ADJ-000033' })),
      }),
    );
    renderAt(owner(), NEW);
    await userEvent.selectOptions(await screen.findByLabelText('Location'), 'loc-store');
    await fillLine(1, /Basmati rice/, '− kam', '500', R_COUNT_DOWN.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough stock: a "kam" line would take the stock below zero. (line 1) (409 · NEGATIVE_BALANCE)');
    expect(screen.getByTestId('adjustment-line-1')).toHaveClass('border-danger-600');
    expect(lineBox(1).getByLabelText('Miqdar')).toHaveValue('500');

    await userEvent.click(screen.getByRole('button', { name: 'Dobara koshish' }));
    await waitFor(() => expect(api.calls('POST', BASE)).toHaveLength(2));
    expect(keyOf(api, 1)).toBe(keyOf(api, 0));

    refuse = false;
    await userEvent.clear(lineBox(1).getByLabelText('Miqdar'));
    await userEvent.type(lineBox(1).getByLabelText('Miqdar'), '5');
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.calls('POST', BASE)).toHaveLength(3));
    expect(keyOf(api, 2)).not.toBe(keyOf(api, 0));
    expect(await screen.findByText('ADJ-000033 lag gaya')).toBeInTheDocument();
  });

  it('a reason closed meanwhile is refused by the server and said plainly', async () => {
    stubApi(adjustmentRoutes({ [`POST ${BASE}`]: () => apiError(409, 'ADJUSTMENT_REASON_CLOSED', 'closed') }));
    renderAt(owner(), NEW);
    await userEvent.selectOptions(await screen.findByLabelText('Location'), 'loc-store');
    await fillLine(1, /Basmati rice/, '+ zyada', '1', R_RETURNED.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('was closed (band). Choose another reason. (409 · ADJUSTMENT_REASON_CLOSED)');
  });

  it('a failed read of the reasons or the locations can be retried', async () => {
    let fail = true;
    stubApi(adjustmentRoutes({ [`GET ${BASE}/reasons`]: () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Operation failed') : json([R_COUNT_DOWN])) }));
    renderAt(owner(), NEW);
    expect(await screen.findByText("Couldn't load the reasons")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    expect(await screen.findByLabelText('Location')).toBeInTheDocument();
  });
});
