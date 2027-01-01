import { useEffect, useState, type FormEvent } from 'react';
import { Button, Input, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, InfoIcon, PlusIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useCurrentUser } from '../../../lib/auth';
import { INACTIVE_MASTER_MESSAGES } from '../../../lib/inactive-masters';
import { unitLabel } from '../../../lib/format';
import type { Item } from '../../items/types';
import { listLocations } from '../api';
import { codeSuffix, describeStockError } from '../format';
import { ItemPicker } from '../ledger/ItemPicker';
import { checkPositiveDecimal, lineIndexFromMessage } from '../receiving/helpers';
import type { StockLocation } from '../types';
import { createDemand } from './api';
import { NeedsApprovalTag } from './badges';
import { karachiLocalToIso } from './helpers';
import { MAX_DEMAND_LINES, MAX_DEMAND_NOTE_CHARS, MAX_LINE_NOTE_CHARS, type Requisition } from './types';

interface Line {
  key: string;
  item: Item | null;
  quantity: string;
  note: string;
}

interface LineErrors {
  item?: string;
  quantity?: string;
  note?: string;
}

interface FieldErrors {
  kitchen?: string | undefined;
  neededBy?: string | undefined;
  note?: string | undefined;
  lines?: string | undefined;
  line?: Record<string, LineErrors>;
}

let lineCounter = 0;
function newLine(): Line {
  lineCounter += 1;
  return { key: `demand-line-${lineCounter}`, item: null, quantity: '', note: '' };
}

const FORM_ID = 'new-demand-form';

interface NewDemandDialogProps {
  onCreated: (demand: Requisition) => void;
  onClose: () => void;
}

/**
 * New demand (ADR-0019 D-03): kitchen (fixed for a Kitchen user, a picker of
 * active kitchens for others), optional "needed by" (information only), note,
 * and 1–100 lines (item, quantity in the base unit, note). Items that need
 * approval carry a "Needs approval" tag so the kitchen knows they will wait.
 * A demand cannot be edited after saving.
 */
