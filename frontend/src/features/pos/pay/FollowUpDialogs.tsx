import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, ErrorState, Input, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { addDays, formatDateTime, karachiToday } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { usePagedList } from '../../../lib/paging';
import { answerFollowUp, cancelFollowUp, changeFollowUp, getFollowUp, listFollowUpStaff, makeFollowUps } from '../api';
import type { BlockedCustomer, FollowUpAnswer, FollowUpCall, FollowUpCallDetail, FollowUpKind } from '../types';
import {
  ACTION_TEXT, ANSWER_TEXT, ANSWERS, BLOCKED_TEXT, dayText, describeFollowUpError, FOLLOW_UP_DAYS_AHEAD, KIND_OPTIONS, KIND_TEXT, lastOrderWords,
} from './follow-up-labels';

/** CRM-3 (docs/engineering/crm-3-follow-up-calls-contract.md 5): make calls, write an answer, look at one call. */
const SUBJECT_MAX = 200;
const NOTE_MAX = 500;

const Problem = ({ children }: { children: ReactNode }) =>
  (children ? <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">{children}</p> : null);
const tooLong = (text: string, max: number) => (text.trim().length > max ? `Zyada se zyada ${max} harf.` : undefined);
const dayProblem = (day: string) => {
  const today = karachiToday();
  return day < today || day > addDays(today, FOLLOW_UP_DAYS_AHEAD) ? `Aaj se ${FOLLOW_UP_DAYS_AHEAD} din tak ki tareekh chunein.` : undefined;
};
/** Who can get a call; only for a holder of `crm.followup.manage`. */
export const useFollowUpStaff = (wanted: boolean) =>
  usePagedList<{ id: string; name: string }>(`staff-${wanted}`, async () => ({ rows: wanted ? (await listFollowUpStaff()).items : [], nextCursor: null }), describeFollowUpError);

function DayInput({ label, value, onChange, disabled }: { label: string; value: string; onChange: (day: string) => void; disabled: boolean }) {
  const today = karachiToday();
  return (
    <Input label={label} type="date" min={today} max={addDays(today, FOLLOW_UP_DAYS_AHEAD)} value={value} onChange={event => onChange(event.target.value)} error={dayProblem(value)} disabled={disabled} required />
  );
}

export function MakeCallsDialog({ customers, preset, onMade, onBlocked, onClose }: {
  customers: { id: string; name: string }[];
  /** CRM-4: filled in for one special day; `specialDate` goes with the call while its kind stays SPECIAL_DAY. */
  preset?: { kind: FollowUpKind; day: string; subject: string; specialDate: string };
  onMade: () => void;
  /** Some cannot get a call any more: nothing was made (R-8). */
  onBlocked?: (blocked: BlockedCustomer[]) => void;
  onClose: () => void;
}) {
  const me = useCurrentUser();
  const toast = useToast();
  const staff = useFollowUpStaff(true);
  const [kind, setKind] = useState<FollowUpKind>(preset?.kind ?? 'WIN_BACK');
  const [person, setPerson] = useState(me.id);
  const [day, setDay] = useState(() => preset?.day ?? addDays(karachiToday(), 1));
  const [subject, setSubject] = useState(preset?.subject ?? '');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  // One key per request: the same form sent again (a lost answer) makes no second set.
  const sent = useRef({ text: '', key: '' });
  const people = staff.state.status === 'live' ? staff.state.rows : [{ id: me.id, name: me.display_name }];
  const subjectError = tooLong(subject, SUBJECT_MAX);
  const many = customers.length > 1;

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (saving || subjectError || dayProblem(day) || customers.length === 0) return;
    const body = { customer_ids: customers.map(row => row.id), kind, assigned_to: person, due_date: day, ...(subject.trim() ? { subject: subject.trim() } : {}),
      ...(preset && kind === 'SPECIAL_DAY' ? { special_date: preset.specialDate } : {}) };
    const text = JSON.stringify(body);
    if (sent.current.text !== text) sent.current = { text, key: newIdempotencyKey() };
    setSaving(true);
    setProblem(null);
    try {
      const { calls } = await makeFollowUps(body, sent.current.key);
      toast.success({ title: calls.length > 1 ? `${calls.length} calls ban gayin` : 'Call ban gayi' });
      onMade();
    } catch (error) {
      setSaving(false);
      const blocked = error instanceof ApiError && error.code === 'CUSTOMERS_NOT_CALLABLE' ? (error.details?.customers as BlockedCustomer[] | undefined) : undefined;
      if (blocked) {
        setProblem(`Koi call nahi bani. ${blocked.map(row => `${row.name}: ${BLOCKED_TEXT[row.reason]}`).join(', ')}.${many ? ' In ka nishan hata diya gaya hai, ab dobara dabayein.' : ''}`);
        onBlocked?.(blocked);
      } else setProblem(describeFollowUpError(error));
    }
  }

  return (
    <Modal
      open
      size="small"
      title="Call banayein"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Band karein</Button>
          <Button onClick={() => void save()} loading={saving} disabled={customers.length === 0 || Boolean(subjectError || dayProblem(day))}>
            {customers.length > 1 ? `${customers.length} calls banayein` : 'Call banayein'}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={event => void save(event)}>
        <p className="text-[13.5px] break-words text-ink-secondary">
          {customers.length > 1 ? `${customers.length} customers: ` : ''}
          {customers.slice(0, 5).map(row => row.name).join(', ')}
          {customers.length > 5 ? ` aur ${customers.length - 5} aur` : ''}
        </p>
        <Problem>{problem}</Problem>
        <Select label="Call ki qisam" value={kind} options={KIND_OPTIONS} onChange={event => setKind(event.target.value as FollowUpKind)} disabled={saving} />
        <Select label="Kaun karega" value={person} options={people.map(row => ({ value: row.id, label: row.name }))} onChange={event => setPerson(event.target.value)} disabled={saving}
          hint={staff.state.status === 'error' ? `Baqi log nahi aa sake: ${staff.state.message}` : undefined} />
        <DayInput label="Kab tak" value={day} onChange={setDay} disabled={saving} />
        <Input label="Baat kya karni hai (marzi se)" value={subject} onChange={event => setSubject(event.target.value)} error={subjectError} placeholder="Jaise: naya platter batana" disabled={saving} />
        <p className="text-[13px] text-ink-secondary">Customer ko koi message nahi jata. Call sirf haath se banti hai.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** The six answers (R-9); "Shikayat ki" goes on to the complaint form (R-12). */
export function AnswerDialog({ call, onSaved, onClose }: { call: FollowUpCall; onSaved: () => void; onClose: () => void }) {
  const user = useCurrentUser();
  const toast = useToast();
  const navigate = useNavigate();
  const [answer, setAnswer] = useState<FollowUpAnswer | null>(null);
  const [day, setDay] = useState(() => addDays(karachiToday(), 1));
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const noteError = tooLong(note, NOTE_MAX);
  const again = answer === 'NO_ANSWER';
  const valid = answer !== null && !noteError && !(again && dayProblem(day));
  const { customer } = call;

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      await answerFollowUp(call.id, { expected_version: call.version, answer, ...(note.trim() ? { note: note.trim() } : {}), ...(again ? { next_date: day } : {}) });
    } catch (error) {
      setProblem(describeFollowUpError(error));
      setSaving(false);
      return;
    }
    const complain = answer === 'COMPLAINED' && can(user, 'complaint.manage');
    toast.success({ title: 'Jawab save ho gaya', ...(answer === 'COMPLAINED' && !complain ? { detail: 'Shikayat wohi likh sakta hai jise shikayat likhne ki ijazat hai.' } : {}) });
    onSaved();
    if (complain) void navigate('/pos/complaints/new', { state: { contact: { name: customer.name, phone: customer.phone } } });
  }

  return (
    <Modal
      open
      size="small"
      title={`Jawab: ${customer.name}`}
      onClose={onClose}
      dismissible={!saving}
      dirty={answer !== null || note.trim() !== ''}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Band karein</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!valid}>Save karein</Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={event => void save(event)}>
        <div>
          <a href={`tel:${customer.phone.replace(/[^+0-9]/g, '')}`} className="text-[20px] font-extrabold tabular-nums text-info-700 hover:underline">{customer.phone}</a>
          <p className="text-[13px] break-words text-ink-secondary">
            {[KIND_TEXT[call.kind], call.subject, lastOrderWords(customer.last_order_at), customer.preference ? `Pasand: ${customer.preference}` : null].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Problem>{problem}</Problem>
        <fieldset className="flex flex-col gap-2" disabled={saving}>
          <legend className="sr-only">Jawab</legend>
          {ANSWERS.map(value => (
            <label key={value} className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control border px-3 py-2 text-[14px] text-ink ${answer === value ? 'border-action bg-info-50' : 'border-line-strong bg-canvas hover:bg-canvas-hover'}`}>
              <input type="radio" name="answer" value={value} checked={answer === value} onChange={() => setAnswer(value)} className="h-4 w-4 accent-action" />
              {ANSWER_TEXT[value].label}
            </label>
          ))}
        </fieldset>
        {again ? <DayInput label="Dobara call ki tareekh" value={day} onChange={setDay} disabled={saving} /> : null}
        {answer === 'NO_CONTACT' ? (
          <p className="rounded-control border border-danger-600 bg-danger-50 px-3 py-2 text-[13px] text-danger-700">
            Is customer par "Rabta na karein" lag jayega. Us ki koi nayi call nahi banegi. Hatane ka haq sirf Owner aur Manager ko hai.
          </p>
        ) : null}
        <Input label="Note (marzi se)" value={note} onChange={event => setNote(event.target.value)} error={noteError} placeholder="Kya baat hui" disabled={saving} />
        <p className="text-[13px] text-ink-secondary">Likha hua jawab baad mein badla nahi jata.</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

const REASON_MAX = 500;
/** One call with its steps; who manages the calls changes or cancels an open one here (R-14). */
export function CallDialog({ callId, onChanged, onClose }: { callId: string; onChanged: () => void; onClose: () => void }) {
  const manages = can(useCurrentUser(), 'crm.followup.manage');
  const toast = useToast();
  const one = usePagedList<FollowUpCallDetail>(callId, async () => ({ rows: [await getFollowUp(callId)], nextCursor: null }), describeFollowUpError);
  const call = one.state.status === 'live' ? one.state.rows[0] : undefined;
  const [mode, setMode] = useState<'LOOK' | 'CHANGE' | 'CANCEL'>('LOOK');
  const staff = useFollowUpStaff(mode === 'CHANGE');
  const [person, setPerson] = useState('');
  const [day, setDay] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const reasonError = tooLong(reason, REASON_MAX);
  const changed = call !== undefined && (person !== call.assigned_to.id || day !== call.due_date);
  // An old day may stay while only the person changes.
  const valid = mode === 'CANCEL' ? reason.trim() !== '' && !reasonError : changed && person !== '' && (day === call?.due_date || !dayProblem(day));

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!call || !valid || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      if (mode === 'CANCEL') await cancelFollowUp(call.id, { expected_version: call.version, reason: reason.trim() });
      else {
        await changeFollowUp(call.id, {
          expected_version: call.version, ...(person !== call.assigned_to.id ? { assigned_to: person } : {}), ...(day !== call.due_date ? { due_date: day } : {}),
        });
      }
      toast.success({ title: mode === 'CANCEL' ? 'Call cancel ho gayi' : 'Call badal gayi' });
      onChanged();
      onClose();
    } catch (error) {
      setProblem(describeFollowUpError(error));
      setSaving(false);
    }
  }
  const people = staff.state.status === 'live' ? staff.state.rows : [];
  const personOptions = [
    ...(call && !people.some(row => row.id === call.assigned_to.id) ? [{ value: call.assigned_to.id, label: `${call.assigned_to.name}${call.assigned_to.available === false ? ' (ab calls nahi kar sakta)' : ''}` }] : []),
    ...people.map(row => ({ value: row.id, label: row.name })),
  ];

  let body: ReactNode;
  if (one.state.status === 'loading') body = <LoadingState label="Call khul rahi hai…" rows={3} />;
  else if (one.state.status === 'error' || !call) body = <ErrorState title="Call nahi khul saki" message={one.state.status === 'error' ? one.state.message : ''} onRetry={one.retry} />;
  else
    body = (
      <form className="flex flex-col gap-3" onSubmit={event => void save(event)}>
        <p className="text-[13.5px] break-words text-ink-secondary">
          {[call.customer.phone, KIND_TEXT[call.kind], call.subject, `${call.assigned_to.name} ke zimme`, call.status === 'OPEN' ? `${dayText(call.due_date)} tak` : null].filter(Boolean).join(' · ')}
        </p>
        <Problem>{problem}</Problem>
        {mode === 'CHANGE' ? (
          <>
            <Select label="Kaun karega" value={person} options={personOptions} onChange={event => setPerson(event.target.value)} disabled={saving} />
            {day === call.due_date && dayProblem(day)
              ? <Input label="Kab tak" type="date" value={day} onChange={event => setDay(event.target.value)} hint="Yeh tareekh guzar chuki hai." disabled={saving} />
              : <DayInput label="Kab tak" value={day} onChange={setDay} disabled={saving} />}
          </>
        ) : null}
        {mode === 'CANCEL' ? <Input label="Cancel ki wajah" value={reason} onChange={event => setReason(event.target.value)} error={reasonError} disabled={saving} required /> : null}
        {mode === 'LOOK' ? (
          <ol aria-label="Call ke qadam" className="flex flex-col divide-y divide-line">
            {[...call.steps].reverse().map(step => (
              <li key={step.event_no} className="flex flex-col gap-0.5 py-2 text-[13.5px]">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  {step.action === 'ANSWERED' && step.answer ? <Badge tone={ANSWER_TEXT[step.answer].tone}>{ANSWER_TEXT[step.answer].label}</Badge> : <strong>{step.action === 'ANSWERED' ? '' : ACTION_TEXT[step.action]}</strong>}
                  <span className="text-ink-secondary">{formatDateTime(step.at)} · {step.by_name}</span>
                </span>
                {step.action === 'MADE' || step.action === 'CHANGED' ? <span className="text-ink-secondary">{step.assigned_to_name} ke zimme, {dayText(step.due_date)} tak</span> : null}
                {step.answer === 'NO_ANSWER' ? <span className="text-ink-secondary">Dobara: {dayText(step.due_date)}</span> : null}
                {step.note ? <span className="break-words">{step.note}</span> : null}
              </li>
            ))}
          </ol>
        ) : null}
        <button type="submit" hidden />
      </form>
    );

  const editable = manages && call?.status === 'OPEN';
  return (
    <Modal
      open
      size="small"
      title={call ? `Call: ${call.customer.name}` : 'Call'}
      onClose={onClose}
      dismissible={!saving}
      footer={
        mode === 'LOOK' ? (
          <>
            {editable ? <Button variant="danger-text" onClick={() => setMode('CANCEL')}>Cancel karein</Button> : null}
            {editable ? <Button variant="secondary" onClick={() => { setPerson(call.assigned_to.id); setDay(call.due_date); setMode('CHANGE'); }}>Badlein</Button> : null}
            <Button onClick={onClose}>Theek hai</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => { setProblem(null); setMode('LOOK'); }} disabled={saving}>Wapas</Button>
            <Button onClick={() => void save()} loading={saving} disabled={!valid}>{mode === 'CANCEL' ? 'Haan, cancel karein' : 'Save karein'}</Button>
          </>
        )
      }
    >
      {body}
    </Modal>
  );
}
