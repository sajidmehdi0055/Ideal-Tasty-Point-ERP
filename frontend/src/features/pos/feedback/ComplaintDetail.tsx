import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, FormField, Input, Modal, Select } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { ItemHistoryDialog } from '../lists/ItemHistory';
import { describePosError } from '../messages';
import { ORDER_TYPE_LABELS } from '../order-types';
import { CARD } from '../reports/sales-parts';
import { saveComplaintStep } from './api';
import { cleanText, eventText, instantOf, itemText, localOf, NOBODY, NOTE_MAX, optionsOf, PRIORITY, RECEIVED_VIA, statusOf, TEXTAREA, textError, whenInText, whenText } from './labels';
import type { ComplaintChange, ComplaintDetailData, ComplaintPriority, ComplaintStatus, StaffMember } from './types';

interface Step { label: string; status: ComplaintStatus; primary?: boolean; needsNote?: boolean }
const RESOLVE: Step = { label: 'Hal ho gayi', status: 'RESOLVED', primary: true };
const CANCEL: Step = { label: 'Mansookh', status: 'CANCELLED', needsNote: true };
const REOPEN: Step = { label: 'Dobara kholein', status: 'IN_PROGRESS', needsNote: true };
/** The status moves of R-4, the main one first; the server checks them again. */
const STEPS: Record<ComplaintStatus, Step[]> = {
  OPEN: [RESOLVE, { label: 'Kaam shuru', status: 'IN_PROGRESS' }, CANCEL],
  IN_PROGRESS: [RESOLVE, CANCEL],
  RESOLVED: [{ label: 'Band karein', status: 'CLOSED', primary: true }, REOPEN],
  CLOSED: [REOPEN],
  CANCELLED: [REOPEN],
};
const CHANGED = 'Kisi aur ne abhi is shikayat par kaam kiya; naya haal dikhaya gaya hai. Dekh kar dobara save karein.';

interface Props {
  detail: ComplaintDetailData;
  staff: StaffMember[];
  canManage: boolean;
  /** The new state after a save, or the current one after `COMPLAINT_CHANGED`. */
  onDetail: (detail: ComplaintDetailData) => void;
  /** Phone and tablet: the detail is its own view and takes the focus. */
  ownView: boolean;
}

