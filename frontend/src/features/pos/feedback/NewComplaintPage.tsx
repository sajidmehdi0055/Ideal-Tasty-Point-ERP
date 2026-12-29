import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Checkbox, FormField, Input, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { LeaveDialog, useLeaveGuard } from '../../../lib/leave-guard';
import { usePagedList } from '../../../lib/paging';
import { getOrder } from '../api';
import { describePosError } from '../messages';
import { CARD } from '../reports/sales-parts';
import { createComplaint, listComplaintStaff } from './api';
import { CATEGORY, cleanText, instantOf, itemText, NOBODY, NOTE_MAX, optionsOf, PRIORITY, RECEIVED_VIA, TEXTAREA, textError } from './labels';
import { OrderContactFields, useOrderContact } from './OrderPicker';
import type { ComplaintCategory, ComplaintPriority, ReceivedVia, ReviewRow, StaffMember } from './types';

/**
 * Nayi shikayat `/pos/complaints/new` (Mahir 9.1; design docs/design/mahir-9.1/NayiShikayat.dc.html;
 * `complaint.manage`). With `?review=` it is made from a low review, whose order the server takes itself.
 */
export function NewComplaintPage() {
  const [params] = useSearchParams();
  if (!can(useCurrentUser(), 'complaint.manage')) {
    return <NoAccessState title="You don't have access to Nayi shikayat" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  // Another review is another form.
  return <NewComplaintForm key={params.get('review')} />;
}

function NewComplaintForm() {
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const location = useLocation();
  const reviewId = params.get('review');
  // The reviews list hands its row over; there is no API to read one review.
  const handed = (location.state as { review?: ReviewRow } | null)?.review;
  const review = handed && handed.id === reviewId ? handed : null;
  // CRM-1: the customer's page hands his name and phone over (never in the address).
  const start = review ? { name: review.contact_name ?? '', phone: review.contact_phone ?? '' }
    : ((location.state as { contact?: { name: string; phone: string } } | null)?.contact ?? { name: '', phone: '' });
  const reviewOrderId = review?.order?.id;

  const contact = useOrderContact(start);
  const [category, setCategory] = useState<ComplaintCategory>('WRONG_ITEM');
  const [priority, setPriority] = useState<ComplaintPriority>('MEDIUM');
  const [via, setVia] = useState<ReceivedVia>('PHONE');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState(review?.remark ?? '');
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [assigned, setAssigned] = useState('');
  const [due, setDue] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [made, setMade] = useState<{ id: string; complaint_no: string }>();
  const [key, setKey] = useState(newIdempotencyKey);
  const formRef = useRef<HTMLFormElement>(null);
  const staff = usePagedList<StaffMember>('staff', async () => ({ rows: (await listComplaintStaff()).items, nextCursor: null }), describePosError);

  const { pick } = contact;
  const pickRef = useRef(pick);
  useEffect(() => {
    pickRef.current = pick;
  });
  useEffect(() => {
    if (!reviewOrderId) return undefined;
    let ignore = false;
    getOrder(reviewOrderId).then(
      order => {
        if (!ignore) pickRef.current(order);
      },
      (failure: unknown) => {
        if (!ignore) setError(`Review ka order nahi khul saka. ${describePosError(failure)}`);
      },
    );
    return () => {
      ignore = true;
    };
  }, [reviewOrderId]);

  const lines = contact.order?.lines ?? [];
  const chosen = lines.filter(line => ticked.includes(line.id)).map(line => line.id);
  const errors = { ...contact.errors, subject: textError(subject, 3, 120, true), description: textError(description, 1, NOTE_MAX) };
  const touched = contact.name !== start.name || contact.phone !== start.phone || contact.order !== null || description !== (review?.remark ?? '');
  const guard = useLeaveGuard((touched && !review) || subject !== '' || ticked.length > 0 || assigned !== '' || due !== '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setMade(undefined);
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true);
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    setBusy(true);
    const { order_id, ...person } = contact.body;
    try {
      const saved = await createComplaint(
        {
          ...(reviewId ? { review_id: reviewId } : { order_id }),
          ...person,
          category,
          priority,
          received_via: via,
          subject: cleanText(subject) ?? '',
          description: cleanText(description),
          order_line_ids: chosen.length > 0 ? chosen : undefined,
          assigned_to: assigned || undefined,
          due_at: due ? instantOf(due) : undefined,
        },
        key,
      );
      toast.success({ title: `Shikayat ${saved.complaint_no} darj ho gayi` });
      guard.allowLeave();
      void navigate(`/pos/complaints?id=${encodeURIComponent(saved.id)}`, { replace: true });
    } catch (failure) {
      setBusy(false);
      if (failure instanceof ApiError && failure.code === 'IDEMPOTENCY_CONFLICT') {
        // The first press may have been saved although its answer was lost: say so, and let a new press be a new one.
        setKey(newIdempotencyKey());
        setError('Pehli dafa shayad yeh shikayat save ho chuki hai. Pehle list mein dekhein; wahan na ho to dobara darj karein.');
        return;
      }
      if (failure instanceof ApiError && failure.code === 'REVIEW_ALREADY_COMPLAINT') {
        const known = failure.details?.complaint as { id?: unknown; complaint_no?: unknown } | undefined;
        if (typeof known?.id === 'string' && typeof known.complaint_no === 'string') setMade({ id: known.id, complaint_no: known.complaint_no });
      }
      setError(describePosError(failure));
    }
  }

  return (
    <div className="flex max-w-[860px] flex-col gap-4">
      <PageIntro title="Nayi shikayat" />
      <form ref={formRef} noValidate aria-label="Nayi shikayat" onSubmit={event => void submit(event)} className={`${CARD} flex flex-col gap-3.5`}>
        {reviewId ? (
          <p role="note" className="rounded-control bg-info-50 px-3 py-2 text-[13px] text-info-700">
            Yeh shikayat customer ke review se ban rahi hai.{review?.order || !review ? ' Order review wala hi rahega.' : ''}
          </p>
        ) : null}
        <OrderContactFields contact={contact} showErrors={showErrors} locked={reviewId !== null} />
        <div className="grid gap-3.5 sm:grid-cols-3">
          <Select label="Qism" value={category} onChange={event => setCategory(event.target.value as ComplaintCategory)} options={optionsOf(CATEGORY)} />
          <Select label="Ahmiyat" value={priority} onChange={event => setPriority(event.target.value as ComplaintPriority)} options={optionsOf(PRIORITY)} />
          <Select label="Kaise aayi" value={via} onChange={event => setVia(event.target.value as ReceivedVia)} options={optionsOf(RECEIVED_VIA)} />
        </div>
        <Input label="Shikayat aik line mein" required placeholder="Misaal: Zinger ki jagah chicken burger aaya" value={subject} onChange={event => setSubject(event.target.value)} error={showErrors ? errors.subject : undefined} />
        <FormField label="Tafseel" error={showErrors ? errors.description : undefined}>
          {({ id, describedBy }) => (
            <textarea id={id} rows={3} dir="auto" value={description} onChange={event => setDescription(event.target.value)} aria-invalid={showErrors && errors.description ? true : undefined} aria-describedby={describedBy} className={TEXTAREA} />
          )}
        </FormField>
        {lines.length > 0 ? (
          <fieldset className="rounded-control border border-line px-3.5 py-2.5">
            <legend className="px-1.5 text-xs font-semibold text-ink">Order ke kaun se item?</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-3 py-1.5">
              {lines.map(line => (
                <Checkbox key={line.id} label={itemText(line)} checked={ticked.includes(line.id)} onChange={on => setTicked(on ? [...ticked, line.id] : ticked.filter(id => id !== line.id))} />
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Select
            label="Zimmedar"
            value={assigned}
            onChange={event => setAssigned(event.target.value)}
            options={[{ value: '', label: NOBODY }, ...(staff.state.status === 'live' ? staff.state.rows.map(person => ({ value: person.id, label: person.name })) : [])]}
            error={staff.state.status === 'error' ? `Staff ki list nahi aa saki. ${staff.state.message}` : undefined}
          />
          <Input label="Kab tak hal ho" type="datetime-local" value={due} onChange={event => setDue(event.target.value)} />
        </div>
        {error ? (
          <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
            {error}{' '}
            {made ? (
              <Link to={`/pos/complaints?id=${encodeURIComponent(made.id)}`} className="font-bold underline">
                {made.complaint_no} kholein
              </Link>
            ) : null}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2.5">
          <Button variant="secondary" disabled={busy} onClick={() => void navigate(reviewId ? '/pos/reviews' : '/pos/complaints')}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Shikayat darj karein
          </Button>
        </div>
      </form>
      <LeaveDialog guard={guard} message="Yeh shikayat abhi save nahi hui." />
    </div>
  );
}
