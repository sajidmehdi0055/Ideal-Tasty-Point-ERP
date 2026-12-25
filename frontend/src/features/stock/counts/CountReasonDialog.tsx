import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { CircleAlertIcon } from '../../../design-system/icons';
import { describeCountError } from './messages';
import { MAX_COUNT_REASON_CHARS } from './types';

interface CountReasonDialogProps {
  title: string;
  intro: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** Under the field, e.g. "Do not write quantities here" for a recount (the counter reads it). */
  hint: string;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}

const FORM_ID = 'count-reason-form';

/** Reason-required confirm for "Chuni lines dobara ginwayein" (send back) and "Ginti radd karein" (cancel). */
export function CountReasonDialog({ title, intro, confirmLabel, danger = false, hint, onConfirm, onClose }: CountReasonDialogProps) {
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const trimmed = reason.trim();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    if (!trimmed) return setError('Wajah likhein.');
    if (trimmed.length > MAX_COUNT_REASON_CHARS) return setError(`Zyada se zyada ${MAX_COUNT_REASON_CHARS} huroof.`);
    setError(undefined);
    setSubmitting(true);
    try {
      await onConfirm(trimmed);
    } catch (failure) {
      setSubmitting(false);
      setFormError(describeCountError(failure));
    }
  }

  return (
    <Modal
      open
      size="small"
      title={title}
      onClose={onClose}
      dismissible={!submitting}
      dirty={trimmed !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Wapas
          </Button>
          <Button type="submit" form={FORM_ID} variant={danger ? 'danger' : 'primary'} loading={submitting}>
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        <div className="text-[13px] leading-5 text-ink-secondary">{intro}</div>
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={reasonId} className="text-xs font-semibold text-ink">
            Wajah (lazmi)
          </label>
          <textarea
            id={reasonId}
            rows={2}
            value={reason}
            onChange={event => {
              setReason(event.target.value);
              setError(undefined);
            }}
            disabled={submitting}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${reasonId}-hint`}
            className={`resize-y rounded-control border px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
              error ? 'border-danger-600' : 'border-line-strong'
            }`}
          />
          <div id={`${reasonId}-hint`} className="flex items-start justify-between gap-3 text-[11px]">
            {error ? (
              <p role="alert" className="font-medium text-danger-600">
                {error}
              </p>
            ) : (
              <p className="text-ink-muted">{hint}</p>
            )}
            <p className="shrink-0 text-ink-muted">
              {trimmed.length} / {MAX_COUNT_REASON_CHARS}
            </p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