export function NewDemandDialog({ onCreated, onClose }: NewDemandDialogProps) {
  const user = useCurrentUser();
  const ownKitchen = user.role === 'KITCHEN' ? (user.kitchen_location ?? null) : null;
  const [kitchens, setKitchens] = useState<StockLocation[] | 'loading' | 'error'>(ownKitchen ? [] : 'loading');
  const [kitchenId, setKitchenId] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>(() => [newLine()]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (ownKitchen) return;
    let ignore = false;
    listLocations()
      .then(locations => {
        if (!ignore) setKitchens(locations.filter(location => location.location_type === 'KITCHEN' && location.active));
      })
      .catch(() => {
        if (!ignore) setKitchens('error');
      });
    return () => {
      ignore = true;
    };
  }, [ownKitchen]);

  const dirty = kitchenId !== '' || neededBy !== '' || note.trim() !== '' || lines.some(line => line.item !== null || line.quantity.trim() !== '');
  const kitchenOptions = Array.isArray(kitchens) ? kitchens.map(kitchen => ({ value: kitchen.id, label: kitchen.name })) : [];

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
    if (!ownKitchen && !kitchenId) next.kitchen = 'Choose the kitchen this demand is for.';
    if (neededBy && !karachiLocalToIso(neededBy)) next.neededBy = 'Enter a date and time, or leave it empty.';
    if (note.trim().length > MAX_DEMAND_NOTE_CHARS) next.note = `Use at most ${MAX_DEMAND_NOTE_CHARS} characters.`;
    const lineErrors: Record<string, LineErrors> = {};
    const seen = new Map<string, number>();
    lines.forEach((line, index) => {
      const errs: LineErrors = {};
      if (!line.item) errs.item = 'Choose an item.';
      else if (seen.has(line.item.id)) {
        errs.item = `${line.item.item_name} is already on line ${(seen.get(line.item.id) ?? 0) + 1} — combine the quantities into one line.`;
      } else seen.set(line.item.id, index);
      const quantity = checkPositiveDecimal(line.quantity, 'Enter the quantity needed.');
      if ('error' in quantity) errs.quantity = quantity.error;
      if (line.note.trim().length > MAX_LINE_NOTE_CHARS) errs.note = `Use at most ${MAX_LINE_NOTE_CHARS} characters.`;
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
      case 'ITEM_INACTIVE':
        if (line) setErrors({ line: { [line.key]: { item: `${INACTIVE_MASTER_MESSAGES.ITEM_INACTIVE} ${suffix}` } } });
        else setFormError(`${error.message} ${suffix}`);
        return;
      case 'LOCATION_INACTIVE':
        setErrors({ kitchen: `This kitchen is inactive and cannot get new demands. ${suffix}` });
        return;
      case 'KITCHEN_LOCATION_INVALID':
      case 'KITCHEN_LOCATION_REQUIRED':
        setErrors({ kitchen: `Choose an active kitchen. ${suffix}` });
        return;
      case 'NOT_YOUR_KITCHEN':
        setFormError(`A Kitchen login can only make demands for its own kitchen. ${suffix}`);
        return;
    }
    if (error.code === 'VALIDATION_ERROR' && error.issues?.length) {
      const mapped: FieldErrors = {};
      const lineMap: Record<string, LineErrors> = {};
      for (const issue of error.issues) {
        const [field, position, lineField] = issue.path;
        if (field === 'needed_by') mapped.neededBy = issue.message;
        else if (field === 'note') mapped.note = issue.message;
        else if (field === 'lines' && typeof position === 'number' && lines[position]) {
          const key = lines[position].key;
          const target = lineField === 'item_id' ? 'item' : lineField === 'note' ? 'note' : 'quantity';
          lineMap[key] = { ...lineMap[key], [target]: issue.message };
        } else if (field === 'lines') mapped.lines = issue.message;
      }
      if (Object.keys(lineMap).length > 0) mapped.line = lineMap;
      if (Object.keys(mapped).length > 0) {
        setErrors(mapped);
        return;
      }
    }
    if (error.status === 404) {
      setFormError(`The kitchen or an item no longer exists in your branch — close this form, refresh and try again. ${suffix}`);
      return;
    }
    setFormError(describeStockError(error));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0) return;
    setSubmitting(true);
    try {
      const iso = neededBy ? karachiLocalToIso(neededBy) : null;
      const created = await createDemand({
        ...(ownKitchen ? {} : { kitchen_location_id: kitchenId }),
        ...(iso ? { needed_by: iso } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        lines: lines.map(line => ({
          item_id: line.item?.id ?? '',
          quantity: line.quantity.trim(),
          ...(line.note.trim() ? { note: line.note.trim() } : {}),
        })),
      });
      onCreated(created);
    } catch (error) {
      setSubmitting(false);
      handleServerError(error);
    }
  }

  const waiting = lines.filter(line => line.item?.needs_kitchen_approval).length;

  return (
    <Modal
      open
      size="medium"
      title="New demand"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting} className="font-semibold">
            Save demand
          </Button>
        </>
      )}
    >
      <form id={FORM_ID} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            {formError}
          </p>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
          {ownKitchen ? (
            <Input label="Kitchen" value={ownKitchen.name} readOnly disabled hint="Your login makes demands for this kitchen." />
          ) : (
            <Select
              label="Kitchen"
              required
              placeholder={kitchens === 'loading' ? 'Loading kitchens…' : kitchenOptions.length > 0 ? 'Choose a kitchen' : 'No active kitchens'}
              options={kitchenOptions}
              value={kitchenId}
              onChange={event => {
                setKitchenId(event.target.value);
                setErrors(current => ({ ...current, kitchen: undefined }));
              }}
              error={errors.kitchen ?? (kitchens === 'error' ? 'Could not load the kitchens. Close and try again.' : undefined)}
              disabled={submitting || !Array.isArray(kitchens)}
            />
          )}
          <Input
            label="Needed by (optional)"
            type="datetime-local"
            value={neededBy}
            onChange={event => setNeededBy(event.target.value)}
            hint="Restaurant time. For information only."
            error={errors.neededBy}
            disabled={submitting}
          />
        </div>
        <Input
          label="Note (optional)"
          value={note}
          maxLength={MAX_DEMAND_NOTE_CHARS}
          onChange={event => setNote(event.target.value)}
          placeholder="e.g. Dinner rush"
          error={errors.note}
          disabled={submitting}
        />

        <section aria-label="Demand lines" className="flex flex-col gap-2.5">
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
            const lineError = errors.line?.[line.key];
            return (
              <fieldset key={line.key} aria-label={`Line ${index + 1}`} className="flex flex-col gap-3 rounded-control border border-line px-3.5 pb-3.5 pt-2.5">
                <legend className="sr-only">Line {index + 1}</legend>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                    Line {index + 1}
                    {line.item?.needs_kitchen_approval ? <NeedsApprovalTag /> : null}
                  </span>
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
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,0.9fr)_minmax(0,1.1fr)]">
                  <ItemPicker value={line.item} onChange={item => updateLine(line.key, { item })} error={lineError?.item} disabled={submitting} />
                  <Input
                    label={`Quantity${unit ? ` (${unit})` : ''}`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={line.quantity}
                    onChange={event => updateLine(line.key, { quantity: event.target.value })}
                    error={lineError?.quantity}
                    disabled={submitting}
                  />
                  <Input
                    label="Line note (optional)"
                    value={line.note}
                    maxLength={MAX_LINE_NOTE_CHARS}
                    onChange={event => updateLine(line.key, { note: event.target.value })}
                    placeholder="e.g. boneless"
                    error={lineError?.note}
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
              onClick={() => setLines(current => (current.length >= MAX_DEMAND_LINES ? current : [...current, newLine()]))}
              disabled={submitting || lines.length >= MAX_DEMAND_LINES}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add line
            </Button>
            {lines.length >= MAX_DEMAND_LINES ? (
              <p className="text-[11px] text-ink-muted">A demand can have at most {MAX_DEMAND_LINES} lines.</p>
            ) : null}
          </div>
        </section>

        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {waiting > 0
            ? `${waiting} ${waiting === 1 ? 'line needs' : 'lines need'} approval and will wait for a Manager or Owner. The other lines can be sent at once.`
            : 'Lines can be sent by the store as soon as you save. A saved demand cannot be edited; cancel it and make a new one.'}
        </p>
      </form>
    </Modal>
  );
}
