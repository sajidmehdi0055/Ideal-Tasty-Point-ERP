import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { CurrentUser } from '../../../lib/auth-types';
import { TestAuthProvider, userWith } from '../../../test/auth';
import { CatalogSettingsPage } from '../CatalogSettingsPage';
import { apiError, json, stubApi } from './fetch-routes';

/* Mahir 5.6 Catalog Settings → Labels (docs/engineering/mahir-5.6-expiry-label-contract.md 5, D-1; PKQ-112 default OFF). */

const OFF = { expiry_label_enabled: false, updated_at: null, updated_by: null };
const ON = { expiry_label_enabled: true, updated_at: '2026-12-19T05:30:00.000Z', updated_by: { id: 'u1', name: 'Imran' } };

function renderAs(user: CurrentUser) {
  render(
    <TestAuthProvider user={user}>
      <MemoryRouter initialEntries={[{ pathname: '/catalog-settings', state: { tab: 'labels' } }]}>
        <CatalogSettingsPage />
      </MemoryRouter>
    </TestAuthProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Catalog Settings → Labels', () => {
  it('item.edit: the switch shows OFF by default and saves ON with PATCH', async () => {
    const api = stubApi({ 'GET /api/inventory/settings': () => json(OFF), 'PATCH /api/inventory/settings': () => json(ON) });
    renderAs(userWith(['item.edit']));
    const toggle = await screen.findByRole('switch', { name: /Expiry label print/ });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(api.calls('PATCH', '/api/inventory/settings')[0]!.body).toEqual({ expiry_label_enabled: true });
    expect(screen.getByText(/Last changed .* by Imran/)).toBeInTheDocument();
  });

  it('a refused save shows the error and keeps the old value', async () => {
    stubApi({ 'GET /api/inventory/settings': () => json(OFF), 'PATCH /api/inventory/settings': () => apiError(403, 'FORBIDDEN') });
    renderAs(userWith(['item.edit']));
    const toggle = await screen.findByRole('switch', { name: /Expiry label print/ });
    await userEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission/i);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('a load error shows Retry', async () => {
    stubApi({ 'GET /api/inventory/settings': () => apiError(500, 'INTERNAL', 'Server down') });
    renderAs(userWith(['item.edit']));
    expect(await screen.findByText("Couldn't load label settings")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeInTheDocument();
  });

  it('without item.edit there is no Labels tab', () => {
    stubApi({});
    renderAs(userWith(['brand.view', 'production.batch.view']));
    expect(screen.queryByRole('tab', { name: 'Labels' })).not.toBeInTheDocument();
  });
});
