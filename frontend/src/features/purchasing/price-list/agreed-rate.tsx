import { useEffect, useRef, useState } from 'react';
import { useCan } from '../../../lib/auth';
import { formatQuantity } from '../../../lib/format';
import { parseQuantity, toDecimalString } from '../../stock/quantity';
import { checkPositiveDecimal, formatRs, lineAmount, RATE_LOOKUP_DEBOUNCE_MS } from '../../stock/receiving/helpers';
import { amountText } from '../supplier-ledger/messages';
import { getInForceRates } from './api';
import { IN_FORCE_MAX_PACKS } from './types';

/*
 * Mahir 4.4 Part B (contract 5, D-6, D-7): the agreed rate in the PO dialog and the Receive goods dialog.
 * Information only: it fills an empty rate field once and shows a note; it never blocks and is never saved.
 * Without `supplier.price.view` nothing is read and nothing is shown.
 */

/** pack id → agreed rate in force today ("860"), for the chosen supplier; null while unknown or not allowed. */
export function useAgreedRates(supplierId: string, packIds: readonly string[]): ReadonlyMap<string, string> | null {
  const allowed = useCan()('supplier.price.view');
  const packKey = [...new Set(packIds.filter(Boolean))].sort().slice(0, IN_FORCE_MAX_PACKS).join(',');
  const [answer, setAnswer] = useState<{ supplierId: string; packKey: string; rates: Map<string, string> } | null>(null);

  useEffect(() => {
    if (!allowed || !supplierId || !packKey) return;
    let ignore = false;
    const timer = setTimeout(() => {
      getInForceRates(supplierId, packKey.split(','))
        .then(result => {
          if (ignore) return;
          const rates = new Map<string, string>();
          for (const entry of result.rates) {
            const value = parseQuantity(entry.rate);
            if (value !== null) rates.set(entry.pack_variant_id, toDecimalString(value));
          }
          setAnswer({ supplierId, packKey, rates });
        })
        // Not available: the dialog works exactly as before.
        .catch(() => undefined);
    }, RATE_LOOKUP_DEBOUNCE_MS);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [allowed, supplierId, packKey]);

  // While a bigger pack set is read, the rates already known for this supplier stay.
  return allowed && supplierId && answer?.supplierId === supplierId ? answer.rates : null;
}

export interface PrefillLine {
  /** The line's key in its dialog. */
  slot: string;
  packId: string;
  rate: string;
}

/**
 * D-6: each line + pack gets the agreed rate once, and only into an empty field; a typed or earlier value is never
 * overwritten, and a field emptied afterwards stays empty. `skip` lists slots that must not be filled (saved lines).
 */
export function useAgreedRatePrefill(
  supplierId: string,
  rates: ReadonlyMap<string, string> | null,
  lines: readonly PrefillLine[],
  fill: (slot: string, rate: string) => void,
  skip?: ReadonlySet<string>,
): void {
  const done = useRef(new Set<string>());
  useEffect(() => {
    if (!rates) return;
    for (const line of lines) {
      const mark = `${supplierId}|${line.slot}|${line.packId}`;
      const rate = line.packId ? rates.get(line.packId) : undefined;
      if (rate === undefined || done.current.has(mark) || skip?.has(line.slot)) continue;
      done.current.add(mark);
      if (line.rate.trim() === '') fill(line.slot, rate);
    }
  }, [supplierId, rates, lines, fill, skip]);
}

export interface AgreedRateNoteInput {
  /** The agreed rate ("860"). */
  agreed: string;
  /** The rate in the field. */
  typed: string;
  /** Packs; empty or invalid = only the first two sentences. */
  quantity: string;
  /** The pack unit ("kg", "BAG"). */
  unit: string;
  where: 'bill' | 'po';
}

/**
 * Contract 5: "Rate alag hai. Tay rate X hai, bill mein Y. N <unit> par Rs Z zyada|kam." (PO: "yahan Y").
 * Z = |amount(N, Y) − amount(N, X)| with the exact line amount of the receiving form. Null when the rate is the same
 * or not a valid number.
 */
export function agreedRateNote({ agreed, typed, quantity, unit, where }: AgreedRateNoteInput): string | null {
  const value = checkPositiveDecimal(typed, '');
  const tay = parseQuantity(agreed);
  if (!('value' in value) || tay === null || value.value === tay) return null;
  const first = `Rate alag hai. Tay rate ${amountText(agreed)} hai, ${where === 'bill' ? 'bill mein' : 'yahan'} ${amountText(typed.trim())}.`;
  const atTyped = lineAmount(quantity, typed);
  const atAgreed = lineAmount(quantity, agreed);
  if (atTyped === null || atAgreed === null) return first;
  const z = atTyped - atAgreed;
  return `${first} ${formatQuantity(quantity.trim()).text} ${unit} par ${formatRs(z < 0n ? -z : z)} ${z < 0n ? 'kam' : 'zyada'}.`;
}

/** The note under a rate field (picture PriceList "Receiving par yeh nazar aayega"). */
export function AgreedRateNote(props: Omit<AgreedRateNoteInput, 'agreed'> & { agreed: string | undefined }) {
  const { agreed } = props;
  const text = agreed === undefined ? null : agreedRateNote({ ...props, agreed });
  if (text === null) return null;
  const [lead, ...rest] = text.split('. ');
  return (
    <p role="note" aria-label="Tay rate" className="rounded-control bg-warning-50 px-3 py-2 text-xs leading-[17px] text-ink">
      <b>{lead}.</b> {rest.join('. ')}
    </p>
  );
}
