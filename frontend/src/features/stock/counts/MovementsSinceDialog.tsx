import { useEffect, useState } from 'react';
import { Button, ErrorState, LoadingState, Modal } from '../../../design-system/components';
import { formatDateTime } from '../../../lib/format';
import { MovementTypeTag } from '../components/Tags';
import { SignedQuantity } from '../ledger/cells';
import type { MovementType } from '../types';
import { listMovementsSinceCount } from './api';
import { describeCountError } from './messages';
import type { StockCount, StockCountLine, StockCountMovement } from './types';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; movements: StockCountMovement[] };

const DOCUMENT_LABELS: Record<NonNullable<StockCountMovement['document_type']>, string> = {
  TRANSFER: 'Transfer',
  RECEIPT: 'Receipt bill',
  COUNT: 'Count',
};

/**
 * "Moved since count" (design 5.3): every movement of this item at this
 * location entered after the item was counted (ledger order), with its
 * document. Their sum is exactly book now − book at count time.
 */
export function MovementsSinceDialog({ count, line, onClose }: { count: StockCount; line: StockCountLine; onClose: () => void }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let ignore = false;
    listMovementsSinceCount(count.id, line.id)
      .then(movements => {
        if (!ignore) setState({ status: 'live', movements });
      })
      .catch(error => {
        if (!ignore) setState({ status: 'error', message: describeCountError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [count.id, line.id]);

  return (
    <Modal
      open
      size="medium"
      title={`Moved since count · ${line.item_name}`}
      onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <p className="mb-3 text-[13px] text-ink-secondary">
        Entered after {line.item_name} was counted{line.counted_at ? ` (${formatDateTime(line.counted_at)})` : ''} at {count.location_name}. These do not
        change the difference; they are already in “Book now”.
      </p>
      {state.status === 'loading' ? <LoadingState label="Loading movements…" rows={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} /> : null}
      {state.status === 'live' && state.movements.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-ink-muted">Nothing was entered for this item here after it was counted.</p>
      ) : null}
      {state.status === 'live' && state.movements.length > 0 ? (
        <ul className="divide-y divide-line rounded-control border border-line" aria-label="Movements since count">
          {state.movements.map(movement => (
            <li key={movement.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[13px]">
              <MovementTypeTag type={movement.movement_type as MovementType} />
              <SignedQuantity value={movement.quantity_delta} unit={line.base_uom} />
              <span className="text-ink-secondary">
                {movement.document_type && movement.document_number
                  ? `${DOCUMENT_LABELS[movement.document_type]} ${movement.document_number}`
                  : (movement.reason ?? '—')}
              </span>
              <span className="ml-auto text-xs text-ink-muted tabular-nums">{formatDateTime(movement.created_at)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Modal>
  );
}
