import { Fragment, useCallback, useState } from 'react';
import { Button, Modal } from '../../../design-system/components';
import { PrintPortal } from '../../pos/pay/receipt/print';
import { ExpiryLabel } from './ExpiryLabel';
import { qtyLabel } from './model';
import type { ProductionDetail } from './types';

/** Copies per output (contract 1.3, D-3): 0 … 20, default 1. */
export const MAX_COPIES = 20;

export function checkCopies(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= MAX_COPIES ? value : null;
}

/**
 * "Label print" of a finalized production (Mahir 5.6, contract 1.3 / 5): one row per output with its copies;
 * Print draws the labels and prints once on the receipt printer (POS print helper). Nothing is sent to the server.
 */
export function LabelPrintDialog({ production, onClose }: { production: ProductionDetail; onClose: () => void }) {
  const [copies, setCopies] = useState<string[]>(() => production.outputs.map(() => '1'));
  const [printing, setPrinting] = useState<number[] | null>(null);
  const counts = copies.map(checkCopies);
  const valid = counts.every(count => count !== null);
  const total = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  const done = useCallback(() => onClose(), [onClose]);

  return (
    <Modal
      open
      size="small"
      title={`Label print ${production.batch_number}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => setPrinting(counts.map(count => count ?? 0))} disabled={!valid || total === 0 || printing !== null}>
            Print{valid && total > 0 ? ` (${total})` : ''}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <table className="w-full border-collapse text-[13px]" aria-label="Labels">
          <thead>
            <tr className="text-left text-[12px] text-ink-muted">
              <th className="px-1 py-1.5 font-semibold">Item</th>
              <th className="px-1 py-1.5 font-semibold">Miqdar</th>
              <th className="px-1 py-1.5 text-right font-semibold">Copies</th>
            </tr>
          </thead>
          <tbody>
            {production.outputs.map((output, index) => (
              <tr key={output.output_no} className="border-t border-line">
                <td className="px-1 py-1.5 font-semibold text-ink">{output.item.name}</td>
                <td className="px-1 py-1.5">{qtyLabel(output.quantity, output.pack_label, output.item.base_uom)}</td>
                <td className="px-1 py-1.5 text-right">
                  <input
                    aria-label={`Copies ${output.item.name}`}
                    inputMode="numeric"
                    value={copies[index]}
                    onChange={event => setCopies(current => current.map((value, at) => (at === index ? event.target.value : value)))}
                    aria-invalid={counts[index] === null}
                    className={`h-9 w-16 rounded-control border px-2 text-right ${counts[index] === null ? 'border-danger-600' : 'border-line-strong'}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!valid ? (
          <p role="alert" className="text-[13px] font-medium text-danger-700">
            Copies: a whole number from 0 to {MAX_COPIES}.
          </p>
        ) : total === 0 ? (
          <p className="text-[13px] text-ink-muted">Choose at least one label.</p>
        ) : null}
        <p className="text-[12px] text-ink-muted">Receipt printer par chhapta hai.</p>
      </div>
      {printing ? (
        <PrintPortal onDone={done}>
          {production.outputs.map((output, index) => (
            <Fragment key={output.output_no}>
              {Array.from({ length: printing[index] ?? 0 }, (_, copy) => (
                <ExpiryLabel key={copy} production={production} output={output} />
              ))}
            </Fragment>
          ))}
        </PrintPortal>
      ) : null}
    </Modal>
  );
}
