import { apiClient, rotateSessionVia } from '../../../lib/api-client';
import type { LoginResult } from '../../../lib/auth-types';

/** Phone notifications (P1b, design 8.3 / 8.3a). */
const PATH = '/api/notifications/push';

export interface PushConfig {
  enabled: boolean;
  public_key: string | null;
}

export interface PushDevice {
  id: string;
  device_label: string | null;
  endpoint_host: string;
  lock_screen_ack: boolean;
  /** The Approve button works on this device's notifications (tick set, approver). */
  lock_screen_approve: boolean;
  /** Call `enterApprovalPhone()` next (Owner / Manager, tick set, bound to this login). */
  approval_phone_eligible: boolean;
  this_device: boolean;
  created_at: string;
  last_success_at: string | null;
}

export interface SubscribeInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  device_label?: string;
  lock_screen_ack?: boolean;
}

export const getPushConfig = () => apiClient.get<PushConfig>(`${PATH}/config`);
export const listDevices = () => apiClient.get<PushDevice[]>(`${PATH}/subscriptions`);
export const subscribeDevice = (input: SubscribeInput) => apiClient.post<PushDevice>(`${PATH}/subscriptions`, input);
export const setLockScreenAck = (id: string, ack: boolean) =>
  apiClient.post<PushDevice>(`${PATH}/subscriptions/${encodeURIComponent(id)}/lock-screen-ack`, { ack });
export const disableDevice = (id: string) => apiClient.post<{ disabled: true }>(`${PATH}/subscriptions/${encodeURIComponent(id)}/disable`);
export const sendTestPush = () => apiClient.post<{ devices: number }>(`${PATH}/test`);

/** `POST /api/auth/session/approval-phone` (4.5): this login becomes an approval phone; the refresh cookie rotates. */
export const enterApprovalPhone = () =>
  rotateSessionVia<LoginResult & { session_class: 'STANDARD' | 'APPROVAL_PHONE' }>('/api/auth/session/approval-phone');
