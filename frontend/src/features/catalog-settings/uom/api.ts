import { apiClient } from '../../../lib/api-client';
import { getMaster, patchMaster } from '../../../lib/master-data';
import type { Uom, UomInput } from './types';

const BASE_PATH = '/api/inventory/uoms';

export function listUoms(): Promise<Uom[]> {
  // Session-cached, revalidated with its ETag on every read (ADR-0021 D, lib/master-data.ts).
  return getMaster<Uom[]>('uoms');
}

export function createUom(input: UomInput): Promise<Uom> {
  return apiClient.post<Uom>(BASE_PATH, input).then(saved => {
    patchMaster('uoms', saved);
    return saved;
  });
}

export function updateUom(id: string, patch: Partial<UomInput> & { active?: boolean }): Promise<Uom> {
  return apiClient.patch<Uom>(`${BASE_PATH}/${id}`, patch).then(saved => {
    patchMaster('uoms', saved);
    return saved;
  });
}
