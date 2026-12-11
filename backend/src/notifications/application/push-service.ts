import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { holdsApproverCode } from '../../identity/domain/approver.js';
import { APPROVAL_PHONE_ROLES } from '../../identity/domain/session-class.js';
import type { PgPushStore, SubscriptionRow } from '../persistence/pg-push-store.js';
import { allowedEndpoint } from '../push/endpoint.js';
import type { PushConfig } from '../push/config.js';
import type { PushSender } from './push-sender.js';

/**
 * Phone notifications API (design 8.3): config, subscribe with the
 * screen-lock acknowledgement, list, turn off, test. Every route acts on the
 * caller's own devices only; keys and full endpoints are never returned.
 */
export interface PushCaller { context: AuthContext; sessionId: string }

export interface DeviceView {
  id: string;
  device_label: string | null;
  endpoint_host: string;
  lock_screen_ack: boolean;
  /** The Approve button can work on this device's notifications (tick + requisition.approve, not iOS; never for credit, M-2 / MINOR-B). */
  lock_screen_approve: boolean;
  /** The app should call POST /api/auth/session/approval-phone next (Owner / Manager, tick, this login). */
  approval_phone_eligible: boolean;
  this_device: boolean;
  created_at: string;
  last_success_at: string | null;
}

const B64URL_KEY = /^[A-Za-z0-9_-]{87}$/;
const B64URL_AUTH = /^[A-Za-z0-9_-]{22}$/;
const subscribeSchema = z.object({
  endpoint: z.string().min(1).max(1024),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().regex(B64URL_KEY), auth: z.string().regex(B64URL_AUTH) }).strict(),
  device_label: z.string().trim().min(1).max(80).optional(),
  lock_screen_ack: z.boolean().optional(),
}).strict();
const ackSchema = z.object({ ack: z.boolean() }).strict();
const disableSchema = z.object({ reason: z.enum(['LOGGED_OUT']).optional() }).strict().optional();
const idSchema = z.uuid();
const TEST_INTERVAL_MS = 60_000;
const NO_BUTTON_HOSTS = new Set(['web.push.apple.com']);

/**
 * The lock-screen tick and the approval phone: any approver code (approver.ts;
 * pos-3-contract.md 4.1, review MINOR-4). Re-review MINOR-B: used ONLY for the
 * tick (subscribe / ack) and approval_phone_eligible.
 */
const canApprove = (context: AuthContext) => holdsApproverCode(context.permissions ?? []);
/** The lock-screen Approve button: requisitions only (review M-2; no token is minted for a credit approval). */
const canApproveFromLockScreen = (context: AuthContext) => context.permissions?.has('requisition.approve') ?? false;

export class PushService {
  private readonly lastTest = new Map<string, number>();

  constructor(private readonly store: PgPushStore, private readonly config: PushConfig, private readonly sender: PushSender) {}

  publicConfig(): { enabled: boolean; public_key: string | null } {
    return { enabled: this.config.enabled, public_key: this.config.enabled ? this.config.vapid?.publicKey ?? null : null };
  }

  private requireEnabled(): void {
    if (!this.config.enabled) throw new AppError(503, 'PUSH_NOT_CONFIGURED', 'Phone notifications are not set up on this server');
  }

  private view(row: SubscriptionRow, caller: PushCaller): DeviceView {
    const host = new URL(row.endpoint).hostname;
    const ack = row.lock_screen_ack_at !== null;
    const thisDevice = row.session_id === caller.sessionId;
    return {
      id: row.id, device_label: row.device_label, endpoint_host: host, lock_screen_ack: ack,
      lock_screen_approve: ack && canApproveFromLockScreen(caller.context) && !NO_BUTTON_HOSTS.has(host),
      approval_phone_eligible: ack && thisDevice && canApprove(caller.context) && APPROVAL_PHONE_ROLES.has(caller.context.role),
      this_device: thisDevice, created_at: row.created_at.toISOString(), last_success_at: row.last_success_at?.toISOString() ?? null,
    };
  }

  async subscribe(caller: PushCaller, body: unknown, userAgent: string | null): Promise<{ created: boolean; device: DeviceView }> {
    this.requireEnabled();
    const input = subscribeSchema.parse(body);
    const endpoint = allowedEndpoint(input.endpoint, this.config.hosts);
    if (!endpoint) throw new AppError(400, 'PUSH_ENDPOINT_NOT_ALLOWED', 'This browser\'s push service is not allowed');
    // The screen-lock tick only means something for a person who can approve (demands or credit; 4.4, POS-3 4.1).
    const ack = input.lock_screen_ack === undefined ? undefined : input.lock_screen_ack && canApprove(caller.context);
    const { row, created } = await this.store.subscribe({ userId: caller.context.userId, sessionId: caller.sessionId }, {
      endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, deviceLabel: input.device_label ?? null,
      userAgent: userAgent ? userAgent.slice(0, 200) : null, lockScreenAck: ack,
    });
    return { created, device: this.view(row, caller) };
  }

  async setLockScreenAck(caller: PushCaller, id: unknown, body: unknown): Promise<DeviceView> {
    const subscriptionId = idSchema.safeParse(id);
    const input = ackSchema.parse(body);
    if (input.ack && !canApprove(caller.context)) {
      throw new AppError(403, 'FORBIDDEN', 'Only a person who can approve demands or credit can turn on Approve from the lock screen');
    }
    const row = subscriptionId.success ? await this.store.setLockScreenAck({ userId: caller.context.userId, sessionId: caller.sessionId }, subscriptionId.data, input.ack) : null;
    if (!row) throw notFound();
    return this.view(row, caller);
  }

  async list(caller: PushCaller): Promise<DeviceView[]> {
    return (await this.store.listActive(caller.context.userId)).map(row => this.view(row, caller));
  }

  async disable(caller: PushCaller, id: unknown, body: unknown): Promise<void> {
    const subscriptionId = idSchema.safeParse(id);
    const input = disableSchema.parse(body ?? undefined);
    const done = subscriptionId.success && await this.store.disableMine(caller.context.userId, subscriptionId.data, input?.reason ?? 'USER_TURNED_OFF');
    if (!done) throw notFound();
  }

  /** "Send test": a test alert to my active devices, at most once a minute (8.3). */
  async test(caller: PushCaller): Promise<number> {
    this.requireEnabled();
    const now = Date.now();
    const last = this.lastTest.get(caller.context.userId) ?? 0;
    if (now - last < TEST_INTERVAL_MS) throw new AppError(429, 'PUSH_TEST_TOO_SOON', 'One test notification a minute');
    this.lastTest.set(caller.context.userId, now);
    const devices = await this.store.listActive(caller.context.userId);
    const payload = JSON.stringify({ id: null, kind: 'INFO', title: 'Test notification', body: 'Phone notifications work on this device', link: '/settings/notifications', actions: [] });
    await Promise.all(devices
      .filter(device => allowedEndpoint(device.endpoint, this.config.hosts) === device.endpoint)
      .map(device => this.sender.send(device, payload)));
    return devices.length;
  }
}

function notFound(): AppError {
  return new AppError(404, 'PUSH_SUBSCRIPTION_NOT_FOUND', 'Device not found');
}
