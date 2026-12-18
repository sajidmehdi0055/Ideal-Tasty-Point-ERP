import { useCallback } from 'react';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore } from '../../design-system/components';
import { formatDateTime } from '../../lib/format';
import { usePagedList } from '../../lib/paging';
import { listRecipeVersions, type RecipeMode } from './api';
import { describeRecipeError, roleLabel, STATUS_LABELS, STATUS_TONES } from './messages';
import type { RecipeVersionSummary } from './types';

/**
 * History tab of the editor (contract 12.2, 5.2): every version newest first
 * with its status, who proposed it (role), when, the note and who decided;
 * "Open" shows the version read-only with its differences to the version it
 * was based on ("compare with previous", the same component as 12.4).
 */
export function RecipeHistory({ targetId, mode = 'MENU', onOpen }: { targetId: string; mode?: RecipeMode; onOpen: (versionId: string) => void }) {
  const load = useCallback((cursor: string | null) => listRecipeVersions(targetId, { limit: 50, cursor }, mode), [targetId, mode]);
  const { state, loadMore, retry } = usePagedList<RecipeVersionSummary>(`versions-${mode}-${targetId}`, load, describeRecipeError);
  if (state.status === 'loading') return <LoadingState label="Loading history…" rows={3} />;
  if (state.status === 'error') return <ErrorState title="Couldn't load the history" message={state.message} onRetry={retry} />;
  if (state.rows.length === 0) return <EmptyState title="No versions yet" message="The first save of this recipe becomes v1." />;
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas" aria-label="Versions">
        {state.rows.map(version => (
          <li key={version.id} className="flex flex-wrap items-start gap-3 px-4 py-3" data-testid={`version-${version.version_no}`}>
            <span className="w-10 text-[15px] font-extrabold text-ink">v{version.version_no}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS_TONES[version.status]} dot>
                  {STATUS_LABELS[version.status]}
                </Badge>
                <span className="text-[13px] text-ink">
                  {version.line_count === 0 ? 'Uses no stock' : `${version.line_count} items`} · {version.proposed_by_name} ({roleLabel(version.proposed_role)}) ·{' '}
                  {formatDateTime(version.proposed_at)}
                </span>
              </div>
              {version.change_note ? (
                <p dir="auto" className="text-[13px] text-ink-secondary">
                  {version.change_note}
                </p>
              ) : null}
              <p className="text-[12px] text-ink-muted">
                {version.decided_by_name && version.decided_at ? `Decided by ${version.decided_by_name} · ${formatDateTime(version.decided_at)}` : ''}
                {version.effective_from ? `${version.decided_by_name ? ' · ' : ''}In force ${formatDateTime(version.effective_from)}${version.effective_to ? ` – ${formatDateTime(version.effective_to)}` : ''}` : ''}
              </p>
            </div>
            <Button size="xs" variant="secondary" onClick={() => onOpen(version.id)} aria-label={`Open v${version.version_no}`}>
              Open · compare with previous
            </Button>
          </li>
        ))}
      </ul>
      {state.nextCursor ? <LoadMore noun="versions" state={state.more} onLoadMore={loadMore} /> : null}
    </div>
  );
}
