import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { ArrowRightIcon, CircleAlertIcon, InfoIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { INACTIVE_MASTER_MESSAGES } from '../../../lib/inactive-masters';
import { listLocations } from '../api';
import { codeSuffix, describeStockError } from '../format';
import { locationPath, orderLocationTree } from '../locations-tree';
import { parseQuantity, QUANTITY_INPUT_PATTERN } from '../quantity';
import { NegativeStockDialog, negativeStockLines } from '../transfers/NegativeStockDialog';
import type { NegativeStockLine, StockTransfer } from '../transfers/types';
import type { StockLocation } from '../types';
import { sendFromDemand } from './api';
import { ApprovalBadge } from './badges';
import { kitchenOf } from './helpers';
import type { Requisition, RequisitionLine } from './types';

interface SendFromDemandDialogProps {
  /** Live data: shown above the form when the demand changed elsewhere (design 7.3). */
  notice?: ReactNode;
  demand: Requisition;
  /** Mahir 4.5 ("Abhi bhejna hai"): the store chosen on that page starts as "From". */
  defaultFromId?: string;
  onSent: (result: { requisition: Requisition; transfer: StockTransfer }) => void;
  /** The demand changed meanwhile (approval, another send, cancel); the page reloads it. */
  onStale: () => void;
  onClose: () => void;
}

const plain = (value: string) => formatQuantity(value).full.replace(/,/g, '');

/**
 * Send from a demand (ADR-0019 D-03, ADR-0011 / ADR-0018 send path): "From" is
 * any active location outside the demand's kitchen; "To" is the kitchen or one
 * of its own freezers (OQ-1). Each ready line starts at what may still be sent
 * and can only be lowered (0 leaves the line out); waiting or rejected lines
 * are shown read-only. The minus-stock warning appears when needed.
 */
export function SendFromDemandDialog({ demand, defaultFromId, onSent, onStale, onClose, notice }: SendFromDemandDialogProps) {
  const canViewStock = useCan()('stock.view');
  const [locations, setLocations] = useState<StockLocation[] | 'loading' | 'error'>('loading');
  const [fromId, setFromId] = useState(defaultFromId ?? '');
  const [toId, setToId] = useState(demand.kitchen_location_id);
  const ready = demand.lines.filter(line => (parseQuantity(line.can_send_quantity) ?? 0n) > 0n);
  const blocked = demand.lines.filter(line => !line.closed && (line.approval_state === 'WAITING' || line.approval_state === 'REJECTED'));
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(ready.map(line => [line.id, plain(line.can_send_quantity)])));
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<{ from?: string | undefined; to?: string | undefined }>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [negative, setNegative] = useState<NegativeStockLine[] | null>(null);

  useEffect(() => {
    let ignore = false;
    listLocations()
      .then(result => {
        if (!ignore) setLocations(result);
      })
      .catch(() => {
        if (!ignore) setLocations('error');
      });
    return () => {
      ignore = true;
    };
  }, []);

  const byId = useMemo(() => new Map((Array.isArray(locations) ? locations : []).map(location => [location.id, location])), [locations]);
  const rows = Array.isArray(locations) ? orderLocationTree(locations).filter(row => row.location.active) : [];
  const label = ({ location, parent }: { location: StockLocation; parent: StockLocation | null | undefined }) =>
    parent ? `${location.name} · ${parent.name}` : location.name;
  const fromOptions = rows
    .filter(row => kitchenOf(row.location, byId) !== demand.kitchen_location_id)
    .map(row => ({ value: row.location.id, label: label(row) }));
  const toOptions = rows
    .filter(row => kitchenOf(row.location, byId) === demand.kitchen_location_id)
    .map(row => ({ value: row.location.id, label: label(row) }));
  const fromLocation = byId.get(fromId);
  const fromLabel = fromLocation ? locationPath(fromLocation, byId) : 'the source';

  const toSend = ready.filter(line => {
    const value = QUANTITY_INPUT_PATTERN.test((quantities[line.id] ?? '').trim()) ? parseQuantity((quantities[line.id] ?? '').trim()) : null;
    return value !== null && value > 0n;
  });
  const dirty = fromId !== '' || ready.some(line => (quantities[line.id] ?? '') !== plain(line.can_send_quantity));

  function validate(): boolean {
    const nextLines: Record<string, string> = {};
    for (const line of ready) {
      const text = (quantities[line.id] ?? '').trim();
      const value = QUANTITY_INPUT_PATTERN.test(text) ? parseQuantity(text) : null;
      const max = parseQuantity(line.can_send_quantity) ?? 0n;
      if (value === null) nextLines[line.id] = 'Enter a quantity (0 to leave this line out).';
      else if (value > max) nextLines[line.id] = `At most ${formatQuantity(line.can_send_quantity).text} can be sent.`;
    }
    const nextFields = { from: fromId ? undefined : 'Choose where the stock leaves from.', to: toId ? undefined : 'Choose the kitchen or one of its freezers.' };
    setLineErrors(nextLines);
    setFieldErrors(nextFields);
    if (Object.keys(nextLines).length > 0 || nextFields.from || nextFields.to) return false;
    if (toSend.length === 0) {
      setFormError('Enter a quantity above 0 on at least one line.');
      return false;
    }
    return true;
  }

  function handleServerError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setFormError(describeStockError(error));
      return;
    }
    const suffix = codeSuffix(error);
    switch (error.code) {
      case 'STOCK_WILL_GO_NEGATIVE': {
        const lines = negativeStockLines(error);
        if (lines) setNegative(lines);
        else setFormError(`${error.message} ${suffix}`);
        return;
      }
      case 'NO_STOCK_RECORD': {
        // The answer names the line (details.lines[0]: item_id, and line_no = its place among the lines sent).
        const refused = Array.isArray(error.details?.lines) ? (error.details.lines[0] as { line_no?: unknown; item_id?: unknown } | undefined) : undefined;
        const line =
          demand.lines.find(entry => entry.item_id === refused?.item_id) ?? (typeof refused?.line_no === 'number' ? toSend[refused.line_no - 1] : undefined);
        setFormError(`${line ? line.item_name : 'An item'} has no stock entry at ${fromLabel} yet. Enter its opening stock there first, or send from another location. ${suffix}`);
        return;
      }
      case 'APPROVAL_REQUIRED':
      case 'QUANTITY_EXCEEDS_OPEN':
      case 'REQUISITION_STATUS_CONFLICT':
        setFormError(`${error.message}. The demand changed meanwhile — close this dialog to see the latest. ${suffix}`);
        onStale();
        return;
      case 'DESTINATION_NOT_IN_KITCHEN':
        setFieldErrors({ to: `${error.message} ${suffix}` });
        return;
      case 'SOURCE_IN_SAME_KITCHEN':
        setFieldErrors({ from: `${error.message} ${suffix}` });
        return;
      case 'LOCATION_INACTIVE':
        setFormError(`${INACTIVE_MASTER_MESSAGES.LOCATION_INACTIVE} ${suffix}`);
        return;
      case 'ITEM_INACTIVE':
        setFormError(`${INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE} ${suffix}`);
        return;
    }
    setFormError(describeStockError(error));
  }

  async function send(confirmNegative: boolean) {
    setSubmitting(true);
    try {
      const result = await sendFromDemand(demand.id, {
        from_location_id: fromId,
        ...(toId !== demand.kitchen_location_id ? { to_location_id: toId } : {}),
        ...(confirmNegative ? { confirmNegative: true } : {}),
        lines: toSend.map(line => ({ line_id: line.id, quantity: (quantities[line.id] ?? '').trim() })),
      });
      onSent(result);
    } catch (error) {
      setSubmitting(false);
      setNegative(null);
      handleServerError(error);
    }
  }

  function readOnlyRow(line: RequisitionLine) {
    return (
      <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]">
        <span className="font-medium text-ink-secondary">{line.item_name}</span>
        <span className="flex items-center gap-2">
          <span className="tabular-nums text-ink-muted">
            {formatQuantity(line.requested_quantity).text} {unitLabel(line.base_uom)} requested
          </span>
          <ApprovalBadge state={line.approval_state} />
        </span>
      </li>
    );
  }

  return (
    <Modal
      open
      size="medium"
      title={`Send from ${demand.requisition_number}`}
      onClose={onClose}
      dismissible={!submitting}
      notice={notice}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setFormError(undefined);
              if (validate()) void send(false);
            }}
            loading={submitting}
            disabled={!Array.isArray(locations)}
            className="font-semibold"
          >
            Send transfer
          </Button>
        </>
      )}
    >
      {negative ? (
        <NegativeStockDialog lines={negative} saving={submitting} onBack={() => setNegative(null)} onConfirm={() => void send(true)} />
      ) : null}
      <div className="flex flex-col gap-4">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}
        {locations === 'error' ? (
          <p role="alert" className="text-sm text-danger-700">
            Could not load the locations. Close this dialog and try again.
          </p>
        ) : null}
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[1fr_auto_1fr]">
          <Select
            label="From (source)"
            placeholder={locations === 'loading' ? 'Loading…' : 'Choose a store'}
            options={fromOptions}
            value={fromId}
            onChange={event => {
              setFromId(event.target.value);
              setFieldErrors(current => ({ ...current, from: undefined }));
            }}
            hint="Any active location outside this kitchen."
            error={fieldErrors.from}
            disabled={submitting || !Array.isArray(locations)}
          />
          <ArrowRightIcon className="mt-9 hidden h-4 w-4 text-ink-muted sm:block" />
          <Select
            label="To (destination)"
            options={toOptions.length > 0 ? toOptions : [{ value: demand.kitchen_location_id, label: demand.kitchen_location_name }]}
            value={toId}
            onChange={event => {
              setToId(event.target.value);
              setFieldErrors(current => ({ ...current, to: undefined }));
            }}
            hint={`${demand.kitchen_location_name} or one of its own freezers.`}
            error={fieldErrors.to}
            disabled={submitting}
          />
        </div>

        <section aria-label="Lines to send" className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold text-ink">Ready to send</h3>
          {ready.map(line => {
            const unit = unitLabel(line.base_uom);
            return (
              <div key={line.id} className="grid grid-cols-1 items-start gap-3 rounded-control border border-line px-3.5 py-2.5 sm:grid-cols-[1.6fr_1fr]">
                <div className="flex flex-col gap-0.5 pt-1">
                  <span className="text-[13px] font-semibold text-ink">
                    {line.item_name} <span className="text-xs font-medium text-ink-muted">{line.item_code}</span>
                  </span>
                  <span className="text-xs tabular-nums text-ink-muted">
                    Requested {formatQuantity(line.requested_quantity).text} {unit}
                    {line.approval_state === 'APPROVED' ? ` · approved ${formatQuantity(line.allowed_quantity).text}` : ''}
                    {(parseQuantity(line.sent_quantity) ?? 0n) > 0n ? ` · sent ${formatQuantity(line.sent_quantity).text}` : ''}
                  </span>
                </div>
                <Input
                  label={`Send now (${unit})`}
                  inputMode="decimal"
                  autoComplete="off"
                  value={quantities[line.id] ?? ''}
                  onChange={event => {
                    const value = event.target.value;
                    setQuantities(current => ({ ...current, [line.id]: value }));
                    setLineErrors(current => {
                      const next = { ...current };
                      delete next[line.id];
                      return next;
                    });
                  }}
                  hint={`Up to ${formatQuantity(line.can_send_quantity).text} ${unit}; 0 leaves it out.`}
                  error={lineErrors[line.id]}
                  disabled={submitting}
                />
              </div>
            );
          })}
        </section>

        {blocked.length > 0 ? (
          <section aria-label="Lines that cannot be sent" className="flex flex-col gap-1.5">
            <h3 className="text-xs font-semibold text-ink">Not sendable</h3>
            <ul className="divide-y divide-line rounded-control border border-line bg-canvas-sunken">{blocked.map(readOnlyRow)}</ul>
            <p className="text-[11.5px] text-ink-muted">Waiting lines need a Manager&apos;s approval first; rejected lines are not sent.</p>
          </section>
        ) : null}

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          The stock leaves {fromLabel} at once and is in transit until the kitchen receives it. What you do not send stays open on the
          demand.{canViewStock ? '' : ' If a store balance would go below zero you will be asked first.'}
        </p>
      </div>
    </Modal>
  );
}
