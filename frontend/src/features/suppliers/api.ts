import { apiClient } from '../../lib/api-client';
import { getMaster, patchMaster } from '../../lib/master-data';
import type { Supplier, SupplierInput, SupplierPatch } from './types';

const BASE_PATH = '/api/inventory/suppliers';

export function listSuppliers(): Promise<Supplier[]> {
  // Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts).
  return getMaster<Supplier[]>('suppliers');
}

export function createSupplier(input: SupplierInput): Promise<Supplier> {
  return apiClient.post<Supplier>(BASE_PATH, input).then(saved => {
    patchMaster('suppliers', saved);
    return saved;
  });
}

export function updateSupplier(id: string, patch: SupplierPatch): Promise<Supplier> {
  return apiClient.patch<Supplier>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch).then(saved => {
    patchMaster('suppliers', saved);
    return saved;
  });
}
