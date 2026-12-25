import { NoAccessState } from '../../../design-system/components';
import { useCan } from '../../../lib/auth';
import { ReasonSettings } from '../components/ReasonSettings';
import { createCountReason, listCountReasons, updateCountReason } from './api';
import { CLOSING_PATH } from './closing';
import { describeCountError } from './messages';

/**
 * Settings "Farq ki wajahein" `/stock/count-reasons` (Mahir 4.7; design
 * Reasons.dc.html; contract D-5, 5.2; PKQ-203): Owner only
 * (`count.reason.manage`). The 4.6 reason screen with its own list: add,
 * rename / direction / note rule before the first use, close / open; never
 * deleted. "Doosri wajah" never closes (the server says `can_close: false`).
 */
export function CountReasonsPage() {
  const can = useCan();
  if (!can('count.reason.manage')) {
    return <NoAccessState title="You don't have access to Farq ki wajahein" who="the Owner" message="Sirf Owner wajahein jod, badal ya band kar sakta hai." />;
  }
  return (
    <ReasonSettings
      title="Farq ki wajahein"
      description='Ginti mein farq ki shuru ki list. Sirf Owner nayi wajah jod ya band kar sakta hai. "Doosri wajah" kabhi band nahi hoti.'
      footer='Yeh list "Adjustment ki wajahein" se alag hai: wahan stock jaan boojh kar badla jata hai, yahan ginti mein farq ki wajah likhi jati hai. Band ki hui wajah purani ginti par waisi hi likhi rehti hai.'
      back={{ to: CLOSING_PATH, label: 'Closing Inventory' }}
      load={listCountReasons}
      create={createCountReason}
      update={updateCountReason}
      describe={describeCountError}
      nameErrorCodes={['COUNT_REASON_NAME_TAKEN']}
      closedDetail="Nayi ginti mein nahi aayegi; purani ginti par waisi hi rehti hai."
      openedDetail="Ab ginti ke farq par chuni ja sakti hai."
    />
  );
}
