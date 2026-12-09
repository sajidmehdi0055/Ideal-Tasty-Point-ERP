import { useId, type ReactNode } from 'react';
import { CircleAlertIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';

/**
 * Shared pieces for the Catalog Settings tabs (Brands, Pack variants) and the
 * Suppliers screen — same wording and look as the UOM tab.
 */

/** Page- or dialog-level text for a failed request (no codes, no internals). */
export function describeMasterError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403) return NO_PERMISSION_MESSAGE;
  return error.message;
}

/** Field errors from a 400 VALIDATION_ERROR, for the given field names; empty when none match. */
export function validationFieldErrors<K extends string>(error: unknown, fields: readonly K[]): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_ERROR') return result;
  for (const issue of error.issues ?? []) {
    const field = fields.find(name => name === issue.path[0]);
    if (field && !result[field]) result[field] = issue.message;
  }
  return result;
}

/** Red message at the top of a dialog form (same look as the UOM dialog). */
export function DialogFormError({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
    >
      <CircleAlertIcon className="h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}

/** The "Active" switch of the UOM edit dialog, reused by the other masters. */
export function ActiveSwitch({
  checked,
  onChange,
  disabled,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  hint: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          Active
        </label>
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={checked}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
            checked ? 'bg-success-600' : 'bg-line'
          }`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-canvas shadow-card transition-transform ${
              checked ? 'translate-x-4' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
      <p className="text-xs text-ink-muted">{hint}</p>
    </div>
  );
}

/** Case-insensitive name order, as the lists show it. */
export function byName<T extends { name: string }>(a: T, b: T): number {
  return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
}
