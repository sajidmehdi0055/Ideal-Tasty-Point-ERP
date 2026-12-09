import { apiClient } from '../../../lib/api-client';
import type { Brand, BrandInput, BrandPatch } from './types';

const BASE_PATH = '/api/inventory/brands';

export function listBrands(): Promise<Brand[]> {
  return apiClient.get<Brand[]>(BASE_PATH);
}

export function createBrand(input: BrandInput): Promise<Brand> {
  return apiClient.post<Brand>(BASE_PATH, input);
}

export function updateBrand(id: string, patch: BrandPatch): Promise<Brand> {
  return apiClient.patch<Brand>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}
