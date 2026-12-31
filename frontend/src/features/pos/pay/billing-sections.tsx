import { useId, type ReactNode } from 'react';
import { Input } from '../../../design-system/components';
import { formatMoney } from '../money';
import type { PaymentMethod, TaxGroup, TaxInvoiceSetting } from '../types';

/**
 * Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 7.1; docs/design/mahir-11.3/Main, BillNumber): the
 * parts of Billing setup for the rate of each payment method, the mark of the bill number and the tax invoice. The page
 * holds the draft and saves it.
 */
function Section({ id, title, children, aside }: { id?: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-label={title} className="flex scroll-mt-20 flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-3 shadow-card outline-none">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-[15px] font-bold text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
const HINT = 'text-[13px] text-ink-secondary';

/** The group a method pays in; a server that does not say: Cash and Credit the cash rate, the rest the digital rate. */
export const groupOfMethod = (method: PaymentMethod): TaxGroup => method.tax_group ?? (method.kind === 'CASH' || method.kind === 'CREDIT' ? 'CASH' : 'DIGITAL');

const GROUPS: { value: TaxGroup; label: string }[] = [
  { value: 'CASH', label: 'Cash rate' },
  { value: 'DIGITAL', label: 'Digital rate' },
];

export function MethodRates({
  methods,
  groupOf,
  rates,
  onChange,
}: {
  methods: readonly PaymentMethod[];
  groupOf: (method: PaymentMethod) => TaxGroup;
  /** The two typed rates; null while one is not valid. */
  rates: Record<TaxGroup, string | null>;
  onChange: (methodId: string, group: TaxGroup) => void;
}) {
  return (
    <Section title="Kaunsa payment kis rate par">
      <table className="w-full text-[13.5px]" aria-label="Kaunsa payment kis rate par">
        <thead className="bg-canvas-muted text-left text-[12px] font-semibold text-ink-secondary">
          <tr>
            <th scope="col" className="px-3 py-2">Payment</th>
            <th scope="col" className="px-3 py-2">Rate</th>
            <th scope="col" className="px-3 py-2 text-right">Tax</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {methods.map(method => {
            const group = groupOf(method);
            const rate = rates[group];
            return (
              <tr key={method.id} data-testid={`rate-${method.id}`}>
                <th scope="row" className="px-3 py-2 text-left font-semibold text-ink">
                  {method.name}
                  {method.active ? null : <span className="block text-[12px] font-normal text-ink-muted">Band hai</span>}
                </th>
                <td className="px-3 py-2">
                  {method.kind === 'CASH' ? (
                    <span className="flex min-h-11 flex-col justify-center">
                      <span className="font-semibold text-ink">Cash rate</span>
                      <span className="text-[12px] text-ink-secondary">Cash par hamesha cash rate lagta hai</span>
                    </span>
                  ) : (
                    <div role="radiogroup" aria-label={`${method.name} ka rate`} className="inline-flex overflow-hidden rounded-control border border-line-strong">
                      {GROUPS.map(({ value, label }) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={group === value}
                          onClick={() => onChange(method.id, value)}
                          className={`min-h-11 px-2.5 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:px-3.5 ${
                            group === value ? 'bg-action text-on-action' : 'bg-canvas text-ink-secondary hover:bg-canvas-hover'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-ink">{rate === null ? '—' : `${formatMoney(rate)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

export function BillNumberSection({ mark, next, error, onChange }: { mark: string; next: string; error: string | undefined; onChange: (mark: string) => void }) {
  return (
    <Section id="bill-number" title="Bill number">
      <div className="grid grid-cols-1 items-end gap-x-5 gap-y-3 sm:grid-cols-[220px_1fr]">
        <Input label="Nishan (marzi ho to)" value={mark} maxLength={8} placeholder="ITP" autoComplete="off" onChange={event => onChange(event.target.value.toUpperCase())} error={error} />
        <p className="flex flex-col gap-0.5">
          <span className={HINT}>Agla bill aise chhapega</span>
          <span className="text-[24px] font-extrabold tabular-nums text-ink" data-testid="next-bill">
            {next}
          </span>
        </p>
      </div>
      <p className={HINT}>
        Number seedha chalta rahega aur kabhi dobara 1 se shuru nahi hoga. Nishan khali chhorein to sirf number aayega. Nishan badalne se purane bill ka nishan
        nahi badlega.
      </p>
    </Section>
  );
}

export function TaxInvoiceSection({
  value,
  ready,
  error,
  onChange,
}: {
  value: Record<'authority' | 'registered_name' | 'registration_no', string> & { on: boolean };
  /** Tax on and the three texts filled: only then the switch goes on. */
  ready: boolean;
  error: string | null;
  onChange: (change: Partial<{ on: boolean; authority: string; registered_name: string; registration_no: string }>) => void;
}) {
  const hint = useId();
  return (
    <Section
      id="tax-invoice"
      title="Tax invoice (FBR / SRB)"
      aside={
        <span className="flex items-center gap-2.5">
          <span className="text-[12.5px] font-bold text-ink-secondary">{value.on ? 'On' : 'Off'}</span>
          <button
            type="button"
            role="switch"
            aria-checked={value.on}
            aria-label="Tax invoice"
            aria-describedby={hint}
            disabled={!value.on && !ready}
            onClick={() => onChange({ on: !value.on })}
            className="flex min-h-11 items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
          >
            <span className={`relative h-6 w-11 rounded-full transition-colors ${value.on ? 'bg-success-600' : 'bg-line-strong'}`}>
              <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-canvas shadow-card transition-transform ${value.on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
            </span>
          </button>
        </span>
      }
    >
      <p className="text-[13.5px] text-ink">On karne par bill ke upar &quot;Tax invoice&quot;, registered naam aur registration number chhapega.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Input label="Idara" value={value.authority} maxLength={20} placeholder="SRB, FBR ya PRA" autoComplete="off" onChange={event => onChange({ authority: event.target.value })} />
        <Input label="Registered naam" value={value.registered_name} maxLength={100} placeholder="Jaisa certificate par hai" autoComplete="off" onChange={event => onChange({ registered_name: event.target.value })} />
        <Input label="Registration number" value={value.registration_no} maxLength={30} placeholder="NTN / SNTN / STRN" autoComplete="off" onChange={event => onChange({ registration_no: event.target.value })} />
      </div>
      <p id={hint} className={HINT}>
        Teeno khane bhare baghair aur tax chalu kiye baghair yeh on nahi hoga.
      </p>
      {error ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700">
          {error}
        </p>
      ) : null}
      <p className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-semibold text-warning-700" data-testid="tax-invoice-note">
        Is switch se bill idaray ko nahi jata. Seedha connection (idaray ka invoice number aur QR) registration ke baad alag hissa hai.
      </p>
    </Section>
  );
}

export const invoiceDraftOf = (saved: TaxInvoiceSetting | undefined) => ({
  on: saved?.on ?? false,
  authority: saved?.authority ?? '',
  registered_name: saved?.registered_name ?? '',
  registration_no: saved?.registration_no ?? '',
});
