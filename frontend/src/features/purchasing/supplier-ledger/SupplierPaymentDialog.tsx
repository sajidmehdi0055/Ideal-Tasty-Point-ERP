import { useEffect, useRef, useState } from 'react';
import { Button, ErrorState, Input, LoadingState, Modal, Select, useToast } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { newIdempotencyKey } from '../../../lib/idempotency';
import { ApproverDialog } from '../../pos/approvals/ApproverDialog';
import { formatPlain, fromPaisa, parseAmount, toPaisa } from '../../../lib/money';
import { AMOUNT_HINT, checkParts, isBlank, newPart, NO_PART_ERRORS, serverPartErrors, sumOfParts, type PartDraft, type PartErrors } from '../payment-parts/parts-form';
import { PaymentPartsFields } from '../payment-parts/PaymentPartsFields';
import { formatRsText } from '../../stock/receiving/helpers';
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from '../../stock/receiving/types';
import { createPayment, getPaymentOptions, getSupplierTotal } from './api';
import { amountText, balanceWords, describeLedgerError, MONEY_BACK, OWNER_PASSWORD, STATE_CHIP } from './messages';
import { ErrorBox } from './parts';
import { NOTE_MAX, type Approver, type PaymentDirection, type PaymentInput, type PaymentOptions, type PaymentView } from './types';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; options: PaymentOptions };
type Total = { supplierId: string; balance: string | null };
type Field = 'supplier' | 'amount';

const DIRECTIONS: { value: PaymentDirection; label: string }[] = [
  { value: 'TO_SUPPLIER', label: 'Supplier ko diya' },
  { value: 'FROM_SUPPLIER', label: MONEY_BACK },
];
const COUNTER_HINT: Record<PaymentDirection, string> = {
  TO_SUPPLIER: 'Galle se diya hai to cashier apni shift mein Cash out bhi likhe. Yeh form galle ka cash nahi badalta.',
  FROM_SUPPLIER: 'Galle mein rakha hai to cashier apni shift mein Cash in bhi likhe. Yeh form galle ka cash nahi badalta.',
};
const START = [newPart(1)];

