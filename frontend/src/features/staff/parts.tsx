import { useState, type ReactNode } from 'react';
import { Badge, Button, ErrorBox, Input, Modal, useToast } from '../../design-system/components';
import { formatDate } from '../../lib/format';
import { updateUser } from '../users/api';
import { describeStaffError, type StaffRow, type Step } from './api';

/** A date or a phone nobody knows. */
export const orDash = (value: string | null) => value ?? '—';
export const dayText = (day: string | null) => (day === null ? '—' : formatDate(day));
export const STAFF_PATH = '/admin/staff';

/** One write with its button state and its reason when it was refused. */
export function useWrite() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      setError(reason);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, clear: () => setError(null) };
}

/** "ERP mein": what he is in the ERP; for someone who left, in red what is still on. */
export function LinkBadges({ staff }: { staff: StaffRow }) {
  const off = (active: boolean) => (active ? '' : ' (band)');
  const links = [
    staff.login ? { key: 'LOGIN' as const, text: `Login: ${staff.login.role_label}`, active: staff.login.active, tone: 'info' as const } : null,
    staff.rider ? { key: 'RIDER' as const, text: 'Rider', active: staff.rider.active, tone: 'success' as const } : null,
    staff.waiter ? { key: 'WAITER' as const, text: 'Waiter', active: staff.waiter.active, tone: 'success' as const } : null,
  ].filter(link => link !== null);
  if (links.length === 0) return <Badge>Kuch nahi</Badge>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {links.map(link =>
        staff.still_open.includes(link.key) ? (
          <Badge key={link.key} tone="danger" dot>{link.key === 'LOGIN' ? 'Login khula hai' : `${link.text} chalu hai`}</Badge>
        ) : (
          <Badge key={link.key} tone={link.active ? link.tone : 'neutral'}>{link.text + off(link.active)}</Badge>
        ),
      )}
    </span>
  );
}

/** A line of the "Kaam chhor diya" dialog: the entry and what happens to it. */
export function StepRow({ label, children, tone = 'plain' }: { label: ReactNode; children: ReactNode; tone?: 'plain' | 'danger' | 'warning' | 'success' }) {
  const color = { plain: 'text-ink', danger: 'text-danger-700', warning: 'text-warning-700', success: 'text-success-700' }[tone];
  return (
    <div className="flex justify-between gap-3 border-b border-line py-2.5 text-sm">
      <dt className="min-w-0 break-words">{label}</dt>
      <dd className={`shrink-0 text-right font-bold ${color}`}>{children}</dd>
    </div>
  );
}

const STEP_WORDS: Record<Exclude<Step, null>, string> = { OFF: 'band', ON: 'chalu', ALREADY: 'pehle se theek', OWNER_NOTIFIED: 'Owner ko ittila gayi' };
export const doneText = (done: { login: Step; rider: Step; waiter: Step }) =>
  ([['Login', done.login], ['Rider', done.rider], ['Waiter', done.waiter]] as const).flatMap(([what, step]) => (step ? [`${what}: ${STEP_WORDS[step]}`] : [])).join(' · ');

/** The Owner's button beside the red mark: the Users screen's own switch-off (PATCH /api/users/:id), asked first. */
export function CloseLoginButton({ staff, disabled, onDone }: { staff: StaffRow; disabled: boolean; onDone: () => void }) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const { busy, error, run, clear } = useWrite();
  const login = staff.login;
  if (!login) return null;
  const close = () => { setAsking(false); clear(); };
  return (
    <>
      <Button size="xs" variant="danger" disabled={disabled} aria-label={`${staff.name} ka login band karein`} onClick={() => setAsking(true)}>
        Login band karein
      </Button>
      <Modal
        open={asking}
        size="small"
        title={`${staff.name} ka login band karein?`}
        onClose={close}
        dismissible={!busy}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={() => void run(async () => {
                await updateUser(login.id, { active: false });
                toast.success({ title: 'Login band ho gaya', detail: `${staff.name} jahan se login tha, sab se bahar hai.` });
                close();
                onDone();
              })}
            >
              Haan, band karein
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>Login: {login.role_label}. Jahan se login hai, foran sab se bahar ho jayega.</p>
          {error ? <ErrorBox>{describeStaffError(error)}</ErrorBox> : null}
        </div>
      </Modal>
    </>
  );
}

export function DayInput({ label, value, max, error, hint, onChange }: { label: string; value: string; max: string; error?: string | undefined; hint?: string; onChange: (value: string) => void }) {
  return <Input label={label} type="date" className="w-full" value={value} max={max} error={error} hint={hint} onChange={event => onChange(event.target.value)} />;
}
