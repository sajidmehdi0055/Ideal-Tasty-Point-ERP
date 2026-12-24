import { useId, useState, type ReactNode } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { codeSuffix, describeStockError } from '../../stock/format';
import { cancelPurchaseOrder, closePurchaseOrder } from '../api';
import { REASON_MAX_LENGTH, type PurchaseOrderView } from '../types';

export type ReasonAction = 'cancel' | 'close';

interface ReasonDialogProps {
  action: ReasonAction;
  order: PurchaseOrderView;
  onDone: (order: PurchaseOrderView) => void;
  onClose: () => void;
}

const COPY: Record<ReasonAction, { title: (po: string) => string; confirm: string; explain: string }> = {
  cancel: {
    title: po => `Cancel ${po}?`,
    confirm: 'Cancel order',
    explain:
      'Use this when the order will not be delivered at all. Only an order without any receipt can be cancelled. A cancelled order is final — it cannot be edited or received against.',
  },
  close: {
    title: po => `Close ${po}?`,
    confirm: 'Close order',
    explain:
      'Use this when the remaining goods will not come. Goods already received stay as they are; nothing more can be received against this order. A closed order is final.',
  },
};

/**
 * ADR-0010 O-07: cancel (only while no receipt exists) and close (after a
 * partial receipt) both need a reason (1–500 characters) and are audited.
 * The server decides whether the status still allows it (409 PO_STATUS_CONFLICT).
 */
export function ReasonDialog({ action, order, onDone, onClose }: ReasonDialogProps) {
  const copy = COPY[action];
  return (
    <ReasonPrompt
      title={copy.title(order.po_number)}
      explain={copy.explain}
      keepLabel="Keep order"
      confirmLabel={copy.confirm}
      hint="Required. Saved with the order’s history."
      conflictCodes={['PO_STATUS_CONFLICT']}
      conflictAdvice="Close this dialog and refresh the order."
      onSubmit={async reason => {
        const updated = action === 'cancel' ? await cancelPurchaseOrder(order.id, reason) : await closePurchaseOrder(order.id, reason);
        onDone(updated);
      }}
      onClose={onClose}
    />
  );
}

interface ReasonPromptProps {
  title: string;
  explain: ReactNode;
  keepLabel: string;
  confirmLabel: string;
  /** Shown under the box while there is no error. */
  hint: string;
  /** 409 codes whose message is shown with `conflictAdvice`. */
  conflictCodes?: readonly string[];
  conflictAdvice?: string;
  /** Mahir 4.4: the box's label and the text when it is empty; default English. */
  labels?: { reason: string; missing: string };
  /** Mahir 4.4: the module's own error texts; default `describeStockError`. */
  describe?: (error: unknown) => string;
  /** Mahir 4.4: a second way to go on with the same (checked) reason, shown between the two buttons. */
  alternative?: { label: string; onSelect: (reason: string) => void };
  /** Mahir 4.4 Part C: the reason may stay empty (then `onSubmit` gets ''). */
  optional?: boolean;
  /** Mahir 4.6: the reason's length where it is not 1 … 500 (reject a stock adjustment: 3 … 200). */
  limits?: { min: number; max: number };
  /** Runs the write with the trimmed reason; a thrown error is shown in the dialog. */
  onSubmit: (reason: string) => Promise<void>;
  onClose: () => void;
}

/**
 * A final, audited action that needs a reason (1–500 characters): PO cancel /
 * close (ADR-0010 O-07) and Mahir 4.3 demand-line reject and demand cancel.
 */
export function ReasonPrompt({
  title,
  explain,
  keepLabel,
  confirmLabel,
  hint,
  conflictCodes = [],
  conflictAdvice = 'Close this dialog and refresh.',
  labels = { reason: 'Reason', missing: 'Enter a reason.' },
  describe = describeStockError,
  alternative,
  optional = false,
  limits = { min: 1, max: REASON_MAX_LENGTH },
  onSubmit,
  onClose,
}: ReasonPromptProps) {
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  /** The trimmed reason, or null with the error shown. */
  function checkedReason(): string | null {
    const trimmed = reason.trim();
    setFormError(undefined);
    if (!trimmed && !optional) {
      setReasonError(labels.missing);
      return null;
    }
    if (trimmed && trimmed.length < limits.min) {
      setReasonError(`Write at least ${limits.min} characters.`);
      return null;
    }
    if (trimmed.length > limits.max) {
      setReasonError(`Keep the reason to ${limits.max} characters or fewer.`);
      return null;
    }
    setReasonError(undefined);
    return trimmed;
  }

  async function handleConfirm() {
    const trimmed = checkedReason();
    if (trimmed === null) return;
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.length) {
        setReasonError(error.issues[0]?.message);
        return;
      }
      if (error instanceof ApiError && conflictCodes.includes(error.code)) {
        setFormError(`${error.message}${/[.!?]$/.test(error.message) ? '' : '.'} ${conflictAdvice} ${codeSuffix(error)}`);
        return;
      }
      setFormError(describe(error));
    }
  }

  return (
    <Modal
      open
      size="small"
      title={title}
      icon={<TriangleAlertIcon className="h-4 w-4 shrink-0 text-danger-700" />}
      onClose={onClose}
      dismissible={!submitting}
      dirty={reason.trim() !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            {keepLabel}
          </Button>
          {alternative ? (
            <Button
              variant="secondary"
              disabled={submitting}
              onClick={() => {
                const trimmed = checkedReason();
                if (trimmed !== null) alternative.onSelect(trimmed);
              }}
            >
              {alternative.label}
            </Button>
          ) : null}
          <Button variant="danger" onClick={() => void handleConfirm()} loading={submitting}>
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
        {formError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        {typeof explain === 'string' ? <p>{explain}</p> : explain}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={reasonId} className="text-xs font-semibold text-ink">
            {labels.reason}
            {optional ? null : <span className="ml-0.5 text-danger-600">*</span>}
          </label>
          <textarea
            id={reasonId}
            rows={3}
            value={reason}
            maxLength={limits.max}
            onChange={event => setReason(event.target.value)}
            disabled={submitting}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={`${reasonId}-hint`}
            className={`resize-y rounded-control border px-3 py-2 text-[13px] leading-5 text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted ${
              reasonError ? 'border-danger-600' : 'border-line-strong'
            }`}
          />
          <div id={`${reasonId}-hint`} className="flex items-start justify-between gap-3 text-[11px]">
            {reasonError ? (
              <span role="alert" className="text-xs font-medium text-danger-600">
                {reasonError}
              </span>
            ) : (
              <span className="text-ink-muted">{hint}</span>
            )}
            <span className="shrink-0 text-ink-muted tabular-nums">
              {reason.length} / {limits.max}
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
