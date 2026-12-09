import { useState, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { codeSuffix, describeStockError } from '../format';
import { parseQuantity, QUANTITY_INPUT_PATTERN } from '../quantity';
import { decideDemand } from './api';
import { MAX_REASON_CHARS, type Requisition, type RequisitionDecisionInput, type RequisitionLine } from './types';

type Choice = 'later' | 'approve' | 'reject';

interface Row {
  choice: Choice;
  quantity: string;
  reason: string;
}

interface RowErrors {
  quantity?: string;
  reason?: string;
}

interface ApproveLinesDialogProps {
  /** Live data: shown above the form when the demand changed elsewhere (design 7.3). */
  notice?: ReactNode;
  demand: Requisition;
  onDone: (demand: Requisition) => void;
  /** 409: the demand changed meanwhile (decided, closed, cancelled); the page reloads. */
  onStale: () => void;
  onClose: () => void;
}

const plain = (value: string) => formatQuantity(value).full.replace(/,/g, '');

/**
 * Approve lines (ADR-0019 D-03, OQ-11): one row per waiting line — approve
 * the requested quantity or a lower one (a reason is optional), reject (reason
 * required), or leave it for later. "Approve all" approves every row in full.
 * Decisions are final. One Save.
 */
export function ApproveLinesDialog({ demand, onDone, onStale, onClose, notice }: ApproveLinesDialogProps) {
  const lines = demand.lines.filter(line => line.approval_state === 'WAITING' && !line.closed);
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(lines.map(line => [line.id, { choice: 'later' as Choice, quantity: plain(line.requested_quantity), reason: '' }])),
  );
  const [errors, setErrors] = useState<Record<string, RowErrors>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const rowOf = (line: RequisitionLine): Row => rows[line.id] ?? { choice: 'later', quantity: '', reason: '' };
  const decided = lines.filter(line => rowOf(line).choice !== 'later');
  const dirty = decided.length > 0;

  function setRow(id: string, patch: Partial<Row>) {
    setRows(current => ({ ...current, [id]: { choice: 'later', quantity: '', reason: '', ...current[id], ...patch } }));
    setErrors(current => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function validate(): Record<string, RowErrors> {
    const next: Record<string, RowErrors> = {};
    for (const line of decided) {
      const row = rowOf(line);
      const errs: RowErrors = {};
      if (row.choice === 'approve') {
        const text = row.quantity.trim();
        const value = QUANTITY_INPUT_PATTERN.test(text) ? parseQuantity(text) : null;
        const requested = parseQuantity(line.requested_quantity) ?? 0n;
        const sent = parseQuantity(line.sent_quantity) ?? 0n;
        if (value === null) errs.quantity = 'Enter a quantity, e.g. 8 or 8.5.';
        else if (value <= 0n) errs.quantity = 'Approve more than 0, or reject the line.';
        else if (value > requested) errs.quantity = `At most the ${formatQuantity(line.requested_quantity).text} requested.`;
        else if (value < sent) errs.quantity = `At least the ${formatQuantity(line.sent_quantity).text} already sent.`;
      }
      if (row.choice === 'reject' && !row.reason.trim()) errs.reason = 'A rejection needs a reason.';
      if (row.reason.trim().length > MAX_REASON_CHARS) errs.reason = `Use at most ${MAX_REASON_CHARS} characters.`;
      if (Object.keys(errs).length > 0) next[line.id] = errs;
    }
    return next;
  }

  async function save() {
    setFormError(undefined);
    if (decided.length === 0) {
      setFormError('Choose Approve or Reject for at least one line.');
      return;
    }
    const clientErrors = validate();
    setErrors(clientErrors);
    if (Object.keys(clientErrors).length > 0) return;
    const input: RequisitionDecisionInput = {
      lines: decided.map(line => {
        const row = rowOf(line);
        const reason = row.reason.trim();
        return row.choice === 'approve'
          ? { line_id: line.id, decision: 'APPROVE', approved_quantity: row.quantity.trim(), ...(reason ? { reason } : {}) }
          : { line_id: line.id, decision: 'REJECT', reason };
      }),
    };
    setSubmitting(true);
    try {
      onDone(await decideDemand(demand.id, input));
    } catch (error) {
      setSubmitting(false);
      if (!(error instanceof ApiError)) {
        setFormError(describeStockError(error));
        return;
      }
      const suffix = codeSuffix(error);
      if (['ALREADY_DECIDED', 'REQUISITION_STATUS_CONFLICT', 'LINE_ALREADY_CLOSED', 'APPROVAL_NOT_NEEDED'].includes(error.code)) {
        setFormError(`${error.message}. Someone changed this demand meanwhile — close this dialog to see the latest. ${suffix}`);
        onStale();
      } else if (error.code === 'APPROVED_QUANTITY_INVALID' || error.code === 'REJECT_REASON_REQUIRED') {
        setFormError(`${error.message} ${suffix}`);
      } else setFormError(describeStockError(error));
    }
  }

  return (
    <Modal
      open
      size="medium"
      title={`Approve lines — ${demand.requisition_number}`}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={() => void save()} loading={submitting} className="font-semibold">
            Save decisions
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
        <div className="flex items-center justify-between gap-3">
          <p className="text-[13px] text-ink-secondary">
            {lines.length} {lines.length === 1 ? 'line waits' : 'lines wait'} for a decision from {demand.kitchen_location_name}.
          </p>
          <Button
            variant="secondary"
            size="sm"
            disabled={submitting}
            onClick={() => {
              setRows(current =>
                Object.fromEntries(lines.map(line => [line.id, { ...current[line.id]!, choice: 'approve' as Choice, quantity: plain(line.requested_quantity) }])),
              );
              setErrors({});
            }}
          >
            Approve all
          </Button>
        </div>
        {lines.map(line => {
          const row = rowOf(line);
          const unit = unitLabel(line.base_uom);
          const rowErrors = errors[line.id];
          return (
            <fieldset key={line.id} aria-label={`${line.item_name} decision`} className="flex flex-col gap-3 rounded-control border border-line px-3.5 pb-3.5 pt-2.5">
              <legend className="sr-only">{line.item_name}</legend>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[13px] font-semibold text-ink">
                  {line.item_name} <span className="text-xs font-medium text-ink-muted">{line.item_code}</span>
                </span>
                <span className="text-[13px] tabular-nums text-ink-secondary">
                  Requested {formatQuantity(line.requested_quantity).text} {unit}
                  {line.note ? ` · ${line.note}` : ''}
                </span>
              </div>
              <div role="radiogroup" aria-label={`Decision for ${line.item_name}`} className="flex flex-wrap gap-4 text-[13px]">
                {(['approve', 'reject', 'later'] as const).map(choice => (
                  <label key={choice} className="flex cursor-pointer items-center gap-1.5 font-medium text-ink-secondary">
                    <input
                      type="radio"
                      name={`decision-${line.id}`}
                      checked={row.choice === choice}
                      onChange={() => setRow(line.id, { choice })}
                      disabled={submitting}
                      className="h-4 w-4 accent-action"
                    />
                    {choice === 'approve' ? 'Approve' : choice === 'reject' ? 'Reject' : 'Decide later'}
                  </label>
                ))}
              </div>
              {row.choice !== 'later' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[0.8fr_1.6fr]">
                  {row.choice === 'approve' ? (
                    <Input
                      label={`Approved quantity (${unit})`}
                      inputMode="decimal"
                      value={row.quantity}
                      onChange={event => setRow(line.id, { quantity: event.target.value })}
                      hint="The requested quantity, or lower."
                      error={rowErrors?.quantity}
                      disabled={submitting}
                    />
                  ) : (
                    <span className="hidden sm:block" />
                  )}
                  <Input
                    label={row.choice === 'reject' ? 'Reason' : 'Reason (optional)'}
                    required={row.choice === 'reject'}
                    value={row.reason}
                    maxLength={MAX_REASON_CHARS}
                    onChange={event => setRow(line.id, { reason: event.target.value })}
                    placeholder={row.choice === 'reject' ? 'e.g. Not on today’s menu' : 'e.g. Only 8 kg needed today'}
                    error={rowErrors?.reason}
                    disabled={submitting}
                  />
                </div>
              ) : null}
            </fieldset>
          );
        })}
        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          A decision is final. If the kitchen needs more later, it makes a new demand.
        </p>
      </div>
    </Modal>
  );
}
