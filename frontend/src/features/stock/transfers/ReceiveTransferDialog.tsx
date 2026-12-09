import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { formatQuantity } from '../../../lib/format';
import { lineName, lineUnit, type ItemLookup } from '../item-lookup';
import { codeSuffix, describeStockError } from '../format';
import { formatQuantityValue, parseQuantity, QUANTITY_INPUT_PATTERN } from '../quantity';
import { receiveTransfer } from './api';
import { NegativeStockDialog, negativeStockLines } from './NegativeStockDialog';
import {
  MAX_TRANSFER_REASON_CHARS,
  type NegativeStockLine,
  type StockTransfer,
  type StockTransferLine,
  type StockTransferReceiveInput,
} from './types';

interface LineInput {
  received: string;
  reason: string;
}

interface LineErrors {
  received?: string;
  reason?: string;
}

interface ReceiveTransferDialogProps {
  transfer: StockTransfer;
  fromLabel: string;
  toLabel: string;
  items: ItemLookup;
  onReceived: (transfer: StockTransfer) => void;
  /** 409 TRANSFER_STATUS_CONFLICT: someone else received or cancelled it; the list should reload. */
  onStale: () => void;
  /** Live data: shown above the form when the transfer changed elsewhere (design 7.3). */
  notice?: ReactNode;
  onClose: () => void;
  /**
   * ADR-0019 1.4a: the transfer goes into a kitchen (not kitchen ↔ its own
   * freezer). Then more than was sent is refused for every role on lines whose
   * item needs approval.
   */
  intoKitchen?: boolean;
}

const FORM_ID = 'receive-transfer-form';

/** Shown when a user without transfer.receive_excess enters more than was sent (server: 403 EXCESS_NOT_ALLOWED). */
export const EXCESS_NOT_ALLOWED_MESSAGE =
  'Receiving more than was sent needs a Manager. Enter the quantity sent and report the difference.';

/** Shown for an item that needs approval going into a kitchen (server: 409 EXCESS_NOT_ALLOWED_APPROVAL_ITEM). */
export const APPROVAL_EXCESS_MESSAGE =
  'This item needs approval for a kitchen: no more than was sent can be received. Enter the quantity sent and report the difference.';

/** Received − sent in millionths, or null while the received text is not a valid quantity. */
export function differenceOf(sent: string, received: string): bigint | null {
  const trimmed = received.trim();
  if (!QUANTITY_INPUT_PATTERN.test(trimmed)) return null;
  const sentValue = parseQuantity(sent);
  const receivedValue = parseQuantity(trimmed);
  if (sentValue === null || receivedValue === null) return null;
  return receivedValue - sentValue;
}

/** "−2", "+1.5" or "0" — the difference as shown on the line. */
function differenceText(difference: bigint): string {
  return difference === 0n ? '0' : formatQuantityValue(difference, { signed: true });
}

/**
 * Receive a transfer (ADR-0011 O-03/A-04, ADR-0016 D-03, ADR-0018): one action
 * for every line. Each line shows the Sent quantity (read-only), a Received
 * field that starts at the sent quantity, the Difference, and a Reason that is
 * required whenever the difference is not 0. A shortage is recorded as variance
 * and does not return to any location. More than sent is allowed (ADR-0018): the
 * extra is taken out of the sending location; if that takes its balance below
 * zero the server asks first (409 STOCK_WILL_GO_NEGATIVE → warning → save anyway).
 */
