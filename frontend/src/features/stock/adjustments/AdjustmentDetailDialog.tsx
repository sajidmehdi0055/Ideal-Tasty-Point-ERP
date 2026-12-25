import { useEffect, useState } from 'react';
import { Badge, Button, ErrorState, LoadingState, Modal, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../../design-system/components';
import { formatDateTime, formatQuantity } from '../../../lib/format';
import { roleLabel } from '../../recipes/messages';
import { isNegativeQuantity } from '../quantity';
import { getAdjustment } from './api';
import { describeAdjustmentError, failedLineNos, quantityText, rsText } from './messages';
import { DirectionTag, StatusChip } from './parts';
import type { AdjustmentDocument } from './types';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; document: AdjustmentDocument };

/**
 * One adjustment document (contract 5 `GET /:id`): its lines with the reason
 * and note, and only what the server sends of "Ab hai" and "Baad mein"
 * (`stock.view`; D-9: the approver sees stock now → after before the OK; a
 * posted line shows its stored balance) and Rs (`item.cost.view`; "≈" =
 * today's cost, not stored). OK karein / Radd while the server says the caller
 * may decide (`can_decide`).
 */
export function AdjustmentDetailDialog({
  id,
  version,
  onApprove,
  onReject,
  onClose,
}: {
  id: string;
  /** Changes when the list learns of a newer state: the document is read again. */
  version?: string | number | undefined;
  onApprove: (document: AdjustmentDocument) => Promise<void>;
  onReject: (document: AdjustmentDocument) => void;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; lines: number[] }>();

  useEffect(() => {
    let ignore = false;
    getAdjustment(id).then(
      document => {
        if (!ignore) setLoad({ status: 'live', document });
      },
      (failure: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeAdjustmentError(failure) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [id, version, token]);

  const document = load.status === 'live' ? load.document : null;
  const pending = document?.status === 'PENDING' && document.can_decide;

  async function approve() {
    if (!document) return;
    setBusy(true);
    setError(undefined);
    try {
      await onApprove(document);
      setToken(value => value + 1);
    } catch (failure) {
      setError({ message: describeAdjustmentError(failure), lines: failedLineNos(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="wide"
      title={document?.number ?? 'Stock adjustment'}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Wapas
          </Button>
          {pending ? (
            <>
              <Button variant="danger-text" onClick={() => onReject(document)} disabled={busy}>
                Radd
              </Button>
              <Button onClick={() => void approve()} loading={busy}>
                OK karein
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {load.status === 'loading' ? <LoadingState label="Loading the adjustment…" rows={3} /> : null}
      {load.status === 'error' ? <ErrorState title="Couldn't load this adjustment" message={load.message} onRetry={() => setToken(value => value + 1)} /> : null}
      {document ? <DetailBody document={document} failedLines={error?.lines ?? []} /> : null}
      {error ? (
        <p role="alert" className="mt-3 rounded-control bg-danger-50 px-3 py-2 text-[13px] font-medium text-danger-700">
          {error.message}
        </p>
      ) : null}
    </Modal>
  );
}

function DetailBody({ document, failedLines }: { document: AdjustmentDocument; failedLines: number[] }) {
  const { decision, lines } = document;
  // A column exists only when the server sent its figure on a line.
  const showNow = lines.some(line => line.stock_now !== undefined);
  // Posted: the stored balance after the line; waiting: what the server says it would be.
  const afterOf = (line: AdjustmentDocument['lines'][number]) => (line.balance_after !== undefined ? line.balance_after : line.stock_after);
  const showAfter = lines.some(line => afterOf(line) !== undefined);
  const showRs = lines.some(line => line.value !== undefined);
  const estimated = lines.some(line => line.value_estimated === true);
  // A total only for a direction the document has lines of.
  const has = (direction: 'DOWN' | 'UP') => lines.some(line => line.direction === direction);
  const totalDown = has('DOWN') ? rsText(document.total_down, estimated) : null;
  const totalUp = has('UP') ? rsText(document.total_up, estimated) : null;
  return (
    <div className="flex flex-col gap-3 text-[13px]" data-testid="adjustment-detail">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-ink-muted">Halat</dt>
        <dd>
          <StatusChip status={document.status} />
        </dd>
        <dt className="text-ink-muted">Location</dt>
        <dd className="font-semibold">{document.location.name}</dd>
        <dt className="text-ink-muted">Kis ne</dt>
        <dd>
          {document.created_by.name} ({roleLabel(document.created_by.role)}) · {formatDateTime(document.created_at)}
        </dd>
        {decision ? (
          <>
            <dt className="text-ink-muted">{document.status === 'REJECTED' ? 'Radd kiya' : 'OK kiya'}</dt>
            <dd>
              {decision.decided_by.name} ({roleLabel(decision.decided_by.role)}) · {formatDateTime(decision.decided_at)}
            </dd>
            {decision.reason ? (
              <>
                <dt className="text-ink-muted">Radd ki wajah</dt>
                <dd dir="auto" className="whitespace-pre-wrap break-words">{decision.reason}</dd>
              </>
            ) : null}
          </>
        ) : (
          <>
            <dt className="text-ink-muted">Stock</dt>
            <dd>Abhi nahi badla: Owner ya Manager ki OK ka intezar.</dd>
          </>
        )}
      </dl>
      <Table>
        <TableHead>
          <tr>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell>Kam / zyada</TableHeaderCell>
            <TableHeaderCell className="text-right">Miqdar</TableHeaderCell>
            <TableHeaderCell>Wajah</TableHeaderCell>
            {showNow ? <TableHeaderCell className="text-right">Ab hai</TableHeaderCell> : null}
            {showAfter ? <TableHeaderCell className="text-right">Baad mein</TableHeaderCell> : null}
            {showRs ? <TableHeaderCell className="text-right">Rs</TableHeaderCell> : null}
          </tr>
        </TableHead>
        <TableBody>
          {lines.map(line => (
            <TableRow key={line.line_no} className={failedLines.includes(line.line_no) ? 'bg-danger-50' : ''}>
              <TableCell>
                <span className="font-semibold">{line.item.name}</span> <span className="text-ink-muted">{line.item.code}</span>
              </TableCell>
              <TableCell>
                <DirectionTag direction={line.direction} />
              </TableCell>
              <TableCell className="text-right tabular-nums">{quantityText(line)}</TableCell>
              <TableCell>
                {line.reason.name}
                {line.note ? (
                  <span dir="auto" className="block text-[12px] text-ink-muted">
                    {line.note}
                  </span>
                ) : null}
              </TableCell>
              {showNow ? <TableCell className="text-right tabular-nums">{figure(line.stock_now)}</TableCell> : null}
              {showAfter ? (
                <TableCell className="text-right tabular-nums">
                  {figure(afterOf(line))}
                  {document.status === 'PENDING' && isNegativeQuantity(afterOf(line) ?? '') ? (
                    <Badge tone="warning" className="ml-2">
                      Minus ho jayega
                    </Badge>
                  ) : null}
                </TableCell>
              ) : null}
              {showRs ? <TableCell className="text-right tabular-nums">{rsText(line.value, line.value_estimated) ?? '—'}</TableCell> : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {totalDown !== null || totalUp !== null ? (
        <p className="flex flex-wrap justify-end gap-x-6 font-semibold text-ink" data-testid="adjustment-totals">
          {totalDown !== null ? <span>Kam: {totalDown}</span> : null}
          {totalUp !== null ? <span>Zyada: {totalUp}</span> : null}
        </p>
      ) : null}
      {estimated ? <p className="text-[12px] text-ink-muted">≈ aaj ki cost par; OK ke waqt ki cost likhi jayegi.</p> : null}
    </div>
  );
}

/** A quantity the server sent, or "—" when it sent none for this line. */
function figure(value: string | null | undefined): string {
  return value === undefined || value === null ? '—' : formatQuantity(value).text;
}
