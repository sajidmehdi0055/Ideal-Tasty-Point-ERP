import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { enterApprovalPhone, getPushConfig, subscribeDevice } from './api';
import { currentSubscription, pushSupport, rememberedDevice, safeAppPath, subscriptionInput } from './push-client';

/**
 * Runs once per login while signed in (P1b, design 3.2 / 4.5):
 * - a tap on a phone notification while the app is open arrives as a
 *   service-worker message; the app routes there (same-origin paths only);
 * - after every login on a device that was turned on for THIS user, the
 *   subscription is sent again, so it is bound to the new login (the Approve
 *   button needs the current login), with the screen-lock tick this device
 *   remembers; an eligible Owner / Manager phone then asks to become an
 *   approval phone again. Nothing happens on a device another person turned on.
 */
export function usePushSync(): void {
  const user = useCurrentUser();
  const navigate = useNavigate();

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const container = navigator.serviceWorker;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; path?: unknown } | null;
      const path = data && data.type === 'itp-open' ? safeAppPath(data.path) : null;
      if (path) void navigate(path);
    };
    container.addEventListener('message', onMessage);
    return () => container.removeEventListener('message', onMessage);
  }, [navigate]);

  const userId = user.id;
  const canApprove = can(user, 'requisition.approve');
  useEffect(() => {
    let cancelled = false;
    async function resync() {
      const remembered = rememberedDevice();
      if (!remembered || remembered.userId !== userId || pushSupport() !== 'supported') return;
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      try {
        const [config, subscription] = await Promise.all([getPushConfig(), currentSubscription()]);
        if (cancelled || !config.enabled || !subscription) return;
        const device = await subscribeDevice({
          ...subscriptionInput(subscription),
          ...(remembered.label ? { device_label: remembered.label } : {}),
          lock_screen_ack: remembered.ack && canApprove,
        });
        if (!cancelled && device.approval_phone_eligible) await enterApprovalPhone();
      } catch {
        // Best effort: the Phone notifications page shows the state and lets the person turn it on again.
      }
    }
    void resync();
    return () => { cancelled = true; };
  }, [userId, canApprove]);
}
