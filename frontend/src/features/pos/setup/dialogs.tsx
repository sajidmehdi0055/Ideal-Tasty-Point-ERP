import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Input, Modal } from '../../../design-system/components';
import { PowerIcon } from '../../../design-system/icons';
import { ApiError } from '../../../lib/api-client';
import { describePosError, existingIdOf, isDuplicateError } from '../messages';
import { ErrorBanner, nameError, parseSortOrder, UrduInput, urduValue } from './shared';

export interface NameFormValues {
  name: string;
  name_ur: string | null;
  sort_order: number;
  /** Mahir 3.1 (D-1): only with `withLetter` (variants); null = no letter. */
  letter?: string | null;
}

/** Mahir 3.1 (D-1): a variant's letter, 1 … 3 letters or digits (the server's rule). */
export const LETTER_PATTERN = /^[A-Za-z0-9]{1,3}$/;

interface NameFormDialogProps {
  title: string;
  /** Maximum name length (contract 5.1). */
  maxName: number;
  /** Categories and add-on groups have an Urdu name; departments, counters, tables do not (12 O-15). */
  withUrdu: boolean;
  /** Mahir 3.1 (D-1): variants also have an optional letter. */
  withLetter?: boolean;
  initial?: { name: string; name_ur?: string | null; letter?: string | null; sort_order: number } | undefined;
  /** A change made in `children` (e.g. the category colour): asks before closing like the fields do. */
  extraDirty?: boolean;
  /** Mahir 3.4: checks the fields in `children` at Save (they show their own errors); false stops the save. */
  extraCheck?: () => boolean;
  submitLabel: string;
  /** Throws the ApiError of a refused save; resolves once the row is shown. */
  onSubmit: (values: NameFormValues) => Promise<void>;
  /** A `DUPLICATE_*` answer names the existing record: offer to open it. */
  onOpenExisting?: ((existingId: string, name: string) => void) | undefined;
  onClose: () => void;
  notice?: ReactNode;
  children?: ReactNode;
}

/** Create / edit a named setup record: name, (Urdu name), sort order. */
export function NameFormDialog({
  title,
  maxName,
  withUrdu,
  withLetter = false,
  initial,
  extraDirty = false,
  extraCheck,
  submitLabel,
  onSubmit,
  onOpenExisting,
  onClose,
  notice,
  children,
}: NameFormDialogProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [nameUr, setNameUr] = useState(initial?.name_ur ?? '');
  const [letter, setLetter] = useState(initial?.letter ?? '');
  const [sort, setSort] = useState(String(initial?.sort_order ?? 0));
  const [errors, setErrors] = useState<{ name?: string; name_ur?: string; letter?: string; sort_order?: string }>({});
  const [formError, setFormError] = useState<string>();
  const [existingId, setExistingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty =
    extraDirty ||
    name !== (initial?.name ?? '') ||
    nameUr !== (initial?.name_ur ?? '') ||
    letter !== (initial?.letter ?? '') ||
    sort !== String(initial?.sort_order ?? 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const next: typeof errors = {};
    const nameProblem = nameError(name, maxName);
    if (nameProblem) next.name = nameProblem;
    if (withUrdu && nameUr.trim().length > maxName) next.name_ur = `Use at most ${maxName} characters.`;
    if (withLetter && letter.trim() !== '' && !LETTER_PATTERN.test(letter.trim())) next.letter = 'Use 1 to 3 letters or digits, or leave it empty.';
    const order = parseSortOrder(sort);
    if ('error' in order) next.sort_order = order.error;
    setErrors(next);
    setFormError(undefined);
    setExistingId(null);
    const extraOk = extraCheck ? extraCheck() : true;
    if (Object.keys(next).length > 0 || 'error' in order || !extraOk) return;
    setSaving(true);
    try {
      await onSubmit({
        name: name.trim(),
        name_ur: withUrdu ? urduValue(nameUr) : null,
        sort_order: order.value,
        ...(withLetter ? { letter: letter.trim() === '' ? null : letter.trim() } : {}),
      });
    } catch (error) {
      setSaving(false);
      if (isDuplicateError(error) && error.code === 'DUPLICATE_VARIANT_LETTER') {
        setErrors({ letter: describePosError(error) });
        setExistingId(existingIdOf(error));
        return;
      }
      if (isDuplicateError(error)) {
        setErrors({ name: describePosError(error) });
        setExistingId(existingIdOf(error));
        return;
      }
      if (error instanceof ApiError && error.code === 'VALIDATION_ERROR' && error.issues?.length) {
        const fields: typeof errors = {};
        for (const issue of error.issues) {
          const field = issue.path[0];
          if (field === 'name' || field === 'name_ur' || field === 'letter' || field === 'sort_order') fields[field] = issue.message;
        }
        if (Object.keys(fields).length > 0) {
          setErrors(fields);
          return;
        }
      }
      setFormError(describePosError(error));
    }
  }

  const formId = `name-form-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      dirty={dirty}
      dismissible={!saving}
      notice={notice}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={saving}>
            {submitLabel}
          </Button>
        </>
      )}
    >
      <form id={formId} noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4">
        <Input label="Name" required value={name} maxLength={maxName + 20} onChange={event => setName(event.target.value)} error={errors.name} />
        {existingId && onOpenExisting ? (
          <div>
            <Button size="sm" variant="secondary" onClick={() => onOpenExisting(existingId, name.trim())}>
              Open the existing one
            </Button>
          </div>
        ) : null}
        {withUrdu ? (
          <UrduInput label="Name (Urdu)" value={nameUr} onChange={event => setNameUr(event.target.value)} error={errors.name_ur} />
        ) : null}
        {withLetter ? (
          <Input
            label="Letter"
            hint="Optional short code, 1 to 3 letters or digits (e.g. S, M, L). Each variant has its own."
            value={letter}
            maxLength={10}
            onChange={event => setLetter(event.target.value)}
            error={errors.letter}
          />
        ) : null}
        <Input
          label="Order"
          hint="Lower numbers come first (0 – 9999)."
          inputMode="numeric"
          value={sort}
          onChange={event => setSort(event.target.value)}
          error={errors.sort_order}
        />
        {children}
        <ErrorBanner>{formError}</ErrorBanner>
      </form>
    </Modal>
  );
}

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** "Switch off?" confirmation (contract 8.2 / 8.4): nothing is deleted; it can be switched on again. */
export function ConfirmSwitchOffDialog({ title, message, confirmLabel, onConfirm, onClose }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function confirm() {
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
    } catch (failure) {
      setBusy(false);
      setError(describePosError(failure));
    }
  }
  return (
    <Modal
      open
      size="small"
      title={title}
      icon={<PowerIcon className="h-[18px] w-[18px] text-warning-600" />}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Keep it on
          </Button>
          <Button variant="danger" onClick={() => void confirm()} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] text-ink-secondary">
        {message}
        <p>Nothing is deleted — you can switch it on again at any time.</p>
        <ErrorBanner>{error}</ErrorBanner>
      </div>
    </Modal>
  );
}
