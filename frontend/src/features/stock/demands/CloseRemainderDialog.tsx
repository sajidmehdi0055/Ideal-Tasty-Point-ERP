import { useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { CircleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { codeSuffix, describeStockError } from '../format';
import { isPositiveQuantity } from '../quantity';
import { closeDemandLines } from './api';
import { ApprovalBadge } from './badges';
import { MAX_REASON_CHARS, type Requisition } from './types';

interface CloseRemainderDialogProps {
  /** Live data: shown above the form when the demand changed elsewhere (design 7.3). */
  notice?: ReactNode;
  demand: Requisition;
  onDone: (demand: Requisition) => void;
  onStale: () => void;
  onClose: () => void;
}

/**
 * Close remainder (ADR-0019 D-03): "the rest is not coming". Tick the lines
 * with an open quantity; one reason (required) is kept on each ticked line.
 * Closing is final for that line.
 */
export function CloseRemainderDialog({ demand, onDone, onStale, onClose, notice }: CloseRemainderDialogProps) {
  const lines = demand.lines.filter(line => !line.closed && isPositiveQuantity(line.open_quantity));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  async function save() {
    setFormError(undefined);
    const trimmed = reason.trim();
    if (picked.size === 0) {
      setFormError('Tick at least one line to close.');
      return;
    }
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
      onDone(await closeDemandLines(demand.id, lines.filter(line => picked.has(line.id)).map(line => ({ line_id: line.id, reason: trimmed }))));
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && ['LINE_ALREADY_CLOSED', 'NOTHING_OPEN', 'REQUISITION_STATUS_CONFLICT'].includes(error.code)) {
        setFormError(`${error.message}. The demand changed meanwhile — close this dialog to see the latest. ${codeSuffix(error)}`);
        onStale();
      } else setFormError(describeStockError(error));
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={`Close remainder — ${demand.requisition_number}`}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      dirty={picked.size > 0 || reason.trim() !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void save()} loading={submitting}>
            Close {picked.size > 0 ? picked.size : ''} {picked.size === 1 ? 'line' : 'lines'}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        <p className="text-[13px] text-ink-secondary">
          Use this when the rest of a line will not be sent. The kitchen sees the reason. A closed line cannot be reopened.
        </p>
        <ul className="divide-y divide-line rounded-control border border-line">
          {lines.map(line => (
            <li key={line.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <input
                type="checkbox"
                aria-label={`Close ${line.item_name}`}
                checked={picked.has(line.id)}
                onChange={event =>
                  setPicked(current => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(line.id);
                    else next.delete(line.id);
                    return next;
                  })
                }
                disabled={submitting}
                className="h-4 w-4 cursor-pointer accent-action"
              />
              <span className="flex-1 font-medium text-ink">{line.item_name}</span>
              {line.approval_state === 'WAITING' ? <ApprovalBadge state="WAITING" /> : null}
              <span className="tabular-nums text-ink-secondary">
                {formatQuantity(line.open_quantity).text} {unitLabel(line.base_uom)} open
              </span>
            </li>
          ))}
        </ul>
        <Input
          label="Reason"
          required
          value={reason}
          maxLength={MAX_REASON_CHARS}
          onChange={event => setReason(event.target.value)}
          placeholder="e.g. Not in stock this week"
          error={reasonError}
          disabled={submitting}
        />
      </div>
    </Modal>
  );
}
