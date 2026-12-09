import { apiClient } from '../../lib/api-client';
import type { CommitRequest, ImportBatch, ImportPreview, PreviewRequest } from './types';

/** Data import (Owner only, `data.import`) — docs/engineering/import-contract.md. */
const BASE_PATH = '/api/admin/imports';

export function previewImport(input: PreviewRequest): Promise<ImportPreview> {
  return apiClient.post<ImportPreview>(`${BASE_PATH}/preview`, input);
}

export function commitImport(input: CommitRequest): Promise<ImportBatch> {
  return apiClient.post<ImportBatch>(`${BASE_PATH}/commit`, input);
}
