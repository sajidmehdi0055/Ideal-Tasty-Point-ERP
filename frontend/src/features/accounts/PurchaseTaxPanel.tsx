import { useState } from 'react';
import { Button, ErrorBox, ErrorState, LoadingState, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { shortDay } from '../purchasing/supplier-ledger/messages';
import { setPurchaseTax } from './api';
import { balanceText, describeAccountsError } from './messages';
import { Block, Footnote, Notice } from './parts';
import type { PurchaseTax } from './types';

const CHOICES = [
  { claimed: true, title: 'Haan, wapas lena hai', text: 'Tax alag khate mein jama hota rahega: "Kharid ka tax, wapas lena hai". Kharche mein nahi ginta.' },
  { claimed: false, title: 'Nahi', text: 'Tax seedha kharche mein jayega: "Kharid ka tax".' },
] as const;
const LIVE_ROWS: readonly (readonly [string, string, string])[] = [
  ['Supplier ka bill', 'Stock barhta hai, supplier ka udhaar barhta hai, tax alag', 'Maal lene ke din'],
  ['Maal lete waqt diya paisa', 'Supplier ka udhaar kam, us khate se paisa kam jo chuna tha', 'Usi din'],
  ['Supplier ko payment', 'Supplier ka udhaar kam, us khate se paisa kam', 'Owner ki OK ke din'],
  ['Cheque', 'Supplier ka udhaar kam, bank se kam', 'Clear hone ke din'],
  ['Maal wapas kiya', 'Stock kam, supplier ka udhaar kam', 'Wapsi ke din'],
  ['Zaya maal', 'Stock kam, "Zaya maal" ka kharcha', 'OK hone ke din'],
  ['Mahine ki ginti', 'Stock ginti ke barabar, baqi khane ki laagat', 'Mahina band karte waqt'],
];

interface PurchaseTaxPanelProps {
  tax: PurchaseTax | null;
  /** The reading failed. */
  failure: string | null;
  onRetry: () => void;
  /** Chosen but not saved; held by the page, so that another tab loses nothing. */
  choice: boolean | null;
  onChoice: (choice: boolean | null) => void;
  onSaved: (saved: PurchaseTax) => void;
}

/**
 * Automatic entries, tab "Kharid ka tax" (Mahir 10.4b contract 3, PKQ-256; picture Tax): only the Owner changes it,
 * everyone else who sees the page reads it. A change touches only bills written after it.
 */
export function PurchaseTaxPanel({ tax, failure, onRetry, choice, onChoice, onSaved }: PurchaseTaxPanelProps) {
  const owner = useCan()('accounts.period.reopen');
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  if (failure !== null) return <ErrorState title="Kharid ka tax nahi khul saka" message={failure} onRetry={onRetry} />;
  if (!tax) return <Block><LoadingState label="Kharid ka tax aa raha hai…" rows={5} /></Block>;
  const value = choice ?? tax.claimed_back;
  const changed = value !== tax.claimed_back;

  async function save() {
    if (saving || !changed) return;
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await setPurchaseTax(value));
      toast.success({ title: 'Kharid ka tax: setting save ho gayi', detail: 'Sirf naye bills par lagegi.' });
    } catch (refused) {
      setError(describeAccountsError(refused));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Block heading="Kharid ka tax" id="purchase-tax">
        <form
          aria-labelledby="purchase-tax"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
          className="flex flex-col gap-3.5 px-4 pb-4"
        >
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          <fieldset disabled={!owner || saving} className="min-w-0">
            <legend className="mb-3 text-[13.5px] text-ink-secondary">Supplier ke bill mein likha tax sarkar se wapas lena hai?</legend>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {CHOICES.map(({ claimed, title, text }) => (
                <label key={title} className={`flex items-start gap-3 rounded-card border p-3.5 ${value === claimed ? 'border-action' : 'border-line'} ${owner ? 'cursor-pointer' : ''}`}>
                  <input
                    type="radio"
                    name="purchase-tax"
                    aria-label={title}
                    aria-describedby={`purchase-tax-${claimed}`}
                    checked={value === claimed}
                    onChange={() => {
                      setError(undefined);
                      onChoice(claimed === tax.claimed_back ? null : claimed);
                    }}
                    className="mt-0.5 h-5 w-5 shrink-0 accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                  />
                  <span className="flex flex-col gap-1">
                    <strong className="text-sm text-ink">{title}</strong>
                    <span id={`purchase-tax-${claimed}`} className="text-[13px] leading-relaxed text-ink-secondary">
                      {text}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <Notice tone="warning">Tabdeeli sirf naye bills par lagegi. Purane bills aur jo tax jama ho chuka hai, waise hi rahenge.</Notice>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13.5px] text-ink-secondary">
              {tax.changed_at ? `Aakhri tabdeeli: ${tax.changed_by ?? 'Owner'}, ${shortDay(tax.changed_at)}` : 'Shuru se yehi hai, abhi tak kisi ne nahi badla.'}
            </p>
            {owner ? (
              <Button type="submit" loading={saving} disabled={!changed}>
                Save karein
              </Button>
            ) : null}
          </div>
        </form>
      </Block>
      <Block heading={`Ab tak jama tax, wapas lena hai: ${balanceText(tax.claim_balance)}`} id="purchase-tax-claim">
        <p className="px-4 pb-4 text-[13.5px] leading-relaxed text-ink-secondary">Jab tax wapas mile to Manual entries mein paisa aane ki entry likhein, yeh raqam kam ho jayegi.</p>
      </Block>
      <Block heading="Pehle tab mein yeh lines ab khud chalti hain" id="purchase-live">
        <div className="overflow-x-auto">
          <table aria-labelledby="purchase-live" className="w-full min-w-[640px] table-fixed text-left text-sm">
            <TableHead>
              <tr>
                <TableHeaderCell className="w-[30%]">Kya hota hai</TableHeaderCell>
                <TableHeaderCell>Kahan jata hai</TableHeaderCell>
                <TableHeaderCell className="w-[22%]">Kab</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {LIVE_ROWS.map(([what, where, when]) => (
                <TableRow key={what}>
                  <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                    {what}
                  </th>
                  <TableCell className="py-2.5!">{where}</TableCell>
                  <TableCell className="py-2.5!">{when}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </table>
        </div>
      </Block>
      <Footnote>Yeh setting sirf Owner badal sakta hai.</Footnote>
    </>
  );
}
