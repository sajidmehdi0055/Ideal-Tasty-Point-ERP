import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatDateTime, formatQuantity, unitLabel } from '../../../lib/format';
import { useKeyedLoad } from '../../../lib/use-keyed-load';
import { listLocations } from '../api';
import { ToolbarSelect } from '../components/ToolbarSelect';
import { getDemand } from '../demands/api';
import { SendFromDemandDialog } from '../demands/SendFromDemandDialog';
import type { Requisition } from '../demands/types';
import { describeStockError } from '../format';
import { parseQuantity } from '../quantity';
import { describeReportError, ReportActions } from '../reports/shared';
import type { StockLocation } from '../types';
import { downloadPendingCsv, listPendingLines, type PendingFilters, type PendingLine } from './api';

export const PENDING_PATH = '/stock/pending';

/**
 * "Abhi bhejna hai" (Mahir 4.5, issuance contract 4.2; design Pending): approved demand lines that the store has
 * not sent yet, oldest demand first. `requisition.view`; the store's quantity only with `stock.view`; "Bhejein"
 * (requisition.fulfil) opens the existing send-from-demand form, which writes everything. Figures from the server.
 */
export function PendingLinesPage() {
  const can = useCan();
  if (!can('requisition.view')) {
    return <NoAccessState title="You don't have access to Abhi bhejna hai" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <PendingScreen canSend={can('requisition.fulfil')} canViewStock={can('stock.view')} />;
}

const quantity = (value: string, uom: string) => (Number(value) === 0 ? '0' : `${formatQuantity(value).text} ${unitLabel(uom)}`);

/** "Store mein nahi" / "Store mein kam": the server's store figure against what is still to send (a comparison only). */
function storeNote(line: PendingLine): string | null {
  if (typeof line.source_on_hand !== 'string') return null;
  const onHand = parseQuantity(line.source_on_hand);
  const pending = parseQuantity(line.pending_quantity);
  if (onHand === null || pending === null) return null;
  if (onHand <= 0n) return 'Store mein nahi';
  return onHand < pending ? 'Store mein kam' : null;
}

function PendingScreen({ canSend, canViewStock }: { canSend: boolean; canViewStock: boolean }) {
  const toast = useToast();
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [kitchenId, setKitchenId] = useState('');
  const [sourceId, setSourceId] = useState<string | null>(canViewStock ? null : '');
  const [search, setSearch] = useState('');
  const [opening, setOpening] = useState<string>();
  const [demand, setDemand] = useState<Requisition | null>(null);
  const [openError, setOpenError] = useState<string>();

  useEffect(() => {
    let ignore = false;
    listLocations().then(
      rows => {
        if (ignore) return;
        setLocations(rows);
        // DEFAULT (contract 4.2): the first active STORE location by name is the source.
        const store = rows.filter(row => row.active && row.location_type === 'STORE').sort((a, b) => a.name.localeCompare(b.name))[0];
        setSourceId(current => current ?? store?.id ?? '');
      },
      () => {
        if (!ignore) setSourceId(current => current ?? '');
      },
    );
    return () => {
      ignore = true;
    };
  }, []);

  const filters: PendingFilters = {
    ...(kitchenId ? { kitchen_location_id: kitchenId } : {}),
    ...(canViewStock && sourceId ? { source_location_id: sourceId } : {}),
  };
  // With stock.view the read waits for the source default, so the store column comes with the first answer.
  const { load, retry } = useKeyedLoad(sourceId === null ? null : JSON.stringify(filters), () => listPendingLines(filters), describeReportError);

  async function openSend(line: PendingLine) {
    setOpenError(undefined);
    setOpening(line.line_id);
    try {
      setDemand(await getDemand(line.requisition_id));
    } catch (error) {
      setOpenError(`${line.requisition_number} nahi khul saki: ${describeStockError(error)}`);
    } finally {
      setOpening(undefined);
    }
  }

  const kitchens = locations.filter(row => row.location_type === 'KITCHEN' && row.active).sort((a, b) => a.name.localeCompare(b.name));
  const stores = locations.filter(row => row.active && row.location_type !== 'KITCHEN').sort((a, b) => a.name.localeCompare(b.name));
  const term = search.trim().toLowerCase();
  const rows = load.status === 'live' ? load.data.filter(row => !term || row.item_name.toLowerCase().includes(term) || row.item_code.toLowerCase().includes(term)) : [];
  const showStore = canViewStock && Boolean(sourceId);

  let body;
  if (load.status === 'loading') body = <LoadingState label="Loading…" rows={5} />;
  else if (load.status === 'error') body = <ErrorState title="Abhi bhejna hai load nahi hua" message={load.message} onRetry={retry} />;
  else if (load.data.length === 0) {
    body = <EmptyState title="Abhi kuch bhejna baqi nahi" message="Approve ho chuki har demand line store se ja chuki hai." />;
  } else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">Is naam ya code ka koi item nahi.</p>;
  } else {
    body = (
      <Table ariaLabel="Abhi bhejna hai">
        <TableHead>
          <TableRow>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell>Department</TableHeaderCell>
            <TableHeaderCell>Demand</TableHeaderCell>
            <TableHeaderCell className="text-right">Maanga</TableHeaderCell>
            <TableHeaderCell className="text-right">Bhej diya</TableHeaderCell>
            <TableHeaderCell className="text-right">Baqi</TableHeaderCell>
            {showStore ? <TableHeaderCell className="text-right">Store mein abhi</TableHeaderCell> : null}
            {canSend ? (
              <TableHeaderCell>
                <span className="sr-only">Bhejein</span>
              </TableHeaderCell>
            ) : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(line => {
            const note = showStore ? storeNote(line) : null;
            return (
              <tr key={line.line_id} data-testid={`pending-${line.line_id}`}>
                <TableCell className="font-semibold">
                  {line.item_name}
                  <span className="block text-xs font-medium text-ink-muted">{line.item_code}</span>
                </TableCell>
                <TableCell>{line.kitchen_location_name}</TableCell>
                <TableCell>
                  <Link to={`/stock/demands/${encodeURIComponent(line.requisition_id)}`} className="font-semibold text-info-700 underline-offset-2 hover:underline">
                    {line.requisition_number}
                  </Link>
                  <span className="block text-xs text-ink-muted">{formatDateTime(line.requisition_created_at)}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{quantity(line.allowed_quantity, line.base_uom)}</TableCell>
                <TableCell className="text-right tabular-nums">{quantity(line.sent_quantity, line.base_uom)}</TableCell>
                <TableCell className="text-right font-extrabold tabular-nums">{quantity(line.pending_quantity, line.base_uom)}</TableCell>
                {showStore ? (
                  <TableCell className="text-right tabular-nums">
                    {typeof line.source_on_hand === 'string' && Number(line.source_on_hand) !== 0 ? quantity(line.source_on_hand, line.base_uom) : '–'}
                  </TableCell>
                ) : null}
                {canSend ? (
                  <TableCell>
                    <span className="flex flex-col items-start gap-1">
                      <Button size="xs" loading={opening === line.line_id} disabled={opening !== undefined} onClick={() => void openSend(line)} aria-label={`Bhejein ${line.item_name} (${line.requisition_number})`}>
                        Bhejein
                      </Button>
                      {note ? <Badge tone="warning">{note}</Badge> : null}
                    </span>
                  </TableCell>
                ) : null}
              </tr>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageIntro title="Abhi bhejna hai" description="Kitchen demands ki woh lines jo approve ho chuki hain magar store se abhi nahi gayin. Purani sab se upar." />
        <ReportActions disabled={load.status !== 'live' || load.data.length === 0} download={() => downloadPendingCsv(filters)} />
      </div>
      <form aria-label="Filter" className="flex flex-wrap items-end gap-3" onSubmit={event => event.preventDefault()}>
        <label className="flex flex-col gap-1 text-[12.5px] font-bold text-ink-secondary">
          Department
          <ToolbarSelect
            label="Department"
            value={kitchenId}
            options={[{ value: '', label: 'Sab' }, ...kitchens.map(row => ({ value: row.id, label: row.name }))]}
            onChange={setKitchenId}
            className="w-[200px]"
          />
        </label>
        {canViewStock ? (
          <label className="flex flex-col gap-1 text-[12.5px] font-bold text-ink-secondary">
            Store
            <ToolbarSelect
              label="Store"
              value={sourceId ?? ''}
              options={[{ value: '', label: 'Store: koi nahi' }, ...stores.map(row => ({ value: row.id, label: row.name }))]}
              onChange={setSourceId}
              className="w-[200px]"
            />
          </label>
        ) : null}
        <SearchField label="Item" placeholder="Naam ya code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} className="w-[220px] [&_input]:h-9" />
      </form>
      {openError ? (
        <p role="alert" className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm text-danger-700">
          {openError}
        </p>
      ) : null}
      {body}
      <p className="max-w-[100ch] text-[12.5px] leading-5 text-ink-secondary">
        “Bhejein” wahi transfer form kholta hai jo Kitchen demand se khulta hai. Store mein kam ho to minus stock ka qaida wahi rehta hai.
      </p>
      {demand ? (
        <SendFromDemandDialog
          demand={demand}
          {...(sourceId ? { defaultFromId: sourceId } : {})}
          onSent={({ requisition, transfer }) => {
            setDemand(null);
            toast.success({ title: 'Transfer bhej diya', detail: `${transfer.transfer_number} · ${requisition.requisition_number}` });
            retry();
          }}
          onStale={() => {
            setDemand(null);
            retry();
          }}
          onClose={() => setDemand(null)}
        />
      ) : null}
    </div>
  );
}
