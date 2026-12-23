import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Input, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { ApiError, codeSuffix } from '../../../lib/api-client';
import { karachiToday } from '../../../lib/format';
import { fromPaisa, parseAmount } from '../../pos/money';
import { isNegativeQuantity } from '../../stock/quantity';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { getOpening, saveOpening } from './api';
import { useRequestKeys } from './hooks';
import { amountText, balanceLine, describeLedgerError, OPENING_AFTER_FIRST, REASON_LABELS } from './messages';
import { ErrorBox } from './parts';
import { NOTE_MAX, type OpeningAnswer, type OpeningInput, type OpeningSide } from './types';

const SIDES: { value: OpeningSide; label: string }[] = [
  { value: 'WE_OWE', label: 'Hum ne supplier ko dena hai' },
  { value: 'SUPPLIER_OWES', label: 'Supplier ne hamein dena hai' },
];

interface Form {
  side: OpeningSide;
  amount: string;
  date: string;
  note: string;
  reason: string;
}
type Field = 'amount' | 'date' | 'reason';

/** The current version to correct, or an empty form dated at the first bill (D-5: not after it, nor after today). */
function formOf(opening: OpeningAnswer): Form {
  const current = opening.versions[0];
  return {
    side: current && isNegativeQuantity(current.amount) ? 'SUPPLIER_OWES' : 'WE_OWE',
    amount: current ? amountText(current.amount.replace('-', '')) : '',
    date: current?.as_of_date ?? opening.first_entry_date ?? karachiToday(),
    note: current?.note ?? '',
    reason: '',
  };
}

/**
 * Purana baqaya (contract D-5, 5; picture Opening): the balance before the first bill in the software. Owner only
 * (`supplier.opening.manage`). A correction is a new version with a reason; the old ones stay listed.
 */