/** What saving does. A cheque counts when it is cleared, the other parts at once or after the Owner's one OK (PKQ-258). */
export function afterSaveText(owner: boolean, methods: readonly PaymentMethod[], direction: PaymentDirection): string {
  const move = direction === 'TO_SUPPLIER' ? 'kam' : 'zyada';
  const cheques = methods.filter(method => method === 'CHEQUE').length;
  if (cheques > 0 && cheques === methods.length) {
    return owner
      ? `Cheque "clear hona baqi" mein jayega. Clear hone par baqaya ${move} hoga.`
      : `Pehle Owner OK karega, phir cheque clear hoga, tab baqaya ${move} hoga.`;
  }
  if (cheques > 0) return owner ? `Baqaya foran ${move} ho jayega. Cheque clear hone par lagega.` : 'Owner ek hi dafa OK karega. Cheque clear hone par lagega.';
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
 * supplier's total is the server's figure, shown only with `supplier.balance.total` / `.view` (PKQ-166). Mahir 10.4a
 * (picture PayForm): paid in one part as before, or with "Aur hissa" in several that add up to the total.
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
  const [parts, setParts] = useState<readonly PartDraft[]>(START);
  const [partErrors, setPartErrors] = useState<PartErrors>(NO_PART_ERRORS);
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
  const paisa = parseAmount(amount);
  const shownTotal = total?.supplierId === supplierId ? total : null;
  const words = shownTotal?.balance ? balanceWords(shownTotal.balance) : null;
  // Only a comparison, for the note; the balance itself is never worked out here (D-8: allowed, not blocked).
  const overBalance =
    direction === 'TO_SUPPLIER' && paisa !== null && shownTotal?.balance ? words?.theyOwe === true || paisa > (toPaisa(shownTotal.balance) ?? paisa) : false;

  // One part is the whole payment: its amount is not typed twice (picture PayForm, "Aam payment").
  const several = parts.length > 1;
  const amounts = several || paisa === null ? parts : parts.map(part => ({ ...part, amount: formatPlain(paisa) }));
  const told = sumOfParts(parts);
  const rest = (paisa ?? 0n) - told;

  const clear = (field: Field) => {
    setErrors(current => ({ ...current, [field]: undefined }));
    setPartErrors(current => ({ ...current, sum: undefined }));
    setFormError(undefined);
  };
  function changeParts(update: (current: readonly PartDraft[]) => PartDraft[]) {
    // "Aur hissa" on a short form: the first part starts with the whole amount, which is lowered then.
    setParts(current => update(current.length === 1 && paisa !== null ? current.map(part => ({ ...part, amount: formatPlain(paisa) })) : current));
    setPartErrors(NO_PART_ERRORS);
    setFormError(undefined);
  }

  function checked(): PaymentInput | null {
    const found: Partial<Record<Field, string>> = {};
    if (!supplierId || !supplierActive) found.supplier = 'Supplier chunein.';
    const total = paisa !== null && paisa > 0n ? paisa : null;
    if (total === null) found.amount = AMOUNT_HINT;
    const result = checkParts(amounts, options?.accounts ?? [], total);
    setErrors(found);
    // A missing total is said once, at its own field, not again at the hidden amount of the only part.
    setPartErrors('errors' in result ? result.errors : NO_PART_ERRORS);
    setFormError(undefined);
    if (Object.keys(found).length > 0 || total === null || 'errors' in result) return null;
    return { direction, supplier_id: supplierId, amount: fromPaisa(total), parts: result.parts, ...(note.trim() ? { note: note.trim() } : {}) };
  }

  /** A refusal at its part, else over the form. */
  function showError(error: unknown) {
    const atPart = serverPartErrors(error, amounts, ['parts']);
    // The only part has no amount field of its own: its amount is the total.
    const hidden = several ? undefined : atPart?.parts[parts[0]!.id]?.amount;
    if (hidden) setErrors({ amount: hidden });
    else if (atPart) setPartErrors(atPart);
    else setFormError(describeLedgerError(error));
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
      showError(error);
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
        dirty={Boolean(amount || note || several || !isBlank(parts[0]!))}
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
          <div className="flex min-w-0 flex-col gap-4">
            {formError ? <ErrorBox>{formError}</ErrorBox> : null}
            <div className={`grid grid-cols-1 items-start gap-3 sm:grid-cols-2 ${seesTotal ? 'lg:grid-cols-[1.1fr_1.6fr_1fr_1.1fr]' : 'lg:grid-cols-[1.1fr_1.6fr_1fr]'}`}>
              <Select label="Kya hua" options={DIRECTIONS} value={direction} onChange={event => setDirection(event.target.value as PaymentDirection)} disabled={submitting} />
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
                label="Kul raqam (Rs)"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={event => {
                  setAmount(event.target.value);
                  clear('amount');
                }}
                error={errors.amount}
                disabled={submitting}
                className="bg-canvas text-right tabular-nums"
                data-autofocus
              />
              {seesTotal ? (
                <div aria-live="polite" data-testid="supplier-total" className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-ink">{words?.theyOwe ? 'Supplier se lena hai' : 'Kul baqaya, dena hai'}</span>
                  <b className="flex h-10 items-center rounded-control border border-line bg-canvas-sunken px-3 text-[15px] tabular-nums text-ink">
                    {!supplierId ? '–' : shownTotal === null ? '…' : (words?.amount ?? 'nahi mil saka')}
                  </b>
                </div>
              ) : null}
            </div>
            {overBalance ? <p className="text-xs font-medium text-warning-700">Yeh raqam baqaya se zyada hai: zyada raqam supplier ki taraf advance rahegi.</p> : null}
            <PaymentPartsFields
              parts={parts}
              accounts={options.accounts}
              errors={partErrors}
              total={paisa}
              incoming={direction === 'FROM_SUPPLIER'}
              counterHint={COUNTER_HINT[direction]}
              disabled={submitting}
              onChange={changeParts}
            />
            <Input label="Note (marzi)" placeholder="Maslan: December ki adaigi" autoComplete="off" maxLength={NOTE_MAX} value={note} onChange={event => setNote(event.target.value)} disabled={submitting} className="bg-canvas" />
            <div className="flex flex-col gap-1 text-[13.5px] text-ink-secondary">
              {several ? (
                <p aria-live="polite" data-testid="parts-rest" className="tabular-nums">
                  Hisson ka total {amountText(fromPaisa(told))} ·{' '}
                  {rest < 0n ? (
                    <strong className="text-danger-600">{amountText(fromPaisa(-rest))} zyada</strong>
                  ) : (
                    <>
                      Baqi <strong className={rest === 0n && told > 0n ? 'text-success-700' : 'text-danger-600'}>{amountText(fromPaisa(rest))}</strong>
                    </>
                  )}
                </p>
              ) : (
                <p>Ek hi tareeqa ho to raqam dobara nahi likhni parti.</p>
              )}
              <p aria-live="polite">{afterSaveText(owner, parts.map(part => part.method), direction)}</p>
              <p>Tareekh hamesha aaj ki lagti hai. Save ke baad payment badalti ya mitti nahi: ghalti &quot;Ulti entry&quot; se theek hoti hai, wajah ke saath.</p>
            </div>
          </div>
        ) : null}
      </Modal>
      {withPassword ? (
        <OwnerPasswordDialog
          details={
            <>
              {options?.suppliers.find(supplier => supplier.id === withPassword.supplier_id)?.name} · {formatRsText(withPassword.amount)} ·{' '}
              {withPassword.parts.length === 1 ? PAYMENT_METHOD_LABELS[withPassword.parts[0]!.method] : `${withPassword.parts.length} hisse`}
              {withPassword.direction === 'FROM_SUPPLIER' ? ` · ${MONEY_BACK}` : ''}
            </>
          }
          onSubmit={async approver => {
            try {
              await send({ ...withPassword, approver });
            } catch (error) {
              // A fault of a part is shown at its field, so the popup gives way to the form.
              if (!serverPartErrors(error, amounts, ['parts'])) throw error;
              setWithPassword(null);
              showError(error);
            }
          }}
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
