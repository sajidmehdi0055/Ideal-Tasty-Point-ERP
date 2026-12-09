import { Button } from './Button';

interface LoadMoreProps {
  /** What is listed, plural ("movements", "purchases"). */
  noun: string;
  state: 'idle' | 'loading' | 'error';
  onLoadMore: () => void;
  className?: string;
}

/**
 * "Load more" under a server-paged list (ADR-0021 D-01.2): the next page is
 * appended; the rows already shown stay as they are.
 */
export function LoadMore({ noun, state, onLoadMore, className = '' }: LoadMoreProps) {
  return (
    <div className={`flex flex-wrap items-center justify-center gap-3 py-3 ${className}`}>
      {state === 'error' ? (
        <span role="alert" className="text-[13px] text-danger-700">
          Could not load more {noun}.
        </span>
      ) : null}
      <Button variant="secondary" size="sm" loading={state === 'loading'} onClick={onLoadMore}>
        {state === 'error' ? 'Try again' : `Load more ${noun}`}
      </Button>
    </div>
  );
}
