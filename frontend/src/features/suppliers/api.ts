import { apiClient } from '../../lib/api-client';
import type { Supplier, SupplierInput, SupplierPatch } from './types';

const BASE_PATH = '/api/inventory/suppliers';

export function listSuppliers(): Promise<Supplier[]> {
  return apiClient.get<Supplier[]>(BASE_PATH);
}

export function createSupplier(input: SupplierInput): Promise<Supplier> {
  return apiClient.post<Supplier>(BASE_PATH, input);
}

export function updateSupplier(id: string, patch: SupplierPatch): Promise<Supplier> {
  return apiClient.patch<Supplier>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}
