import { Button, ErrorBox } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { Block } from './parts';
import { isOut, lineReason, lineTitle, pairId, paperOf } from './to-sort';
import type { SortPair, ToSortLine } from './types';

/** One side of a pair in the words of picture Pairs: the counter's Cash out / Cash in, or the supplier's paper. */
function sideOf(line: ToSortLine): { title: string; what: string; more: string } {
  const out = isOut(line);
  if (line.rule === 'C10') return { title: out ? 'Galle se nikla' : 'Galle mein aaya', what: lineTitle(line), more: lineReason(line) ? `Wajah: ${lineReason(line)}` : '' };
  const { number, rest } = paperOf(line);
  const title = line.rule === 'P8' ? 'Payment ulti hui' : line.rule === 'P5' ? 'Supplier se mila' : 'Supplier ko mila';
  const what = line.rule === 'P8' ? `Ulti entry, ${number}` : line.rule === 'P2' ? `Maal lete waqt, ${number}` : `Payment ${number}`;
  return { title, what, more: [rest, out ? 'Galle mein' : 'Galla se'].filter(Boolean).join(' · ') };
}

interface PairsBlockProps {
  pairs: readonly SortPair[];
  /** null: the login only reads. */
  onConfirm: ((pair: SortPair) => void) | null;
  saving: ReadonlySet<string>;
  refusals: Readonly<Record<string, string | undefined>>;
}

/** "Yeh do ek hi lagte hain" over the list (Mahir 10.4b contract 3; picture Pairs). The software only proposes; "Haan, barabar" writes the pair's sorting entry. */
export function PairsBlock({ pairs, onConfirm, saving, refusals }: PairsBlockProps) {
  const owner = useCan()('accounts.entry.approve');
  return (
    <Block heading={`Yeh do ek hi lagte hain (${pairs.length})`} id="sort-pairs">
      <ul aria-labelledby="sort-pairs" className="flex flex-col divide-y divide-line border-t border-line">
        {pairs.map(pair => {
          const id = pairId(pair);
          const names = pair.lines.map(line => sideOf(line));
          return (
            <li key={id} data-testid="sort-pair" className="flex flex-col gap-3 px-4 py-3.5">
              {refusals[id] ? <ErrorBox>{refusals[id]}</ErrorBox> : null}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {names.map((side, index) => (
                  <div key={index} className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-canvas-sunken px-3.5 py-3 text-[13px] text-ink-secondary">
                    <b className="text-sm text-ink">{side.title}</b>
                    <span>
                      {shortDay(pair.lines[index]!.date)} · {side.what}
                    </span>
                    {side.more ? <span className="[overflow-wrap:anywhere]">{side.more}</span> : null}
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink">
                <span>
                  Dono mein raqam <b className="tabular-nums">{amountText(pair.amount)}</b>
                </span>
                {onConfirm ? (
                  <span className="flex flex-wrap items-center gap-3">
                    {owner ? null : <span className="text-[13px] text-ink-secondary">Owner ki OK ke baad ginti hogi.</span>}
                    <Button
                      onClick={() => onConfirm(pair)}
                      loading={saving.has(id)}
                      aria-label={`Haan, barabar: ${amountText(pair.amount)}, ${names.map((side, index) => `${shortDay(pair.lines[index]!.date)} ${side.what}`).join(' aur ')}`}
                    >
                      Haan, barabar
                    </Button>
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}
