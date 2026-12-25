import type { ReactNode } from 'react';
import { EmptyState, ErrorState, LoadingState, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../../design-system/components';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { useKeyedLoad } from '../../../lib/use-keyed-load';
import { describeReportError } from '../reports/shared';
import { listTransfersByItem, listTransfersByPair } from './api';
import type { TransferItemRow, TransferPairRow, TransferViewFilters } from './types';

/**
 * Mahir 4.5 (issuance contract 4.1b, 4.1c; design Main): the two summary views of Stock Transfers. Every figure
 * comes from the server; nothing is added up here.
 */

const qty = (value: string) => formatQuantity(value).text;
const num = 'text-right tabular-nums';

function useView<T>(filters: TransferViewFilters, read: (filters: TransferViewFilters) => Promise<T[]>) {
  const key = JSON.stringify(filters);
  return useKeyedLoad(key, () => read(filters), describeReportError);
}

function Body<T>({ state, retry, noun, children }: { state: ReturnType<typeof useView<T>>['load']; retry: () => void; noun: string; children: (rows: T[]) => ReactNode }) {
  if (state.status === 'loading') return <LoadingState label={`Loading ${noun}…`} rows={5} />;
  if (state.status === 'error') return <ErrorState title={`Couldn't load ${noun}`} message={state.message} onRetry={retry} />;
  if (state.data.length === 0) return <EmptyState title="Is filter mein koi transfer nahi" message="Tareekh, halat ya location badal kar dekhen." />;
  return children(state.data);
}

export function TransfersByItem({ filters }: { filters: TransferViewFilters }) {
  const { load, retry } = useView<TransferItemRow>(filters, listTransfersByItem);
  return (
    <Body state={load} retry={retry} noun="items">
      {rows => (
        <Table ariaLabel="Item ke hisab se">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Item</TableHeaderCell>
              <TableHeaderCell>Kahan se</TableHeaderCell>
              <TableHeaderCell>Kahan</TableHeaderCell>
              <TableHeaderCell className="text-right">Bheja</TableHeaderCell>
              <TableHeaderCell className="text-right">Mila</TableHeaderCell>
              <TableHeaderCell className="text-right">Raste mein</TableHeaderCell>
              <TableHeaderCell className="text-right">Radd</TableHeaderCell>
              <TableHeaderCell>Unit</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(row => (
              <tr key={`${row.item_id}:${row.from_location_id}:${row.to_location_id}`} data-testid={`by-item-${row.item_id}-${row.to_location_id}`}>
                <TableCell className="font-semibold">
                  {row.item_name}
                  <span className="block text-xs font-medium text-ink-muted">{row.item_code}</span>
                </TableCell>
                <TableCell>{row.from_location_name}</TableCell>
                <TableCell>{row.to_location_name}</TableCell>
                <TableCell className={num}>{qty(row.sent_quantity)}</TableCell>
                <TableCell className={num}>{qty(row.received_quantity)}</TableCell>
                <TableCell className={`${num} font-semibold`}>{qty(row.in_transit_quantity)}</TableCell>
                <TableCell className={`${num} text-ink-secondary`}>{qty(row.cancelled_quantity)}</TableCell>
                <TableCell>{unitLabel(row.base_uom)}</TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </Body>
  );
}

export function TransfersByPair({ filters }: { filters: TransferViewFilters }) {
  const { load, retry } = useView<TransferPairRow>(filters, listTransfersByPair);
  return (
    <Body state={load} retry={retry} noun="departments">
      {rows => (
        <Table ariaLabel="Department ka khulasa">
          <TableHead>
            <TableRow>
              <TableHeaderCell>Kahan se</TableHeaderCell>
              <TableHeaderCell>Kahan</TableHeaderCell>
              <TableHeaderCell className="text-right">Kul transfers</TableHeaderCell>
              <TableHeaderCell className="text-right">Raste mein</TableHeaderCell>
              <TableHeaderCell className="text-right">Raste mein lines</TableHeaderCell>
              <TableHeaderCell className="text-right">Mil gaya</TableHeaderCell>
              <TableHeaderCell className="text-right">Radd</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(row => (
              <tr key={`${row.from_location_id}:${row.to_location_id}`} data-testid={`by-pair-${row.from_location_id}-${row.to_location_id}`}>
                <TableCell className="font-semibold">{row.from_location_name}</TableCell>
                <TableCell className="font-semibold">{row.to_location_name}</TableCell>
                <TableCell className={num}>{row.transfer_count}</TableCell>
                <TableCell className={`${num} font-semibold`}>{row.in_transit_count}</TableCell>
                <TableCell className={num}>{row.in_transit_line_count}</TableCell>
                <TableCell className={num}>{row.received_count}</TableCell>
                <TableCell className={`${num} text-ink-secondary`}>{row.cancelled_count}</TableCell>
              </tr>
            ))}
          </TableBody>
        </Table>
      )}
    </Body>
  );
}
