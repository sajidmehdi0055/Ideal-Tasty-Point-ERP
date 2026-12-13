import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, userWith } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { apiError, json, stubApi } from '../../../catalog-settings/__tests__/fetch-routes';
import { batchRow, ITEMS, rcpRoutes, T1 } from '../../../recipes/__tests__/fixtures';
import { renderRcp } from '../../../recipes/__tests__/render';
import { location } from '../../__tests__/fixtures';
import type { BatchBody } from '../types';

/* PRD-0 12.6 (docs/engineering/rcp-1-prd-0-contract.md): phone-first batch entry, on a 360 px viewport. */

const UPPER = location('loc-upper-kitchen', 'Upper Kitchen', 'KITCHEN');
const PIZZA = location('loc-pizza', 'Pizza', 'KITCHEN');
const STORE = location('loc-main', 'Main Store', 'STORE');
const LOCATIONS = [STORE, UPPER, PIZZA];

const KITCHEN_RECORDER = fakeUser('KITCHEN', {
  permissions: ['item.view', 'location.view', 'transfer.view', 'transfer.receive', 'transfer.send', 'production.batch.view', 'production.batch.record'],
});

function keyOf(api: ReturnType<typeof stubApi>, index: number): string | undefined {
  const posts = api.fetchMock.mock.calls.filter(([input, init]) => String(input).startsWith('/api/inventory/batches') && init?.method === 'POST');
  return (posts[index]?.[1]?.headers as Record<string, string> | undefined)?.['Idempotency-Key'];
}

async function enter(user: ReturnType<typeof userEvent.setup>, digits: string) {
  const keypad = screen.getByRole('group', { name: 'Keypad' });
  for (const digit of digits) await user.click(within(keypad).getByRole('button', { name: digit === '.' ? 'Decimal point' : digit }));
}

