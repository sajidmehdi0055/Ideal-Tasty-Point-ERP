import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrandsPanel } from '../BrandsPanel';
import type { Brand } from '../types';
import { apiError, json, stubApi, type RouteHandler } from '../../__tests__/fetch-routes';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';

/* Catalog Settings → Brands (2A) against backend/README "Brand Master": only fetch is stubbed. */

const T = '2026-12-01T05:00:00.000Z';
const brand = (id: string, name: string, active = true): Brand => ({ id, name, active, created_at: T, updated_at: T });
const GENERIC = brand('b-0', 'Generic / No Brand');
const DALDA = brand('b-1', 'Dalda');
const SHAN = brand('b-2', 'Shan');
const OLD = brand('b-3', 'Old Mills', false);

let routes: Record<string, RouteHandler>;
let api: ReturnType<typeof stubApi>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = { 'GET /api/inventory/brands': () => json([SHAN, OLD, GENERIC, DALDA]) };
  api = stubApi(routes);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function renderPanel(canManage = true) {
  renderWithAuth(<BrandsPanel canManage={canManage} />);
  return screen.findByRole('table', { name: 'Brands' });
}

const rowNames = () =>
  within(screen.getByRole('table', { name: 'Brands' }))
    .getAllByRole('row')
    .slice(1)
    .map(row => within(row).getAllByRole('cell')[0]?.textContent);

describe('Brands — list', () => {
  it('lists active brands by name; "Show inactive" adds the inactive ones; search narrows by name', async () => {
    await renderPanel();
    expect(rowNames()).toEqual(['Dalda', 'Generic / No Brand', 'Shan']);
    expect(screen.getByText('3 brands')).toBeInTheDocument();
    expect(screen.getByText('4 brands · 1 inactive hidden · shared by every branch')).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('Show inactive'));
    expect(rowNames()).toEqual(['Dalda', 'Generic / No Brand', 'Old Mills', 'Shan']);

    await userEvent.type(screen.getByLabelText('Search brands by name'), 'sha');
    expect(rowNames()).toEqual(['Shan']);
    expect(screen.getByText('1 of 4 brands')).toBeInTheDocument();
  });

  it('without brand.manage: no New brand and no row actions', async () => {
    await renderPanel(false);
    expect(screen.queryByRole('button', { name: 'New brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /actions/i })).not.toBeInTheDocument();
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/inventory/brands'] = () => apiError(403, 'FORBIDDEN');
    renderWithAuth(<BrandsPanel canManage />);
    expect(await screen.findByText(/you don't have permission for this/i)).toBeInTheDocument();
    routes['GET /api/inventory/brands'] = () => json([DALDA]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Brands' })).toBeInTheDocument();
  });

  it('shows the empty state with New brand when there are no brands', async () => {
    routes['GET /api/inventory/brands'] = () => json([]);
    renderWithAuth(<BrandsPanel canManage />);
    expect(await screen.findByText('No brands yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New brand' })).toHaveLength(2);
  });
});

describe('Brands — create and edit', () => {
  it('creates a brand with the trimmed name, shows a toast and adds the row without a reload', async () => {
    routes['POST /api/inventory/brands'] = ({ body }) => json({ ...brand('b-9', (body as { name: string }).name) }, 201);
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'New brand' }));
    const dialog = screen.getByRole('dialog', { name: 'New brand' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create brand' }));
    expect(within(dialog).getByText('Required')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/brands')).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText(/name/i), '  Mehran  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create brand' }));

    expect(await screen.findByText('Brand created')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/brands')[0]?.body).toEqual({ name: 'Mehran' });
    expect(await screen.findByText('Mehran')).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/brands')).toHaveLength(1);
  });

  it('maps 409 DUPLICATE_BRAND_NAME to the Name field and keeps the dialog open', async () => {
    routes['POST /api/inventory/brands'] = () => apiError(409, 'DUPLICATE_BRAND_NAME');
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'New brand' }));
    const dialog = screen.getByRole('dialog', { name: 'New brand' });
    await userEvent.type(within(dialog).getByLabelText(/name/i), 'dalda');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create brand' }));
    expect(await within(dialog).findByText('A brand with this name already exists.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/name/i)).toHaveAttribute('aria-invalid', 'true');
  });

  it('ADR-0016 D-01: the name is read-only when editing, with the reason; only Active is sent', async () => {
    routes['PATCH /api/inventory/brands/b-1'] = ({ body }) => json({ ...DALDA, ...(body as object) });
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Dalda' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit brand' });
    const name = within(dialog).getByLabelText(/name/i);
    expect(name).toHaveValue('Dalda');
    expect(name).toHaveAttribute('readonly');
    expect(name).toBeDisabled();
    expect(
      within(dialog).getByText(
        'Brand names cannot be changed after creation (they appear in reports). To correct a spelling, create the right brand and deactivate this one.',
      ),
    ).toBeInTheDocument();
    await userEvent.type(name, ' Cooking');
    expect(name).toHaveValue('Dalda');
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Brand updated')).toBeInTheDocument();
    const body = api.calls('PATCH', '/api/inventory/brands/b-1')[0]?.body;
    expect(body).toEqual({ active: false });
    expect(body).not.toHaveProperty('name');
    expect(screen.getByText('Active → Inactive')).toBeInTheDocument();
  });

  it('maps 409 BRAND_NAME_LOCKED to the same explanation', async () => {
    routes['PATCH /api/inventory/brands/b-2'] = () => apiError(409, 'BRAND_NAME_LOCKED');
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Shan' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit brand' });
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Brand names cannot be changed after creation (they appear in reports). To correct a spelling, create the right brand and deactivate this one. (409 · BRAND_NAME_LOCKED)',
    );
  });

  it('edit without changes closes without a request', async () => {
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Shan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/brands/b-2')).toHaveLength(0);
  });

  it('maps 404 BRAND_NOT_FOUND to a dialog message', async () => {
    routes['PATCH /api/inventory/brands/b-2'] = () => apiError(404, 'BRAND_NOT_FOUND');
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Shan' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit brand' });
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This brand no longer exists.');
  });
});

describe('Brands — activate / deactivate', () => {
  it('Deactivate sends { active: false }, shows a toast and reloads', async () => {
    routes['PATCH /api/inventory/brands/b-2'] = () => json({ ...SHAN, active: false });
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Shan' }));
    expect(await screen.findByText('Brand deactivated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/brands/b-2')[0]?.body).toEqual({ active: false });
  });

  it('Activate on an inactive brand sends { active: true }; a failure stays visible above the list', async () => {
    routes['PATCH /api/inventory/brands/b-3'] = () => apiError(403, 'FORBIDDEN');
    await renderPanel();
    await userEvent.click(screen.getByLabelText('Show inactive'));
    await userEvent.click(screen.getByRole('button', { name: 'Activate Old Mills' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't activate Old Mills: You don't have permission for this.");
    expect(api.calls('PATCH', '/api/inventory/brands/b-3')[0]?.body).toEqual({ active: true });
  });
});
