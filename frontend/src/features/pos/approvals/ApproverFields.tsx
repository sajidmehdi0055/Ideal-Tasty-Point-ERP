import type { KeyboardEvent } from 'react';
import { Input } from '../../../design-system/components';
import { APPROVER_TEXT } from '../messages';

/**
 * Mahir 1.8 (docs/engineering/mahir-1.8-discount-popup-contract.md 4 S-4, 9 F-1; owner-approved design "Discount"
 * popup): the "Manager / Owner ki manzoori" box — user name and password of the Owner / Manager who approves a
 * Cashier's discount at the counter. Security rules (S-4): no `<form>` around it, `autocomplete="off"` on both
 * fields and a field name that is not "password", so the shared Counter's browser never offers to save a
 * manager's password. The caller keeps the password only in its field state and clears it after every try.
 */
export function ApproverFields({
  username,
  onUsername,
  password,
  onPassword,
  onEnter,
  disabled,
  problem,
  autoFocus = false,
  heading = APPROVER_TEXT.heading,
  note = APPROVER_TEXT.note,
  usernameLabel = APPROVER_TEXT.username,
  passwordLabel = APPROVER_TEXT.password,
}: {
  username: string;
  onUsername: (value: string) => void;
  password: string;
  onPassword: (value: string) => void;
  /** Enter in either field: the same as "Manager se pakka". */
  onEnter: () => void;
  disabled: boolean;
  problem: string | null;
  /** In the popup (ApproverDialog): the first empty field takes the focus when it opens. */
  autoFocus?: boolean;
  /** Mahir 1.10 (F-2): the cash handover's box ("Lene wala … pakka kare") and note; default the discount's. */
  heading?: string;
  note?: string;
  /** Mahir 4.4: an approval only an Owner gives (supplier payment) names the Owner; default the Manager's labels. */
  usernameLabel?: string;
  passwordLabel?: string;
}) {
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onEnter();
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line bg-canvas-muted px-3 py-3" data-testid="approver-fields">
      <p className="text-[14px] font-bold text-ink">{heading}</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Input
          label={usernameLabel}
          name="approver-user"
          value={username}
          onChange={event => onUsername(event.target.value)}
          onKeyDown={enter}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={disabled}
          {...(autoFocus && username === '' ? { 'data-autofocus': true } : {})}
        />
        <Input
          label={passwordLabel}
          name="approver-secret"
          type="password"
          value={password}
          onChange={event => onPassword(event.target.value)}
          onKeyDown={enter}
          autoComplete="off"
          disabled={disabled}
          {...(autoFocus && username !== '' ? { 'data-autofocus': true } : {})}
        />
      </div>
      <p className="text-[12px] text-ink-secondary">{note}</p>
      {problem ? (
        <p role="alert" className="text-[13px] font-medium text-danger-700" data-testid="approver-problem">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
