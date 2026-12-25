import { Badge, type BadgeTone } from '../../../design-system/components';
import { TRANSFER_STATUS_LABELS, type StockTransferStatus } from './types';

const TONES: Record<StockTransferStatus, BadgeTone> = {
  // Mahir 4.5 (design Main): in transit amber, cancelled red.
  SENT: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'danger',
};

/** In transit (SENT) / Received / Cancelled — the three backend statuses (ADR-0011 D-01). */
export function TransferStatusBadge({ status }: { status: StockTransferStatus }) {
  return (
    <Badge tone={TONES[status]} dot>
      {TRANSFER_STATUS_LABELS[status]}
    </Badge>
  );
}
