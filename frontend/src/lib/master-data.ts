import { apiClient, getSessionEpoch } from './api-client';

/**
 * Browser cache for master data (ADR-0021 D-01.3, audit slice D): units,
 * brands, locations, suppliers and the permission matrix are kept for the
 * signed-in session. Every read revalidates with the stored ETag — the server
 * answers `304 Not Modified` (no body) while the copy is current, so a change
 * made elsewhere is seen at the next screen open — and screens that open at
 * the same time share one request. A save on this device patches the copy in
 * place (`patchMaster`). Sign-out drops everything.
 */
export const MASTER_PATHS = {
  uoms: '/api/inventory/uoms',
  brands: '/api/inventory/brands',
  locations: '/api/inventory/locations',
  suppliers: '/api/inventory/suppliers',
  permissions: '/api/permissions',
} as const;
export type MasterKind = keyof typeof MASTER_PATHS;

interface Entry {
  epoch: number;
  data: unknown;
  etag: string | null;
}

const entries = new Map<MasterKind, Entry>();
const inFlight = new Map<MasterKind, Promise<unknown>>();

function current(kind: MasterKind): Entry | undefined {
  const entry = entries.get(kind);
  if (entry && entry.epoch !== getSessionEpoch()) {
    entries.delete(kind);
    return undefined;
  }
  return entry;
}

/** The master list, revalidated with the server (one request, usually a 304). */
export function getMaster<T>(kind: MasterKind): Promise<T> {
  const running = inFlight.get(kind);
  if (running) return running as Promise<T>;
  const epoch = getSessionEpoch();
  const held = current(kind);
  const request = apiClient
    .getConditional<T>(MASTER_PATHS[kind], held?.etag ?? null)
    .then(({ data, headers, status }) => {
      if (status === 304 && held) return held.data as T;
      if (epoch === getSessionEpoch()) entries.set(kind, { epoch, data, etag: headers.get('ETag') });
      return data;
    })
    .finally(() => inFlight.delete(kind));
  inFlight.set(kind, request);
  return request;
}

/**
 * A save made here (the server's answer) replaces or adds its row in the
 * held copy, so the next screen shows it even before revalidating. The ETag
 * is dropped: the server's list has changed.
 */
export function patchMaster<T extends { id: string }>(kind: MasterKind, saved: T): void {
  const held = current(kind);
  if (!held || !Array.isArray(held.data)) return;
  const rows = held.data as T[];
  const index = rows.findIndex(row => row.id === saved.id);
  const next = index === -1 ? [...rows, saved] : rows.map(row => (row.id === saved.id ? saved : row));
  entries.set(kind, { ...held, data: next, etag: null });
}

/** Forget one kind (e.g. after a save whose answer is not a row of the list) or everything. */
export function forgetMaster(kind?: MasterKind): void {
  if (kind) entries.delete(kind);
  else entries.clear();
}
