import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, getButtonClassName, NoAccessState, PageIntro, Select, useToast } from '../../../design-system/components';
import { CircleAlertIcon, TriangleAlertIcon, XIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { useAuth, useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { addDays, karachiToday } from '../../../lib/format';
import type { Item } from '../../items/types';
import { listLocations } from '../api';
import { ItemPicker } from '../ledger/ItemPicker';
import { orderLocationTree } from '../locations-tree';
import type { StockLocation } from '../types';
import { getDailyList, listPendingTransfersIn, startCount } from './api';
import { CLOSING_PATH, countScreenPath, dayText, karachiBeforeNoon, kitchenSetOf } from './closing';
import { describeCountError, errorDetail } from './messages';
import { COUNT_TYPE_LABELS, MAX_COUNT_HEADER_NOTE_CHARS, type PendingTransferIn, type StockCountType } from './types';

/** Technical request limit (at most 100 lines per request). */
export const MAX_CHOSEN_ITEMS = 100;

type ItemsChoice = 'LIST' | 'ALL' | 'SELECTED';
type Loaded<T> = { status: 'off' } | { status: 'loading' } | { status: 'live'; value: T } | { status: 'error' };

/**
 * Nayi ginti `/stock/counts/new` (Mahir 4.7; design New.dc.html; contract 5.1,
 * D-1 … D-4, D-9): location, day, "Roz ki" / "Achanak", and what to count —
 * the location's daily list (scope LIST), all items with stock there, or
 * chosen items. A "Roz ki" count may be for yesterday only before 12:00 in
 * Asia/Karachi (the server checks it again). Warns about transfers still on the
 * way. After the start the count sheet opens; nothing in stock changes until Post.
 */
export function NewCountPage() {
  const can = useCan();
  if (!can('count.enter')) {
    return <NoAccessState title="You don't have access to Nayi ginti" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <NewCountForm />;
}

function NewCountForm() {
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const noteId = useId();
  const today = karachiToday();
  const yesterday = addDays(today, -1);
  const [beforeNoon] = useState(() => karachiBeforeNoon());

  const [locations, setLocations] = useState<Loaded<StockLocation[]>>({ status: 'loading' });
  const [locationId, setLocationId] = useState('');
  const [type, setType] = useState<StockCountType>('DAILY');
  const [day, setDay] = useState(today);
  const [chosenItems, setItems] = useState<ItemsChoice | null>(null);
  const [picked, setPicked] = useState<Item | null>(null);
  const [chosen, setChosen] = useState<Item[]>([]);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ location?: string | undefined; items?: string | undefined; note?: string | undefined }>({});
  const [formError, setFormError] = useState<{ message: string; existing?: { id: string; number: string } } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pendingLoaded, setPending] = useState<Loaded<PendingTransferIn[]> & { key?: string }>({ status: 'off' });
  const [dailyLoaded, setDailyList] = useState<Loaded<number> & { key?: string }>({ status: 'off' });

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (!ignore) setLocations({ status: 'live', value: rows });
      },
      () => {
        if (!ignore) setLocations({ status: 'error' });
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  const kitchenSet = useMemo(() => kitchenSetOf(user, locations.status === 'live' ? locations.value : []), [user, locations]);
  const options = useMemo(
    () =>
      orderLocationTree(locations.status === 'live' ? locations.value : [])
        .filter(row => row.location.active && (kitchenSet === null || kitchenSet.has(row.location.id)))
        .map(({ location, parent }) => ({ value: location.id, label: parent ? `${location.name} · ${parent.name}` : location.name, name: location.name })),
    [locations, kitchenSet],
  );
  // One place (a Kitchen login with no freezer): chosen for them.
  const onlyPlace = options.length === 1 ? options[0]!.value : '';
  const shownLocationId = locationId || onlyPlace;

  useEffect(() => {
    if (!shownLocationId) return;
    let ignore = false;
    const key = shownLocationId;
    listPendingTransfersIn(shownLocationId).then(
      transfers => {
        if (!ignore) setPending({ status: 'live', value: transfers, key });
      },
      // Only a warning: Post checks it again (409 PENDING_TRANSFERS_TO_LOCATION).
      () => {
        if (!ignore) setPending({ status: 'error', key });
      },
    );
    getDailyList(shownLocationId).then(
      list => {
        if (!ignore) setDailyList({ status: 'live', value: list.filter(entry => entry.active).length, key });
      },
      () => {
        if (!ignore) setDailyList({ status: 'error', key });
      },
    );
    return () => {
      ignore = true;
    };
  }, [shownLocationId]);

  const pending: Loaded<PendingTransferIn[]> = !shownLocationId ? { status: 'off' } : pendingLoaded.key === shownLocationId ? pendingLoaded : { status: 'loading' };
  const dailyList: Loaded<number> = !shownLocationId ? { status: 'off' } : dailyLoaded.key === shownLocationId ? dailyLoaded : { status: 'loading' };
  const locationName = options.find(option => option.value === shownLocationId)?.name;
  const dayOptions = [
    { value: today, label: `Aaj, ${dayText(today)}` },
    ...(type === 'DAILY' && beforeNoon ? [{ value: yesterday, label: `Kal, ${dayText(yesterday)}` }] : []),
  ];
  const listCount = dailyList.status === 'live' ? dailyList.value : null;
  // The daily list by default; "Saare items" when the location has no list yet (the person may still choose).
  const items: ItemsChoice = chosenItems ?? (listCount === 0 ? 'ALL' : 'LIST');
  const itemOptions = [
    { value: 'LIST', label: `Location ki roz wali list${listCount === null ? '' : listCount === 0 ? ' (khali)' : ` (${listCount})`}` },
    { value: 'ALL', label: 'Saare items' },
    { value: 'SELECTED', label: 'Khud chunein' },
  ];
  const trimmedNote = note.trim();

  function addPicked() {
    if (!picked) return;
    if (chosen.some(item => item.id === picked.id)) {
      setErrors(current => ({ ...current, items: `${picked.item_name} pehle se chuna hua hai.` }));
      return;
    }
    if (chosen.length >= MAX_CHOSEN_ITEMS) {
      setErrors(current => ({ ...current, items: `Zyada se zyada ${MAX_CHOSEN_ITEMS} items; baqi ke liye doosri ginti karein.` }));
      return;
    }
    setChosen(current => [...current, picked]);
    setPicked(null);
    setErrors(current => ({ ...current, items: undefined }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const next: typeof errors = {};
    if (!shownLocationId) next.location = 'Location chunein.';
    if (items === 'SELECTED' && chosen.length === 0) next.items = 'Kam az kam ek item chunein, ya "Saare items".';
    if (items === 'LIST' && listCount === 0) next.items = 'Is location ki roz wali list khali hai. "Saare items" ya "Khud chunein" chunein.';
    if (trimmedNote.length > MAX_COUNT_HEADER_NOTE_CHARS) next.note = `Zyada se zyada ${MAX_COUNT_HEADER_NOTE_CHARS} huroof.`;
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setSubmitting(true);
    try {
      const started = await startCount({
        location_id: shownLocationId,
        count_type: type,
        business_date: type === 'SURPRISE' ? today : day,
        ...(items === 'LIST' ? { use_daily_list: true as const } : {}),
        ...(items === 'SELECTED' ? { item_ids: chosen.map(item => item.id) } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      const skipped = started.skipped ?? [];
      if (skipped.length > 0) {
        toast.success({
          title: `${started.count_number} shuru ho gayi; ${skipped.length} item list se nahi aaye`,
          detail: `${skipped.map(entry => entry.item_name).join(', ')}: yahan stock record nahi, ya item band hai.`,
        });
      }
      navigate(countScreenPath(started.id));
    } catch (failure) {
      setSubmitting(false);
      if (failure instanceof ApiError && failure.code === 'DAILY_COUNT_EXISTS') {
        const id = errorDetail(failure, 'count_id');
        const number = errorDetail(failure, 'count_number');
        setFormError({ message: describeCountError(failure), ...(typeof id === 'string' ? { existing: { id, number: typeof number === 'string' ? number : 'Ginti' } } : {}) });
      } else if (failure instanceof ApiError && failure.status === 404) {
        setFormError({ message: 'Yeh location ya item aap ke liye nahi. Safha dobara kholein.' });
      } else {
        setFormError({ message: describeCountError(failure) });
      }
    }
  }

  const waiting = pending.status === 'live' ? pending.value : [];
  const title = locationName ? `Nayi ginti: ${locationName}, ${dayText(type === 'SURPRISE' ? today : day)}` : 'Nayi ginti';

  return (
    <div className="flex flex-col gap-4">
      <PageIntro title={title} description='Ginne wale ko system ka stock nahi dikhta. Jo shelf par hai wohi likhein. Sab likh kar "Jama karein".' />
      <form noValidate aria-label="Nayi ginti" onSubmit={event => void handleSubmit(event)} className="relative z-30 flex flex-col gap-4">
        {formError ? (
          <p role="alert" className="flex flex-wrap items-start gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
            <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{formError.message}</span>
            {formError.existing ? (
              <Link to={countScreenPath(formError.existing.id)} className="font-semibold underline">
                {formError.existing.number} kholein
              </Link>
            ) : null}
          </p>
        ) : null}
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.45fr]">
          <Select
            label="Location"
            placeholder={options.length > 0 ? 'Location chunein' : locations.status === 'loading' ? 'Loading…' : 'Koi location nahi'}
            options={options}
            value={shownLocationId}
            onChange={event => {
              setLocationId(event.target.value);
              setErrors(current => ({ ...current, location: undefined }));
            }}
            error={errors.location}
            disabled={submitting}
          />
          <Select label="Din" options={dayOptions} value={type === 'SURPRISE' ? today : day} onChange={event => setDay(event.target.value)} disabled={submitting || dayOptions.length === 1} />
          <Select
            label="Qisam"
            options={(['DAILY', 'SURPRISE'] as const).map(value => ({ value, label: COUNT_TYPE_LABELS[value] }))}
            value={type}
            onChange={event => {
              setType(event.target.value as StockCountType);
              setDay(today);
            }}
            disabled={submitting}
          />
          <Select
            label="Items"
            options={itemOptions}
            value={items}
            onChange={event => {
              setItems(event.target.value as ItemsChoice);
              setErrors(current => ({ ...current, items: undefined }));
            }}
            error={items === 'SELECTED' ? undefined : errors.items}
            disabled={submitting}
          />
        </div>
        {type === 'DAILY' ? (
          <p className="text-[13px] text-ink-muted">
            &quot;Roz ki&quot; ginti ek location ki ek din mein ek. Raat der se band ho to kal ki ginti aaj dopahar 12 baje tak likh sakte hain.
          </p>
        ) : (
          <p className="text-[13px] text-ink-muted">&quot;Achanak&quot; ginti kabhi bhi, jitni dafa chahein (ek location par ek waqt mein ek khuli ginti).</p>
        )}
        {waiting.length > 0 ? (
          <div role="status" className="flex items-start gap-2 rounded-card bg-warning-50 px-3.5 py-3 text-[14px] leading-6 text-ink">
            <TriangleAlertIcon className="mt-1 h-4 w-4 shrink-0 text-warning-700" />
            <span>
              {locationName} ke liye {waiting.length === 1 ? '1 transfer' : `${waiting.length} transfers`} abhi raaste mein{' '}
              {waiting.length === 1 ? 'hai' : 'hain'} ({waiting.map(transfer => transfer.transfer_number).join(', ')}). Pehle{' '}
              {waiting.length === 1 ? 'use' : 'unhein'} receive karwa lein, warna ginti mein farq aayega.
            </span>
          </div>
        ) : null}

        {items === 'SELECTED' ? (
          <section aria-label="Chune hue items" className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-4 py-3 shadow-card">
            <div className="flex items-start gap-2">
              <div className="min-w-0 max-w-[420px] flex-1">
                <ItemPicker value={picked} onChange={setPicked} error={errors.items} disabled={submitting} />
              </div>
              <Button variant="secondary" className="mt-6" onClick={addPicked} disabled={!picked || submitting}>
                Jodein
              </Button>
            </div>
            {chosen.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Ginne wale items">
                {chosen.map(item => (
                  <li key={item.id} className="inline-flex items-center gap-1 rounded-full bg-canvas-sunken py-0.5 pl-2.5 pr-1 text-xs font-medium text-ink">
                    {item.item_name}
                    <button
                      type="button"
                      aria-label={`Hatayein ${item.item_name}`}
                      onClick={() => setChosen(current => current.filter(entry => entry.id !== item.id))}
                      className="rounded-full p-0.5 text-ink-muted hover:bg-canvas-hover hover:text-ink"
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-ink-muted">Abhi koi item nahi chuna.</p>
            )}
          </section>
        ) : null}

        <div className="flex max-w-[640px] flex-col gap-1.5">
          <label htmlFor={noteId} className="text-xs font-semibold text-ink">
            Note (marzi)
          </label>
          <textarea
            id={noteId}
            rows={2}
            value={note}
            dir="auto"
            onChange={event => setNote(event.target.value)}
            disabled={submitting}
            aria-invalid={errors.note ? true : undefined}
            className={`resize-y rounded-control border bg-canvas px-3 py-2 text-[13px] leading-5 text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 ${
              errors.note ? 'border-danger-600' : 'border-line-strong'
            }`}
          />
          {errors.note ? (
            <p role="alert" className="text-[11px] font-medium text-danger-600">
              {errors.note}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Link to={CLOSING_PATH} className={getButtonClassName({ variant: 'secondary' })}>
            Wapas
          </Link>
          <Button type="submit" loading={submitting}>
            Ginti shuru karein
          </Button>
        </div>
      </form>
    </div>
  );
}
