import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, ErrorBox, ErrorState, getButtonClassName, Input, LoadingState, Modal, NoAccessState, Select, useToast, type SelectOption } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCurrentUser } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { useCopyAge } from '../../lib/copy-status';
import { karachiToday } from '../../lib/format';
import { LeaveDialog as UnsavedDialog, useLeaveGuard } from '../../lib/leave-guard';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useRequestKeys } from '../../lib/use-request-keys';
import { createStaff, describeStaffError, patchStaff, readChoices, readStaff, type FreeEntry, type LinkKind, type StaffChoices, type StaffDetail, type StaffInput, type StaffRow } from './api';
import { entryKey, KIND_LABEL } from './EntriesDialog';
import { BackDialog, LeaveDialog, unsettledBy, UnsettledDialog } from './MarkDialogs';
import { CloseLoginButton, DayInput, dayText, LinkBadges, orDash, STAFF_PATH, useWrite } from './parts';

/**
 * One person (`/admin/staff/new`, `/admin/staff/:id`; docs/design/mahir-11.5/StaffForm.dc.html; contract 7.3). `new?from=RIDER:<id>`
 * starts from an entry of the banner. A login is the Owner's to link; a Manager reads it as text.
 */
const OTHER = '__other__';
const NEW = 'NEW';
/** POS's own limit for a rider's or waiter's name; the staff record takes 100. */
const POS_NAME_MAX = 40;
const LIST_OF: Record<LinkKind, string> = { LOGIN: 'logins ki list se', RIDER: 'riders ki list se', WAITER: 'waiters ki list se' };

export function StaffFormPage() {
  const user = useCurrentUser();
  const { id = 'new' } = useParams();
  const [params] = useSearchParams();
  const isNew = id === 'new';
  const { load, retry } = useKeyedLoad(
    can(user, 'staff.view') ? id : null,
    async () => ({ choices: await readChoices(), staff: isNew ? null : await readStaff(id) }),
    describeStaffError,
  );
  if (!can(user, isNew ? 'staff.manage' : 'staff.view')) {
    return <NoAccessState title="Staff aap ke liye nahi" who="the Owner and Managers" message="Yeh screen sirf Owner aur Manager ko nazar aati hai." />;
  }
  if (load.status === 'loading') return <LoadingState label="Record aa raha hai…" />;
  if (load.status === 'error') return <ErrorState title="Record nahi aa saka" message={load.message} onRetry={retry} />;
  const from = [...load.data.choices.entries, ...load.data.choices.other_logins].find(entry => entryKey(entry) === params.get('from')) ?? null;
  // A new record of now (after a save, a mark or "Naya record dikhayein") starts the form again.
  return <StaffForm key={load.readAt} staff={load.data.staff} choices={load.data.choices} from={from} onReload={retry} />;
}

interface Values {
  name: string; phone: string; position_id: string; department: string; other: string; joined_on: string; left_on: string; note: string;
  LOGIN: string; RIDER: string; WAITER: string;
}

function startValues(staff: StaffDetail | null, choices: StaffChoices, from: FreeEntry | null): Values {
  const word = from ? (from.role_label ?? KIND_LABEL[from.kind]) : '';
  const values: Values = {
    name: staff?.name ?? from?.name ?? '', phone: staff?.phone ?? from?.phone ?? '',
    position_id: staff?.position.id ?? choices.positions.find(entry => entry.name.toLowerCase() === word.toLowerCase())?.id ?? '',
    department: staff?.department ?? '', other: '', joined_on: staff?.joined_on ?? '', left_on: staff?.left_on ?? '', note: staff?.note ?? '',
    LOGIN: staff?.login?.id ?? '', RIDER: staff?.rider?.id ?? '', WAITER: staff?.waiter?.id ?? '',
  };
  return from ? { ...values, [from.kind]: from.id } : values;
}

