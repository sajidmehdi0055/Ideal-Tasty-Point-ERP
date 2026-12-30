import { useCallback, useState, type ReactNode } from 'react';
import { Button } from '../../../design-system/components';
import { OrderDetail } from '../order/OrderDetail';
import { PrintPortal } from '../pay/receipt/print';
import { count } from './sales-format';

/** The parts the report lists of fifty rows a page share (Mahir 8.2, 8.5, 8.6): the pages and the order a row opens. */
export const LIST_PAGE_SIZE = 50;

/** The cursor of every page opened so far; other filters (`filterKey`) start again at the first page. */
export function usePages(filterKey: string) {
  const [paging, setPaging] = useState<{ key: string; cursors: string[] }>({ key: '', cursors: [] });
  const cursors = paging.key === filterKey ? paging.cursors : [];
  const first = cursors.length * LIST_PAGE_SIZE + 1;
  return {
    cursor: cursors.at(-1) ?? null,
    isFirst: cursors.length === 0,
    /** "1 se 50" of a page with this many rows. */
    span: (rows: number) => `${count(first)} se ${count(first + rows - 1)}`,
    back: () => setPaging({ key: filterKey, cursors: cursors.slice(0, -1) }),
    open: (next: string) => setPaging({ key: filterKey, cursors: [...cursors, next] }),
  };
}

export function Pager({ pages, next, shown, testId, backLabel = 'Pichhla' }: { pages: ReturnType<typeof usePages>; next: string | null; shown: string; testId: string; backLabel?: string }) {
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-ink-secondary" data-testid={testId}>
        {shown}
      </p>
      <div className="flex gap-2">
        <Button variant="secondary" className="h-11" disabled={pages.isFirst} onClick={pages.back}>
          {backLabel}
        </Button>
        <Button variant="secondary" className="h-11" disabled={next === null} onClick={() => next !== null && pages.open(next)}>
          Agla
        </Button>
      </div>
    </nav>
  );
}

/** Opens the Counter's order detail, here read-only; `dialog` stands at the end of the page. */
export function useOrderOpener(): { open: (orderId: string) => void; dialog: ReactNode } {
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [printJob, setPrintJob] = useState<{ id: number; node: ReactNode } | null>(null);
  const print = useCallback((node: ReactNode) => setPrintJob(job => ({ id: (job?.id ?? 0) + 1, node })), []);
  const donePrinting = useCallback(() => setPrintJob(null), []);
  return {
    open: setOpenOrder,
    dialog: (
      <>
        {openOrder ? (
          <OrderDetail
            orderId={openOrder}
            row={undefined}
            canAddItems={false}
            canHandOver={false}
            handOverBusy={false}
            onAddItems={() => {}}
            onHandOver={() => {}}
            onClose={() => setOpenOrder(null)}
            payment={{ canPay: false, payBlocked: null, canReprint: false, onPay: () => {}, print }}
          />
        ) : null}
        {printJob ? (
          <PrintPortal key={printJob.id} onDone={donePrinting}>
            {printJob.node}
          </PrintPortal>
        ) : null}
      </>
    ),
  };
}
