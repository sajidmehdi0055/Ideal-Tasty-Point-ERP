import type { Pool } from 'pg';
import type { CopyAlarm } from '../../platform/sync/copy-state.js';
import type { StandardLifetimes } from '../../identity/application/identity-repository.js';
import type { SyncLog } from '../../platform/sync/heartbeat.js';
import type { RecipientDirectory } from '../application/ports.js';
import { PushSender, type PushTransport } from '../application/push-sender.js';
import { PgPushStore } from '../persistence/pg-push-store.js';
import type { PushConfig } from './config.js';
import { allowedEndpoint } from './endpoint.js';

/**
 * The one push the VPS sends itself (ADR-0028 D-03): "the restaurant's server is missing", and when it is back, to the
 * phones that turned notifications on at the VPS. Without push keys nothing is sent; the bar in the app still shows it.
 */
export function copyAlarm(pool: Pool, config: PushConfig, directory: RecipientDirectory, log: SyncLog, standard: StandardLifetimes, transport?: PushTransport): CopyAlarm {
  const sender = new PushSender(pool, config, new PgPushStore(pool, standard), directory, { warn: log.warn, error: log.warn }, transport);
  return async (state, ageSeconds) => {
    if (!config.enabled) return;
    const minutes = Math.floor(ageSeconds / 60);
    const payload = JSON.stringify({
      id: null, kind: 'INFO', link: '/', actions: [],
      ...(state === 'LOST'
        ? { title: 'Restaurant server not connected', body: `No data for ${minutes} minutes. The restaurant keeps working; this copy waits.` }
        : { title: 'Restaurant server connected again', body: 'The copy is live.' }),
    });
    const devices = (await pool.query<{ endpoint: string; p256dh: string; auth_secret: string }>(
      'SELECT endpoint, p256dh, auth_secret FROM push_subscription WHERE disabled_at IS NULL',
    )).rows.filter(device => allowedEndpoint(device.endpoint, config.hosts) === device.endpoint);
    const results = await Promise.all(devices.map(device => sender.send(device, payload)));
    const failed = results.filter(result => result.status === null || result.status >= 300).length;
    if (failed > 0) log.warn({ failed, of: devices.length }, 'SYNC_ALARM_NOT_SENT');
  };
}
