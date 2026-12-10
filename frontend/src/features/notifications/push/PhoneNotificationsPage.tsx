import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Badge, Button, Card, ErrorState, Input, LoadingState, Modal, PageIntro, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { formatDateTime } from '../../../lib/format';
import {
  disableDevice, enterApprovalPhone, getPushConfig, listDevices, sendTestPush, setLockScreenAck, subscribeDevice,
  type PushConfig, type PushDevice,
} from './api';
import {
  PermissionDeniedError, browserEnv, createSubscription, currentSubscription, defaultDeviceLabel, installAvailable, isIos,
  onInstallAvailabilityChange, promptInstall, pushSupport, rememberDevice, rememberedDevice, subscriptionInput,
} from './push-client';

/** The exact texts of design 4.4 / section 9 (acceptance 12: the ERP cannot check the phone lock). */
export const LOCK_SCREEN_TEXT = {
  title: 'Approve from the lock screen.',
  intro: 'The Approve button on a phone notification works only while you are logged in on this phone.',
  rule: 'Your phone must have a screen lock (PIN, pattern or fingerprint). This is the Owner’s rule; the ERP cannot check it.',
  risk: 'Anyone who holds your unlocked phone, or on some Android phones even the locked phone, may be able to press Approve. Every approval made this way is recorded with this phone’s name.',
  checkbox: 'My phone has a screen lock.',
  without: 'Without the tick the phone still gets notifications; Approve then opens the app.',
  approvalPhone: 'Approval phone: with the tick, this phone stays logged in for up to 12 hours without use (at most 7 days). Untick it, or turn notifications off, and the normal 30-minute logout applies again. An Owner can end this phone’s login from Users.',
  iphone: 'On an iPhone the notification has no buttons: a tap opens the app, then one tap on Approve. The tick still matters, because the longer login is what the screen lock protects.',
};

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; config: PushConfig; devices: PushDevice[] };

