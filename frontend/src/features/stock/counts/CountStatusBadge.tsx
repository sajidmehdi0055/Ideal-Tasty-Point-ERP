import { Badge } from '../../../design-system/components';
import { COUNT_STATUS_LABELS, COUNT_STATUS_TONES, type StockCountStatus } from './types';

/** Counting / Waiting for review / Finalised / Cancelled (ADR-0019 D-04). The text always says the status. */
export function CountStatusBadge({ status }: { status: StockCountStatus }) {
  return (
    <Badge tone={COUNT_STATUS_TONES[status]} dot>
      {COUNT_STATUS_LABELS[status]}
    </Badge>
  );
}
