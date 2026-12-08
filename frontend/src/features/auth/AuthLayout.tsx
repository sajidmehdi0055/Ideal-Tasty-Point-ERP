import type { ReactNode } from 'react';
import { ThemeToggle } from '../../app/shell/ThemeToggle';
import { Spinner } from '../../design-system/components';

/**
 * Full-page frame for the screens shown without the app shell (Login, forced
 * password change): brand at the top, one centred card.
 */
export function AuthLayout({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-canvas-muted">
      <div className="flex justify-end p-4">
        <ThemeToggle />
      </div>
      <main className="flex flex-1 items-start justify-center px-4 pb-16 pt-[8vh]">
        <div className="flex w-full max-w-[400px] flex-col gap-6">
          <div className="flex items-center justify-center gap-2.5">
            {/* Placeholder mark (same as the sidebar): the official logo goes here once supplied. */}
            <span aria-hidden="true" className="h-9 w-9 shrink-0 rounded-control bg-sidebar-border" />
            <span className="flex flex-col leading-tight">
              <span className="text-base font-bold text-ink">Ideal Tasty Point</span>
              <span className="text-xs font-medium text-ink-muted">ERP</span>
            </span>
          </div>
          <section aria-labelledby="auth-title" className="rounded-card border border-line bg-canvas p-6 shadow-card">
            <h1 id="auth-title" className="text-lg font-bold text-ink">
              {title}
            </h1>
            {description ? <p className="mt-1 text-[13.5px] text-ink-secondary">{description}</p> : null}
            <div className="mt-5">{children}</div>
          </section>
        </div>
      </main>
    </div>
  );
}

/** Shown while the start-up session check (`POST /api/auth/refresh`) runs. */
export function FullPageLoading() {
  return (
    <div role="status" className="flex min-h-screen items-center justify-center gap-3 bg-canvas-muted text-sm text-ink-secondary">
      <Spinner size="sm" />
      Checking your session…
    </div>
  );
}

/** Red inline message at the top of a form (same look as the dialogs' form errors). */
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700">
      {children}
    </p>
  );
}
