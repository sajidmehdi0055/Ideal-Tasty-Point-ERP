import { useId } from 'react';
import { Input, Select } from '../../../../design-system/components';
import { InfoIcon } from '../../../../design-system/icons';
import { balanceLine } from '../../../purchasing/supplier-ledger/messages';
import { formatRs, type BillErrors, type BillForm, type BillSums, type PaymentChoice } from '../helpers';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type DiscountType, type PaymentMethod } from '../types';

export type SupplierBalanceState = { status: 'loading' } | { status: 'error' } | { status: 'live'; value: string };

interface BillTotalsPanelProps {
  form: BillForm;
  sums: BillSums;
  errors: BillErrors;
  /** The chosen supplier's balance before this bill; null while no supplier is chosen, or without a balance code. */
  supplierBalance: SupplierBalanceState | null;
  disabled: boolean;
  onChange: (patch: Partial<BillForm>) => void;
}

const PAYMENT_CHOICES: { value: PaymentChoice; label: string }[] = [
  { value: 'UNPAID', label: 'Kuch nahi diya' },
  { value: 'PARTLY', label: 'Kuch diya' },
  { value: 'PAID', label: 'Poora diya' },
];

const shown = (value: bigint | null) => (value === null ? '—' : formatRs(value));

/**
 * Mahir 4.2 F-1: the bill's sums and the payment at receiving (contract D-2,
 * D-5, 7.1–7.2). Shown only to a `purchase.view` holder. It adds up what is
 * typed; the share of each line and the landed cost come from the server
 * after Save (receipt detail), never from here.
 */
export function BillTotalsPanel({ form, sums, errors, supplierBalance, disabled, onChange }: BillTotalsPanelProps) {
  const paymentName = useId();
  const paidShown = form.payment === 'PAID' ? (sums.total === null ? '' : formatRs(sums.total).slice(3)) : form.payment === 'UNPAID' ? '0' : form.paid;

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <section aria-label="Bill ka hisaab" className="flex flex-col gap-3 rounded-control border border-line px-3.5 py-3">
        <h3 className="text-[13px] font-bold text-ink">Bill ka hisaab</h3>
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <span className="text-ink-secondary">Items ki raqam</span>
          <span className="font-semibold tabular-nums text-ink" data-testid="bill-items">
            {formatRs(sums.items)}
          </span>
        </div>
        <div className="grid grid-cols-[84px_1fr] items-start gap-2">
          <Select
            label="Discount type"
            options={[
              { value: 'AMOUNT', label: 'Rs' },
              { value: 'PERCENT', label: '%' },
            ]}
            value={form.discountType}
            onChange={event => onChange({ discountType: event.target.value as DiscountType })}
            disabled={disabled}
          />
          <Input
            label={form.discountType === 'PERCENT' ? 'Discount (%)' : 'Discount (Rs)'}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={form.discount}
            onChange={event => onChange({ discount: event.target.value })}
            hint={form.discountType === 'PERCENT' && sums.discount !== null && form.discount.trim() ? `= ${formatRs(sums.discount)}` : undefined}
            error={errors.discount}
            disabled={disabled}
            className="text-right tabular-nums"
          />
        </div>
        <Input
          label="Tax (GST)"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={form.tax}
          onChange={event => onChange({ tax: event.target.value })}
          error={errors.tax}
          disabled={disabled}
          className="text-right tabular-nums"
        />
        <Input
          label="Kiraya / doosre kharche"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={form.charges}
          onChange={event => onChange({ charges: event.target.value })}
          error={errors.charges}
          disabled={disabled}
          className="text-right tabular-nums"
        />
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5 text-[15px] font-extrabold text-ink">
          <span>Bill total</span>
          <span className="tabular-nums" data-testid="bill-total">
            {shown(sums.total)}
          </span>
        </div>
      </section>

      <section aria-label="Payment" className="flex flex-col gap-3 rounded-control border border-line px-3.5 py-3">
        <h3 className="text-[13px] font-bold text-ink">Payment</h3>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">Payment status</legend>
          <div className="flex flex-wrap gap-1.5">
            {PAYMENT_CHOICES.map(choice => {
              const selected = form.payment === choice.value;
              return (
                <label
                  key={choice.value}
                  className={`flex h-8 cursor-pointer items-center rounded-full border px-3 text-xs font-semibold transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
                    selected ? 'border-ink bg-ink text-canvas' : 'border-line-strong text-ink-secondary hover:text-ink'
                  }`}
                >
                  <input
                    type="radio"
                    name={paymentName}
                    value={choice.value}
                    checked={selected}
                    disabled={disabled}
                    onChange={() => onChange({ payment: choice.value, ...(choice.value === 'UNPAID' ? { method: '' } : {}) })}
                    className="sr-only"
                  />
                  {choice.label}
                </label>
              );
            })}
          </div>
        </fieldset>
        <Input
          label="Kitna diya (Rs)"
          inputMode="decimal"
          autoComplete="off"
          value={paidShown}
          onChange={event => onChange({ paid: event.target.value })}
          readOnly={form.payment !== 'PARTLY'}
          hint={form.payment === 'PAID' ? 'The whole bill total.' : form.payment === 'PARTLY' ? 'Above zero, less than the bill total.' : undefined}
          error={errors.paid}
          disabled={disabled || form.payment === 'UNPAID'}
          className="text-right tabular-nums"
        />
        {form.payment !== 'UNPAID' ? (
          <Select
            label="Kaise"
            placeholder="Choose a method"
            options={PAYMENT_METHODS.map(method => ({ value: method, label: PAYMENT_METHOD_LABELS[method] }))}
            value={form.method}
            onChange={event => onChange({ method: event.target.value as PaymentMethod })}
            error={errors.method}
            disabled={disabled}
          />
        ) : null}
        <div className="flex items-baseline justify-between gap-3 text-[13px] font-bold text-warning-700">
          <span>Baqaya (is bill ka)</span>
          <span className="tabular-nums" data-testid="bill-balance">
            {shown(sums.balance)}
          </span>
        </div>
        {supplierBalance ? (
          <div className="flex items-baseline justify-between gap-3 text-xs text-ink-secondary" data-testid="supplier-balance">
            <span>Supplier ka pichla baqaya</span>
            <span className="tabular-nums font-semibold text-ink">
              {supplierBalance.status === 'live'
                ? balanceLine(supplierBalance.value)
                : supplierBalance.status === 'loading'
                  ? '…'
                  : 'Not available'}
            </span>
          </div>
        ) : null}
        <p className="flex gap-1.5 text-[11px] leading-[15px] text-ink-muted">
          <InfoIcon className="mt-px h-3 w-3 shrink-0" />
          Baqaya supplier ke khate mein jayega.
        </p>
      </section>
    </div>
  );
}
