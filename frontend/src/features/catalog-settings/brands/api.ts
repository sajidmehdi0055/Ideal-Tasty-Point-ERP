import { apiClient } from '../../../lib/api-client';
import { getMaster, patchMaster } from '../../../lib/master-data';
import type { Brand, BrandInput, BrandPatch } from './types';

const BASE_PATH = '/api/inventory/brands';

export function listBrands(): Promise<Brand[]> {
  // Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts).
  return getMaster<Brand[]>('brands');
}

export function createBrand(input: BrandInput): Promise<Brand> {
  return apiClient.post<Brand>(BASE_PATH, input).then(saved => {
    patchMaster('brands', saved);
    return saved;
  });
}

export function updateBrand(id: string, patch: BrandPatch): Promise<Brand> {
  return apiClient.patch<Brand>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch).then(saved => {
    patchMaster('brands', saved);
    return saved;
  });
}
