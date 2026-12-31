import { Button, ErrorState, LoadingState, Modal, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../../design-system/components';
import { formatQuantity } from '../../../lib/format';
import { useKeyedLoad } from '../../../lib/use-keyed-load';
import { describeStockError } from '../format';
import { formatGrNumber, formatPlainDate, formatRsText } from '../receiving/helpers';
import { getPurchaseReturn } from './api';

/** One saved return, read only, by its id (`/stock/purchase-returns?open=<id>`, Mahir 10.4b). Every figure is the server's. */
export function PurchaseReturnDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { load, retry } = useKeyedLoad(id, () => getPurchaseReturn(id), describeStockError);
  const saved = load.status === 'live' ? load.data : null;
  const facts: [string, string][] = saved
    ? [
        ['Supplier', saved.supplier.name],
        ['Date', formatPlainDate(saved.return_date)],
        ['Receipt', formatGrNumber(saved.receipt.gr_number)],
        ['Location', saved.location.name],
        ['Return value', formatRsText(saved.return_value)],
        ['By', saved.created_by_name],
      ]
    : [];
  return (
    <Modal
      open
      size="medium"
      title={saved ? `Return ${saved.return_number}` : 'Return'}
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {load.status === 'loading' ? <LoadingState label="Loading the return…" rows={4} /> : null}
      {load.status === 'error' ? <ErrorState title="Couldn't load the return" message={load.message} onRetry={retry} /> : null}
      {saved ? (
        <div className="flex flex-col gap-4 text-[13px]">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className="text-ink-muted">{label}</dt>
                <dd className="font-semibold text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="overflow-x-auto rounded-card border border-line">
            <table aria-label="Returned items" className="w-full min-w-[480px] text-left text-sm">
              <TableHead>
                <tr>
                  <TableHeaderCell>Item</TableHeaderCell>
                  <TableHeaderCell className="text-right">Quantity</TableHeaderCell>
                  <TableHeaderCell className="text-right">Value</TableHeaderCell>
                  <TableHeaderCell>Reason</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {saved.lines.map((line, index) => (
                  <TableRow key={`${line.goods_receipt_line_id}:${index}`}>
                    <th scope="row" className="px-4 py-2.5 text-left text-sm font-semibold text-ink">
                      {line.item.item_name}
                    </th>
                    <TableCell className="py-2.5! text-right tabular-nums">
                      {formatQuantity(line.pack_quantity).text}
                      {line.pack ? ` ${line.pack.pack_uom_name}` : ''}
                    </TableCell>
                    <TableCell className="py-2.5! text-right tabular-nums">{formatRsText(line.return_value)}</TableCell>
                    <TableCell className="py-2.5! [overflow-wrap:anywhere]">{line.reason}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </table>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
