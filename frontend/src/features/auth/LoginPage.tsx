import { useState, type FormEvent } from 'react';
import { Button, Input } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useAuth } from '../../lib/auth';
import { AuthLayout, FormAlert } from './AuthLayout';
import { describeLoginError } from './messages';
import { QuickLoginPanel } from './QuickLoginPanel';

interface FieldErrors {
  username?: string;
  password?: string;
}

/** Login screen (Identity 1A). Shown without the app shell whenever nobody is signed in. */
export function LoginPage() {
  const { login, notice } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const next: FieldErrors = {};
    if (!username.trim()) next.username = 'Enter your username.';
    if (!password) next.password = 'Enter your password.';
    setErrors(next);
    setFormError(undefined);
    if (Object.keys(next).length > 0) return;

    setSubmitting(true);
    try {
      await login(username.trim(), password);
      // Signed in: the app replaces this screen, so there is nothing more to do here.
    } catch (error) {
      setFormError(describeLoginError(error));
      if (error instanceof ApiError && error.code === 'INVALID_CREDENTIALS') setPassword('');
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout title="Sign in" description="Sign in to Ideal Tasty Point ERP.">
      <QuickLoginPanel />
      <form noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError || notice ? <FormAlert>{formError ?? notice}</FormAlert> : null}
        <Input
          label="Username"
          name="username"
          value={username}
          onChange={event => setUsername(event.target.value)}
          error={errors.username}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          disabled={submitting}
        />
        <Input
          label="Password"
          name="password"
          type="password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          error={errors.password}
          autoComplete="current-password"
          disabled={submitting}
        />
        <Button type="submit" loading={submitting} className="mt-1 w-full">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