/** One complaint beside the list (design Main.dc.html): who, the order, the history, and the next step. */
export function ComplaintDetail({ detail, staff, canManage, onDetail, ownView }: Props) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string>();
  const [error, setError] = useState<string>();
  const [showOrder, setShowOrder] = useState(false);
  const [editing, setEditing] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { order } = detail;
  const finished = detail.status === 'CLOSED' || detail.status === 'CANCELLED';
  const active = detail.status === 'OPEN' || detail.status === 'IN_PROGRESS';

  useEffect(() => {
    if (ownView) headingRef.current?.focus();
  }, [ownView]);

  /** Saves a step; answers its error text, or null when it is saved. */
  async function save(change: ComplaintChange): Promise<string | null> {
    try {
      onDetail(await saveComplaintStep(detail.id, detail.version, change));
      return null;
    } catch (failure) {
      const current = failure instanceof ApiError && failure.code === 'COMPLAINT_CHANGED' ? failure.details?.current : undefined;
      if (!current) return describePosError(failure);
      onDetail(current as ComplaintDetailData);
      return CHANGED;
    }
  }

  async function saveNote(label: string, step?: Step) {
    const problem = textError(note, 1, NOTE_MAX, !step || step.needsNote);
    setNoteError(problem);
    setError(undefined);
    if (problem) {
      noteRef.current?.focus();
      return;
    }
    setBusy(label);
    const failed = await save({ ...(step ? { status: step.status } : {}), note: cleanText(note) });
    setBusy(null);
    if (failed) setError(failed);
    else setNote('');
  }

  const steps = STEPS[detail.status];
  const stepButton = (step: Step) => (
    <Button key={step.label} variant={step.primary ? 'primary' : 'secondary'} loading={busy === step.label} disabled={busy !== null} onClick={() => void saveNote(step.label, step)}>
      {step.label}
    </Button>
  );
  const status = statusOf(detail);
  const contact = [detail.contact_name, detail.contact_phone, RECEIVED_VIA[detail.received_via].told].filter(Boolean).join(' · ');

  return (
    <aside aria-label={`Shikayat ${detail.complaint_no}`} className={`${CARD} text-[13.5px] text-ink`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-[16px]">{detail.complaint_no}</strong>
        <span className="flex flex-wrap gap-1.5">
          <Badge tone={status.tone}>{status.label}</Badge>
          <Badge tone={PRIORITY[detail.priority].tone}>{PRIORITY[detail.priority].label}</Badge>
        </span>
      </div>
      <h3 ref={headingRef} tabIndex={-1} className="mt-2 mb-1 text-[16px] leading-snug font-bold break-words outline-none">
        {detail.subject}
      </h3>
      <p className="text-ink-muted">{contact}</p>
      {detail.description ? <p className="mt-2 break-words">{detail.description}</p> : null}

      {order ? (
        <div className="my-3.5 rounded-control border border-line bg-canvas-sunken p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>Order {order.order_number}</strong>
            <button type="button" onClick={() => setShowOrder(true)} className="rounded-control font-medium text-info-700 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
              Order dekhein
            </button>
          </div>
          <p className="text-ink-muted">{[ORDER_TYPE_LABELS[order.order_type], whenInText(order.created_at), ...detail.lines.map(itemText)].join(' · ')}</p>
        </div>
      ) : null}

      <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-muted">
        <span>
          Zimmedar: <strong className="text-ink">{detail.assigned_to?.name ?? NOBODY}</strong>
        </span>
        <span>
          Kab tak: <strong className="text-ink">{detail.due_at ? whenText(detail.due_at) : '—'}</strong>
        </span>
        {canManage && active ? (
          <Button size="xs" variant="secondary" onClick={() => setEditing(true)}>
            Badlein
          </Button>
        ) : null}
      </div>
      <ol aria-label="Ab tak kya hua" className="mb-3.5 flex flex-col gap-2">
        {detail.events.map((event, index) => (
          <li key={event.event_no} className="break-words">
            <strong>{whenText(event.at).replace(/^Aaj /, '')}</strong> {eventText(event, detail.events[index - 1])}
          </li>
        ))}
      </ol>

      {canManage ? (
        <>
          <FormField label="Note likhein" error={noteError}>
            {({ id, describedBy }) => (
              <textarea
                id={id}
                ref={noteRef}
                rows={3}
                dir="auto"
                value={note}
                disabled={busy !== null}
                aria-invalid={noteError ? true : undefined}
                aria-describedby={describedBy}
                onChange={event => {
                  setNote(event.target.value);
                  setNoteError(undefined);
                }}
                className={TEXTAREA}
              />
            )}
          </FormField>
          {error ? <p role="alert" className="mt-2 rounded-control bg-danger-50 px-3 py-2 font-medium text-danger-700">{error}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2.5">
            {steps.slice(0, 1).map(stepButton)}
            {finished ? null : (
              <Button variant="secondary" loading={busy === 'note'} disabled={busy !== null} onClick={() => void saveNote('note')}>
                Note save
              </Button>
            )}
            {steps.slice(1).map(stepButton)}
          </div>
        </>
      ) : null}
      <p className="mt-3 text-ink-muted">Refund ya discount yahan se nahi hota. Woh order par, maujooda ijazat ke tareeqe se.</p>

      {showOrder && order ? <ItemHistoryDialog order={order} onClose={() => setShowOrder(false)} /> : null}
      {editing ? <EditDialog detail={detail} staff={staff} save={save} onClose={() => setEditing(false)} /> : null}
    </aside>
  );
}

/** "Badlein": the person, the time and the priority; a field nobody touched here follows the complaint's newest state. */
function EditDialog({ detail, staff, save, onClose }: { detail: ComplaintDetailData; staff: StaffMember[]; save: (change: ComplaintChange) => Promise<string | null>; onClose: () => void }) {
  const formId = useId();
  const [edits, setEdits] = useState<{ assigned?: string; due?: string; priority?: ComplaintPriority }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const now = { assigned: detail.assigned_to?.id ?? '', due: localOf(detail.due_at), priority: detail.priority };
  const value = { ...now, ...edits };
  const change: ComplaintChange = {
    ...(value.assigned !== now.assigned ? { assigned_to: value.assigned || null } : {}),
    ...(value.due !== now.due ? { due_at: value.due ? instantOf(value.due) : null } : {}),
    ...(value.priority !== now.priority ? { priority: value.priority } : {}),
  };
  const changed = Object.keys(change).length > 0;
  // The person of an older complaint may have lost the right since (R-11): still shown.
  const people = detail.assigned_to && !staff.some(person => person.id === detail.assigned_to?.id) ? [detail.assigned_to, ...staff] : staff;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed) {
      setError('Abhi kuch nahi badla.');
      return;
    }
    setBusy(true);
    const failed = await save(change);
    setBusy(false);
    if (failed) setError(failed);
    else onClose();
  }

  return (
    <Modal
      open
      size="small"
      title={`${detail.complaint_no}: badlein`}
      onClose={onClose}
      dismissible={!busy}
      dirty={changed}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            Save
          </Button>
        </>
      )}
    >
      <form id={formId} noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-3.5">
        <Select label="Zimmedar" value={value.assigned} onChange={event => setEdits({ ...edits, assigned: event.target.value })} options={[{ value: '', label: NOBODY }, ...people.map(person => ({ value: person.id, label: person.name }))]} />
        <Input label="Kab tak hal ho" type="datetime-local" value={value.due} onChange={event => setEdits({ ...edits, due: event.target.value })} />
        <Select label="Ahmiyat" value={value.priority} onChange={event => setEdits({ ...edits, priority: event.target.value as ComplaintPriority })} options={optionsOf(PRIORITY)} />
        {error ? <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">{error}</p> : null}
      </form>
    </Modal>
  );
}
