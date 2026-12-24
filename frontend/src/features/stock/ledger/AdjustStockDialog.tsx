import { useId, useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { ArrowRightIcon, CircleAlertIcon, InfoIcon, MinusIcon, PlusIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { unitLabel } from '../../../lib/format';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { createAdjustment } from '../adjustments/api';
import { cleanNote, describeAdjustmentError, NOTE_MAX, noteError, noteLabel, reasonsFor } from '../adjustments/messages';
import { useAdjustmentReasons } from '../adjustments/parts';
import type { AdjustmentDocument, Direction } from '../adjustments/types';
import { codeSuffix } from '../format';
import { formatExactQuantity, formatQuantityValue, parseQuantity, QUANTITY_INPUT_PATTERN } from '../quantity';
import type { StockBalance } from '../types';

interface FieldErrors {
  direction?: string;
  quantity?: string;
  reason?: string;
  note?: string;
}

interface AdjustStockDialogProps {
  balance: StockBalance;
  /** "Main Store › Freezer 1" for the summary. */
  locationLabel: string;
  /** The one-line document the save made: POSTED (stock changed) or PENDING (waits for an Owner / Manager, D-4). */
  onSaved: (document: AdjustmentDocument) => void;
  onClose: () => void;
}

/**
 * G3 / G5 — Adjust stock from a balance row. The item and location come from
 * the row, so no item picker is needed. Mahir 4.6 (contract 1.5; design
 * docs/design/mahir-4.6/Ledger.dc.html): the reason is chosen from the
 * adjustment reasons of the direction (kam / zyada), with a note where the
 * reason needs one, and the save writes a one-line `ADJ-` document. The
 * "balance after saving" preview is client-side; the server's 409
 * NEGATIVE_BALANCE stays the final guard.
 */
export function AdjustStockDialog({ balance, locationLabel, onSaved, onClose }: AdjustStockDialogProps) {
  const directionId = useId();
  const reasons = useAdjustmentReasons();
  const [direction, setDirection] = useState<Direction | null>(null);
  const [quantity, setQuantity] = useState('');
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  // One key per document: kept for a Retry of the same body.
  const [sent, setSent] = useState<{ key: string; body: string } | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const unit = unitLabel(balance.base_uom);
  const current = parseQuantity(balance.quantity);
  const trimmedQuantity = quantity.trim();
  const amount = QUANTITY_INPUT_PATTERN.test(trimmedQuantity) ? parseQuantity(trimmedQuantity) : null;
  const after =
    current !== null && amount !== null && amount > 0n && direction
      ? current + (direction === 'UP' ? amount : -amount)
      : null;
  const offered = reasons.state.status === 'live' && direction ? reasonsFor(reasons.state.reasons, direction) : [];
  const reason = offered.find(entry => entry.id === reasonId) ?? null;
  const negativePreview = after !== null && after < 0n;

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    if (!direction) next.direction = 'Kam ya zyada chunein.';
    if (!trimmedQuantity) next.quantity = 'Enter a quantity.';
    else if (amount === null) next.quantity = 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 2.5.';
    else if (amount <= 0n) next.quantity = 'Quantity must be above zero.';
    if (!reason) next.reason = 'Wajah chunein.';
    const noteProblem = noteError(note, reason);
    if (noteProblem) next.note = noteProblem;
    return next;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0 || !direction || !reason) return;
    const body = {
      location_id: balance.location_id,
      lines: [{ item_id: balance.item_id, direction, quantity: trimmedQuantity, reason_id: reason.id, ...(cleanNote(note) ? { note: cleanNote(note) } : {}) }],
    };
    const text = JSON.stringify(body);
    const key = sent && sent.body === text ? sent.key : newIdempotencyKey();
    setSent({ key, body: text });
    setSubmitting(true);
    try {
      onSaved(await createAdjustment(body, key));
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'IDEMPOTENCY_CONFLICT') setSent(null);
      if (error instanceof ApiError && error.code === 'NEGATIVE_BALANCE') {
        setErrors({
          quantity: `Not enough stock: ${locationLabel} has ${formatExactQuantity(balance.quantity)} ${unit} of ${
            balance.item_name
          }. A balance cannot go below zero. ${codeSuffix(error)}`,
        });
        return;
      }
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.length) {
        const mapped: FieldErrors = {};
        for (const issue of error.issues) {
          // The one line's fields: `lines.0.quantity`, `lines.0.reason_id`, `lines.0.note`.
          const field = issue.path[issue.path.length - 1];
          if (field === 'quantity') mapped.quantity = issue.message;
          if (field === 'reason_id') mapped.reason = issue.message;
          if (field === 'note') mapped.note = issue.message;
        }
        if (Object.keys(mapped).length > 0) {
          setErrors(mapped);
          return;
        }
      }
      if (error instanceof ApiError && error.code === 'LOCATION_INACTIVE') {
        setFormError(`${locationLabel} is inactive — stock cannot be recorded there. ${codeSuffix(error)}`);
      } else if (error instanceof ApiError && error.code === 'ITEM_INACTIVE') {
        setFormError(`${balance.item_name} is inactive — stock cannot be recorded for it. ${codeSuffix(error)}`);
      } else if (error instanceof ApiError && error.code === 'OPENING_REQUIRED') {
        setFormError(`Record opening stock or a receipt for this item here before adjusting it. ${codeSuffix(error)}`);
      } else if (error instanceof ApiError && error.code === 'ADJUSTMENT_NOTE_REQUIRED') {
        setErrors({ note: describeAdjustmentError(error) });
      } else {
        setFormError(describeAdjustmentError(error));
      }
    }
  }

  const segment = (value: Direction, label: string, Icon: typeof PlusIcon) => {
    const selected = direction === value;
    return (
      <label
        className={`flex h-[30px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[4px] text-[13px] transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
          selected ? 'bg-canvas font-semibold text-ink shadow-card' : 'font-medium text-ink-muted hover:text-ink'
        }`}
      >
        <input
          type="radio"
          name={directionId}
          value={value}
          checked={selected}
          disabled={submitting}
          onChange={() => {
            setDirection(value);
            // A reason of the other direction is not kept.
            if (reasons.state.status === 'live' && !reasonsFor(reasons.state.reasons, value).some(entry => entry.id === reasonId)) setReasonId('');
          }}
          className="sr-only"
        />
        <Icon className="h-3.5 w-3.5" />
        {label}
      </label>
    );
  };

  return (
    <Modal
      open
      size="small"
      title="Adjust stock"
      onClose={onClose}
      dismissible={!submitting}
      dirty={direction !== null || quantity.trim() !== '' || reasonId !== '' || note.trim() !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Wapas
          </Button>
          <Button type="submit" form="stock-adjust-form" loading={submitting} className="font-semibold">
            Save karein
          </Button>
        </>
      )}
    >
      <form id="stock-adjust-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-2 rounded-control bg-canvas-sunken px-3.5 py-3 text-xs leading-[normal]">
          <dt className="text-ink-muted">Item</dt>
          <dd className="text-[13px] font-semibold text-ink">
            {balance.item_name} · {balance.item_code}
          </dd>
          <dt className="text-ink-muted">Location</dt>
          <dd className="text-[13px] font-medium text-ink">{locationLabel}</dd>
          <dt className="text-ink-muted">Current balance</dt>
          <dd className="text-[13px] font-medium text-ink">
            {formatExactQuantity(balance.quantity)} {unit}
          </dd>
        </dl>

        {formError ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <fieldset className="flex flex-col gap-1.5" aria-describedby={errors.direction ? `${directionId}-error` : undefined}>
          <legend className="mb-1.5 text-xs font-semibold text-ink">Taraf</legend>
          <div className="flex rounded-control border border-line bg-canvas-sunken p-[3px]">
            {segment('DOWN', 'Kam karein', MinusIcon)}
            {segment('UP', 'Zyada karein', PlusIcon)}
          </div>
          {errors.direction ? (
            <p id={`${directionId}-error`} role="alert" className="text-xs font-medium text-danger-600">
              {errors.direction}
            </p>
          ) : null}
        </fieldset>

        <Input
          label={`Miqdar (${unit})`}
          inputMode="decimal"
          autoComplete="off"
          value={quantity}
          onChange={event => setQuantity(event.target.value)}
          hint={`In the item's base unit (${unit}). Up to 6 decimals.`}
          error={errors.quantity}
          disabled={submitting}
        />

        {reasons.state.status === 'error' ? (
          <p role="alert" className="text-xs font-medium text-danger-600">
            {reasons.state.message}{' '}
            <button type="button" className="font-semibold underline" onClick={reasons.retry}>
              Retry
            </button>
          </p>
        ) : null}
        <Select
          label="Wajah"
          value={reason?.id ?? ''}
          placeholder={reasons.state.status === 'loading' ? 'Loading…' : direction ? 'Chunein…' : 'Pehle kam / zyada chunein'}
          options={offered.map(entry => ({ value: entry.id, label: entry.name }))}
          onChange={event => setReasonId(event.target.value)}
          disabled={submitting || !direction || reasons.state.status !== 'live'}
          error={errors.reason}
        />
        <Input
          label={noteLabel(reason)}
          value={note}
          maxLength={NOTE_MAX + 20}
          dir="auto"
          onChange={event => setNote(event.target.value)}
          hint="Ledger aur audit mein nazar aata hai."
          error={errors.note}
          disabled={submitting}
        />

        <div
          className={`flex items-center justify-between gap-3 rounded-control px-3.5 py-2.5 text-xs ${
            negativePreview ? 'bg-danger-50' : 'bg-canvas-sunken'
          }`}
          data-testid="adjust-preview"
        >
          <span className="text-ink-muted">Balance after saving</span>
          <span className="flex items-center gap-2 text-[13px] font-medium text-ink-secondary">
            {formatExactQuantity(balance.quantity)} {unit}
            <ArrowRightIcon className="h-3.5 w-3.5" />
            <span className={`font-semibold ${negativePreview ? 'text-danger-700' : 'text-ink'}`}>
              {after === null ? '—' : `${formatQuantityValue(after)} ${unit}`}
            </span>
          </span>
        </div>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          An adjustment is a permanent ledger entry. It cannot be edited later — a mistake is corrected with another
          adjustment.
        </p>
      </form>
    </Modal>
  );
}
