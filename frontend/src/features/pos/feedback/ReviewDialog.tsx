import { useId, useState, type FormEvent } from 'react';
import { Button, FormField, Modal, Select } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { describePosError } from '../messages';
import { createReview } from './api';
import { cleanText, TEXTAREA, textError } from './labels';
import { OrderContactFields, useOrderContact } from './OrderPicker';
import type { ReviewRow } from './types';

const PARTS = [
  ['food', 'Khana'],
  ['delivery', 'Delivery'],
  ['staff', 'Staff'],
] as const;
const RATING_OPTIONS = [{ value: '', label: 'Nahi bataya' }, ...[5, 4, 3, 2, 1].map(value => ({ value: String(value), label: `${value} / 5` }))];

/** "+ Review likhein" (R-8): at least one rating, and an order, a name or a phone. */
export function ReviewDialog({ onSaved, onClose }: { onSaved: (row: ReviewRow) => void; onClose: () => void }) {
  const formId = useId();
  const contact = useOrderContact();
  const [ratings, setRatings] = useState({ food: '', delivery: '', staff: '' });
  const [remark, setRemark] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [key, setKey] = useState(newIdempotencyKey);
  const remarkError = textError(remark, 1, 500);
  const rated = Object.values(ratings).some(Boolean);
  const known = Boolean(contact.order || contact.body.contact_name || contact.body.contact_phone);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShowErrors(true);
    setError(undefined);
    if (contact.errors.name || contact.errors.phone || remarkError) return;
    if (!known) return setError('Order, naam ya phone mein se koi aik dein.');
    if (!rated) return setError('Khana, delivery ya staff mein se kam se kam aik number dein.');
    setBusy(true);
    const given = (value: string) => (value ? Number(value) : undefined);
    try {
      onSaved(await createReview({ ...contact.body, food: given(ratings.food), delivery: given(ratings.delivery), staff: given(ratings.staff), remark: cleanText(remark) }, key));
    } catch (failure) {
      setBusy(false);
      if (failure instanceof ApiError && failure.code === 'IDEMPOTENCY_CONFLICT') {
        setKey(newIdempotencyKey());
        setError('Pehli dafa shayad yeh review save ho chuka hai. Pehle list mein dekhein; wahan na ho to dobara save karein.');
      } else setError(describePosError(failure));
    }
  }

  return (
    <Modal
      open
      size="medium"
      title="Review likhein"
      onClose={onClose}
      dismissible={!busy}
      dirty={known || rated || remark !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy}>
            Review save karein
          </Button>
        </>
      )}
    >
      <form id={formId} noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-3.5">
        <OrderContactFields contact={contact} showErrors={showErrors} />
        <div className="grid gap-3.5 sm:grid-cols-3">
          {PARTS.map(([part, label]) => (
            <Select key={part} label={label} value={ratings[part]} onChange={event => setRatings({ ...ratings, [part]: event.target.value })} options={RATING_OPTIONS} />
          ))}
        </div>
        <FormField label="Baat" error={showErrors ? remarkError : undefined}>
          {({ id, describedBy }) => <textarea id={id} rows={3} dir="auto" value={remark} onChange={event => setRemark(event.target.value)} aria-invalid={showErrors && remarkError ? true : undefined} aria-describedby={describedBy} className={TEXTAREA} />}
        </FormField>
        {error ? <p role="alert" className="rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">{error}</p> : null}
        <p className="text-[12.5px] text-ink-muted">Save ke baad review badla ya mitaya nahi ja sakta.</p>
      </form>
    </Modal>
  );
}
