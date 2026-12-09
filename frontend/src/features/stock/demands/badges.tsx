import { Badge } from '../../../design-system/components';
import { APPROVAL_LABELS, APPROVAL_TONES, DEMAND_STATUS_LABELS, DEMAND_STATUS_TONES, type ApprovalState, type RequisitionStatus } from './types';

export function DemandStatusBadge({ status }: { status: RequisitionStatus }) {
  return (
    <Badge tone={DEMAND_STATUS_TONES[status]} dot>
      {DEMAND_STATUS_LABELS[status]}
    </Badge>
  );
}

export function ApprovalBadge({ state }: { state: ApprovalState }) {
  return <Badge tone={APPROVAL_TONES[state]}>{APPROVAL_LABELS[state]}</Badge>;
}

/** Shown on a demand line whose item needs approval before it is sent to a kitchen (ADR-0019 D-01). */
export function NeedsApprovalTag() {
  return <Badge tone="warning">Needs approval</Badge>;
}
