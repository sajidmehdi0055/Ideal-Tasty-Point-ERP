import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { codeSuffix, describeStockError } from '../format';
import { cancelTransfer } from './api';
import { MAX_TRANSFER_REASON_CHARS, type StockTransfer } from './types';

interface CancelTransferDialogProps {
  transfer: StockTransfer;
  fromLabel: string;
  toLabel: string;
  onCancelled: (transfer: StockTransfer) => void;
  /** 409 TRANSFER_STATUS_CONFLICT: already received or cancelled; the list should reload. */
  onStale: () => void;
  /** Live data: shown above the form when the transfer changed elsewhere (design 7.3). */
  notice?: ReactNode;
  onClose: () => void;
}

const FORM_ID = 'cancel-transfer-form';

/**
 * Cancel a transfer before it is received (ADR-0011 O-05): a reason is
 * required and the full sent quantity goes back to the source. Final.
 */
export function CancelTransferDialog({ transfer, fromLabel, toLabel, onCancelled, onStale, onClose, notice }: CancelTransferDialogProps) {
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const trimmed = reason.trim();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    if (!trimmed) {
      setError('A reason is required.');
      return;
    }
    if (trimmed.length > MAX_TRANSFER_REASON_CHARS) {
      setError(`Use at most ${MAX_TRANSFER_REASON_CHARS} characters.`);
      return;
    }
    setError(undefined);
    setSubmitting(true);
    try {
      onCancelled(await cancelTransfer(transfer.id, trimmed));
    } catch (failure) {
      setSubmitting(false);
      if (failure instanceof ApiError && failure.code === 'TRANSFER_STATUS_CONFLICT') {
        setFormError(`${failure.message}. Someone else has already received or cancelled it — close this dialog to see the latest. ${codeSuffix(failure)}`);
        onStale();
      } else if (failure instanceof ApiError && failure.code === 'VALIDATION_ERROR' && failure.issues?.[0]) {
        setError(failure.issues[0].message);
      } else if (failure instanceof ApiError && failure.status === 404) {
        setFormError(`This transfer no longer exists in your branch. ${codeSuffix(failure)}`);
      } else {
        setFormError(describeStockError(failure));
      }
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Cancel ${transfer.transfer_number}?`}
      icon={<TriangleAlertIcon className="h-[18px] w-[18px] text-danger-600" />}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      dirty={trimmed !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Keep transfer
          </Button>
          <Button type="submit" variant="danger" form={FORM_ID} loading={submitting}>
            Cancel transfer
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        <p className="text-[13px] leading-5 text-ink-secondary">
          The transfer from <span className="font-semibold text-ink">{fromLabel}</span> to{' '}
          <span className="font-semibold text-ink">{toLabel}</span> will not be received. The full sent quantity goes back
          to {fromLabel}. A cancelled transfer is final.
        </p>
        {formError ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={reasonId} className="text-xs font-semibold text-ink">
            Reason (required)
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
            className={`resize-y rounded-control border px-3 py-2 text-[13px] leading-5 text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted ${
              error ? 'border-danger-600' : 'border-line-strong'
            }`}
          />
          <div id={`${reasonId}-hint`} className="flex items-start justify-between gap-3 text-[11px]">
            {error ? (
              <p role="alert" className="font-medium text-danger-600">
                {error}
              </p>
            ) : (
              <p className="text-ink-muted">Kept on the transfer and in the audit trail.</p>
            )}
            <p className={`shrink-0 ${trimmed.length > MAX_TRANSFER_REASON_CHARS ? 'font-semibold text-danger-600' : 'text-ink-muted'}`}>
              {trimmed.length} / {MAX_TRANSFER_REASON_CHARS}
            </p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
