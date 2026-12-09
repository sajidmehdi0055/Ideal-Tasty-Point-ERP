import { useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { codeSuffix, describeStockError } from '../format';
import { cancelDemand } from './api';
import { MAX_REASON_CHARS, type Requisition } from './types';

interface CancelDemandDialogProps {
  /** Live data: shown above the form when the demand changed elsewhere (design 7.3). */
  notice?: ReactNode;
  demand: Requisition;
  onDone: (demand: Requisition) => void;
  onClose: () => void;
}

/** Cancel a demand (ADR-0019 D-03): only while nothing is sent, with a reason; final. */
export function CancelDemandDialog({ demand, onDone, onClose, notice }: CancelDemandDialogProps) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  async function confirm() {
    const trimmed = reason.trim();
    setFormError(undefined);
    if (!trimmed) {
      setReasonError('Enter a reason.');
      return;
    }
    if (trimmed.length > MAX_REASON_CHARS) {
      setReasonError(`Use at most ${MAX_REASON_CHARS} characters.`);
      return;
    }
    setReasonError(undefined);
    setSubmitting(true);
    try {
      onDone(await cancelDemand(demand.id, trimmed));
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'REQUISITION_STATUS_CONFLICT') {
        setFormError(`Something was already sent from this demand, so it can no longer be cancelled. ${codeSuffix(error)}`);
      } else if (error instanceof ApiError && error.code === 'FORBIDDEN') {
        setFormError(`Only the person who made this demand, or a Manager, can cancel it. ${codeSuffix(error)}`);
      } else setFormError(describeStockError(error));
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Cancel ${demand.requisition_number}?`}
      icon={<TriangleAlertIcon className="h-4 w-4 shrink-0 text-warning-700" />}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Keep demand
          </Button>
          <Button variant="danger" onClick={() => void confirm()} loading={submitting}>
            Cancel demand
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        <p className="text-[13px] text-ink-secondary">
          A cancelled demand is final: nothing can be approved or sent from it. Make a new demand if something is still needed.
        </p>
        <Input
          label="Reason"
          required
          value={reason}
          maxLength={MAX_REASON_CHARS}
          onChange={event => setReason(event.target.value)}
          placeholder="e.g. Ordered twice"
          error={reasonError}
          disabled={submitting}
        />
      </div>
    </Modal>
  );
}