function StaffForm({ staff, choices, from, onReload }: { staff: StaffDetail | null; choices: StaffChoices; from: FreeEntry | null; onReload: () => void }) {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const toast = useToast();
  const readOnly = useCopyAge() !== null || !can(user, 'staff.manage');
  const start = startValues(staff, choices, null);
  const [values, setValues] = useState(() => startValues(staff, choices, from));
  const [marking, setMarking] = useState<'leave' | 'back' | null>(null);
  /** Entries the server named in a refusal (a rider with this name that is switched off): offered from then on. */
  const [found, setFound] = useState<FreeEntry[]>([]);
  const [touched, setTouched] = useState(false);
  const { busy, error, run, clear } = useWrite();
  const requestKey = useRequestKeys();
  const today = karachiToday();
  const left = staff !== null && staff.left_on !== null;
  const mayLink: Record<LinkKind, boolean> = { LOGIN: can(user, 'users.manage'), RIDER: can(user, 'pos.rider.manage'), WAITER: can(user, 'pos.setup') };

  const set = (patch: Partial<Values>) => {
    setValues(current => ({ ...current, ...patch }));
    clear();
  };
  const text = (value: string) => (value.trim() === '' ? null : value.trim());
  const department = values.department === OTHER ? text(values.other) : text(values.department);
  const input: StaffInput = {
    name: values.name.trim(), phone: text(values.phone), position_id: values.position_id, department, joined_on: text(values.joined_on), note: text(values.note),
    ...(left ? { left_on: values.left_on } : {}),
    ...(mayLink.LOGIN ? { login_id: text(values.LOGIN) } : {}), ...(mayLink.RIDER ? { rider: text(values.RIDER) } : {}), ...(mayLink.WAITER ? { waiter: text(values.WAITER) } : {}),
  };
  const stored: StaffInput = {
    name: start.name, phone: text(start.phone), position_id: start.position_id, department: text(start.department), joined_on: text(start.joined_on), note: text(start.note),
    left_on: start.left_on, login_id: text(start.LOGIN), rider: text(start.RIDER), waiter: text(start.WAITER),
  };
  const changes = Object.fromEntries((Object.keys(input) as (keyof StaffInput)[]).filter(key => input[key] !== stored[key]).map(key => [key, input[key]])) as StaffInput;
  const dirty = Object.keys(changes).length > 0;
  const guard = useLeaveGuard(dirty && !readOnly);

  const issues = error instanceof ApiError ? error.issues ?? [] : [];
  const issueOf = (field: string) => (issues.some(issue => issue.path[0] === field) ? 'Theek nahi, dobara dekhein.' : undefined);
  const phoneError = values.RIDER === NEW && text(values.phone) === null ? 'Rider ke liye phone zaroori hai.' : issueOf('phone') ? 'Phone 7 se 20 number ka ho, jaise 0300-1234567.' : undefined;
  const longName = (values.RIDER === NEW || values.WAITER === NEW) && values.name.trim().length > POS_NAME_MAX;
  const problems = {
    name: input.name === '' ? 'Naam likhein.' : longName ? `Naye rider ya waiter ka naam ${POS_NAME_MAX} huroof tak ho sakta hai.` : issueOf('name'),
    position_id: input.position_id === '' ? 'Kaam chunein.' : undefined,
    phone: phoneError,
    left_on: left && values.left_on === '' ? 'Tareekh likhein.' : undefined,
  };
  const shown = (problem: string | undefined) => (touched ? problem : undefined);

  const back = from ? `${STAFF_PATH}?entries=1` : STAFF_PATH;
  const save = (confirmSame: boolean) => void run(async () => {
    setTouched(true);
    if (input.name === '' || longName || input.position_id === '' || (values.RIDER === NEW && input.phone === null) || problems.left_on) return;
    try {
      const body = confirmSame ? { ...input, confirm_same: true } : input;
      const saved = staff ? await patchStaff(staff.id, staff.version, changes) : await createStaff(body, requestKey(JSON.stringify(body)));
      toast.success({ title: staff ? 'Record badal gaya' : 'Staff mein aa gaya', detail: `${saved.name}, ${saved.position.name}` });
      guard.allowLeave();
      void navigate(back);
    } catch (reason) {
      if (reason instanceof ApiError) offerExisting(reason);
      throw reason;
    }
  });
  function offerExisting(reason: ApiError) {
    const rider = reason.details?.rider as { id: string; name: string } | undefined;
    if (reason.code === 'DUPLICATE_RIDER_NAME' && rider) setFound(list => [...list, { kind: 'RIDER', id: rider.id, name: rider.name, phone: null, role_label: null }]);
    const waiter = reason.details?.existing_id as string | undefined;
    if (reason.code === 'DUPLICATE_WAITER_NAME' && waiter) setFound(list => [...list, { kind: 'WAITER', id: waiter, name: values.name.trim(), phone: null, role_label: null }]);
  }
  const duplicate: LinkKind | null = error instanceof ApiError ? (error.code === 'DUPLICATE_RIDER_NAME' ? 'RIDER' : error.code === 'DUPLICATE_WAITER_NAME' ? 'WAITER' : null) : null;
  const same = error instanceof ApiError && error.code === 'STAFF_LOOKS_SAME' ? (error.details?.staff as StaffRow[]) : null;

  const unsettled = unsettledBy(error);

  const current: Record<LinkKind, StaffRow['rider']> = { LOGIN: staff?.login ?? null, RIDER: staff?.rider ?? null, WAITER: staff?.waiter ?? null };
  const linkOptions = (kind: LinkKind): SelectOption[] => {
    const label = (entry: { name: string; active?: boolean }, role: string | null | undefined) =>
      `${entry.name}${role ? `, ${role}` : ''} (${LIST_OF[kind]})${entry.active === false ? ', band' : ''}`;
    const own = current[kind];
    const free = [...choices.entries, ...choices.other_logins, ...found].filter(entry => entry.kind === kind && entry.id !== own?.id);
    const once = [...new Map(free.map(entry => [entry.id, entry])).values()];
    return [
      { value: '', label: 'Nahi' },
      ...(own ? [{ value: own.id, label: label(own, kind === 'LOGIN' ? staff!.login!.role_label : null) }] : []),
      ...once.map(entry => ({ value: entry.id, label: label(entry, entry.role_label) })),
      ...(kind === 'LOGIN' ? [] : [{ value: NEW, label: `Naya ${KIND_LABEL[kind].toLowerCase()} banao` }]),
    ];
  };
  /** The entry's own name and phone when they are not the person's (contract 8: neither is changed by the other). */
  const own = (kind: LinkKind): string | undefined => {
    const entry = current[kind];
    if (!entry || values[kind] !== entry.id) return undefined;
    const ownPhone = kind === 'RIDER' ? staff?.rider?.phone : undefined;
    const digits = (value: string) => value.replace(/\D/g, '');
    const differs = entry.name !== staff!.name || (ownPhone !== undefined && digits(ownPhone) !== digits(staff!.phone ?? ''));
    return differs ? `${KIND_LABEL[kind]}s ki list mein: ${[entry.name, ownPhone].filter(Boolean).join(', ')}` : undefined;
  };
  const plain = (kind: LinkKind, hint?: string) => (
    <ReadOnlyField label={KIND_LABEL[kind]} hint={hint ?? own(kind)}>
      {current[kind] ? `${kind === 'LOGIN' ? staff!.login!.role_label : current[kind].name}${current[kind].active ? '' : ' (band)'}` : 'Nahi'}
    </ReadOnlyField>
  );
  const linkField = (kind: LinkKind) => (
    mayLink[kind] && !readOnly && !left ? (
      <Select label={KIND_LABEL[kind]} value={values[kind]} options={linkOptions(kind)} hint={own(kind) ?? (kind === 'LOGIN' ? LOGIN_HINT : undefined)} onChange={event => set({ [kind]: event.target.value })} />
    ) : plain(kind, kind === 'LOGIN' ? LOGIN_HINT : undefined)
  );
  const positions = [
    ...choices.positions.map(entry => ({ value: entry.id, label: entry.name })),
    ...(staff && !choices.positions.some(entry => entry.id === staff.position.id) ? [{ value: staff.position.id, label: `${staff.position.name} (band)` }] : []),
  ];

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      {staff ? <h2 className="break-words text-lg font-bold text-ink">{staff.name}</h2> : null}
      {staff && left ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-canvas px-4 py-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><strong>Kaam chhora: {dayText(staff.left_on)}</strong><LinkBadges staff={staff} /></p>
          {can(user, 'users.manage') && staff.still_open.includes('LOGIN') ? <CloseLoginButton staff={staff} disabled={readOnly} onDone={onReload} /> : null}
        </div>
      ) : null}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save(false);
        }}
      >
        <fieldset disabled={readOnly} className="contents">
          <section aria-label="Record" className="grid gap-3.5 rounded-card border border-line bg-canvas p-4 md:grid-cols-2 md:p-[18px]">
            <Input label="Naam" className="w-full" maxLength={100} value={values.name} error={shown(problems.name)} onChange={event => set({ name: event.target.value })} />
            <Input label="Phone (agar ho)" inputMode="tel" className="w-full" maxLength={20} value={values.phone} error={shown(problems.phone)}
              hint={values.RIDER === NEW ? 'Rider ke liye phone zaroori hai.' : undefined} onChange={event => set({ phone: event.target.value })} />
            <Select label="Kaam" placeholder="Kaam chunein" value={values.position_id} options={positions} error={shown(problems.position_id)} onChange={event => set({ position_id: event.target.value })} />
            <div className="flex flex-col gap-2">
              <Select label="Department (marzi ho to)" value={values.department} onChange={event => set({ department: event.target.value })}
                options={[{ value: '', label: 'Sab' }, ...choices.departments.map(word => ({ value: word, label: word })), { value: OTHER, label: 'Aur likhein…' }]} />
              {values.department === OTHER ? <Input label="Department ka naam" className="w-full" maxLength={40} value={values.other} onChange={event => set({ other: event.target.value })} /> : null}
            </div>
            <DayInput label="Kab se kaam par (maloom ho to)" value={values.joined_on} max={today} error={issueOf('joined_on')} onChange={joined_on => set({ joined_on })} />
            {left ? <DayInput label="Kaam kab chhora" value={values.left_on} max={today} error={shown(problems.left_on)} onChange={left_on => set({ left_on })} /> : null}
            <Input label="Note (marzi ho to)" className="w-full" maxLength={300} placeholder="Jaise: shaam ki shift" value={values.note} error={issueOf('note')} onChange={event => set({ note: event.target.value })} />
          </section>

          <section aria-label="ERP mein kaunsa" className="flex flex-col gap-3.5 rounded-card border border-line bg-canvas p-4 md:p-[18px]">
            <h3 className="text-base font-bold text-ink">ERP mein yeh kaunsa hai</h3>
            {linkField('RIDER')}
            {linkField('WAITER')}
            {linkField('LOGIN')}
          </section>
        </fieldset>
        <p className="rounded-card bg-info-50 px-4 py-3 text-sm text-info-700">Kaam chunne se ERP mein koi ijazat nahi milti. Ijazat login ke role se milti hai.</p>

        {error && !same && !unsettled ? (
          <div className="flex flex-col items-start gap-2">
            <ErrorBox>{describeStaffError(error)}</ErrorBox>
            {duplicate ? <Button variant="secondary" size="sm" onClick={() => set({ [duplicate]: [...found].reverse().find(entry => entry.kind === duplicate)?.id ?? '' })}>Isi {KIND_LABEL[duplicate].toLowerCase()} se jorein</Button> : null}
            {error instanceof ApiError && error.code === 'STAFF_CHANGED' ? <Button variant="secondary" size="sm" onClick={onReload}>Naya record dikhayein</Button> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2.5">
          {readOnly ? null : <Button type="submit" loading={busy} disabled={staff !== null && !dirty}>Save</Button>}
          <Link to={back} className={getButtonClassName({ variant: 'secondary' })}>{readOnly ? 'Wapas' : 'Cancel'}</Link>
          {staff && !readOnly ? (
            <span className="ml-auto">
              {left ? <Button variant="secondary" disabled={dirty} onClick={() => setMarking('back')}>Wapas kaam par</Button>
                : <Button variant="danger-text" className="border border-danger-600" disabled={dirty} onClick={() => setMarking('leave')}>Kaam chhor diya</Button>}
            </span>
          ) : null}
        </div>
        {staff && dirty && !readOnly ? <p className="text-right text-[13px] text-ink-muted">Pehle tabdeeli Save karein, phir &quot;{left ? 'Wapas kaam par' : 'Kaam chhor diya'}&quot;.</p> : null}
      </form>

      {same ? <SameDialog people={same} busy={busy} onClose={clear} onSave={() => save(true)} onOpen={() => guard.allowLeave()} /> : null}
      {unsettled ? <UnsettledDialog unsettled={unsettled} onClose={clear} /> : null}
      {staff && marking === 'leave' ? <LeaveDialog id={staff.id} name={staff.name} onClose={() => setMarking(null)} onDone={() => { setMarking(null); onReload(); }} /> : null}
      {staff && marking === 'back' ? <BackDialog id={staff.id} name={staff.name} onClose={() => setMarking(null)} onDone={() => { setMarking(null); onReload(); }} /> : null}
      <UnsavedDialog guard={guard} message="Jo badla hai woh save nahi hua." />
    </div>
  );
}

const LOGIN_HINT = 'Login sirf Owner jor sakta hai. Naya login Users screen se banta hai.';

function ReadOnlyField({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs font-semibold text-ink">{label}</p>
      <p className="text-sm text-ink">{children}</p>
      {hint ? <p className="text-[11px] text-ink-muted">{hint}</p> : null}
    </div>
  );
}

/** 409 STAFF_LOOKS_SAME: two brothers with one phone are two people; someone who left is taken back instead. */
function SameDialog({ people, busy, onClose, onSave, onOpen }: { people: StaffRow[]; busy: boolean; onClose: () => void; onSave: () => void; onOpen: () => void }) {
  return (
    <Modal
      open
      size="small"
      title="Kya yeh wohi banda hai?"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={onSave}>Alag banda hai, save karein</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>Is naam ya phone ka banda staff mein pehle se hai:</p>
        <ul className="flex flex-col divide-y divide-line">
          {people.map(person => (
            <li key={person.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="break-words font-bold text-ink">{person.name}</p>
                <p className="text-ink-secondary">{person.position.name}, {orDash(person.phone)}{person.left_on ? `, chhora ${dayText(person.left_on)}` : ''}</p>
              </div>
              <Link to={`${STAFF_PATH}/${person.id}`} onClick={onOpen} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>{person.left_on ? 'Wapas kaam par' : 'Yehi hai, kholo'}</Link>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