export function ReceiveTransferDialog({
  transfer, fromLabel, toLabel, items, onReceived, onStale, onClose, intoKitchen = false, notice,
}: ReceiveTransferDialogProps) {
  const [inputs, setInputs] = useState<Record<string, LineInput>>(() =>
    Object.fromEntries(transfer.lines.map(line => [line.id, { received: formatQuantity(line.sent_quantity).full.replace(/,/g, ''), reason: '' }])),
  );
  const [errors, setErrors] = useState<Record<string, LineErrors>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [negative, setNegative] = useState<NegativeStockLine[] | null>(null);
  // ADR-0018 addition (security review 2026-12-09): more than sent needs transfer.receive_excess.
  const mayReceiveExcess = useCan()('transfer.receive_excess');

  const inputOf = (line: StockTransferLine): LineInput => inputs[line.id] ?? { received: '', reason: '' };

  const dirty = transfer.lines.some(line => {
    const input = inputOf(line);
    return differenceOf(line.sent_quantity, input.received) !== 0n || input.reason.trim() !== '';
  });

  function setInput(lineId: string, patch: Partial<LineInput>) {
    setInputs(current => ({ ...current, [lineId]: { received: '', reason: '', ...current[lineId], ...patch } }));
    setErrors(current => {
      if (!current[lineId]) return current;
      const next = { ...current };
      delete next[lineId];
      return next;
    });
  }

  function validate(): Record<string, LineErrors> {
    const next: Record<string, LineErrors> = {};
    for (const line of transfer.lines) {
      const input = inputOf(line);
      const errs: LineErrors = {};
      const trimmed = input.received.trim();
      const difference = differenceOf(line.sent_quantity, trimmed);
      if (!trimmed) errs.received = 'Enter the quantity that arrived (0 if nothing arrived).';
      else if (difference === null) errs.received = 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 9.5.';
      else if (difference > 0n && !mayReceiveExcess) errs.received = EXCESS_NOT_ALLOWED_MESSAGE;
      else if (difference > 0n && intoKitchen && items.itemOf(line.item_id)?.needs_kitchen_approval) errs.received = APPROVAL_EXCESS_MESSAGE;
      else if (difference !== 0n) {
        if (!input.reason.trim()) errs.reason = 'A reason is required when the difference is not 0.';
        else if (input.reason.trim().length > MAX_TRANSFER_REASON_CHARS) errs.reason = `Use at most ${MAX_TRANSFER_REASON_CHARS} characters.`;
      }
      if (Object.keys(errs).length > 0) next[line.id] = errs;
    }
    return next;
  }

  function handleServerError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    const lineNo = /^line (\d+):/.exec(error.message)?.[1];
    const line = lineNo ? transfer.lines.find(entry => entry.line_no === Number(lineNo)) : undefined;
    switch (error.code) {
      case 'TRANSFER_STATUS_CONFLICT':
        setFormError(`${error.message}. Someone else has already received or cancelled it — close this dialog to see the latest. ${suffix}`);
        onStale();
        return;
      case 'RECEIVE_LINES_MISMATCH':
        setFormError(`The transfer's lines have changed since this dialog opened. Close it and open the transfer again. ${suffix}`);
        return;
      case 'STOCK_WILL_GO_NEGATIVE': {
        const negativeLines = negativeStockLines(error);
        if (negativeLines) setNegative(negativeLines);
        else setFormError(`${error.message} ${suffix}`);
        return;
      }
      case 'VARIANCE_REASON_REQUIRED':
        if (line) setErrors({ [line.id]: { reason: `A reason is required when the difference is not 0. ${suffix}` } });
        else setFormError(`${error.message} ${suffix}`);
        return;
      case 'EXCESS_NOT_ALLOWED':
        setFormError(`${EXCESS_NOT_ALLOWED_MESSAGE} ${suffix}`);
        return;
      case 'EXCESS_NOT_ALLOWED_APPROVAL_ITEM':
        setFormError(`${APPROVAL_EXCESS_MESSAGE} ${suffix}`);
        return;
      case 'VARIANCE_REASON_NOT_ALLOWED':
        if (line) setErrors({ [line.id]: { reason: `A reason is only kept when the difference is not 0. ${suffix}` } });
        else setFormError(`${error.message} ${suffix}`);
        return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        const target = field === 'lines' && typeof position === 'number' ? transfer.lines[position] : undefined;
        if (target) mapped[target.id] = { ...mapped[target.id], [lineField === 'variance_reason' ? 'reason' : 'received']: issue.message };
      }
      if (Object.keys(mapped).length > 0) {
        setErrors(mapped);
        return;
      }
    }
    if (error.status === 404) {
      setFormError(`This transfer no longer exists in your branch. ${suffix}`);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function receive(confirmNegative: boolean) {
    const body: StockTransferReceiveInput = {
      ...(confirmNegative ? { confirmNegative: true } : {}),
      lines: transfer.lines.map(line => {
        const input = inputOf(line);
        const difference = differenceOf(line.sent_quantity, input.received);
        return {
          line_id: line.id,
          received_quantity: input.received.trim(),
          // Only with a difference: otherwise the server refuses it (400 VARIANCE_REASON_NOT_ALLOWED).
          ...(difference !== null && difference !== 0n ? { variance_reason: input.reason.trim() } : {}),
        };
      }),
    };
    setSubmitting(true);
    try {
      onReceived(await receiveTransfer(transfer.id, body));
    } catch (error) {
      setSubmitting(false);
      setNegative(null);
      handleServerError(error);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0) return;
    void receive(false);
  }

  return (
    <Modal
      open
      size="medium"
      title={`Receive ${transfer.transfer_number}`}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting} className="font-semibold">
            Receive transfer
          </Button>
        </>
      )}
    >
      {negative ? (
        <NegativeStockDialog lines={negative} saving={submitting} onBack={() => setNegative(null)} onConfirm={() => void receive(true)} />
      ) : null}
      <form id={FORM_ID} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
        <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-2 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
          <dt className="text-ink-muted">From</dt>
          <dd className="text-[13px] font-medium text-ink">{fromLabel}</dd>
          <dt className="text-ink-muted">To</dt>
          <dd className="text-[13px] font-semibold text-ink">{toLabel}</dd>
        </dl>

        {formError ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <ul className="flex flex-col gap-2.5" aria-label="Transfer lines">
          {transfer.lines.map(line => {
            const input = inputOf(line);
            const unit = lineUnit(line, items);
            const name = lineName(line, items);
            const difference = differenceOf(line.sent_quantity, input.received);
            const excess = difference !== null && difference > 0n;
            const needsReason = difference !== null && difference !== 0n;
            const lineErrors = errors[line.id];
            return (
              <li key={line.id} aria-label={`Line ${line.line_no}: ${name}`} className="flex flex-col gap-3 rounded-control border border-line px-3.5 py-3">
                <span className="truncate text-[13px] font-semibold text-ink">{name}</span>
                <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-[92px_112px_92px_1fr]">
                  <Input
                    label={`Sent${unit ? ` (${unit})` : ''}`}
                    value={formatQuantity(line.sent_quantity).text}
                    readOnly
                    disabled
                    hint="From the transfer."
                  />
                  <Input
                    label={`Received${unit ? ` (${unit})` : ''}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={input.received}
                    onChange={event => setInput(line.id, { received: event.target.value })}
                    hint={mayReceiveExcess ? 'Change if the count differs.' : 'At most the sent quantity.'}
                    error={lineErrors?.received}
                    disabled={submitting}
                  />
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-semibold text-ink">Difference</span>
                    <output
                      aria-label={`Difference for ${name}`}
                      className={`flex h-10 items-center rounded-control bg-canvas-sunken px-3 text-[13px] font-semibold tabular-nums ${
                        difference === null || difference === 0n ? 'text-ink-secondary' : difference < 0n ? 'text-warning-700' : 'text-info-700'
                      }`}
                    >
                      {difference === null ? '—' : `${differenceText(difference)}${difference !== 0n && unit ? ` ${unit}` : ''}`}
                    </output>
                  </div>
                  <Input
                    label="Reason"
                    autoComplete="off"
                    maxLength={MAX_TRANSFER_REASON_CHARS + 50}
                    value={needsReason ? input.reason : ''}
                    onChange={event => setInput(line.id, { reason: event.target.value })}
                    placeholder={needsReason ? (excess ? 'e.g. Two extra bags arrived' : 'e.g. Bag torn on the way') : 'Not needed'}
                    hint={needsReason ? 'Required: the difference is not 0.' : 'Required only when the difference is not 0.'}
                    error={lineErrors?.reason}
                    disabled={submitting || !needsReason}
                  />
                </div>
                {excess && mayReceiveExcess ? (
                  <p className="text-xs text-info-700">
                    Extra of {formatQuantityValue(difference ?? 0n)} {unit} — taken out of {fromLabel}; its balance may go below
                    zero.
                  </p>
                ) : needsReason && !excess ? (
                  <p className="text-xs text-warning-700">
                    Shortage of {formatQuantityValue(-(difference ?? 0n))} {unit} — recorded on the transfer; it does not go back to
                    any location.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          All lines are received together. After receiving, the transfer is final — a mistake is corrected with a reverse
          transfer or a stock adjustment.
        </p>
      </form>
    </Modal>
  );
}
