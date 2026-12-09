import { Button, Modal } from '../../../design-system/components';
import { TriangleAlertIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { formatQuantity, unitLabel } from '../../../lib/format';
import type { NegativeStockLine } from './types';

/**
 * Reads the lines of a `409 STOCK_WILL_GO_NEGATIVE` (ADR-0018 D-02); null for
 * any other error or a body without usable lines (then the caller shows the
 * server message instead of an empty warning).
 */
export function negativeStockLines(error: unknown): NegativeStockLine[] | null {
  if (!(error instanceof ApiError) || error.code !== 'STOCK_WILL_GO_NEGATIVE') return null;
  const lines = error.details?.lines;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  // Balances come only for a caller with stock.view; otherwise the line says will_go_negative: true.
  const valid = lines.every((line: unknown) => {
    if (typeof line !== 'object' || line === null) return false;
    const record = line as Record<string, unknown>;
    if (!['item_name', 'location_name'].every(key => typeof record[key] === 'string')) return false;
    const withBalances = typeof record.current_balance === 'string' && typeof record.balance_after === 'string';
    return withBalances || record.will_go_negative === true;
  });
  return valid ? (lines as NegativeStockLine[]) : null;
}

interface NegativeStockDialogProps {
  lines: NegativeStockLine[];
  /** The confirmed request is in flight. */
  saving: boolean;
  onBack: () => void;
  onConfirm: () => void;
}

/**
 * ADR-0018 D-02 warning before saving: which balances would go below zero,
 * with the numbers when the server sent them (only to users with stock.view;
 * otherwise "Stock at <location> will go below zero for: <items>", names only). "Go back"
 * returns to the form unchanged; "Save anyway" resends the same request with
 * `confirmNegative: true`.
 */
export function NegativeStockDialog({ lines, saving, onBack, onConfirm }: NegativeStockDialogProps) {
  const places = [...new Set(lines.map(line => line.location_name))];
  const showBalances = lines.every(line => line.current_balance !== undefined && line.balance_after !== undefined);
  return (
    <Modal
      open
      size="medium"
      title="Stock will go below zero"
      icon={<TriangleAlertIcon className="h-4 w-4 shrink-0 text-warning-700" />}
      onClose={onBack}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" onClick={onBack} disabled={saving}>
            Go back
          </Button>
          <Button onClick={onConfirm} loading={saving} className="font-semibold">
            Save anyway
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
        {places.map(place => (
          <p key={place} className="font-semibold text-ink">
            Stock at {place} will go below zero
            {showBalances ? '.' : ` for: ${[...new Set(lines.filter(line => line.location_name === place).map(line => line.item_name))].join(', ')}.`}
          </p>
        ))}
        {showBalances ? (
          <div className="overflow-x-auto rounded-control border border-line">
            <table aria-label="Balances below zero" className="w-full text-left text-[13px]">
              <thead className="bg-canvas-sunken text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Item
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Location
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Now
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    After saving
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {lines.map(line => {
                  const unit = unitLabel(line.base_uom);
                  return (
                    <tr key={`${line.line_no}:${line.item_id}`}>
                      <td className="px-3 py-2">
                        <span className="block font-semibold text-ink">{line.item_name}</span>
                        <span className="text-xs text-ink-muted">{line.item_code}</span>
                      </td>
                      <td className="px-3 py-2 text-ink-secondary">{line.location_name}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink">
                        {formatQuantity(line.current_balance ?? '').text} {unit}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-danger-700">
                        {formatQuantity(line.balance_after ?? '').text} {unit}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="text-xs leading-[17px] text-ink-muted">
          You can go back and change the quantities, or save anyway. A balance below zero comes back up by itself when the
          missing stock is entered later, for example with a goods receipt.
        </p>
      </div>
    </Modal>
  );
}
