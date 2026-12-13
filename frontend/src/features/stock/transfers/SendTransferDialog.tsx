import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { ArrowRightIcon, CircleAlertIcon, InfoIcon, PlusIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { INACTIVE_MASTER_MESSAGES } from '../../../lib/inactive-masters';
import { formatQuantity, unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { listBalances } from '../api';
import { codeSuffix, describeStockError } from '../format';
import { ItemPicker } from '../ledger/ItemPicker';
import { locationPath, orderLocationTree } from '../locations-tree';
import { parseQuantity } from '../quantity';
import { checkPositiveDecimal, lineIndexFromMessage } from '../receiving/helpers';
import type { StockLocation } from '../types';
import { sendTransfer } from './api';
import { NegativeStockDialog, negativeStockLines } from './NegativeStockDialog';
import { MAX_TRANSFER_LINES, type NegativeStockLine, type StockTransfer } from './types';

interface Line {
  key: string;
  item: Item | null;
  quantity: string;
}

interface LineErrors {
  item?: string;
  quantity?: string;
}

interface FieldErrors {
  from?: string | undefined;
  to?: string | undefined;
  lines?: string | undefined;
  line?: Record<string, LineErrors>;
}

type Available = { status: 'off' } | { status: 'loading' } | { status: 'live'; locationId: string; byItem: Map<string, string> };

export interface TransferSent {
  transfer: StockTransfer;
  fromLabel: string;
  toLabel: string;
}

interface SendTransferDialogProps {
  locations: StockLocation[];
  /** stock.view: show what is available at the source (a hint; the server checks the balance). */
  canViewStock: boolean;
  onSent: (sent: TransferSent) => void;
  onClose: () => void;
  /**
   * RCP-1 / PRD-0 12.6 "Send to department": the form opens filled (the
   * source kitchen and the batch's item with its base quantity); everything
   * stays editable and is checked as usual.
   */
  prefill?: { fromId: string; lines: { item: Item; quantity: string }[] } | undefined;
}

let lineCounter = 0;
function newLine(): Line {
  lineCounter += 1;
  return { key: `transfer-line-${lineCounter}`, item: null, quantity: '' };
}

const FORM_ID = 'send-transfer-form';

/**
 * Send transfer (ADR-0011 O-02): stock leaves the source at once and is in
 * transit until the destination receives it. Both locations active and in
 * the branch, different from each other; quantities in each item's Base UOM
 * (O-04); 1–100 lines, each item once.
 */
export function SendTransferDialog({ locations, canViewStock, onSent, onClose, prefill }: SendTransferDialogProps) {
  const [fromId, setFromId] = useState(prefill?.fromId ?? '');
  const [toId, setToId] = useState('');
  const [lines, setLines] = useState<Line[]>(() =>
    prefill && prefill.lines.length > 0 ? prefill.lines.map(line => ({ ...newLine(), item: line.item, quantity: line.quantity })) : [newLine()],
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [available, setAvailable] = useState<Available>(() => (canViewStock && prefill?.fromId ? { status: 'loading' } : { status: 'off' }));
  /** ADR-0018 D-02: lines of a 409 STOCK_WILL_GO_NEGATIVE, shown before saving anyway. */
  const [negative, setNegative] = useState<NegativeStockLine[] | null>(null);
  /** ADR-0019 D-01: items refused with 409 APPROVAL_REQUIRED (they go to a kitchen only from an approved demand). */
  const [approvalItems, setApprovalItems] = useState<string[] | null>(null);

  const byId = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const activeRows = orderLocationTree(locations).filter(row => row.location.active);
  const options = activeRows.map(({ location, parent }) => ({
    value: location.id,
    label: parent ? `${location.name} · ${parent.name}` : location.name,
  }));
  const from = byId.get(fromId);
  const to = byId.get(toId);
  const fromLabel = from ? locationPath(from, byId) : '';
  const toLabel = to ? locationPath(to, byId) : '';

  useEffect(() => {
    if (!canViewStock || !fromId) return;
    let ignore = false;
    listBalances({ location_id: fromId })
      .then(balances => {
        if (!ignore) {
          setAvailable({ status: 'live', locationId: fromId, byItem: new Map(balances.map(balance => [balance.item_id, balance.quantity])) });
        }
      })
      .catch(() => {
        // Only a hint: the server still checks (409 NO_STOCK_RECORD / STOCK_WILL_GO_NEGATIVE).
        if (!ignore) setAvailable({ status: 'off' });
      });
    return () => {
      ignore = true;
    };
  }, [canViewStock, fromId]);

  /** The source balance for the hint; 'none' when the item has no stock entry there yet. */
  const availableFor = (itemId: string): string | 'none' | null => {
    if (available.status !== 'live' || available.locationId !== fromId) return null;
    return available.byItem.get(itemId) ?? 'none';
  };

  const dirty = fromId !== '' || toId !== '' || lines.some(line => line.item !== null || line.quantity.trim() !== '');

  function updateLine(key: string, patch: Partial<Line>) {
    setLines(current => current.map(line => (line.key === key ? { ...line, ...patch } : line)));
    setErrors(current => {
      if (!current.line?.[key]) return current;
      const next = { ...current.line };
      delete next[key];
      return { ...current, line: next };
    });
  }

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    const lineErrors: Record<string, LineErrors> = {};
    if (!from) next.from = 'Choose the location sending the stock.';
    if (!to) next.to = 'Choose the location receiving the stock.';
    else if (toId === fromId) next.to = 'Choose a location different from the source.';
    const seen = new Map<string, number>();
    lines.forEach((line, index) => {
      const errs: LineErrors = {};
      if (!line.item) errs.item = 'Choose an item.';
      else if (seen.has(line.item.id)) {
        errs.item = `${line.item.item_name} is already on line ${(seen.get(line.item.id) ?? 0) + 1} — combine the quantities into one line.`;
      } else seen.set(line.item.id, index);
      const quantity = checkPositiveDecimal(line.quantity, 'Enter the quantity to send.');
      if ('error' in quantity) errs.quantity = quantity.error;
      if (Object.keys(errs).length > 0) lineErrors[line.key] = errs;
    });
    if (Object.keys(lineErrors).length > 0) next.line = lineErrors;
    return next;
  }

  function handleServerError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    const index = lineIndexFromMessage(error.message);
    const line = index === null ? undefined : lines[index];
    switch (error.code) {
      case 'APPROVAL_REQUIRED': {
        const names = Array.isArray(error.details?.lines)
          ? (error.details.lines as { item_name?: unknown }[]).map(entry => String(entry.item_name ?? '')).filter(Boolean)
          : [];
        setApprovalItems(names.length > 0 ? names : ['An item']);
        return;
      }
      case 'NO_STOCK_RECORD': {
        // ADR-0018 D-01: one plain sentence, on the line it concerns.
        const text = `Enter opening stock for this item at ${fromLabel || 'the source'} first.`;
        if (line) setErrors({ line: { [line.key]: { item: text } } });
        else setFormError(text);
        return;
      }
      case 'STOCK_WILL_GO_NEGATIVE': {
        const negativeLines = negativeStockLines(error);
        if (negativeLines) setNegative(negativeLines);
        else setFormError(`${error.message} ${suffix}`);
        return;
      }
      case 'ITEM_INACTIVE':
        if (line) setErrors({ line: { [line.key]: { item: `${INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE} ${suffix}` } } });
        else setFormError(`${error.message} ${suffix}`);
        return;
      case 'LOCATION_INACTIVE':
        if (/sent from/.test(error.message)) setErrors({ from: `${INACTIVE_MASTER_MESSAGES.LOCATION_INACTIVE} ${suffix}` });
        else setErrors({ to: `${INACTIVE_MASTER_MESSAGES.LOCATION_INACTIVE} ${suffix}` });
        return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: FieldErrors = {};
      const lineMap: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        if (field === 'from_location_id') mapped.from = issue.message;
        else if (field === 'to_location_id') mapped.to = issue.message;
        else if (field === 'lines' && typeof position === 'number' && lines[position]) {
          const key = lines[position].key;
          lineMap[key] = { ...lineMap[key], [lineField === 'item_id' ? 'item' : 'quantity']: issue.message };
        } else if (field === 'lines') mapped.lines = issue.message;
      }
      if (Object.keys(lineMap).length > 0) mapped.line = lineMap;
      if (Object.keys(mapped).length > 0) {
        setErrors(mapped);
        return;
      }
    }
    if (error.status === 404) {
      setFormError(`A location or item no longer exists in your branch — close this form, refresh and try again. ${suffix}`);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function send(confirmNegative: boolean) {
    setSubmitting(true);
    try {
      const transfer = await sendTransfer({
        ...(confirmNegative ? { confirmNegative: true } : {}),
        from_location_id: fromId,
        to_location_id: toId,
        lines: lines.map(line => ({ item_id: line.item?.id ?? '', quantity: line.quantity.trim() })),
      });
      onSent({ transfer, fromLabel, toLabel });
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
    setApprovalItems(null);
    if (Object.keys(clientErrors).length > 0) return;
    void send(false);
  }

  return (
    <Modal
      open
      size="medium"
      title="Send transfer"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting} className="font-semibold">
            Send transfer
          </Button>
        </>
      )}
    >
      {negative ? (
        <NegativeStockDialog lines={negative} saving={submitting} onBack={() => setNegative(null)} onConfirm={() => void send(true)} />
      ) : null}
      <form id={FORM_ID} noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
        {approvalItems ? (
          <div role="alert" className="flex items-start gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-sm text-warning-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">
                {approvalItems.join(', ')} {approvalItems.length === 1 ? 'needs' : 'need'} approval before it can be sent to a kitchen.
              </span>{' '}
              Send it from an approved demand, or remove it from this transfer.{' '}
              <Link to="/stock/demands" className="font-semibold underline underline-offset-2">
                Create a demand
              </Link>
            </span>
          </div>
        ) : null}
        {formError ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
          >
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[1fr_auto_1fr]">
          <Select
            label="From (source)"
            placeholder={options.length > 0 ? 'Choose a location' : 'No active locations'}
            options={options}
            value={fromId}
            onChange={event => {
              setFromId(event.target.value);
              setAvailable(canViewStock && event.target.value ? { status: 'loading' } : { status: 'off' });
              setErrors(current => ({ ...current, from: undefined, to: undefined }));
            }}
            hint="Stock leaves here when you send."
            error={errors.from}
            disabled={submitting}
          />
          <ArrowRightIcon className="mt-9 hidden h-4 w-4 text-ink-muted sm:block" />
          <Select
            label="To (destination)"
            placeholder={options.length > 0 ? 'Choose a location' : 'No active locations'}
            options={options.filter(option => option.value !== fromId)}
            value={toId === fromId ? '' : toId}
            onChange={event => {
              setToId(event.target.value);
              setErrors(current => ({ ...current, to: undefined }));
            }}
            hint="Added here only when received."
            error={errors.to}
            disabled={submitting}
          />
        </div>

        <section aria-label="Transfer lines" className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-xs font-semibold text-ink">
              Lines <span className="ml-1 font-normal text-ink-muted">({lines.length})</span>
            </h3>
            <p className="text-[11px] text-ink-muted">Quantity in each item's base unit</p>
          </div>
          {errors.lines ? (
            <p role="alert" className="text-xs font-medium text-danger-600">
              {errors.lines}
            </p>
          ) : null}
          {lines.map((line, index) => {
            const unit = line.item ? unitLabel(line.item.base_uom) : '';
            const have = line.item ? availableFor(line.item.id) : null;
            const wanted = checkPositiveDecimal(line.quantity, '');
            const haveValue = have !== null && have !== 'none' ? parseQuantity(have) : null;
            const short = haveValue !== null && 'value' in wanted && wanted.value > haveValue;
            let hint = unit ? `In ${unit}. Above zero, up to 6 decimals.` : 'In the item’s base unit.';
            if (have === 'none') hint = `No stock entry at ${fromLabel} yet.`;
            else if (have !== null) hint = `${formatQuantity(have).text} ${unit} available at ${fromLabel}.`;
            const lineError = errors.line?.[line.key];
            return (
              <fieldset key={line.key} aria-label={`Line ${index + 1}`} className="flex flex-col gap-3 rounded-control border border-line px-3.5 pb-3.5 pt-2.5">
                <legend className="sr-only">Line {index + 1}</legend>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Line {index + 1}</span>
                  {lines.length > 1 ? (
                    <Button
                      variant="danger-text"
                      size="xs"
                      onClick={() => setLines(current => current.filter(entry => entry.key !== line.key))}
                      disabled={submitting}
                      aria-label={`Remove line ${index + 1}`}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.7fr_1fr]">
                  <ItemPicker value={line.item} onChange={item => updateLine(line.key, { item })} error={lineError?.item} disabled={submitting} />
                  <Input
                    label={`Quantity${unit ? ` (${unit})` : ''}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={line.quantity}
                    onChange={event => updateLine(line.key, { quantity: event.target.value })}
                    hint={
                      short
                        ? `More than the ${formatQuantity(have ?? '0').text} ${unit} at ${fromLabel}: its balance will go below zero.`
                        : hint
                    }
                    error={lineError?.quantity}
                    disabled={submitting}
                  />
                </div>
              </fieldset>
            );
          })}
          <div className="flex items-center justify-between gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setLines(current => (current.length >= MAX_TRANSFER_LINES ? current : [...current, newLine()]))}
              disabled={submitting || lines.length >= MAX_TRANSFER_LINES}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add line
            </Button>
            {lines.length >= MAX_TRANSFER_LINES ? (
              <p className="text-[11px] text-ink-muted">A transfer can have at most {MAX_TRANSFER_LINES} lines.</p>
            ) : null}
          </div>
        </section>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          The stock leaves {fromLabel || 'the source'} as soon as you send and shows as in transit until{' '}
          {toLabel || 'the destination'} receives it. Until then the transfer can be cancelled with a reason.
        </p>
      </form>
    </Modal>
  );
}
