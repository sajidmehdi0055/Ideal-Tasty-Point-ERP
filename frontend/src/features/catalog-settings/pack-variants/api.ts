import { apiClient } from '../../../lib/api-client';
import type { PackVariantInput, PackVariantPatch, PackVariantView } from './types';

const BASE_PATH = '/api/inventory/pack-variants';

export function listPackVariants(): Promise<PackVariantView[]> {
  return apiClient.get<PackVariantView[]>(BASE_PATH);
}

export function createPackVariant(input: PackVariantInput): Promise<PackVariantView> {
  return apiClient.post<PackVariantView>(BASE_PATH, input);
}

export function updatePackVariant(id: string, patch: PackVariantPatch): Promise<PackVariantView> {
  return apiClient.patch<PackVariantView>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}
