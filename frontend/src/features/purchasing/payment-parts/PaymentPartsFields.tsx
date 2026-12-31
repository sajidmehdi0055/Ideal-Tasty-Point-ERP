import { Fragment, useRef } from 'react';
import { Button, Input, Select } from '../../../design-system/components';
import { PlusIcon } from '../../../design-system/icons';
import { CASH_SOURCE_LABELS, MAX_PAYMENT_PARTS, PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type CashSource, type MoneyAccount, type PaymentMethod } from '../../stock/receiving/types';
import { accountsFor, addPart, isBlank, REFERENCE_LABELS, REFERENCE_MAX, withMethod, withoutPart, type PartDraft, type PartErrors, type PartField } from './parts-form';

const METHODS = PAYMENT_METHODS.map(value => ({ value, label: PAYMENT_METHOD_LABELS[value] }));
const CASH_SOURCES: { value: CashSource; label: string }[] = [
  { value: 'COUNTER', label: `${CASH_SOURCE_LABELS.COUNTER} (counter ka cash)` },
  { value: 'OFFICE', label: CASH_SOURCE_LABELS.OFFICE },
];

interface PaymentPartsFieldsProps {
  parts: readonly PartDraft[];
  accounts: readonly MoneyAccount[];
  errors: PartErrors;
  /** The total the parts must make; a new part starts with what is left of it. null: not typed yet, or there is none. */
  total: bigint | null;
  /** Receiving: every part has its amount and even the only one can be emptied. Else one part is the whole payment. */
  amountAlways?: boolean;
  /** The money came back from the supplier: the same places, the other way round. */
  incoming?: boolean;
  /** The line under a part paid from the counter's cash (the cashier writes it in his shift, PKQ-257). */
  counterHint: string;
  disabled: boolean;
  onChange: (update: (current: readonly PartDraft[]) => PartDraft[]) => void;
}

/**
 * How the money was paid (Mahir 10.4a contract 2, 6; pictures PayForm and Receive), shared by the supplier payment and
 * goods receiving: per part the amount, the method, Galla or Office cash or the own account, and the number.
 */
export function PaymentPartsFields({ parts, accounts, errors, total, amountAlways = false, incoming = false, counterHint, disabled, onChange }: PaymentPartsFieldsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const several = parts.length > 1;
  const withAmount = amountAlways || several;
  const firstCounter = parts.find(part => part.method === 'CASH' && part.cashFrom === 'COUNTER');
  const set = (id: number, change: (part: PartDraft) => PartDraft) => onChange(current => current.map(part => (part.id === id ? change(part) : part)));
  const patch = (id: number, field: PartField, value: string) => set(id, part => ({ ...part, [field]: value }));

  function add() {
    onChange(current => addPart(current, total));
    // The keyboard goes on in the new part.
    window.setTimeout(() => {
      const groups = listRef.current?.querySelectorAll('fieldset');
      groups?.[groups.length - 1]?.querySelector<HTMLElement>('input, select')?.focus();
    }, 0);
  }

  return (
    <div ref={listRef} className="@container flex flex-col gap-4">
      {parts.map((part, index) => {
        const wrong = errors.parts[part.id] ?? {};
        const cash = part.method === 'CASH';
        const choices = accountsFor(part.method, accounts);
        const title = `Hissa ${index + 1}`;
        return (
          <Fragment key={part.id}>
            <fieldset disabled={disabled} className="min-w-0">
              <legend className={withAmount ? 'mb-2 text-[13px] font-bold text-ink-secondary' : 'sr-only'}>{withAmount ? title : 'Kaise diya'}</legend>
              <div className="flex items-start gap-3">
              {/* The width of the dialog decides, not of the window: receiving is narrower than the payment form. */}
              <div className={`grid min-w-0 flex-1 grid-cols-1 items-start gap-3 @md:grid-cols-2 ${withAmount ? '@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.6fr)_minmax(0,1.4fr)]' : '@3xl:grid-cols-3'}`}>
                {withAmount ? (
                  <Input
                    label="Raqam (Rs)"
                    inputMode="decimal"
                    autoComplete="off"
                    value={part.amount}
                    onChange={event => patch(part.id, 'amount', event.target.value)}
                    error={wrong.amount}
                    className="w-full min-w-0 bg-canvas text-right tabular-nums"
                  />
                ) : null}
                <Select
                  label="Tareeqa"
                  options={METHODS}
                  value={part.method}
                  onChange={event => set(part.id, current => withMethod(current, event.target.value as PaymentMethod, accounts))}
                  error={wrong.method}
                />
                {cash ? (
                  <Select
                    label={incoming ? 'Kahan rakha' : 'Kahan se'}
                    placeholder="Galla ya Office cash?"
                    options={CASH_SOURCES}
                    value={part.cashFrom}
                    onChange={event => patch(part.id, 'cashFrom', event.target.value)}
                    error={wrong.cashFrom}
                  />
                ) : (
                  <Select
                    label={incoming ? 'Kis khate mein' : 'Kis khate se'}
                    placeholder={choices.length === 0 ? 'Koi chalu khata nahi' : 'Khata chunein'}
                    options={choices.map(account => ({ value: account.id, label: account.account_last4 ? `${account.name} · ${account.account_last4}` : account.name }))}
                    value={part.accountId}
                    onChange={event => patch(part.id, 'accountId', event.target.value)}
                    error={wrong.accountId}
                  />
                )}
                {cash ? null : (
                  <Input
                    label={REFERENCE_LABELS[part.method]}
                    autoComplete="off"
                    maxLength={REFERENCE_MAX}
                    value={part.reference}
                    onChange={event => patch(part.id, 'reference', event.target.value)}
                    error={wrong.reference}
                    className="w-full min-w-0 bg-canvas"
                  />
                )}
              </div>
                {several || (amountAlways && !isBlank(part)) ? (
                  <Button
                    variant="danger-text"
                    className="mt-[22px] shrink-0"
                    aria-label={`${title} hatayein`}
                    onClick={() => onChange(current => withoutPart(current, part.id))}
                    disabled={disabled}
                  >
                    ✕
                  </Button>
                ) : null}
              </div>
            </fieldset>
            {part === firstCounter ? <p className="rounded-control bg-warning-50 px-3.5 py-3 text-[13px] font-medium text-warning-700">{counterHint}</p> : null}
          </Fragment>
        );
      })}
      <Button variant="secondary" size="sm" className="w-fit" onClick={add} disabled={disabled || parts.length >= MAX_PAYMENT_PARTS}>
        <PlusIcon className="h-3.5 w-3.5" /> Aur hissa
      </Button>
      {errors.sum ? (
        <p role="alert" className="text-[13px] font-medium text-danger-600">
          {errors.sum}
        </p>
      ) : null}
    </div>
  );
}
