import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useProgressiveRows } from './use-progressive-rows';

/** ADR-0021 D-03: long loaded lists render 100 rows first, more near the end. */
function List({ total, filter }: { total: number; filter: string }) {
  const { count, more, setSentinel } = useProgressiveRows(total, filter);
  return (
    <div>
      <ul>
        {Array.from({ length: count }, (_, index) => (
          <li key={index}>row</li>
        ))}
      </ul>
      {more ? <span ref={setSentinel} data-testid="sentinel" /> : null}
    </div>
  );
}

describe('useProgressiveRows', () => {
  let trigger: (() => void) | null = null;
  afterEach(() => {
    vi.unstubAllGlobals();
    trigger = null;
  });

  function stubObserver() {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {
          trigger = () => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        observe() {}
        disconnect() {}
      },
    );
  }

  it('renders the first 100, then 100 more each time the sentinel comes near; a new filter starts again', () => {
    stubObserver();
    const { rerender } = render(<List total={250} filter="a" />);
    expect(screen.getAllByRole('listitem')).toHaveLength(100);
    act(() => trigger?.());
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    act(() => trigger?.());
    expect(screen.getAllByRole('listitem')).toHaveLength(250);
    expect(screen.queryByTestId('sentinel')).not.toBeInTheDocument();
    rerender(<List total={250} filter="b" />);
    expect(screen.getAllByRole('listitem')).toHaveLength(100);
  });

  it('without IntersectionObserver every row is rendered', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<List total={250} filter="a" />);
    expect(screen.getAllByRole('listitem')).toHaveLength(250);
  });
});