function errorText(error: unknown): string {
  if (error instanceof PermissionDeniedError) {
    return error.permission === 'denied'
      ? 'Notifications are blocked for this site. Allow them in the browser’s site settings (the lock icon next to the address), then try again.'
      : 'Notifications were not allowed. Tap Turn on again and choose Allow.';
  }
  if (error instanceof ApiError) {
    if (error.code === 'PUSH_NOT_CONFIGURED') return 'Phone notifications are not set up on the server yet.';
    if (error.code === 'PUSH_ENDPOINT_NOT_ALLOWED') return 'This browser’s push service is not on the server’s allowed list.';
    if (error.code === 'PUSH_TEST_TOO_SOON') return 'A test was sent less than a minute ago. Wait a moment.';
    if (error.code === 'APPROVAL_PHONE_NOT_ELIGIBLE') return 'This login could not become an approval phone; the normal 30-minute logout applies.';
    return error.message;
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

async function readState(): Promise<{ load: Load; hasSubscription: boolean }> {
  try {
    const [config, devices, subscription] = await Promise.all([getPushConfig(), listDevices(), currentSubscription().catch(() => null)]);
    return { load: { status: 'ready', config, devices }, hasSubscription: subscription !== null };
  } catch (error) {
    return { load: { status: 'error', message: errorText(error) }, hasSubscription: false };
  }
}

/**
 * User menu → "Phone notifications" (`/settings/notifications`, design 9,
 * P1b): this device's state, Turn on (the browser asks only after this tap),
 * Send test, Turn off, the screen-lock tick for approvers (4.4) with the
 * approval-phone text for an Owner or Manager (4.5), and "My devices".
 */
export function PhoneNotificationsPage() {
  const user = useCurrentUser();
  const toast = useToast();
  const canApprove = can(user, 'requisition.approve');
  const approverRole = user.role === 'OWNER' || user.role === 'MANAGER';
  const env = browserEnv();
  const support = pushSupport(env);
  const iphone = isIos(env);
  const installable = useSyncExternalStore(onInstallAvailabilityChange, installAvailable, () => false);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [hasSubscription, setHasSubscription] = useState(false);
  const [label, setLabel] = useState(() => rememberedDevice()?.label ?? defaultDeviceLabel(env.userAgent));
  const [ack, setAck] = useState(() => rememberedDevice()?.ack ?? false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [approvalPhone, setApprovalPhone] = useState(false);
  const [confirmUntick, setConfirmUntick] = useState(false);
  const ackId = useId();

  const reload = useCallback(async () => {
    const next = await readState();
    setHasSubscription(next.hasSubscription);
    setLoad(next.load);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readState().then(next => {
      if (cancelled) return;
      setHasSubscription(next.hasSubscription);
      setLoad(next.load);
    });
    return () => { cancelled = true; };
  }, []);

  if (load.status === 'loading') return <LoadingState label="Loading phone notifications…" rows={3} />;
  if (load.status === 'error') return <ErrorState title="Couldn't load phone notifications" message={load.message} onRetry={() => void reload()} />;

  const thisDevice = load.devices.find(d => d.this_device) ?? null;
  const on = thisDevice !== null && hasSubscription;
  const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';

  async function run(name: string, work: () => Promise<void>) {
    setBusy(name);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function becomeApprovalPhone(device: PushDevice) {
    if (!device.approval_phone_eligible) return setApprovalPhone(false);
    try {
      const result = await enterApprovalPhone();
      setApprovalPhone(result.session_class === 'APPROVAL_PHONE');
    } catch (error) {
      setApprovalPhone(false);
      setProblem(errorText(error));
    }
  }

  const turnOn = () => run('on', async () => {
    if (load.status !== 'ready' || !load.config.public_key) throw new ApiError(503, 'PUSH_NOT_CONFIGURED', '');
    const subscription = await createSubscription(load.config.public_key);
    const name = label.trim().slice(0, 80) || defaultDeviceLabel(env.userAgent);
    const device = await subscribeDevice({ ...subscriptionInput(subscription), device_label: name, lock_screen_ack: canApprove && ack });
    rememberDevice({ userId: user.id, ack: canApprove && ack, label: name });
    await becomeApprovalPhone(device);
    await reload();
    toast.success({ title: 'Phone notifications are on', detail: 'Use Send test to check them.' });
  });

  const turnOff = (device: PushDevice) => run(`off:${device.id}`, async () => {
    await disableDevice(device.id);
    if (device.this_device) {
      const subscription = await currentSubscription().catch(() => null);
      await subscription?.unsubscribe().catch(() => false);
      rememberDevice(null);
      setApprovalPhone(false);
    }
    await reload();
  });

  const changeAck = (next: boolean) => run('ack', async () => {
    setAck(next);
    if (!thisDevice) {
      const remembered = rememberedDevice();
      if (remembered) rememberDevice({ ...remembered, ack: next });
      return;
    }
    const device = await setLockScreenAck(thisDevice.id, next);
    rememberDevice({ userId: user.id, ack: next, label: thisDevice.device_label });
    if (next) await becomeApprovalPhone(device);
    else setApprovalPhone(false);
    await reload();
  });

  const test = () => run('test', async () => {
    const { devices } = await sendTestPush();
    toast.success({ title: 'Test sent', detail: `To ${devices} device${devices === 1 ? '' : 's'}. It should arrive within a minute.` });
  });

  const stateLine = !load.config.enabled
    ? { tone: 'neutral' as const, text: 'Not set up on the server yet', help: 'The Owner’s IT setup adds the push keys (see backend README, "Phone notifications").' }
    : support === 'ios-add-to-home-screen'
      ? { tone: 'warning' as const, text: 'iPhone: add to Home Screen first', help: 'In Safari tap Share, then "Add to Home Screen". Open the ERP from the new icon and turn notifications on there.' }
      : support === 'unsupported'
        ? { tone: 'neutral' as const, text: 'Not supported in this browser', help: 'Use Chrome on Android, or the Home Screen app on an iPhone (iOS 16.4 or later).' }
        : permission === 'denied'
          ? { tone: 'danger' as const, text: 'Blocked in browser settings', help: 'Open the site settings (the lock icon next to the address), allow Notifications, then reload this page.' }
          : on
            ? { tone: 'success' as const, text: 'On', help: approvalPhone ? 'Approval phone: this login stays active for up to 12 hours without use.' : null }
            : { tone: 'neutral' as const, text: 'Off', help: null };
  const canTurnOn = load.config.enabled && support === 'supported' && permission !== 'denied';

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageIntro title="Phone notifications" description="Get approval requests and stock alerts on this phone, even when the ERP is closed." />

      {installable || (iphone && !env.standalone) ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h3 className="text-[14px] font-semibold text-ink">Install the ERP on this device</h3>
            <p className="text-[13px] text-ink-secondary">
              {iphone ? 'In Safari tap Share, then "Add to Home Screen". Phone notifications on an iPhone work only from that icon.' : 'It opens like an app, from its own icon.'}
            </p>
          </div>
          {installable ? <Button variant="secondary" onClick={() => void promptInstall()}>Install app</Button> : null}
          </div>
        </Card>
      ) : null}

      <Card>
        <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2" role="status">
          <span className="text-[13px] font-semibold text-ink">This device:</span>
          <Badge tone={stateLine.tone} dot>{stateLine.text}</Badge>
          {approvalPhone ? <Badge tone="info">Approval phone</Badge> : null}
        </div>
        {stateLine.help ? <p className="text-[13px] text-ink-secondary">{stateLine.help}</p> : null}

        {!on && canTurnOn ? (
          <Input label="Name of this device" hint="Shown to the Owner and on approvals made from this phone." value={label} maxLength={80}
            onChange={event => setLabel(event.target.value)} />
        ) : null}

        {canApprove ? (
          <section aria-labelledby={`${ackId}-title`} className="flex flex-col gap-2 rounded-control border border-line bg-canvas-muted p-3 text-[13px] text-ink-secondary">
            <p>
              <strong id={`${ackId}-title`} className="text-ink">{LOCK_SCREEN_TEXT.title}</strong> {LOCK_SCREEN_TEXT.intro}{' '}
              <strong className="text-ink">{LOCK_SCREEN_TEXT.rule}</strong> {LOCK_SCREEN_TEXT.risk}
            </p>
            <label htmlFor={ackId} className="flex items-center gap-2 font-semibold text-ink">
              <input
                id={ackId}
                type="checkbox"
                className="h-4 w-4"
                checked={ack}
                disabled={busy !== null}
                onChange={event => (event.target.checked ? void changeAck(true) : thisDevice?.lock_screen_ack ? setConfirmUntick(true) : setAck(false))}
              />
              {LOCK_SCREEN_TEXT.checkbox}
            </label>
            <p>{LOCK_SCREEN_TEXT.without}</p>
            {approverRole ? <p><strong className="text-ink">{LOCK_SCREEN_TEXT.approvalPhone.split(':')[0]}:</strong>{LOCK_SCREEN_TEXT.approvalPhone.slice(LOCK_SCREEN_TEXT.approvalPhone.indexOf(':') + 1)}</p> : null}
            {iphone ? <p>{LOCK_SCREEN_TEXT.iphone}</p> : null}
          </section>
        ) : null}

        {problem ? <p role="alert" className="text-[13px] font-semibold text-danger-700">{problem}</p> : null}

        <div className="flex flex-wrap gap-2">
          {on ? (
            <>
              <Button variant="secondary" onClick={() => void test()} loading={busy === 'test'} disabled={busy !== null}>Send test</Button>
              <Button variant="ghost" onClick={() => thisDevice && void turnOff(thisDevice)} loading={busy === `off:${thisDevice?.id}`} disabled={busy !== null}>
                Turn off
              </Button>
            </>
          ) : (
            <Button onClick={() => void turnOn()} loading={busy === 'on'} disabled={!canTurnOn || busy !== null}>Turn on</Button>
          )}
        </div>
        </div>
      </Card>

      <Card>
        <div className="flex flex-col gap-2">
        <h3 className="text-[14px] font-semibold text-ink">My devices</h3>
        {load.devices.length === 0 ? (
          <p className="text-[13px] text-ink-muted">No device gets your phone notifications.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {load.devices.map(device => (
              <li key={device.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px]">
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold text-ink">
                    {device.device_label ?? device.endpoint_host} {device.this_device ? <Badge tone="info">This device</Badge> : null}
                  </span>
                  <span className="text-ink-muted">
                    Since {formatDateTime(device.created_at)}
                    {device.last_success_at ? ` · last alert ${formatDateTime(device.last_success_at)}` : ''}
                    {device.lock_screen_ack ? ' · screen-lock tick' : ''}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void turnOff(device)} loading={busy === `off:${device.id}`} disabled={busy !== null}
                  aria-label={`Turn off ${device.device_label ?? device.endpoint_host}`}>
                  Turn off
                </Button>
              </li>
            ))}
          </ul>
        )}
        </div>
      </Card>

      <Modal
        open={confirmUntick}
        size="small"
        title="Remove the screen-lock tick?"
        onClose={() => setConfirmUntick(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirmUntick(false)}>Keep it</Button>
            <Button variant="danger" onClick={() => { setConfirmUntick(false); void changeAck(false); }}>Remove the tick</Button>
          </>
        )}
      >
        <p className="text-[13.5px] text-ink-secondary">
          Approve on this phone&apos;s notifications will open the app instead{approverRole ? ', and the normal 30-minute logout applies again' : ''}.
        </p>
      </Modal>
    </div>
  );
}
