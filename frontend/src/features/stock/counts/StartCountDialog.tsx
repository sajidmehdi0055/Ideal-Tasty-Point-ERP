import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Button, Modal, Select } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon, XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import type { Item } from '../../items/types';
import { ItemPicker } from '../ledger/ItemPicker';
import { orderLocationTree } from '../locations-tree';
import type { StockLocation } from '../types';
import { listPendingTransfersIn, startCount } from './api';
import { describeCountError } from './messages';
import { MAX_COUNT_HEADER_NOTE_CHARS, type PendingTransferIn, type StockCount } from './types';

/** Technical request limit (design 3: at most 100 lines per request). */
export const MAX_CHOSEN_ITEMS = 100;

interface StartCountDialogProps {
  locations: StockLocation[];
  /** Kitchen users: the ids of their kitchen and its freezers (null = no limit). */
  kitchenSet: Set<string> | null;
  onStarted: (count: StockCount) => void;
  onClose: () => void;
}

type Pending = { status: 'off' } | { status: 'loading' } | { status: 'live'; transfers: PendingTransferIn[] } | { status: 'error' };

const FORM_ID = 'start-count-form';

/**
 * Start count (design 4 / 5.1): one location, either "all items with stock
 * here" (scope ALL) or chosen items (OQ-10), optional note. Warns when stock
 * sent to the location is still waiting to be received (OQ-8: finalising is
 * blocked for those items). Nothing in stock changes until the count is finalised.
 */
