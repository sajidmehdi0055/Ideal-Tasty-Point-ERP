import { Button, ErrorBox, Input, Select } from '../../../../design-system/components';
import { balanceLine } from '../../../purchasing/supplier-ledger/messages';
import { NO_PART_ERRORS } from '../../../purchasing/payment-parts/parts-form';
import { PaymentPartsFields } from '../../../purchasing/payment-parts/PaymentPartsFields';
import { formatRs, givenParts, type BillErrors, type BillForm, type BillSums } from '../helpers';
import type { DiscountType, MoneyAccount } from '../types';

/** The accounts for the money given now (`GET /purchase-bills/payment-accounts`); without them cash can still be written. */
export type PaymentAccountsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; accounts: MoneyAccount[] };
export type SupplierBalanceState = { status: 'loading' } | { status: 'error' } | { status: 'live'; value: string };

interface BillTotalsPanelProps {
  form: BillForm;
  sums: BillSums;
  errors: BillErrors;
  /** The chosen supplier's balance before this bill; null while no supplier is chosen, or without a balance code. */
  supplierBalance: SupplierBalanceState | null;
  accounts: PaymentAccountsState;
  onRetryAccounts: () => void;
  disabled: boolean;
  onChange: (patch: Partial<BillForm>) => void;
}

const shown = (value: bigint | null) => (value === null ? '—' : formatRs(value));

/**
 * Mahir 4.2 F-1: the bill's sums and the payment at receiving (contract D-2,
 * D-5, 7.1–7.2); since Mahir 10.4a the money given stands in parts, each with
 * where it came from (picture Receive), and may stay empty. Shown only to a `purchase.view` holder. It adds up what is
 * typed; the share of each line and the landed cost come from the server
 * after Save (receipt detail), never from here.
 */
export function BillTotalsPanel({ form, sums, errors, supplierBalance, accounts, onRetryAccounts, disabled, onChange }: BillTotalsPanelProps) {
  const given = givenParts(form);
  const cheque = given.some(part => part.method === 'CHEQUE');

  return (
    <div className="flex flex-col gap-3">
      <section aria-label="Bill ka hisaab" className="flex flex-col gap-3 rounded-control border border-line px-3.5 py-3">
        <h3 className="text-[13px] font-bold text-ink">Bill ka hisaab</h3>
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <span className="text-ink-secondary">Items ki raqam</span>
          <span className="font-semibold tabular-nums text-ink" data-testid="bill-items">
            {formatRs(sums.items)}
          </span>
        </div>
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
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
        </div>
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2.5 text-[15px] font-extrabold text-ink">
          <span>Bill total</span>
          <span className="tabular-nums" data-testid="bill-total">
            {shown(sums.total)}
          </span>
        </div>
      </section>

      <section aria-label="Abhi kitna paisa diya" className="flex min-w-0 flex-col gap-3 rounded-control border border-line px-3.5 py-3">
        <h3 className="text-[13px] font-bold text-ink">Abhi kitna paisa diya</h3>
        <p className="text-[13px] text-ink-secondary">Maal lete waqt kuch paisa diya? Nahi diya to khali chhor dein, poora bill udhaar mein jayega.</p>
        {accounts.status === 'error' ? (
          <div className="flex flex-wrap items-center gap-2">
            <ErrorBox>Bank aur wallet ki list nahi aayi: {accounts.message}</ErrorBox>
            <Button variant="secondary" size="sm" onClick={onRetryAccounts}>
              Dobara layein
            </Button>
          </div>
        ) : null}
        <PaymentPartsFields
          parts={form.parts}
          accounts={accounts.status === 'live' ? accounts.accounts : []}
          errors={errors.parts ?? NO_PART_ERRORS}
          total={null}
          amountAlways
          counterHint="Galle se diya hai to cashier apni shift mein Cash out bhi likhe."
          disabled={disabled}
          onChange={update => onChange({ parts: update(form.parts) })}
        />
        {errors.paid ? <ErrorBox>{errors.paid}</ErrorBox> : null}
      </section>

      <section aria-label="Hisaab" className="flex flex-col gap-2 rounded-control border border-line px-3.5 py-3 text-[13px]">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-ink-secondary">Bill total</span>
          <span className="tabular-nums font-semibold text-ink">{shown(sums.total)}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-ink-secondary">Abhi diya{given.length > 0 ? ` (${given.length} ${given.length === 1 ? 'hissa' : 'hisse'})` : ''}</span>
          <span className="tabular-nums font-semibold text-ink" data-testid="bill-paid">
            {shown(sums.paid)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-2 text-[14px] font-bold text-warning-700">
          <span>Supplier ka udhaar barhega</span>
          <span className="tabular-nums" data-testid="bill-balance" aria-live="polite">
            {sums.balance !== null && sums.balance < 0n ? '—' : shown(sums.balance)}
          </span>
        </div>
        {supplierBalance ? (
          <div className="flex items-baseline justify-between gap-3 text-xs text-ink-secondary" data-testid="supplier-balance">
            <span>Supplier ka pichla baqaya</span>
            <span className="tabular-nums font-semibold text-ink">
              {supplierBalance.status === 'live' ? balanceLine(supplierBalance.value) : supplierBalance.status === 'loading' ? '…' : 'Nahi mil saka'}
            </span>
          </div>
        ) : null}
        <p className="text-xs text-ink-muted">
          Yahan diye paise ke liye alag OK nahi lagti. {cheque ? 'Cheque clear hone par ginta hai: tab tak us ki raqam bhi supplier ke udhaar mein rehti hai.' : 'Cheque diya ho to woh clear hone par ginta hai.'}
        </p>
      </section>
    </div>
  );
}
