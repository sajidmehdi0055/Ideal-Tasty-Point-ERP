import { apiClient } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import type { OpenDraftCount, RepeatDraft, RepeatList, RepeatOrder, RepeatOrderChange, RepeatOrderCreate, RepeatOrderDetail, RepeatStatus } from './types';

/** Mahir 4.4 Part C API client (docs/engineering/mahir-4.4c-repeating-order-contract.md 4). Every read first makes today's drafts. */
const PATH = '/api/inventory/repeating-orders';
const id = (value: string) => encodeURIComponent(value);
const keyed = (key: string) => ({ headers: { 'Idempotency-Key': key } });

export function listRepeatingOrders(status: RepeatStatus): Promise<RepeatList> {
  return apiClient.get<RepeatList>(`${PATH}${queryString({ status })}`);
}

export function getOpenDraftCount(): Promise<OpenDraftCount> {
  return apiClient.get<OpenDraftCount>(`${PATH}/open-count`);
}

export function getRepeatingOrder(orderId: string): Promise<RepeatOrderDetail> {
  return apiClient.get<RepeatOrderDetail>(`${PATH}/${id(orderId)}`);
}

export function createRepeatingOrder(input: RepeatOrderCreate, key: string): Promise<RepeatOrder> {
  return apiClient.post<RepeatOrder>(PATH, input, keyed(key));
}

export function changeRepeatingOrder(orderId: string, input: RepeatOrderChange, key: string): Promise<RepeatOrder> {
  return apiClient.put<RepeatOrder>(`${PATH}/${id(orderId)}`, input, keyed(key));
}

export function stopRepeatingOrder(orderId: string, input: { expected_version: number; reason?: string }, key: string): Promise<RepeatOrder> {
  return apiClient.post<RepeatOrder>(`${PATH}/${id(orderId)}/stop`, input, keyed(key));
}

export function getRepeatDraft(draftId: string): Promise<RepeatDraft> {
  return apiClient.get<RepeatDraft>(`${PATH}/drafts/${id(draftId)}`);
}

export function skipRepeatDraft(draftId: string, input: { reason?: string }, key: string): Promise<RepeatDraft> {
  return apiClient.post<RepeatDraft>(`${PATH}/drafts/${id(draftId)}/skip`, input, keyed(key));
}
