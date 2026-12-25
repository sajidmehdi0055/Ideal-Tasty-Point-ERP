import { NoAccessState } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { ReasonSettings } from '../components/ReasonSettings';
import { createAdjustmentReason, listAdjustmentReasons, updateAdjustmentReason } from './api';
import { ADJUSTMENTS_PATH, describeAdjustmentError } from './messages';

/**
 * Settings "Adjustment ki wajahein" (contract 1.1, 5 `/reasons`; design
 * Reasons.dc.html; PKQ-191): Owner only (`stock.adjust.reason.manage`). Add a
 * reason; change its name, direction or note rule only before its first use
 * ("Kitni dafa" 0; the server refuses otherwise); close / open. A reason is
 * never deleted, and a closed one stays on old entries. The screen is shared
 * with Mahir 4.7's "Farq ki wajahein" (components/ReasonSettings).
 */
export function AdjustmentReasonsPage() {
  const can = useCan();
  if (!can('stock.adjust.reason.manage')) {
    return <NoAccessState title="You don't have access to Adjustment ki wajahein" who="the Owner" message="Sirf Owner wajahein jod, badal ya band kar sakta hai." />;
  }
  return (
    <ReasonSettings
      title="Adjustment ki wajahein"
      description="Shuru ki 13 wajahein. Sirf Owner nayi wajah jod sakta hai ya band kar sakta hai. Purani entry ki wajah kabhi nahi badalti."
      footer="Band ki hui wajah naye adjustment mein nahi aati, magar purani entries par waisi hi likhi rehti hai. Naam sirf pehli dafa istemal se pehle badal sakta hai."
      back={{ to: ADJUSTMENTS_PATH, label: 'Stock Adjustments' }}
      load={listAdjustmentReasons}
      create={createAdjustmentReason}
      update={updateAdjustmentReason}
      describe={describeAdjustmentError}
      nameErrorCodes={['ADJUSTMENT_REASON_NAME_TAKEN', 'RESERVED_REASON']}
      closedDetail="Naye adjustment mein nahi aayegi; purani entries par waisi hi rehti hai."
      openedDetail="Ab naye adjustment mein aayegi."
    />
  );
}
