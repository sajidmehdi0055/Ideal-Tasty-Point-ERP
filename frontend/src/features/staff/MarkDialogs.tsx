import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorBox, ErrorState, getButtonClassName, LoadingState, Modal, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCurrentUser } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { karachiToday } from '../../lib/format';
import { formatMoney, paisaOf } from '../../lib/money';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { backStaff, describeStaffError, leaveStaff, readStaff, type StaffDetail } from './api';
import { DayInput, doneText, StepRow, useWrite } from './parts';

interface Props { id: string; name: string; onClose: () => void; onDone: () => void }
interface Unsettled { rider?: { name: string }; out_orders: number; outstanding: string; debt?: string | undefined }

/** The figures the server refused with (409 RIDER_NOT_SETTLED). */
export function unsettledBy(error: unknown): Unsettled | null {
  return error instanceof ApiError && error.code === 'RIDER_NOT_SETTLED' ? (error.details as unknown as Unsettled) : null;
}
/** What he has out as read, or as the server refused with (a hand-over in between, or a login that may not see the figures). */
function unsettledOf(staff: StaffDetail, error: unknown): Unsettled | null {
  const refused = unsettledBy(error);
  if (refused) return refused;
  const { out_orders = 0, outstanding = '0', debt } = staff.rider ?? {};
  return out_orders > 0 || paisaOf(outstanding) > 0n ? { out_orders, outstanding, debt } : null;
}

const RIDERS_LINK = <Link to="/pos/riders" className={getButtonClassName()}>Riders kholo</Link>;
const isChanged = (error: unknown) => error instanceof ApiError && error.code === 'STAFF_CHANGED';

function UnsettledBody({ unsettled }: { unsettled: Unsettled }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <dl>
        <StepRow label="Orders us ke paas">{unsettled.out_orders}</StepRow>
        <StepRow label="Us ke zimme">Rs {formatMoney(unsettled.outstanding)}</StepRow>
        {paisaOf(unsettled.debt) > 0n ? <StepRow label="Purana udhaar (write-off), is se rukta nahi">Rs {formatMoney(unsettled.debt!)}</StepRow> : null}
      </dl>
      <p>Pehle us se paise aur orders wasool karein, phir yahan dobara dabayein.</p>
    </div>
  );
}

/** The form's answer when an unsettled rider was to be taken off the record or replaced. */
export function UnsettledDialog({ unsettled, onClose }: { unsettled: Unsettled; onClose: () => void }) {
  return (
    <Modal open size="small" title={`${unsettled.rider?.name ?? 'Rider'} abhi hata nahi sakte`} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button>{RIDERS_LINK}</>}>
      <UnsettledBody unsettled={unsettled} />
    </Modal>
  );
}

/**
 * "Kaam chhor diya" (docs/design/mahir-11.5/Left.dc.html; PKQ-387): one of three forms, for the Owner, for a Manager, and
 * for a rider who has not settled. The person is read again when the dialog opens; the server decides in any case.
 */
