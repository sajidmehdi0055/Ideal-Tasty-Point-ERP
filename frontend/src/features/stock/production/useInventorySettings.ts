import { useEffect, useState } from 'react';
import { getInventorySettings } from './api';

/**
 * Mahir 5.6 (mahir-5.6-expiry-label-contract.md 5): "Expiry label print" of the branch, read once per page load.
 * OFF (PKQ-112 default) while loading and when the setting cannot be read: the label is an extra, and the
 * Production screen stays exactly as before without it. A failed read is logged (guardrail 11), never hidden.
 */
export function useExpiryLabelEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let ignore = false;
    getInventorySettings().then(
      settings => {
        if (!ignore) setEnabled(settings.expiry_label_enabled === true);
      },
      (error: unknown) => {
        console.warn('Expiry label setting could not be read; label print stays off.', error);
        if (!ignore) setEnabled(false);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  return enabled;
}
