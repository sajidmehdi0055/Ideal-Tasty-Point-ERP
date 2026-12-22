import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, ErrorState, Input, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { ROLE_LABELS } from '../../../lib/auth-types';
import { addDays, formatDateTime, isValidCalendarDate, karachiToday } from '../../../lib/format';
import type { Item } from '../../items/types';
import { ItemPicker } from '../../stock/ledger/ItemPicker';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { validatePositiveDecimal } from '../format';
import { packOptionsFor, usePackCatalog, useSuppliers } from '../lookups';
import { SupplierSelect } from '../SupplierPicker';
import { useRequestKeys } from '../supplier-ledger/hooks';
import { ErrorBox } from '../supplier-ledger/parts';
import { getPriceHistory, savePrice } from './api';
import { describePriceError, isPriceChanged, packText, periodNote, rateText, STATE_LABELS } from './messages';
import { MAX_DAYS_AHEAD, PRICE_NOTE_MAX, type PriceHistory, type PriceInput, type PriceRow } from './types';

type Load = { status: 'idle' | 'loading' } | { status: 'error'; message: string } | { status: 'live'; history: PriceHistory };

/** The history of one supplier + pack (in force today and `current_version`); idle until both are known. */
function useHistory(supplierId: string, packId: string) {
  const [load, setLoad] = useState<Load & { key?: string }>({ status: 'idle' });
  const [token, setToken] = useState(0);
  const key = supplierId && packId ? `${supplierId}|${packId}|${token}` : '';
  useEffect(() => {
    if (!key) return;
    let ignore = false;
    getPriceHistory(supplierId, packId).then(
      history => {
        if (!ignore) setLoad({ status: 'live', history, key });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describePriceError(error), key });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, supplierId, packId]);
  const current: Load = !key ? { status: 'idle' } : load.key === key ? load : { status: 'loading' };
  return { load: current, reload: () => setToken(value => value + 1) };
}

/** "Abhi tay rate 860 hai (01 Dec 2026 se)." */
function inForceText(history: PriceHistory): string {
  return history.in_force_today
    ? `Abhi tay rate ${rateText(history.in_force_today.rate)} hai (${formatPlainDate(history.in_force_today.start_date)} se).`
    : 'Abhi koi tay rate lagu nahi.';
}

function checkDate(date: string, today: string): string | undefined {
  const last = addDays(today, MAX_DAYS_AHEAD);
  if (!date || !isValidCalendarDate(date)) return 'Tareekh chunein.';
  if (date < today) return 'Tareekh aaj ya us ke baad ki honi chahiye.';
  if (date > last) return `Tareekh ${formatPlainDate(last)} tak ki ho sakti hai.`;
  return undefined;
}

