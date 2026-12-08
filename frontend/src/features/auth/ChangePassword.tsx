import { useState, type FormEvent } from 'react';
import { Button, Input, Modal, useToast } from '../../design-system/components';
import { useAuth } from '../../lib/auth';
import { PASSWORD_MIN_LENGTH } from '../../lib/auth-types';
import { AuthLayout, FormAlert } from './AuthLayout';
import { mapChangePasswordError, validateChangePassword, type ChangePasswordErrors } from './messages';

interface ChangePasswordFormProps {
  formId: string;
  onSubmittingChange: (submitting: boolean) => void;
  onSuccess: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Current / new / repeat fields for `POST /api/auth/change-password`. The
 * submit button lives outside (page or dialog footer) and targets `formId`.
 * On success the AuthProvider stores the returned tokens and user.
 */
function ChangePasswordForm({ formId, onSubmittingChange, onSuccess, onDirtyChange }: ChangePasswordFormProps) {
  const { changePassword } = useAuth();
  const [values, setValues] = useState({ current: '', next: '', repeat: '' });
  const [errors, setErrors] = useState<ChangePasswordErrors>({});
  const [submitting, setSubmitting] = useState(false);

  function update(field: keyof typeof values, value: string) {
    const next = { ...values, [field]: value };
    setValues(next);
    onDirtyChange?.(next.current !== '' || next.next !== '' || next.repeat !== '');
  }

  function setBusy(busy: boolean) {
    setSubmitting(busy);
    onSubmittingChange(busy);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const clientErrors = validateChangePassword(values);
    setErrors(clientErrors);
    if (Object.keys(clientErrors).length > 0) return;
    setBusy(true);
    try {
      await changePassword(values.current, values.next);
      setBusy(false);
      onSuccess();
    } catch (error) {
      setErrors(mapChangePasswordError(error));
      setBusy(false);
    }
  }

  return (
    <form id={formId} noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
      {errors.form ? <FormAlert>{errors.form}</FormAlert> : null}
      <Input
        label="Current password"
        type="password"
        value={values.current}
        onChange={event => update('current', event.target.value)}
        error={errors.current}
        autoComplete="current-password"
        disabled={submitting}
      />
      <Input
        label="New password"
        type="password"
        value={values.next}
        onChange={event => update('next', event.target.value)}
        error={errors.next}
        hint={`At least ${PASSWORD_MIN_LENGTH} characters, different from the current password.`}
        autoComplete="new-password"
        disabled={submitting}
      />
      <Input
        label="Repeat new password"
        type="password"
        value={values.repeat}
        onChange={event => update('repeat', event.target.value)}
        error={errors.repeat}
        autoComplete="new-password"
        disabled={submitting}
      />
    </form>
  );
}

/** Forced change (`must_change_password`): shown alone, without the app shell. */
export function ChangePasswordPage() {
  const { user, logout } = useAuth();
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);

  return (
    <AuthLayout
      title="Choose a new password"
      description={
        <>
          {user ? (
            <>
              Signed in as <span className="font-semibold text-ink">{user.username}</span>.{' '}
            </>
          ) : null}
          You are using a temporary password. Choose your own password to continue.
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <ChangePasswordForm
          formId="forced-change-password"
          onSubmittingChange={setSubmitting}
          onSuccess={() => toast.success({ title: 'Password changed', detail: 'Use your new password from now on.' })}
        />
        <Button type="submit" form="forced-change-password" loading={submitting} className="w-full">
          Change password
        </Button>
        <Button variant="ghost" onClick={() => void logout()} disabled={submitting} className="w-full">
          Log out
        </Button>
      </div>
    </AuthLayout>
  );
}

/** Voluntary change from the user menu. */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [dirty, setDirty] = useState(false);

  return (
    <Modal
      open
      size="small"
      title="Change password"
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="change-password-form" loading={submitting}>
            Change password
          </Button>
        </>
      )}
    >
      <ChangePasswordForm
        formId="change-password-form"
        onSubmittingChange={setSubmitting}
        onDirtyChange={setDirty}
        onSuccess={() => {
          toast.success({ title: 'Password changed', detail: 'Your other sessions were signed out.' });
          onClose();
        }}
      />
    </Modal>
  );
}
