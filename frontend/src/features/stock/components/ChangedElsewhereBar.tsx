import { Button } from '../../../design-system/components';
import { InfoIcon } from '../../../design-system/icons';

/**
 * Live data (design 7.3, ADR-0021 D-01.5): a form the person is filling is
 * never changed silently. When a live event shows the record changed under an
 * open dialog, this bar says so; "Reload" reads the record again.
 */
export function ChangedElsewhereBar({ onReload, reloading = false }: { onReload: () => void; reloading?: boolean }) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-control border border-warning-50 bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700"
    >
      <InfoIcon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">Changed by someone else — reload to see the latest.</span>
      <Button size="sm" variant="secondary" onClick={onReload} loading={reloading}>
        Reload
      </Button>
    </div>
  );
}