/** Sends one write with its request key; maps the answer's errors onto the form. */
function useSave(onSaved: () => void, title: string) {
  const toast = useToast();
  const keyFor = useRequestKeys();
  const sending = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [dateError, setDateError] = useState<string>();
  async function send(input: PriceInput, onChanged: (current: number | undefined) => void) {
    if (sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setFormError(undefined);
    setDateError(undefined);
    try {
      await savePrice(input, keyFor(JSON.stringify(input)));
      toast.success({ title });
      onSaved();
    } catch (error) {
      setSubmitting(false);
      const message = describePriceError(error);
      if (error instanceof ApiError && (error.code === 'INVALID_SUPPLIER_PRICE' || error.code === 'SUPPLIER_PRICE_NOT_IN_FORCE')) setDateError(message);
      else setFormError(message);
      if (isPriceChanged(error)) {
        const current = error instanceof ApiError ? error.details?.current_version : undefined;
        onChanged(typeof current === 'number' ? current : undefined);
      }
    } finally {
      sending.current = false;
    }
  }
  function clear() {
    setFormError(undefined);
    setDateError(undefined);
  }
  return { send, submitting, formError, dateError, clear };
}

function KeyFacts({ item, supplier, pack }: { item: string; supplier: string; pack: PriceRow['pack'] }) {
  const text = packText(pack);
  return (
    <dl className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1.5 rounded-control bg-canvas-sunken px-3.5 py-3 text-[13px]">
      <dt className="text-ink-muted">Item</dt>
      <dd className="font-semibold text-ink">{item}</dd>
      <dt className="text-ink-muted">Supplier</dt>
      <dd className="text-ink">{supplier}</dd>
      <dt className="text-ink-muted">Pack</dt>
      <dd className="text-ink">
        {text.brand} · {text.main}
      </dd>
    </dl>
  );
}

/**
 * "Naya rate" (no row) and "Rate badlein" (row: the key is fixed, `expected_version` = the row's `current_version`).
 * D-2: from today up to 366 days ahead; the same start date as the newest version corrects it.
 */
export function PriceFormDialog({ row, onSaved, onClose }: { row?: PriceRow | undefined; onSaved: () => void; onClose: () => void }) {
  const can = useCan();
  const [today] = useState(() => karachiToday());
  const suppliers = useSuppliers(!row);
  const catalog = usePackCatalog(!row && can('pack_variant.view'));
  const [supplierId, setSupplierId] = useState(row?.supplier.id ?? '');
  const [item, setItem] = useState<Item | null>(null);
  const [packId, setPackId] = useState(row?.pack.id ?? '');
  const [rate, setRate] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ supplier?: string; item?: string; pack?: string; rate?: string; date?: string }>({});
  const [changedTo, setChangedTo] = useState<number | null>(null);
  const { load, reload } = useHistory(supplierId, packId);
  const save = useSave(onSaved, 'Rate save ho gaya');

  const catalogData = catalog.state.status === 'live' ? catalog.state.data : null;
  const packOptions = catalogData && item ? packOptionsFor(catalogData, item, true) : [];
  const history = load.status === 'live' ? load.history : null;
  // Change: the row's version (a conflict reads the newer one); new: the version the history shows.
  const expected = changedTo ?? (row ? row.current_version : history?.current_version);
  const dirty = Boolean(rate.trim() || note.trim() || date !== today || (!row && (supplierId || item)));

  function edit(apply: () => void) {
    apply();
    setErrors({});
    save.clear();
  }

  function submit() {
    const found: typeof errors = {};
    if (!supplierId) found.supplier = 'Supplier chunein.';
    if (!row && !item) found.item = 'Item chunein.';
    if (!packId) found.pack = 'Pack chunein.';
    const rateError = validatePositiveDecimal(rate, 'rate');
    if (rateError) found.rate = rate.trim() ? 'Rate sahi likhein, maslan 860 ya 860.50 (zero se zyada).' : 'Rate likhein.';
    const dateError = checkDate(date, today);
    if (dateError) found.date = dateError;
    setErrors(found);
    if (Object.keys(found).length > 0 || expected === undefined) return;
    void save.send(
      { supplier_id: supplierId, pack_variant_id: packId, rate: rate.trim(), start_date: date, expected_version: expected, ...(note.trim() ? { note: note.trim() } : {}) },
      current => {
        if (current !== undefined) setChangedTo(current);
        reload();
      },
    );
  }

  let current: ReactNode = null;
  if (load.status === 'loading') current = <p className="text-xs text-ink-muted">Abhi ka rate dekh rahe hain…</p>;
  else if (load.status === 'error') current = <ErrorBox>{load.message}</ErrorBox>;
  else if (history) current = <p className="text-[13px] text-ink-secondary">{inForceText(history)}</p>;

  return (
    <Modal
      open
      size="medium"
      title={row ? 'Rate badlein' : 'Naya rate'}
      onClose={onClose}
      dismissible={!save.submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={save.submitting}>
            Wapas
          </Button>
          <Button onClick={submit} loading={save.submitting} disabled={!row && Boolean(supplierId && packId) && expected === undefined}>
            Save karein
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        {save.formError ? <ErrorBox>{save.formError}</ErrorBox> : null}
        {row ? (
          <KeyFacts item={row.item.name} supplier={row.supplier.name} pack={row.pack} />
        ) : (
          <>
            <SupplierSelect
              value={supplierId}
              onChange={id => edit(() => setSupplierId(id))}
              activeOnly
              state={suppliers.state}
              onRetry={suppliers.retry}
              error={errors.supplier}
              disabled={save.submitting}
            />
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              <ItemPicker
                value={item}
                onChange={next =>
                  edit(() => {
                    setItem(next);
                    const options = catalogData && next ? packOptionsFor(catalogData, next, true) : [];
                    setPackId(options.length === 1 && options[0] ? options[0].pack.id : '');
                  })
                }
                error={errors.item}
                disabled={save.submitting}
              />
              <Select
                label="Pack"
                placeholder={!item ? 'Pehle item chunein' : packOptions.length > 0 ? 'Pack chunein' : 'Koi chalu pack nahi'}
                options={packOptions.map(option => ({ value: option.pack.id, label: option.label }))}
                value={packId}
                onChange={event => edit(() => setPackId(event.target.value))}
                hint={catalog.state.status === 'error' ? catalog.state.message : catalog.state.status === 'not-allowed' ? 'Pack chunne ke liye “List pack variants” ka haq chahiye.' : undefined}
                error={errors.pack}
                disabled={save.submitting || !item || !catalogData}
              />
            </div>
          </>
        )}
        {current}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Tay rate (Rs, ek pack ka)"
            inputMode="decimal"
            autoComplete="off"
            value={rate}
            onChange={event => edit(() => setRate(event.target.value))}
            error={errors.rate}
            disabled={save.submitting}
            className="tabular-nums"
            data-autofocus
          />
          <Input
            label="Kab se"
            type="date"
            min={today}
            max={addDays(today, MAX_DAYS_AHEAD)}
            value={date}
            onChange={event => edit(() => setDate(event.target.value))}
            hint="Aaj ya aage ki tareekh. Pichli tareekh ka rate nahi badalta."
            error={errors.date ?? save.dateError}
            disabled={save.submitting}
          />
        </div>
        <Input label="Note" autoComplete="off" maxLength={PRICE_NOTE_MAX} value={note} onChange={event => edit(() => setNote(event.target.value))} disabled={save.submitting} />
      </div>
    </Modal>
  );
}

/** "Band karein": no agreed rate from the date (D-3); PO and receiving then use the last purchase rate again. */
export function StopPriceDialog({ row, onSaved, onClose }: { row: PriceRow; onSaved: () => void; onClose: () => void }) {
  const [today] = useState(() => karachiToday());
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [dateError, setDateError] = useState<string>();
  const [changedTo, setChangedTo] = useState<number | null>(null);
  const save = useSave(onSaved, 'Rate band ho gaya');

  function submit() {
    const error = checkDate(date, today);
    setDateError(error);
    if (error) return;
    void save.send(
      { supplier_id: row.supplier.id, pack_variant_id: row.pack.id, rate: null, start_date: date, expected_version: changedTo ?? row.current_version, ...(note.trim() ? { note: note.trim() } : {}) },
      current => {
        if (current !== undefined) setChangedTo(current);
      },
    );
  }

  return (
    <Modal
      open
      size="small"
      title="Rate band karein"
      onClose={onClose}
      dismissible={!save.submitting}
      dirty={date !== today || Boolean(note.trim())}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={save.submitting}>
            Wapas
          </Button>
          <Button variant="danger" onClick={submit} loading={save.submitting}>
            Band karein
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        {save.formError ? <ErrorBox>{save.formError}</ErrorBox> : null}
        <KeyFacts item={row.item.name} supplier={row.supplier.name} pack={row.pack} />
        <p className="text-[13px] text-ink-secondary">
          Is tareekh se tay rate {rateText(row.rate)} nahi lagega. Phir PO aur receiving mein aakhri khareed ka rate aayega, jaise ab.
        </p>
        <Input
          label="Kab se"
          type="date"
          min={today}
          max={addDays(today, MAX_DAYS_AHEAD)}
          value={date}
          onChange={event => {
            setDate(event.target.value);
            setDateError(undefined);
            save.clear();
          }}
          error={dateError ?? save.dateError}
          disabled={save.submitting}
        />
        <Input label="Note" autoComplete="off" maxLength={PRICE_NOTE_MAX} value={note} onChange={event => setNote(event.target.value)} disabled={save.submitting} />
      </div>
    </Modal>
  );
}

/** Every version of one supplier + pack, newest first; old versions stay (D-1). */
export function PriceHistoryDialog({ row, onClose }: { row: PriceRow; onClose: () => void }) {
  const { load, reload } = useHistory(row.supplier.id, row.pack.id);
  const history = load.status === 'live' ? load.history : null;
  return (
    <Modal
      open
      size="wide"
      title={`Rate ka record: ${row.item.name}`}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Wapas
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <KeyFacts item={row.item.name} supplier={row.supplier.name} pack={row.pack} />
        {load.status === 'loading' ? <LoadingState label="Record aa raha hai…" rows={3} /> : null}
        {load.status === 'error' ? <ErrorState title="Record nahi khul saka" message={load.message} onRetry={reload} /> : null}
        {history ? (
          <>
            <p className="text-[13px] text-ink-secondary">{inForceText(history)}</p>
            {history.versions.length === 0 ? (
              <p className="text-[13px] text-ink-muted">Abhi koi record nahi.</p>
            ) : (
              <div className="overflow-x-auto rounded-control border border-line">
                <table aria-label="Rate ka record" className="w-full text-[13px] tabular-nums">
                  <thead className="bg-canvas-sunken text-left text-xs font-semibold text-ink-muted">
                    <tr>
                      <th scope="col" className="px-3 py-2">#</th>
                      <th scope="col" className="px-3 py-2 text-right">Tay rate (Rs)</th>
                      <th scope="col" className="px-3 py-2">Kab se</th>
                      <th scope="col" className="px-3 py-2">Halat</th>
                      <th scope="col" className="px-3 py-2">Kis ne likha</th>
                      <th scope="col" className="px-3 py-2">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {history.versions.map(version => (
                      <tr key={version.id} data-testid={`version-${version.version_no}`}>
                        <td className="px-3 py-2 text-ink-muted">{version.version_no}</td>
                        <td className="px-3 py-2 text-right font-semibold text-ink">{rateText(version.rate)}</td>
                        <td className="px-3 py-2">
                          {formatPlainDate(version.start_date)}
                          {version.end_date && version.state !== 'REPLACED' ? <span className="block text-xs text-ink-muted">{periodNote({ ...version, upcoming: null })}</span> : null}
                        </td>
                        <td className="px-3 py-2">
                          <Badge tone={version.state === 'IN_FORCE' ? 'success' : version.state === 'UPCOMING' ? 'info' : 'neutral'}>{STATE_LABELS[version.state]}</Badge>
                        </td>
                        <td className="px-3 py-2 text-ink-secondary">
                          {version.created.name} ({ROLE_LABELS[version.created.role as keyof typeof ROLE_LABELS] ?? version.created.role})
                          <span className="block text-xs text-ink-muted">{formatDateTime(version.created.at)}</span>
                        </td>
                        <td className="px-3 py-2 text-ink-secondary">{version.note ?? '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
