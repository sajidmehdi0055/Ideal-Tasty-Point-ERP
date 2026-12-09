import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ApiError, clearSession } from '../../../lib/api-client';
import { TestAuthProvider, fakeUser } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import * as itemsApi from '../api';
import { ItemListPage } from '../ItemListPage';
import { heldItemList, holdItemList, patchItemList } from '../list-store';
import type { Item } from '../types';

vi.mock('../api');

function item(id: string, name: string): Item {
  return {
    id,
    item_code: `ITM-00000${id}`,
    item_name: name,
    primary_item_type: 'RAW_MATERIAL',
    base_uom: 'kg',
    brand: 'Generic / No Brand',
    branch_id: 'branch-main',
    active: true,
    created_at: '2026-09-17T00:00:00Z',
    updated_at: '2026-09-17T00:00:00Z',
  };
}

/** ADR-0021 E: Item Master shared list store. */
describe('Item Master list store', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('a save replaces its row or joins in name order; sign-out drops the list', () => {
    holdItemList([item('1', 'Flour'), item('3', 'Sugar')], false);
    patchItemList({ ...item('3', 'Sugar'), active: false });
    patchItemList(item('2', 'Rice'));
    expect(heldItemList()?.items.map(entry => [entry.item_name, entry.active])).toEqual([
      ['Flour', true],
      ['Rice', true],
      ['Sugar', false],
    ]);
    clearSession();
    expect(heldItemList()).toBeNull();
  });

  it('on a capped list a new item past the last row is left out (the server would not list it)', () => {
    holdItemList([item('1', 'Flour'), item('2', 'Rice')], true);
    patchItemList(item('9', 'Zucchini'));
    expect(heldItemList()?.items.map(entry => entry.item_name)).toEqual(['Flour', 'Rice']);
  });

  it('All items shows the held list at once, then the server answer replaces it', async () => {
    stubMatchMedia({ wide: true, hover: true });
    holdItemList([item('1', 'Flour')], false);
    patchItemList(item('2', 'Rice (just saved)'));
    let answer: (value: { items: Item[]; truncated: boolean }) => void = () => undefined;
    vi.mocked(itemsApi.listItems).mockReturnValue(new Promise(resolve => (answer = resolve)));
    render(
      <TestAuthProvider user={fakeUser('OWNER')}>
        <MemoryRouter initialEntries={['/items']}>
          <ItemListPage />
        </MemoryRouter>
      </TestAuthProvider>,
    );
    expect(screen.getByText('Rice (just saved)')).toBeInTheDocument();
    expect(screen.queryByText(/loading items/i)).not.toBeInTheDocument();
    expect(itemsApi.listItems).toHaveBeenCalledTimes(1);
    answer({ items: [item('1', 'Flour'), item('2', 'Rice')], truncated: false });
    expect(await screen.findByText('Rice')).toBeInTheDocument();
    expect(screen.queryByText('Rice (just saved)')).not.toBeInTheDocument();
  });

  it.each([
    [401, 'SESSION_EXPIRED'],
    [403, 'FORBIDDEN'],
  ])('a %s while reading again behind the held list drops it from the screen and from the session', async (code, error) => {
    stubMatchMedia({ wide: true, hover: true });
    holdItemList([item('1', 'Flour (held)')], false);
    let fail: (reason: unknown) => void = () => undefined;
    vi.mocked(itemsApi.listItems).mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    render(
      <TestAuthProvider user={fakeUser('OWNER')}>
        <MemoryRouter initialEntries={['/items']}>
          <ItemListPage />
        </MemoryRouter>
      </TestAuthProvider>,
    );
    expect(screen.getByText('Flour (held)')).toBeInTheDocument();
    fail(new ApiError(code, error, 'No.'));
    await waitFor(() => expect(screen.queryByText('Flour (held)')).not.toBeInTheDocument());
    expect(heldItemList()).toBeNull();
  });
});
