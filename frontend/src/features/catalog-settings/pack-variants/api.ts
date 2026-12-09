import { apiClient } from '../../../lib/api-client';
import type { PackVariant, PackVariantInput, PackVariantPatch } from './types';

const BASE_PATH = '/api/inventory/pack-variants';

export function listPackVariants(): Promise<PackVariant[]> {
  return apiClient.get<PackVariant[]>(BASE_PATH);
}

export function createPackVariant(input: PackVariantInput): Promise<PackVariant> {
  return apiClient.post<PackVariant>(BASE_PATH, input);
}

export function updatePackVariant(id: string, patch: PackVariantPatch): Promise<PackVariant> {
  return apiClient.patch<PackVariant>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}