export function OpeningBalanceDialog({ supplier, onSaved, onClose }: { supplier: { id: string; name: string }; onSaved: () => void; onClose: () => void }) {
  const toast = useToast();
  const keyFor = useRequestKeys();
  const [load, setLoad] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; opening: OpeningAnswer }>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    let ignore = false;
    getOpening(supplier.id).then(
      opening => {
        if (ignore) return;
        setLoad({ status: 'live', opening });
        setForm(formOf(opening));
        setDirty(false);
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeLedgerError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [supplier.id, token]);

  const opening = load.status === 'live' ? load.opening : null;
  const current = opening?.versions[0];
  const today = karachiToday();
  // The server's flag; before it sends one, the saved dates say the same (a comparison of two dates, no sum).
  const afterFirst = Boolean(opening?.after_first_entry ?? (current && opening?.first_entry_date && current.as_of_date > opening.first_entry_date));
  const latest = opening?.first_entry_date && opening.first_entry_date < today ? opening.first_entry_date : today;
  const dateHint = opening?.first_entry_date
    ? `Software ke pehle bill ya payment (${formatPlainDate(opening.first_entry_date)}) se pehle ka baqaya.`
    : 'Software ke pehle bill se pehle ka baqaya.';

  function edit(patch: Partial<Form>) {
    setForm(value => (value ? { ...value, ...patch } : value));
    setDirty(true);
    setErrors({});
    setFormError(undefined);
  }

  async function save() {
    if (!form || !opening || sending.current) return;
    const paisa = parseAmount(form.amount);
    const found: Partial<Record<Field, string>> = {};
    if (paisa === null || (!current && paisa <= 0n)) found.amount = current ? 'Raqam likhein (0 bhi ho sakti hai).' : 'Raqam likhein, maslan 42000.';
    if (!form.date) found.date = 'Tareekh chunein.';
    else if (form.date > latest) found.date = `${formatPlainDate(latest)} ya us se pehle ki tareekh chunein.`;
    if (current && !form.reason.trim()) found.reason = REASON_LABELS.missing;
    setErrors(found);
    setFormError(undefined);
    if (Object.keys(found).length > 0 || paisa === null) return;
    const input: OpeningInput = {
      side: form.side,
      amount: fromPaisa(paisa),
      as_of_date: form.date,
      ...(form.note.trim() ? { note: form.note.trim() } : {}),
      expected_version: current?.version_no ?? 0,
      ...(current ? { reason: form.reason.trim() } : {}),
    };
    sending.current = true;
    setSubmitting(true);
    try {
      await saveOpening(supplier.id, input, keyFor(JSON.stringify(input)));
      toast.success({ title: 'Purana baqaya save ho gaya', detail: supplier.name });
      onSaved();
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'OPENING_AFTER_FIRST_ENTRY') {
        const first = error.details?.first_entry_date;
        setErrors({ date: `Tareekh pehle bill ya payment${typeof first === 'string' ? ` (${formatPlainDate(first)})` : ''} ke baad ki nahi ho sakti. ${codeSuffix(error)}` });
      } else if (error instanceof ApiError && error.code === 'OPENING_DATE_INVALID') {
        const earliest = error.details?.earliest;
        setErrors({ date: `Tareekh ${typeof earliest === 'string' ? formatPlainDate(earliest) : '01 Jan 2000'} ya us ke baad ki honi chahiye. ${codeSuffix(error)}` });
      } else if (error instanceof ApiError && error.code === 'OPENING_DATE_IN_FUTURE') setErrors({ date: describeLedgerError(error) });
      else {
        setFormError(describeLedgerError(error));
        if (error instanceof ApiError && error.code === 'OPENING_CHANGED') setToken(value => value + 1);
      }
    } finally {
      sending.current = false;
    }
  }

  return (
    <Modal
      open
      size="wide"
      title={`Purana baqaya: ${supplier.name}`}
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Wapas
          </Button>
          {form ? (
            <Button onClick={() => void save()} loading={submitting}>
              Save karein
            </Button>
          ) : null}
        </>
      )}
    >
      {load.status === 'loading' ? <LoadingState label="Purana baqaya aa raha hai…" rows={3} /> : null}
      {load.status === 'error' ? (
        <ErrorState
          title="Purana baqaya nahi khul saka"
          message={load.message}
          onRetry={() => {
            setLoad({ status: 'loading' });
            setToken(value => value + 1);
          }}
        />
      ) : null}
      {form && opening ? (
        <div className="flex flex-col gap-5 md:flex-row md:items-start">
          <div className="flex min-w-0 flex-col gap-4 md:flex-[3]">
            {formError ? <ErrorBox>{formError}</ErrorBox> : null}
            {afterFirst ? <ErrorBox>{OPENING_AFTER_FIRST}</ErrorBox> : null}
            <Select
              label="Kis ne dena hai"
              options={SIDES}
              value={form.side}
              onChange={event => edit({ side: event.target.value === 'SUPPLIER_OWES' ? 'SUPPLIER_OWES' : 'WE_OWE' })}
              disabled={submitting}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                label="Raqam (Rs)"
                inputMode="decimal"
                autoComplete="off"
                value={form.amount}
                onChange={event => edit({ amount: event.target.value })}
                error={errors.amount}
                disabled={submitting}
                className="tabular-nums"
                data-autofocus
              />
              <Input
                label="Kis tareekh tak ka"
                type="date"
                min="2000-01-01"
                max={latest}
                value={form.date}
                onChange={event => edit({ date: event.target.value })}
                hint={dateHint}
                error={errors.date}
                disabled={submitting}
              />
            </div>
            <Input
              label="Note"
              placeholder="Maslan: register ke mutabiq"
              autoComplete="off"
              maxLength={NOTE_MAX}
              value={form.note}
              onChange={event => edit({ note: event.target.value })}
              disabled={submitting}
            />
            {current ? (
              <Input
                label="Wajah (kyun theek kar rahe hain)"
                autoComplete="off"
                maxLength={NOTE_MAX}
                value={form.reason}
                onChange={event => edit({ reason: event.target.value })}
                error={errors.reason}
                disabled={submitting}
              />
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-4 md:flex-[2]">
            <section className="flex flex-col gap-2.5 rounded-card border border-line px-4 py-3.5 text-[13px] text-ink-secondary">
              <h3 className="text-sm font-bold text-ink">Qaida</h3>
              <p>Sirf Owner likhta hai, har supplier ka ek dafa. Statement ki pehli line yehi hoti hai.</p>
              <p>Ghalti ho to sirf Owner theek karta hai, wajah likh kar. Purani raqam record mein rehti hai.</p>
              <p>Bill wala system lagne se pehle ka receive kiya maal is mein khud nahi aata, woh raqam aap yahan shamil karein.</p>
            </section>
            {opening.versions.length > 0 ? (
              <section aria-label="Ab tak ka record" className="flex flex-col gap-2 rounded-card border border-line px-4 py-3.5 text-[13px]">
                <h3 className="text-sm font-bold text-ink">Ab tak ka record</h3>
                <ol className="flex flex-col gap-2">
                  {opening.versions.map(version => (
                    <li key={version.version_no} className="text-ink-secondary">
                      <span className="font-semibold tabular-nums text-ink">{balanceLine(version.amount)}</span> · {formatPlainDate(version.as_of_date)} tak · {version.by}
                      {version.reason ? <span className="block text-xs text-ink-muted">Wajah: {version.reason}</span> : null}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