export function StartCountDialog({ locations, kitchenSet, onStarted, onClose }: StartCountDialogProps) {
  const noteId = useId();
  const [locationId, setLocationId] = useState('');
  const [scope, setScope] = useState<'ALL' | 'SELECTED'>('ALL');
  const [picked, setPicked] = useState<Item | null>(null);
  const [chosen, setChosen] = useState<Item[]>([]);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ location?: string | undefined; items?: string | undefined; note?: string | undefined }>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState<Pending>({ status: 'off' });

  const options = useMemo(
    () =>
      orderLocationTree(locations)
        .filter(row => row.location.active && (kitchenSet === null || kitchenSet.has(row.location.id)))
        .map(({ location, parent }) => ({ value: location.id, label: parent ? `${location.name} · ${parent.name}` : location.name })),
    [locations, kitchenSet],
  );

  useEffect(() => {
    if (!locationId) return;
    let ignore = false;
    listPendingTransfersIn(locationId)
      .then(transfers => {
        if (!ignore) setPending({ status: 'live', transfers });
      })
      .catch(() => {
        // Only a warning: finalise checks it again (409 PENDING_TRANSFERS_TO_LOCATION).
        if (!ignore) setPending({ status: 'error' });
      });
    return () => {
      ignore = true;
    };
  }, [locationId]);

  const trimmedNote = note.trim();
  const dirty = locationId !== '' || chosen.length > 0 || trimmedNote !== '';

  function addPicked() {
    if (!picked) return;
    if (chosen.some(item => item.id === picked.id)) {
      setErrors(current => ({ ...current, items: `${picked.item_name} is already chosen.` }));
      return;
    }
    if (chosen.length >= MAX_CHOSEN_ITEMS) {
      setErrors(current => ({ ...current, items: `Choose at most ${MAX_CHOSEN_ITEMS} items; start another count for the rest.` }));
      return;
    }
    setChosen(current => [...current, picked]);
    setPicked(null);
    setErrors(current => ({ ...current, items: undefined }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    const next: typeof errors = {};
    if (!locationId) next.location = 'Choose the location to count.';
    if (scope === 'SELECTED' && chosen.length === 0) next.items = 'Choose at least one item, or count the whole location.';
    if (trimmedNote.length > MAX_COUNT_HEADER_NOTE_CHARS) next.note = `Use at most ${MAX_COUNT_HEADER_NOTE_CHARS} characters.`;
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setSubmitting(true);
    try {
      onStarted(
        await startCount({
          location_id: locationId,
          ...(scope === 'SELECTED' ? { item_ids: chosen.map(item => item.id) } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
        }),
      );
    } catch (failure) {
      setSubmitting(false);
      if (failure instanceof ApiError && failure.status === 404) {
        setFormError('This location or item is not available to you. Refresh the page and try again.');
      } else {
        setFormError(describeCountError(failure));
      }
    }
  }

  const waiting = pending.status === 'live' ? pending.transfers : [];

  return (
    <Modal
      open
      size="medium"
      title="Start stock count"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} loading={submitting}>
            Start count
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
        <Select
          label="Location"
          placeholder={options.length > 0 ? 'Choose a location' : 'No active locations'}
          options={options}
          value={locationId}
          onChange={event => {
            setLocationId(event.target.value);
            setPending(event.target.value ? { status: 'loading' } : { status: 'off' });
            setErrors(current => ({ ...current, location: undefined }));
          }}
          error={errors.location}
          disabled={submitting}
        />
        {waiting.length > 0 ? (
          <div role="status" className="flex items-start gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] text-warning-700">
            <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">
                {waiting.length === 1 ? '1 transfer to this location is' : `${waiting.length} transfers to this location are`} still waiting to be
                received
              </span>{' '}
              ({waiting.map(transfer => transfer.transfer_number).join(', ')}). Receive them first: finalising the count is blocked for those
              items until they are received.
            </span>
          </div>
        ) : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-xs font-semibold text-ink">What to count</legend>
          {(
            [
              ['ALL', 'All items with stock here', 'Every active item that has a stock record at this location (zero and minus balances too).'],
              ['SELECTED', 'Choose items', 'Only the items you pick; other items at this location are not touched.'],
            ] as const
          ).map(([value, title, hint]) => (
            <label key={value} className="flex cursor-pointer items-start gap-2.5 rounded-control border border-line px-3 py-2 hover:bg-canvas-hover">
              <input
                type="radio"
                name="count-scope"
                value={value}
                checked={scope === value}
                onChange={() => {
                  setScope(value);
                  setErrors(current => ({ ...current, items: undefined }));
                }}
                disabled={submitting}
                className="mt-1 h-4 w-4 accent-action"
              />
              <span className="flex flex-col">
                <span className="text-[13px] font-semibold text-ink">{title}</span>
                <span className="text-xs text-ink-muted">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {scope === 'SELECTED' ? (
          <section aria-label="Chosen items" className="flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <ItemPicker value={picked} onChange={setPicked} error={errors.items} disabled={submitting} />
              </div>
              <Button variant="secondary" className="mt-6" onClick={addPicked} disabled={!picked || submitting}>
                Add
              </Button>
            </div>
            {chosen.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Items to count">
                {chosen.map(item => (
                  <li key={item.id} className="inline-flex items-center gap-1 rounded-full bg-canvas-sunken py-0.5 pl-2.5 pr-1 text-xs font-medium text-ink">
                    {item.item_name}
                    <button
                      type="button"
                      aria-label={`Remove ${item.item_name}`}
                      onClick={() => setChosen(current => current.filter(entry => entry.id !== item.id))}
                      className="rounded-full p-0.5 text-ink-muted hover:bg-canvas-hover hover:text-ink"
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-ink-muted">No items chosen yet.</p>
            )}
          </section>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={noteId} className="text-xs font-semibold text-ink">
            Note (optional)
          </label>
          <textarea
            id={noteId}
            rows={2}
            value={note}
            onChange={event => setNote(event.target.value)}
            disabled={submitting}
            aria-invalid={errors.note ? true : undefined}
            className={`resize-y rounded-control border px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
              errors.note ? 'border-danger-600' : 'border-line-strong'
            }`}
          />
          {errors.note ? <p role="alert" className="text-[11px] font-medium text-danger-600">{errors.note}</p> : null}
        </div>
        <p className="text-xs text-ink-muted">
          Enter pending receipts and transfers before counting. Sending, receiving and adjusting stay allowed during the count; anything entered
          after an item is counted is treated as after the count.
        </p>
      </form>
    </Modal>
  );
}
