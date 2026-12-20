import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Input, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import { useCan } from '../../../lib/auth';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { ApproverDialog } from '../../pos/approvals/ApproverDialog';
import { fromPaisa, parseAmount, toPaisa } from '../../pos/money';
import { formatRsText } from '../../stock/receiving/helpers';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '../../stock/receiving/types';
import { createPayment, getPaymentOptions, getSupplierTotal } from './api';
import { balanceWords, describeLedgerError, MONEY_BACK, OWNER_PASSWORD, STATE_CHIP } from './messages';
import { ChoiceGroup, ErrorBox } from './parts';
import { NOTE_MAX, REFERENCE_MAX, type Approver, type PaymentDirection, type PaymentInput, type PaymentOptions, type PaymentView } from './types';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; options: PaymentOptions };
type Total = { supplierId: string; balance: string | null };
type Field = 'supplier' | 'amount' | 'bank' | 'reference';

const DIRECTIONS: { value: PaymentDirection; label: string }[] = [
  { value: 'TO_SUPPLIER', label: 'Supplier ko diya' },
  { value: 'FROM_SUPPLIER', label: MONEY_BACK },
];
const METHODS = PAYMENT_METHODS.map(value => ({ value, label: PAYMENT_METHOD_LABELS[value] }));
const REFERENCE_LABELS: Record<PaymentMethod, string> = { CASH: '', BANK: 'Transaction number', CHEQUE: 'Cheque number', CARD: 'Card slip number (marzi)' };

/** 400 INVALID_SUPPLIER_PAYMENT `reason` → its field. */
const SERVER_FIELDS: Record<string, [Field, string]> = {
  BANK_REQUIRED: ['bank', 'Bank chunein.'],
  BANK_INVALID: ['bank', 'Yeh bank ab active nahi. Doosra chunein.'],
  REFERENCE_REQUIRED: ['reference', 'Number likhein.'],
};

/** What saving does (picture Payment, "Save ke baad kya hoga"). */
export function afterSaveText(owner: boolean, method: PaymentMethod, direction: PaymentDirection): string {
  const move = direction === 'TO_SUPPLIER' ? 'kam' : 'zyada';
  if (method === 'CHEQUE') {
    return owner
      ? `Cheque "clear hona baqi" mein jayega. Clear hone par baqaya ${move} hoga.`
      : `Pehle Owner OK karega, phir cheque clear hoga, tab baqaya ${move} hoga.`;
  }
  return owner
    ? `Baqaya foran ${move} ho jayega. Kisi aur ki OK nahi chahiye.`
    : `Owner ko notification jayegi. Us ki OK ke baad baqaya ${move} hoga.`;
}

interface SupplierPaymentDialogProps {
  /** Opened from a supplier's row or statement: chosen at the start. */
  supplierId?: string | undefined;
  onSaved: (saved: PaymentView) => void;
  onClose: () => void;
}

/**
 * Nayi supplier payment (contract 7; picture Payment): one dialog for the balances, statement and payments pages.
 * The Owner's own payment needs no OK; anyone else sends it to the Owner or lets him type his password here. The
 * supplier's total is the server's figure, shown only with `supplier.balance.total` / `.view` (PKQ-166).
 */
