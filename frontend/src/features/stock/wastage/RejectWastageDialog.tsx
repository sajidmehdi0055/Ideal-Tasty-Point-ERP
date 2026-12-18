import { useId, useState, type FormEvent } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { CircleAlertIcon } from '../../../design-system/icons';
import { cleanFreeText, freeTextError, textLength } from '../../recipes/text';
import { DECISION_NOTE_MIN, describeWastageError, NOTE_MAX, thingName } from './messages';
import type { WastageRow } from './types';

const FORM_ID = 'wastage-reject-form';

/** "Rad" (contract 1.2): a note of 3 to 200 characters is required; stock does not change. */
export function RejectWastageDialog({ row, onReject, onClose }: { row: WastageRow; onReject: (note: string) => Promise<void>; onClose: () => void }) {
  const noteId = useId();
  const [note, setNote] = useState('');
  const [showError, setShowError] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const error = freeTextError(note, 'The note', DECISION_NOTE_MIN, NOTE_MAX, true);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    if (error) {
      setShowError(true);
      return;
    }
    setBusy(true);
    try {
      await onReject(cleanFreeText(note));
    } catch (failure) {
      setBusy(false);
      setFormError(describeWastageError(failure));
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Reject ${row.wastage_number ?? 'wastage'}`}
      onClose={onClose}
      dismissible={!busy}
      dirty={note.trim() !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={busy}>
            Back
          </Button>
          <Button type="submit" form={FORM_ID} variant="danger" loading={busy}>
            Rad karo
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-3">
        <p className="text-[13px] leading-5 text-ink-secondary">
          {thingName(row)} — stock will not change.
        </p>
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        <label htmlFor={noteId} className="text-xs font-semibold text-ink">
          Note (required)
        </label>
        <textarea
          id={noteId}
          rows={2}
          dir="auto"
          value={note}
          onChange={event => setNote(event.target.value)}
          disabled={busy}
          aria-invalid={showError && error ? true : undefined}
          className={`resize-y rounded-control border px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
            showError && error ? 'border-danger-600' : 'border-line-strong'
          }`}
        />
        <div className="flex justify-between gap-3 text-[11px]">
          {showError && error ? <p role="alert" className="font-medium text-danger-600">{error}</p> : <span className="text-ink-muted">{DECISION_NOTE_MIN} to {NOTE_MAX} characters.</span>}
          <span className="shrink-0 text-ink-muted">{textLength(cleanFreeText(note))} / {NOTE_MAX}</span>
        </div>
      </form>
    </Modal>
  );
}