beforeEach(() => {
  stubMatchMedia({ wide: false });
  window.innerWidth = 360;
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('Batches (12.6) at 360 px', () => {
  it('Kitchen login: his kitchen fixed (no chip); WIP tiles; keypad and unit toggle with the base preview; no location_id in the body; one Idempotency-Key', async () => {
    let body: BatchBody | undefined;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/locations': () => json(LOCATIONS),
        'POST /api/inventory/batches': ({ body: sent }) => {
          body = sent as BatchBody;
          return json(batchRow({ pack_variant_id: 'pv-tray10', pack_label: 'TRAY of 10', quantity: '2.000000', quantity_base: '20.000000' }), 201);
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(KITCHEN_RECORDER, '/stock/batches');
    expect(await screen.findByTestId('kitchen-fixed')).toHaveTextContent('Upper Kitchen');
    expect(screen.queryByRole('combobox', { name: 'Kitchen' })).not.toBeInTheDocument();
    const tiles = await screen.findByRole('group', { name: 'Prepared items' });
    expect(within(tiles).getAllByRole('button').map(tile => tile.textContent)).toEqual(['Dough ballWIP-001 · pcs', 'Pizza sauceWIP-002 · kg', 'Karahi gravyWIP-003 · kg']);
    expect(api.calls('GET', '/api/inventory/batch-items')[0]!.url.searchParams.has('location_id')).toBe(false);
    await user.click(within(tiles).getByRole('button', { name: /Dough ball/ }));
    await user.click(screen.getByRole('radio', { name: 'TRAY of 10' }));
    await enter(user, '2');
    expect(screen.getByTestId('quantity-display')).toHaveTextContent('2');
    expect(screen.getByTestId('base-preview')).toHaveTextContent('= 20 pcs');
    await user.click(screen.getByRole('button', { name: /Save batch/ }));
    expect(await screen.findByTestId('batch-saved')).toHaveTextContent('PB-000123 · 2 TRAY of 10 Dough ball · Upper Kitchen');
    expect(body).toEqual({ item_id: 'item-dough', pack_variant_id: 'pv-tray10', quantity: '2' });
    expect(keyOf(api, 0)).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  });

  it('a network error keeps the key and offers Retry (same key); a change makes a new key', async () => {
    let posts = 0;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/locations': () => json(LOCATIONS),
        'POST /api/inventory/batches': () => {
          posts += 1;
          if (posts === 1) throw new TypeError('offline');
          if (posts === 2) return apiError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY');
          return json(batchRow(), 201);
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(KITCHEN_RECORDER, '/stock/batches');
    await user.click(await screen.findByRole('button', { name: /Dough ball/ }));
    await enter(user, '20');
    await user.click(screen.getByRole('button', { name: /Save batch/ }));
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText(/Only the Owner or Manager can record a batch of this item/)).toBeInTheDocument();
    expect(keyOf(api, 1)).toBe(keyOf(api, 0));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await enter(user, '5');
    await user.click(screen.getByRole('button', { name: /Save batch/ }));
    await screen.findByTestId('batch-saved');
    expect(keyOf(api, 2)).not.toBe(keyOf(api, 0));
  });

  it('Owner: the kitchen chip (remembered), location_id in the body; success → Send to department opens the transfer dialog filled', async () => {
    let body: BatchBody | undefined;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/locations': () => json(LOCATIONS),
        'GET /api/inventory/items/item-dough': () => json(ITEMS[0]),
        'GET /api/inventory/stock/balances': () => json([]),
        'POST /api/inventory/batches': ({ body: sent }) => {
          body = sent as BatchBody;
          return json(batchRow({ recorded_by: { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' }, location: { id: 'loc-pizza', name: 'Pizza' } }), 201);
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(fakeUser('OWNER'), '/stock/batches');
    const chip = await screen.findByRole('combobox', { name: 'Kitchen' });
    expect(within(chip).getAllByRole('option').map(option => option.textContent)).toEqual(['Upper Kitchen', 'Pizza']);
    await user.selectOptions(chip, 'loc-pizza');
    expect(localStorage.getItem('itp-batch-kitchen')).toBe('loc-pizza');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/batch-items').at(-1)!.url.searchParams.get('location_id')).toBe('loc-pizza'));
    await user.click(await screen.findByRole('button', { name: /Dough ball/ }));
    await enter(user, '20');
    await user.type(screen.getByRole('textbox', { name: /Note/ }), 'Morning');
    await user.click(screen.getByRole('button', { name: /Save batch/ }));
    await screen.findByTestId('batch-saved');
    expect(body).toEqual({ location_id: 'loc-pizza', item_id: 'item-dough', quantity: '20', note: 'Morning' });
    await user.click(screen.getByRole('button', { name: /Send to department/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Send transfer' });
    expect(within(dialog).getByLabelText('From (source)')).toHaveValue('loc-pizza');
    expect(within(dialog).getByRole('combobox', { name: 'Item' })).toHaveValue('Dough ball · WIP-001');
    expect(within(dialog).getByLabelText(/Quantity/)).toHaveValue('20.000000');
  });

  it('no Send to department without transfer.send; a viewer (no record) sees only the list', async () => {
    stubApi(rcpRoutes({ 'GET /api/inventory/locations': () => json(LOCATIONS), 'POST /api/inventory/batches': () => json(batchRow(), 201) }));
    const user = userEvent.setup();
    const recorder = renderRcp(fakeUser('KITCHEN', { permissions: ['item.view', 'location.view', 'production.batch.view', 'production.batch.record'] }), '/stock/batches');
    await user.click(await screen.findByRole('button', { name: /Dough ball/ }));
    await enter(user, '20');
    await user.click(screen.getByRole('button', { name: /Save batch/ }));
    await screen.findByTestId('batch-saved');
    expect(screen.queryByRole('button', { name: /Send to department/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /New batch/ }));
    expect(await screen.findByRole('group', { name: 'Prepared items' })).toBeInTheDocument();
    recorder.unmount();

    renderRcp(fakeUser('KITCHEN'), '/stock/batches');
    expect(await screen.findByTestId('batch-PB-000123')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Prepared items' })).not.toBeInTheDocument();
  });

  it("today's list: Reverse only when can_reverse; the reason dialog; REVERSAL_WOULD_GO_NEGATIVE; a success marks the batch reversed", async () => {
    let reverses = 0;
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/locations': () => json(LOCATIONS),
        'GET /api/inventory/batches': () =>
          json([batchRow(), batchRow({ id: 'b2', batch_number: 'PB-000122', can_reverse: false, recorded_by: { id: 'user-manager', name: 'Bilal Khan', role: 'MANAGER' } })]),
        'POST /api/inventory/batches/b1/reverse': () => {
          reverses += 1;
          if (reverses === 1) return apiError(409, 'REVERSAL_WOULD_GO_NEGATIVE');
          return json(batchRow({ id: 'r1', batch_number: 'PB-000124', kind: 'REVERSAL', reason: 'Typed 20, made 10', reversal_of: { id: 'b1', batch_number: 'PB-000123' }, can_reverse: false, created_at: T1 }), 201);
        },
      }),
    );
    const user = userEvent.setup();
    renderRcp(KITCHEN_RECORDER, '/stock/batches');
    const row = await screen.findByTestId('batch-PB-000123');
    expect(within(screen.getByTestId('batch-PB-000122')).queryByRole('button', { name: /Reverse/ })).not.toBeInTheDocument();
    const today = api.calls('GET', '/api/inventory/batches')[0]!.url.searchParams;
    expect(today.get('date_from')).toBe(today.get('date_to'));
    expect(today.has('location_id')).toBe(false);
    await user.click(within(row).getByRole('button', { name: 'Reverse PB-000123' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reverse PB-000123' });
    await user.click(within(dialog).getByRole('button', { name: 'Reverse' }));
    expect(await within(dialog).findByText(/Reason is required/)).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox'), 'Typed 20, made 10');
    await user.click(within(dialog).getByRole('button', { name: 'Reverse' }));
    expect(await within(dialog).findByText(/Not enough left here to take this batch back. Record the correct batch first, then reverse this one./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Reverse' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('batch-PB-000123')).toHaveTextContent('Reversed by PB-000124');
    expect(screen.getByTestId('batch-PB-000124')).toHaveTextContent('Reversal of PB-000123');
    expect(api.calls('POST', '/api/inventory/batches/b1/reverse')[1]!.body).toEqual({ reason: 'Typed 20, made 10' });
    expect(keyOf(api, 1)).toBe(keyOf(api, 0));
  });

  it('Owner / Manager filter by dates and item; the day-passed and Owner/Manager-only refusals read plainly', async () => {
    const api = stubApi(
      rcpRoutes({
        'GET /api/inventory/locations': () => json(LOCATIONS),
        'POST /api/inventory/batches/b1/reverse': () => apiError(403, 'BATCH_REVERSAL_DAY_PASSED'),
      }),
    );
    const user = userEvent.setup();
    renderRcp(userWith(['item.view', 'location.view', 'production.batch.view', 'production.batch.record'], 'MANAGER'), '/stock/batches');
    await screen.findByTestId('batch-PB-000123');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    await waitFor(() => expect(api.calls('GET', '/api/inventory/batches').at(-1)!.url.searchParams.get('date_from')).toBe('2026-12-01'));
    expect(api.calls('GET', '/api/inventory/batches').at(-1)!.url.searchParams.get('location_id')).toBe('loc-upper-kitchen');
    await user.click(await screen.findByRole('button', { name: 'Reverse PB-000123' }));
    await user.type(screen.getByRole('textbox'), 'Wrong day');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reverse' }));
    expect(await screen.findByText(/Only the Owner or Manager can take it back now/)).toBeInTheDocument();
  });

  it('the ledger link (contract 20) opens that kitchen and that day, with the batch marked', async () => {
    const api = stubApi(rcpRoutes({ 'GET /api/inventory/locations': () => json(LOCATIONS), 'GET /api/inventory/batches': () => json([batchRow({ location: { id: 'loc-pizza', name: 'Pizza' } })]) }));
    renderRcp(fakeUser('OWNER'), '/stock/batches?kitchen=loc-pizza&date=2026-12-10&batch=PB-000123');
    const row = await screen.findByTestId('batch-PB-000123');
    expect(row).toHaveAttribute('aria-current', 'true');
    const query = api.calls('GET', '/api/inventory/batches').at(-1)!.url.searchParams;
    expect([query.get('location_id'), query.get('date_from'), query.get('date_to')]).toEqual(['loc-pizza', '2026-12-10', '2026-12-10']);
  });
});
