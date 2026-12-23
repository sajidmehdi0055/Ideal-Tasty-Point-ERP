import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CompareRolesPage } from '../CompareRolesPage';
import type { PermissionMatrix } from '../types';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { DELIVERY, errorResponse, jsonResponse, roleMatrix, stubServer } from './roles-server';

/* Mahir 7.1: what "Compare all roles" adds to the matrix (the matrix itself: RolesPermissionsPage.test.tsx). */

beforeEach(() => stubMatchMedia({ wide: true, hover: true }));
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const box = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
async function renderPage() {
  renderWithAuth(<CompareRolesPage />, { route: '/admin/permissions/compare' });
  await screen.findByRole('table', { name: 'Permissions by role' });
}

it('shows custom roles as read-only columns', async () => {
  stubServer({ 'GET /api/permissions': () => jsonResponse(roleMatrix()) });
  await renderPage();
  expect(screen.getByRole('columnheader', { name: 'Delivery Cashier' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: 'Old Role (switched off)' })).toBeInTheDocument();
  const hand = 'Hand delivery orders to a rider (and give him change from my shift) — Delivery Cashier';
  expect(box(hand)).toBeChecked();
  expect(box(hand)).toBeDisabled();
  expect(box('Create items — Delivery Cashier')).not.toBeChecked();
  expect(box('Create items — Delivery Cashier')).toBeDisabled();
  expect(screen.getByRole('link', { name: /Roles & permissions/ })).toHaveAttribute('href', '/admin/permissions');
});

it('sends each role the revision this screen was opened on, also after another role was saved; a conflict keeps the ticks', async () => {
  // Someone else changed the Store Keeper meanwhile: the answer to the Manager's save already shows it.
  const later: PermissionMatrix = roleMatrix([DELIVERY]);
  later.role_list = later.role_list!.map(entry => ({ ...entry, revision: `${entry.revision}-2` }));
  later.roles.STORE_KEEPER = [];
  const server = stubServer({
    'GET /api/permissions': () => jsonResponse(roleMatrix([DELIVERY])),
    'PUT /api/permissions/roles/MANAGER': () => jsonResponse(later),
    'PUT /api/permissions/roles/STORE_KEEPER': () => errorResponse(409, 'ROLE_CHANGED'),
  });
  await renderPage();
  await userEvent.click(box('Create items — Manager'));
  await userEvent.click(box('Create items — Store Keeper'));
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save the Store Keeper permissions: Someone else changed this role in the meantime");
  expect(server.bodyOf('PUT', '/api/permissions/roles/MANAGER').revision).toBe('rev-MANAGER');
  expect(server.bodyOf('PUT', '/api/permissions/roles/STORE_KEEPER').revision).toBe('rev-STORE_KEEPER');
  expect(box('Create items — Store Keeper')).toBeChecked();
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Load it again' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  await screen.findByRole('table', { name: 'Permissions by role' });
  expect(box('Create items — Store Keeper')).not.toBeChecked();
});