export function LeaveDialog({ id, name, onClose, onDone }: Props) {
  const toast = useToast();
  const isOwner = can(useCurrentUser(), 'users.manage');
  const today = karachiToday();
  const [day, setDay] = useState(today);
  const { load, retry } = useKeyedLoad(id, () => readStaff(id), describeStaffError);
  const { busy, error, run, clear } = useWrite();
  const staff = load.status === 'live' ? load.data : null;
  const unsettled = staff ? unsettledOf(staff, error) : null;

  const submit = () => void run(async () => {
    const { done } = await leaveStaff(id, staff!.version, day);
    toast.success({ title: `${name} ne kaam chhor diya`, detail: doneText(done) || 'Record rahega.' });
    onDone();
  });
  const cancel = <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>;

  return (
    <Modal
      open
      size="small"
      title={unsettled ? `${name} abhi band nahi ho sakta` : `${name} ne kaam chhor diya?`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        unsettled ? (
          <>
            {cancel}
            {RIDERS_LINK}
          </>
        ) : staff ? (
          <>
            {cancel}
            {isChanged(error) ? (
              <Button onClick={() => { clear(); retry(); }}>Naya record dikhayein</Button>
            ) : (
              <Button variant="danger" loading={busy} disabled={day === ''} onClick={submit}>Haan, chhor diya</Button>
            )}
          </>
        ) : null
      }
    >
      {load.status === 'loading' ? <LoadingState label="Record aa raha hai…" rows={3} /> : null}
      {load.status === 'error' ? <ErrorState title="Record nahi aa saka" message={load.message} onRetry={retry} /> : null}
      {staff && unsettled ? (
        <UnsettledBody unsettled={unsettled} />
      ) : null}
      {staff && !unsettled ? (
        <div className="flex flex-col gap-3.5 text-sm">
          <DayInput label="Kis din" value={day} max={today} onChange={setDay} />
          {staff.login || staff.rider || staff.waiter ? (
            <dl>
              {staff.login ? (
                <StepRow label={`Login: ${staff.login.role_label}`} tone={!staff.login.active ? 'plain' : isOwner ? 'danger' : 'warning'}>
                  {!staff.login.active ? 'Pehle se band' : isOwner ? 'Band hoga' : 'Owner band karega'}
                </StepRow>
              ) : null}
              {staff.login?.active && isOwner ? <StepRow label="Jahan se login hai" tone="danger">Sab se bahar</StepRow> : null}
              {([['Rider', staff.rider], ['Waiter', staff.waiter]] as const).map(([what, entry]) => (entry ? (
                <StepRow key={what} label={`${what}: ${entry.name}`} tone={entry.active ? 'danger' : 'plain'}>{entry.active ? 'Band hoga' : 'Pehle se band'}</StepRow>
              ) : null))}
              {paisaOf(staff.rider?.debt) > 0n ? <StepRow label="Purana udhaar (write-off)" tone="warning">Rs {formatMoney(staff.rider!.debt!)}</StepRow> : null}
            </dl>
          ) : null}
          {staff.open_shift ? <p role="status" className="rounded-control bg-warning-50 px-3 py-2 font-semibold text-warning-700">Is ki shift khuli hai, pehle band karwayein.</p> : null}
          {staff.login?.active && !isOwner ? (
            <p>Owner ko foran ittila jayegi: &quot;{name} chhor gaya, login band karein&quot;. Jab tak login khula hai, list mein laal nishan rahega.</p>
          ) : (
            <p>Record rahega. Purane bill aur shift par us ka naam waisa hi rahega.</p>
          )}
          {error ? <ErrorBox>{describeStaffError(error)}</ErrorBox> : null}
        </div>
      ) : null}
    </Modal>
  );
}

/** "Wapas kaam par": names every entry that comes on, and that the login waits for the Owner. */
export function BackDialog({ id, name, onClose, onDone }: Props) {
  const toast = useToast();
  const isOwner = can(useCurrentUser(), 'users.manage');
  const { load, retry } = useKeyedLoad(id, () => readStaff(id), describeStaffError);
  const { busy, error, run, clear } = useWrite();
  const staff = load.status === 'live' ? load.data : null;
  return (
    <Modal
      open
      size="small"
      title={`${name} wapas kaam par?`}
      onClose={onClose}
      dismissible={!busy}
      footer={staff ? (
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          {isChanged(error) ? (
            <Button onClick={() => { clear(); retry(); }}>Naya record dikhayein</Button>
          ) : (
            <Button loading={busy} onClick={() => void run(async () => {
              const { done } = await backStaff(id, staff.version);
              toast.success({ title: `${name} wapas kaam par`, detail: doneText(done) });
              onDone();
            })}>
              Haan, wapas kaam par
            </Button>
          )}
        </>
      ) : null}
    >
      {load.status === 'loading' ? <LoadingState label="Record aa raha hai…" rows={3} /> : null}
      {load.status === 'error' ? <ErrorState title="Record nahi aa saka" message={load.message} onRetry={retry} /> : null}
      {staff ? (
        <div className="flex flex-col gap-3 text-sm">
          <dl>
            {([['Rider', staff.rider], ['Waiter', staff.waiter]] as const).map(([what, entry]) => (entry ? (
              <StepRow key={what} label={`${what}: ${entry.name}`} tone={entry.active ? 'plain' : 'success'}>{entry.active ? 'Pehle se chalu' : 'Chalu hoga'}</StepRow>
            ) : null))}
            {staff.login ? (
              <StepRow label={`Login: ${staff.login.role_label}`} tone={staff.login.active ? 'plain' : 'warning'}>{staff.login.active ? 'Pehle se khula' : 'Band rahega'}</StepRow>
            ) : null}
          </dl>
          {staff.login && !staff.login.active ? (
            <p>Login Owner khud kholta hai, {isOwner ? <Link to="/admin/users" className="font-semibold text-info-700 underline-offset-2 hover:underline">Users screen</Link> : 'Users screen'} se.</p>
          ) : null}
          {!staff.login && !staff.rider && !staff.waiter ? <p>Us ka naam dobara kaam karne walon ki list mein aa jayega.</p> : null}
          {error ? <ErrorBox>{describeStaffError(error)}</ErrorBox> : null}
        </div>
      ) : null}
    </Modal>
  );
}
