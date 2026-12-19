import { Button, Modal } from '../../../design-system/components';
import { APPROVER_TEXT, describePosError } from '../messages';
import { formatRs } from '../money';
import { ApproverFields } from './ApproverFields';
import { PrintedBillBanner } from './parts';
import { useApproverEntry, type ApproverCredentials, type ApproverSummary } from './use-approver-entry';

/**
 * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 2 D-3, 4 S-4, 9 F-1): the popup in which an Owner / Manager approves
 * a Cashier's cart discount at Send, Send & Print, Pay & Send or Cash & Send. It shows the discount, its amount, the
 * new total and the reason, then the shared approver fields (no `<form>`, autocomplete off, a field name that is not
 * "password"). `onSubmit` makes the one call with the approver; an approver refusal (403 / 423 / 429 / 409
 * APPROVER_PASSWORD_REQUIRED) stays here with its text, any other outcome is the caller's (it closes the popup). The
 * password is cleared before every call and is gone when the popup closes.
 */
export function ApproverDialog({
  summary,
  initialUsername = '',
  onSubmit,
  onClose,
}: {
  summary: ApproverSummary;
  /** A retry after 409 APPROVER_PASSWORD_REQUIRED: the user name sent before (the password is asked again). */
  initialUsername?: string;
  onSubmit: (approver: ApproverCredentials) => Promise<void>;
  onClose: () => void;
}) {
  const entry = useApproverEntry({ initialUsername });
  const submit = () => {
    entry.attempt(onSubmit).catch((error: unknown) => entry.setProblem(describePosError(error)));
  };
  return (
    <Modal
      open
      size="small"
      title={APPROVER_TEXT.dialogTitle}
      onClose={onClose}
      dismissible={!entry.busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={entry.busy}>
            {APPROVER_TEXT.back}
          </Button>
          <Button onClick={submit} loading={entry.busy}>
            {APPROVER_TEXT.approve}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="approver-dialog">
        <PrintedBillBanner print={summary.print ?? null} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[14px]" data-testid="approver-summary">
          <dt className="text-ink-secondary">{APPROVER_TEXT.summaryDiscount}</dt>
          <dd className="font-bold text-ink tabular-nums">
            {summary.discount} · {formatRs(summary.amount)}
          </dd>
          {summary.newTotal !== null ? (
            <>
              <dt className="text-ink-secondary">{APPROVER_TEXT.summaryNewTotal}</dt>
              <dd className="font-bold text-ink tabular-nums">{formatRs(summary.newTotal)}</dd>
            </>
          ) : null}
          <dt className="text-ink-secondary">{APPROVER_TEXT.summaryReason}</dt>
          <dd className="text-ink">{summary.reason}</dd>
        </dl>
        <ApproverFields
          username={entry.username}
          onUsername={entry.setUsername}
          password={entry.password}
          onPassword={entry.setPassword}
          onEnter={submit}
          disabled={entry.busy}
          problem={entry.problem}
          autoFocus
        />
      </div>
    </Modal>
  );
}
