import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import { checkShelfLife, shelfLifeText } from '../../shelf-life';
import type { Item } from '../../types';
import { ItemForm } from '../ItemForm';

vi.mock('../../../catalog-settings/categories/api');

/* Mahir 5.6 shelf life on the item form (docs/engineering/mahir-5.6-expiry-label-contract.md 1.2, 4, 5). */

const T = '2026-12-18T00:00:00Z';
const rice: Item = {
  id: 'i-1', item_code: 'ITM-000001', item_name: 'Biryani rice', primary_item_type: 'WIP_SEMI_FINISHED', base_uom: 'KG', brand: 'Generic / No Brand',
  branch_id: 'branch-main', active: true, created_at: T, updated_at: T, shelf_life_value: 8, shelf_life_unit: 'HOURS',
};

function renderForm(item: Item | undefined, canEditLevels: boolean) {
  const onSubmit = vi.fn();
  render(
    <ItemForm
      mode={item ? 'edit' : 'create'}
      initialValues={item}
      savedItem={item}
      submitting={false}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      canEditLevels={canEditLevels}
    />,
  );
  return onSubmit;
}

async function openTab() {
  await userEvent.click(screen.getByRole('tab', { name: 'Qeemat aur levels' }));
}

beforeEach(() => {
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([]);
});

describe('shelf-life rules (3.1 ranges, both or neither)', () => {
  it('accepts 1 … 720 hours and 1 … 365 days, none = null + null; refuses the rest', () => {
    expect(checkShelfLife({ value: '', unit: '' })).toEqual({ body: { shelf_life_value: null, shelf_life_unit: null } });
    expect(checkShelfLife({ value: '720', unit: 'HOURS' })).toEqual({ body: { shelf_life_value: 720, shelf_life_unit: 'HOURS' } });
    expect(checkShelfLife({ value: '365', unit: 'DAYS' })).toEqual({ body: { shelf_life_value: 365, shelf_life_unit: 'DAYS' } });
    for (const bad of [
      { value: '721', unit: 'HOURS' }, { value: '366', unit: 'DAYS' }, { value: '0', unit: 'DAYS' }, { value: '1.5', unit: 'HOURS' },
      { value: '8', unit: '' }, { value: '', unit: 'DAYS' },
    ] as const) expect(checkShelfLife(bad)).toHaveProperty('error');
  });
  it('text: "8 ghante", "2 din", "—"', () => {
    expect(shelfLifeText(8, 'HOURS')).toBe('8 ghante');
    expect(shelfLifeText(2, 'DAYS')).toBe('2 din');
    expect(shelfLifeText(null, null)).toBe('—');
  });
});

describe('Item form shelf life', () => {
  it('shows the saved shelf life; an unchanged save sends neither key', async () => {
    const onSubmit = renderForm(rice, true);
    await openTab();
    expect(screen.getByLabelText('Shelf life')).toHaveValue('8');
    expect(screen.getByLabelText('Unit')).toHaveValue('HOURS');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('shelf_life_value');
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('shelf_life_unit');
  });

  it('a change sends both keys; clearing sends null + null', async () => {
    const onSubmit = renderForm(rice, true);
    await openTab();
    await userEvent.clear(screen.getByLabelText('Shelf life'));
    await userEvent.type(screen.getByLabelText('Shelf life'), '2');
    await userEvent.selectOptions(screen.getByLabelText('Unit'), 'DAYS');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ shelf_life_value: 2, shelf_life_unit: 'DAYS' });

    await userEvent.clear(screen.getByLabelText('Shelf life'));
    await userEvent.selectOptions(screen.getByLabelText('Unit'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ shelf_life_value: null, shelf_life_unit: null });
  });

  it('out of range or one without the other: no save, the error shows on the tab', async () => {
    const onSubmit = renderForm(rice, true);
    await openTab();
    await userEvent.clear(screen.getByLabelText('Shelf life'));
    await userEvent.type(screen.getByLabelText('Shelf life'), '721');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('A whole number from 1 to 720 ghante.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Unit'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Choose Ghante or Din.')).toBeInTheDocument();
  });

  it('without item.edit: no shelf-life fields, the text only, and no keys sent', async () => {
    const onSubmit = renderForm(rice, false);
    await openTab();
    expect(screen.queryByLabelText('Shelf life')).not.toBeInTheDocument();
    expect(screen.getByTestId('shelf-life-text')).toHaveTextContent('Shelf life: 8 ghante');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSubmit.mock.calls[0]![0]).not.toHaveProperty('shelf_life_value');
  });

  it('"—" for an item without shelf life (viewer)', async () => {
    renderForm({ ...rice, shelf_life_value: null, shelf_life_unit: null }, false);
    await openTab();
    expect(screen.getByTestId('shelf-life-text')).toHaveTextContent('Shelf life: —');
  });

  it('a server error on shelf_life_value opens the tab with it', () => {
    const props = { mode: 'edit' as const, initialValues: rice, savedItem: rice, submitting: false, canEditLevels: true, onSubmit: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<ItemForm {...props} />);
    rerender(<ItemForm {...props} serverError="Please fix the highlighted fields." serverFieldErrors={{ shelf_life_value: 'Too long' } as never} />);
    expect(screen.getByRole('tab', { name: /Qeemat aur levels/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Too long')).toBeInTheDocument();
  });
});
