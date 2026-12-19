import { useEffect, useId, useState, type ReactNode } from 'react';
import { ErrorState, LoadingState, PageIntro } from '../../../design-system/components';
import { formatDateTime } from '../../../lib/format';
import { getInventorySettings, updateInventorySettings } from '../../stock/production/api';
import type { InventorySettings } from '../../stock/production/types';
import { describeMasterError, DialogFormError } from '../shared';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; settings: InventorySettings };

/**
 * Catalog Settings → Labels (Mahir 5.6, mahir-5.6-expiry-label-contract.md 5; PKQ-112): the branch's
 * "Expiry label print" switch, default OFF. Shown and changed with item.edit (D-1); each change saves at once.
 */
export function LabelsPanel({ tabs }: { tabs?: ReactNode }) {
  const switchId = useId();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  useEffect(() => {
    let ignore = false;
    getInventorySettings().then(
      settings => {
        if (!ignore) setState({ status: 'live', settings });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeMasterError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [reload]);

  async function toggle(next: boolean) {
    setSaving(true);
    setSaveError(undefined);
    try {
      setState({ status: 'live', settings: await updateInventorySettings({ expiry_label_enabled: next }) });
    } catch (error) {
      setSaveError(describeMasterError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title="Labels" description="Production ke baad expiry label (receipt printer)." />
      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        <div className="flex max-w-[640px] flex-col gap-3 p-4">
          {state.status === 'loading' ? <LoadingState label="Loading label settings…" rows={2} /> : null}
          {state.status === 'error' ? (
            <ErrorState title="Couldn't load label settings" message={state.message} onRetry={() => {
              setState({ status: 'loading' });
              setReload(token => token + 1);
            }} />
          ) : null}
          {state.status === 'live' ? (
            <>
              {saveError ? <DialogFormError>{saveError}</DialogFormError> : null}
              <div className="flex items-start justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <label htmlFor={switchId} className="text-sm font-semibold text-ink">
                    Expiry label print (production ke baad) / <span lang="ur">ایکسپائری لیبل</span>
                  </label>
                  <p className="text-xs leading-[17px] text-ink-muted">Label receipt printer (80 mm) par chhapta hai. Off = Production par button nahi.</p>
                  {state.settings.updated_at && state.settings.updated_by ? (
                    <p className="text-xs text-ink-muted">
                      Last changed {formatDateTime(state.settings.updated_at)} by {state.settings.updated_by.name}
                    </p>
                  ) : null}
                </div>
                <button
                  id={switchId}
                  type="button"
                  role="switch"
                  aria-checked={state.settings.expiry_label_enabled}
                  disabled={saving}
                  onClick={() => void toggle(!state.settings.expiry_label_enabled)}
                  className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50 ${
                    state.settings.expiry_label_enabled ? 'bg-success-600' : 'bg-line'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-canvas shadow-card transition-transform ${
                      state.settings.expiry_label_enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
