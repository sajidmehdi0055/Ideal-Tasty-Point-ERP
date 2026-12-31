import type { ReactNode } from 'react';
import { Badge, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../../design-system/components';
import { useMediaQuery } from '../../../lib/use-media-query';
import { PAYMENT_METHOD_LABELS, type PaymentPart } from '../../stock/receiving/types';
import { amountText } from '../supplier-ledger/messages';
import { partNote, partState, partText, placeText } from './part-texts';

interface PartsTableProps {
  label: string;
  parts: readonly PaymentPart[];
  /** Money the supplier gave back: "Kahan rakha". */
  incoming?: boolean;
  /** Under the parts: the whole amount and what of it counts. */
  total?: { amount: string; note: string } | undefined;
  /** What can be done with one part (its cheque). */
  actions?: (part: PaymentPart) => ReactNode;
}

function State({ part }: { part: PaymentPart }) {
  const state = partState(part);
  const note = partNote(part);
  return (
    <>
      <Badge tone={state.tone}>{state.label}</Badge>
      {note ? <span className="mt-1 block text-xs text-ink-muted [overflow-wrap:anywhere]">{note}</span> : null}
    </>
  );
}

/** Every part with its own state (Mahir 10.4a; picture PayList, "SP-000061 kholi hai"); on a phone one card each. */
export function PartsTable({ label, parts, incoming = false, total, actions }: PartsTableProps) {
  const wide = useMediaQuery('(min-width: 768px)');
  if (!wide) {
    return (
      <div className="rounded-control border border-line">
        <ul aria-label={label} className="flex flex-col divide-y divide-line">
          {parts.map(part => (
            <li key={part.id} className="flex flex-col gap-1.5 px-3.5 py-3 text-[13px] text-ink">
              <span className="flex justify-between gap-3 font-semibold">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {part.part_no}. {partText(part)}
                </span>
                <span className="tabular-nums">{amountText(part.amount)}</span>
              </span>
              {part.reference ? <span className="text-ink-secondary [overflow-wrap:anywhere]">{part.reference}</span> : null}
              <span>
                <State part={part} />
              </span>
              {actions?.(part)}
            </li>
          ))}
        </ul>
        {total ? (
          <p className="flex flex-wrap justify-between gap-x-3 border-t border-line-strong bg-canvas-sunken px-3.5 py-2.5 text-[13px] font-bold text-ink">
            <span>Kul{total.note ? ` · ${total.note}` : ''}</span>
            <span className="tabular-nums">{amountText(total.amount)}</span>
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-control border border-line">
      <table aria-label={label} className="w-full min-w-[560px] text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell className="px-3!">Hissa</TableHeaderCell>
            <TableHeaderCell className="px-3!">Tareeqa</TableHeaderCell>
            <TableHeaderCell className="px-3!">{incoming ? 'Kahan rakha' : 'Kahan se'}</TableHeaderCell>
            <TableHeaderCell className="px-3!">Number</TableHeaderCell>
            <TableHeaderCell className="px-3! text-right">Rs</TableHeaderCell>
            <TableHeaderCell className="px-3!">Halat</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          {parts.map(part => (
            <TableRow key={part.id}>
              <th scope="row" className="px-3 py-2.5 text-left text-sm font-semibold text-ink">
                {part.part_no}
              </th>
              <TableCell className="px-3! py-2.5!">{PAYMENT_METHOD_LABELS[part.method]}</TableCell>
              <TableCell className="px-3! py-2.5! [overflow-wrap:anywhere]">{placeText(part)}</TableCell>
              <TableCell className="px-3! py-2.5! [overflow-wrap:anywhere]">{part.reference ?? ''}</TableCell>
              <TableCell className="px-3! py-2.5! text-right tabular-nums">{amountText(part.amount)}</TableCell>
              <TableCell className="px-3! py-2.5!">
                <State part={part} />
                {actions?.(part)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        {total ? (
          <tfoot className="border-t border-line-strong bg-canvas-sunken font-bold text-ink">
            <tr>
              <th scope="row" colSpan={4} className="px-3 py-2.5 text-left text-sm">
                Kul
              </th>
              <TableCell className="px-3! py-2.5! text-right tabular-nums">{amountText(total.amount)}</TableCell>
              <TableCell className="px-3! py-2.5!">{total.note}</TableCell>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
