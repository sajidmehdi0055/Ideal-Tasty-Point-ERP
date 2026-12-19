import { useEffect, useState } from 'react';
import { getInventorySettings } from './api';

/**
 * Mahir 5.6 (mahir-5.6-expiry-label-contract.md 5): "Expiry label print" of the branch, read once per page load.
 * OFF (PKQ-112 default) while loading and when the setting cannot be read: the label is an extra, and the
 * Production screen stays exactly as before without it.
 */
export function useExpiryLabelEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let ignore = false;
    getInventorySettings().then(
      settings => {
        if (!ignore) setEnabled(settings.expiry_label_enabled === true);
      },
      () => {
        if (!ignore) setEnabled(false);
      },
    );
    return () => {
      ignore = true;
    };
  }, []);
  return enabled;
}
