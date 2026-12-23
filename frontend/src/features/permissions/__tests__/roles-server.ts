import { vi } from 'vitest';
import type { CustomRoleEntry, PermissionMatrix, RoleListEntry } from '../types';
import { ROLE_LABELS, type Role } from '../../../lib/auth-types';
import { ALL_CODES, defaultPermissions, PERMISSION_CATALOG } from '../../../test/permissions';
import { errorResponse, jsonResponse } from '../../../test/auth';

/** Test server for the Mahir 7.1 role endpoints: only `fetch` is stubbed. */

export const DELIVERY_ID = '11111111-1111-4111-8111-111111111111';
export const OLD_ID = '22222222-2222-4222-8222-222222222222';
/** Closed under the catalog's requirements. */
export const DELIVERY_CODES = [
  'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.shift.own', 'pos.payment.take', 'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive',
];

const BUILT_IN = ['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'] as const satisfies readonly Role[];

function builtIn(role: (typeof BUILT_IN)[number]): RoleListEntry {
  const permissions = defaultPermissions(role);
  return {
    key: role, kind: 'BUILT_IN', name: ROLE_LABELS[role], description: null, base_role: role, active: true, editable: role !== 'OWNER',
    permissions, permission_count: permissions.length, staff_active: 1, staff_inactive: 0, last_changed_at: null, last_changed_by_name: null,
    revision: `rev-${role}`,
  };
}

export const DELIVERY: CustomRoleEntry = {
  key: DELIVERY_ID, kind: 'CUSTOM', name: 'Delivery Cashier', description: "Delivery orders and riders' money", base_role: 'CASHIER', active: true,
  editable: true, permissions: DELIVERY_CODES, permission_count: DELIVERY_CODES.length, staff_active: 2, staff_inactive: 1,
  last_changed_at: '2026-12-22T05:00:00.000Z', last_changed_by_name: 'Imran Ahmed', revision: 'rev-delivery',
};
export const OLD: CustomRoleEntry = {
  ...DELIVERY, key: OLD_ID, name: 'Old Role', description: null, base_role: 'KITCHEN', active: false, permissions: ['item.view'], permission_count: 1,
  staff_active: 0, staff_inactive: 0, revision: 'rev-old',
};

export function roleMatrix(custom: CustomRoleEntry[] = [DELIVERY, OLD]): PermissionMatrix {
  return {
    catalog: PERMISSION_CATALOG,
    roles: {
      OWNER: ALL_CODES, MANAGER: defaultPermissions('MANAGER'), STORE_KEEPER: defaultPermissions('STORE_KEEPER'), KITCHEN: defaultPermissions('KITCHEN'),
      CASHIER: defaultPermissions('CASHIER'), ACCOUNTANT: defaultPermissions('ACCOUNTANT'), STATION: defaultPermissions('STATION'),
    },
    role_list: [...BUILT_IN.map(builtIn), ...custom],
  };
}

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

export function stubServer(routes: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const handler = routes[`${init?.method ?? 'GET'} ${String(input)}`];
    if (!handler) throw new Error(`Unexpected request ${init?.method ?? 'GET'} ${String(input)}`);
    return handler(init);
  });
  vi.stubGlobal('fetch', fetchMock);
  const calls = (method: string, url: string) =>
    fetchMock.mock.calls.filter(call => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === method && String(call[0]) === url);
  return {
    fetchMock,
    calls,
    bodyOf: (method: string, url: string, index = 0) => JSON.parse(String((calls(method, url)[index]![1] as RequestInit).body)) as Record<string, unknown>,
  };
}

export { errorResponse, jsonResponse };
