import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CategoriesPanel } from '../CategoriesPanel';
import type { ItemCategory } from '../types';
import { apiError, json, stubApi, type RouteHandler } from '../../__tests__/fetch-routes';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';

/* Catalog Settings → Categories (Mahir 4.1 F-3, contract 5.1): only fetch is stubbed. */

const T = '2026-12-18T05:00:00.000Z';
const category = (id: string, name: string, itemCount: number, active = true): ItemCategory => ({
  id,
  name,
  active,
  item_count: itemCount,
  created_at: T,
  updated_at: T,
});
const DAIRY = category('c-1', 'Dairy', 4);
const SPICES = category('c-2', 'Spices', 12);
const OLD = category('c-3', 'Old group', 2, false);

let routes: Record<string, RouteHandler>;
let api: ReturnType<typeof stubApi>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/inventory/item-categories': () => json([SPICES, OLD, DAIRY]) };
  api = stubApi(routes);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function renderPanel(canManage = true) {
  renderWithAuth(<CategoriesPanel canManage={canManage} />);
  return screen.findByRole('table', { name: 'Categories' });
}

const rows = () =>
  within(screen.getByRole('table', { name: 'Categories' }))
    .getAllByRole('row')
    .slice(1)
    .map(row => within(row).getAllByRole('cell').slice(0, 2).map(cell => cell.textContent));

describe('Categories panel', () => {
  it('shows loading, then active categories by name with their item counts; Show inactive adds the rest', async () => {
    renderWithAuth(<CategoriesPanel canManage />);
    expect(screen.getByText('Loading categories…')).toBeInTheDocument();
    await screen.findByRole('table', { name: 'Categories' });
    expect(rows()).toEqual([
      ['Dairy', '4'],
      ['Spices', '12'],
    ]);
    expect(screen.getByText('3 categories · 1 inactive hidden · this branch only')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Show inactive'));
    expect(rows().map(([name]) => name)).toEqual(['Dairy', 'Old group', 'Spices']);
  });

  it('shows the empty state with New category', async () => {
    routes['GET /api/inventory/item-categories'] = () => json([]);
    renderWithAuth(<CategoriesPanel canManage />);
    expect(await screen.findByText('No categories yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New category' })).toHaveLength(2);
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/inventory/item-categories'] = () => apiError(500, 'INTERNAL_ERROR', 'Server down');
    renderWithAuth(<CategoriesPanel canManage />);
    expect(await screen.findByText('Server down')).toBeInTheDocument();
    routes['GET /api/inventory/item-categories'] = () => json([DAIRY]);
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('table', { name: 'Categories' })).toBeInTheDocument();
  });

  it('without item.edit: no New category and no row actions', async () => {
    await renderPanel(false);
    expect(screen.queryByRole('button', { name: 'New category' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Dairy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
  });

  it('creates a category; a taken name is shown on the field', async () => {
    let attempt = 0;
    routes['POST /api/inventory/item-categories'] = ({ body }) => {
      attempt += 1;
      if (attempt === 1) return apiError(409, 'DUPLICATE_ITEM_CATEGORY_NAME', 'taken', { existing_id: 'c-1' });
      return json({ ...category('c-9', (body as { name: string }).name, 0) }, 201);
    };
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'New category' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    await userEvent.type(within(dialog).getByLabelText(/Name/), ' dairy ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));
    expect(await within(dialog).findByText('A category with this name already exists in this branch.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/item-categories')[0]!.body).toEqual({ name: 'dairy' });

    await userEvent.clear(within(dialog).getByLabelText(/Name/));
    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Bakery');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create category' }));
    expect(await screen.findByText('Category created')).toBeInTheDocument();
    expect(rows().map(([name]) => name)).toEqual(['Bakery', 'Dairy', 'Spices']);
  });

  it('renames a category (only the changed field is sent) and deactivates one', async () => {
    routes['PATCH /api/inventory/item-categories/c-1'] = ({ body }) => json({ ...DAIRY, ...(body as object) });
    routes['PATCH /api/inventory/item-categories/c-2'] = ({ body }) => json({ ...SPICES, ...(body as object) });
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Dairy' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit category' });
    await userEvent.clear(within(dialog).getByLabelText(/Name/));
    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Dairy & eggs');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Category updated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/item-categories/c-1')[0]!.body).toEqual({ name: 'Dairy & eggs' });

    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Spices' }));
    expect(await screen.findByText('Category deactivated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/item-categories/c-2')[0]!.body).toEqual({ active: false });
    expect(rows().map(([name]) => name)).toEqual(['Dairy & eggs']);
  });
});