export function SupplierPaymentDialog({ supplierId: initialSupplier = '', onSaved, onClose }: SupplierPaymentDialogProps) {
  const can = useCan();
  const toast = useToast();
  const owner = can('supplier.payment.approve');
  const seesTotal = can('supplier.balance.total') || can('supplier.balance.view');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const [direction, setDirection] = useState<PaymentDirection>('TO_SUPPLIER');
  const [supplierId, setSupplierId] = useState(initialSupplier);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('CASH');
  const [bankId, setBankId] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string>();
  const [total, setTotal] = useState<Total | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** The checked form while the Owner types his password. */
  const [withPassword, setWithPassword] = useState<PaymentInput | null>(null);
  const sending = useRef(false);
  const [requestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    let ignore = false;
    getPaymentOptions().then(
      options => {
        if (!ignore) setLoad({ status: 'live', options });
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeLedgerError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [retry]);

  useEffect(() => {
    if (!seesTotal || !supplierId) return;
    let ignore = false;
    getSupplierTotal(supplierId).then(
      balance => {
        if (!ignore) setTotal({ supplierId, balance });
      },
      () => {
        if (!ignore) setTotal({ supplierId, balance: null });
      },
    );
    return () => {
      ignore = true;
    };
  }, [seesTotal, supplierId]);

  const options = load.status === 'live' ? load.options : null;
  const supplierActive = options?.suppliers.some(supplier => supplier.id === supplierId) ?? false;
  const needsBank = method === 'BANK' || method === 'CHEQUE';
  const paisa = parseAmount(amount);
  const shownTotal = total?.supplierId === supplierId ? total : null;
  const words = shownTotal?.balance ? balanceWords(shownTotal.balance) : null;
  // Only a comparison, for the note; the balance itself is never worked out here (D-8: allowed, not blocked).
  const overBalance =
    direction === 'TO_SUPPLIER' && paisa !== null && shownTotal?.balance ? words?.theyOwe === true || paisa > (toPaisa(shownTotal.balance) ?? paisa) : false;

  const clear = (field: Field) => {
    setErrors(current => ({ ...current, [field]: undefined }));
    setFormError(undefined);
  };

  function checked(): PaymentInput | null {
    const found: Partial<Record<Field, string>> = {};
    if (!supplierId || !supplierActive) found.supplier = 'Supplier chunein.';
    if (paisa === null || paisa <= 0n) found.amount = 'Raqam likhein, maslan 40000 ya 99.50.';
    if (needsBank && !bankId) found.bank = 'Bank chunein.';
    if (needsBank && !reference.trim()) found.reference = `${REFERENCE_LABELS[method]} likhein.`;
    setErrors(found);
    setFormError(undefined);
    if (Object.keys(found).length > 0 || paisa === null) return null;
    return {
      direction,
      supplier_id: supplierId,
      amount: fromPaisa(paisa),
      method,
      ...(needsBank ? { bank_id: bankId } : {}),
      ...(method !== 'CASH' && reference.trim() ? { reference: reference.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    };
  }

  async function send(input: PaymentInput) {
    const saved = await createPayment(input, requestKey);
    toast.success({
      title: `${saved.number} save ho gayi`,
      detail: `${saved.supplier.name} · ${formatRsText(saved.amount)} · ${STATE_CHIP[saved.state].label}`,
    });
    onSaved(saved);
  }

  async function save() {
    if (sending.current) return;
    const input = checked();
    if (!input) return;
    sending.current = true;
    setSubmitting(true);
    try {
      await send(input);
    } catch (error) {
      setSubmitting(false);
      const field = error instanceof ApiError && typeof error.details?.reason === 'string' ? SERVER_FIELDS[error.details.reason] : undefined;
      if (field) setErrors({ [field[0]]: field[1] });
      else setFormError(describeLedgerError(error));
    } finally {
      sending.current = false;
    }
  }

  return (
    <>
      <Modal
        open
        size="wide"
        title="Nayi supplier payment"
        onClose={onClose}
        dismissible={!submitting}
        dirty={Boolean(amount || reference || note)}
        footer={({ requestClose }) => (
          <>
            <Button variant="secondary" onClick={requestClose} disabled={submitting}>
              Wapas
            </Button>
            {options && !owner ? (
              <Button variant="secondary" onClick={() => setWithPassword(checked())} disabled={submitting}>
                {OWNER_PASSWORD.button}
              </Button>
            ) : null}
            {options ? (
              <Button onClick={() => void save()} loading={submitting}>
                {owner ? 'Save karein' : 'Owner ko bhejein'}
              </Button>
            ) : null}
          </>
        )}
      >
        {load.status === 'loading' ? <LoadingState label="Suppliers aa rahe hain…" rows={4} /> : null}
        {load.status === 'error' ? (
          <ErrorState
            title="Form nahi khul saka"
            message={load.message}
            onRetry={() => {
              setLoad({ status: 'loading' });
              setRetry(token => token + 1);
            }}
          />
        ) : null}
        {options ? (
          <div className="flex flex-col gap-5 md:flex-row md:items-start">
            <div className="flex min-w-0 flex-col gap-4 md:flex-[3]">
              {formError ? <ErrorBox>{formError}</ErrorBox> : null}
              <ChoiceGroup label="Kya hua" value={direction} options={DIRECTIONS} onChange={setDirection} disabled={submitting} />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[3fr_2fr]">
                <Select
                  label="Supplier"
                  placeholder={options.suppliers.length === 0 ? 'Koi active supplier nahi' : 'Supplier chunein'}
                  options={options.suppliers.map(supplier => ({ value: supplier.id, label: supplier.name }))}
                  value={supplierActive ? supplierId : ''}
                  onChange={event => {
                    setSupplierId(event.target.value);
                    clear('supplier');
                  }}
                  error={errors.supplier}
                  disabled={submitting}
                />
                <Input
                  label="Raqam (Rs)"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={event => {
                    setAmount(event.target.value);
                    clear('amount');
                  }}
                  error={errors.amount}
                  disabled={submitting}
                  className="tabular-nums"
                  data-autofocus
                />
              </div>
              {seesTotal && supplierId ? (
                <div aria-live="polite" data-testid="supplier-total" className="rounded-control border border-line bg-canvas-sunken px-3.5 py-2.5 text-[13.5px] text-ink">
                  <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span>{words?.theyOwe ? 'Supplier se lena hai' : 'Kul baqaya, dena hai'}</span>
                    <b className="text-lg tabular-nums">{shownTotal === null ? '…' : (words?.amount ?? 'nahi mil saka')}</b>
                  </p>
                  {overBalance ? (
                    <p className="text-xs font-medium text-warning-700">Yeh raqam baqaya se zyada hai: zyada raqam supplier ki taraf advance rahegi.</p>
                  ) : null}
                </div>
              ) : null}
              <ChoiceGroup label="Tareeqa" value={method} options={METHODS} onChange={setMethod} disabled={submitting} />
              {method !== 'CASH' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {needsBank ? (
                    <Select
                      label="Bank"
                      placeholder={options.banks.length === 0 ? 'Koi active bank nahi' : 'Bank chunein'}
                      options={options.banks.map(bank => ({ value: bank.id, label: bank.account_last4 ? `${bank.name} · ${bank.account_last4}` : bank.name }))}
                      value={bankId}
                      onChange={event => {
                        setBankId(event.target.value);
                        clear('bank');
                      }}
                      error={errors.bank}
                      disabled={submitting}
                    />
                  ) : null}
                  <Input
                    label={REFERENCE_LABELS[method]}
                    placeholder={needsBank ? 'Lazmi' : ''}
                    autoComplete="off"
                    maxLength={REFERENCE_MAX}
                    value={reference}
                    onChange={event => {
                      setReference(event.target.value);
                      clear('reference');
                    }}
                    error={errors.reference}
                    disabled={submitting}
                  />
                </div>
              ) : null}
              <Input
                label="Note (marzi)"
                placeholder="Maslan: December ki adaigi"
                autoComplete="off"
                maxLength={NOTE_MAX}
                value={note}
                onChange={event => setNote(event.target.value)}
                disabled={submitting}
              />
              {method === 'CASH' ? (
                <p className="rounded-control bg-warning-50 px-3.5 py-3 text-[13px] text-ink">
                  {direction === 'TO_SUPPLIER'
                    ? 'Counter ke cash se diya hai? Cashier apni shift mein Cash out bhi likhe. Yeh form counter ka cash nahi badalta.'
                    : 'Paisa counter ke cash mein rakha hai? Cashier apni shift mein Cash in bhi likhe. Yeh form counter ka cash nahi badalta.'}
                </p>
              ) : null}
            </div>
            <div className="flex min-w-0 flex-col gap-4 md:flex-[2]">
              <section className="flex flex-col gap-2.5 rounded-card border border-line px-4 py-3.5">
                <h3 className="text-sm font-bold text-ink">Save ke baad kya hoga</h3>
                <p aria-live="polite" className="text-[14px] font-semibold text-ink">
                  {afterSaveText(owner, method, direction)}
                </p>
                <p className="text-[13px] text-ink-secondary">Tareekh hamesha aaj ki lagti hai. Save ke baad payment badalti ya mitti nahi.</p>
                {owner ? (
                  <p className="text-[13px] text-ink-secondary">
                    Cashier ko sirf yeh kul baqaya nazar aata hai, tafseel nahi. Yeh "Roles &amp; permissions" se on / off hota hai.
                  </p>
                ) : null}
              </section>
              <section className="flex flex-col gap-2.5 rounded-card border border-line px-4 py-3.5">
                <h3 className="text-sm font-bold text-ink">Ghalti ho jaye to</h3>
                <p className="text-[13px] text-ink-secondary">
                  Ghalat payment par "Ulti entry" banti hai, wajah ke saath. Owner ki OK ke baad baqaya wapas theek ho jata hai. Dono lines statement mein rehti hain.
                </p>
              </section>
            </div>
          </div>
        ) : null}
      </Modal>
      {withPassword ? (
        <OwnerPasswordDialog
          details={
            <>
              {options?.suppliers.find(supplier => supplier.id === withPassword.supplier_id)?.name} · {formatRsText(withPassword.amount)} ·{' '}
              {PAYMENT_METHOD_LABELS[withPassword.method]}
              {withPassword.direction === 'FROM_SUPPLIER' ? ` · ${MONEY_BACK}` : ''}
            </>
          }
          onSubmit={approver => send({ ...withPassword, approver })}
          onClose={() => setWithPassword(null)}
        />
      ) : null}
    </>
  );
}

/**
 * The Owner's user name and password on the spot, for a payment or a reversal. Every refusal stays in this popup with
 * its text (nothing is written when the server refuses); the password is cleared after each try.
 */
export function OwnerPasswordDialog({ details, onSubmit, onClose }: { details: React.ReactNode; onSubmit: (approver: Approver) => Promise<void>; onClose: () => void }) {
  return (
    <ApproverDialog
      title={OWNER_PASSWORD.title}
      heading={OWNER_PASSWORD.heading}
      note={OWNER_PASSWORD.note}
      labels={OWNER_PASSWORD.labels}
      describe={describeLedgerError}
      details={<p className="text-[14px] font-semibold text-ink">{details}</p>}
      onSubmit={onSubmit}
      onClose={onClose}
    />
  );
}
