import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Modal, Spinner } from '../../design-system/components';
import { CircleAlertIcon } from '../../design-system/icons';
import { formatDateTime } from '../../lib/format';
import type { PurchaseStatusValue } from './extra-types';
import { formatDay } from './format';
import { MANAGER_TEXT, PHOTO_TEXT, PURCHASES_TEXT, STATUS_TEXT, STATUS_TEXT_MANAGER } from './messages';
import { usePhotoUrl } from './photo-url';
import { UrduName } from './urdu';

export { UrduName, URDU_FONT_STACK } from './urdu';

/** English name, then the Urdu name when set. */
export function ItemName({ name, nameUr, code, className = '' }: { name: string; nameUr: string | null | undefined; code?: string; className?: string }) {
  return (
    <span className={`flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 ${className}`}>
      <span className="font-semibold text-ink">{name}</span>
      <UrduName value={nameUr} className="text-[15px] text-ink" />
      {code ? <span className="text-xs font-medium text-ink-muted">{code}</span> : null}
    </span>
  );
}

const STATUS_TONES: Record<PurchaseStatusValue, 'neutral' | 'warning' | 'success' | 'danger'> = {
  DRAFT: 'neutral',
  SUBMITTED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'neutral',
};

/** 13.5 chips: Draft (grey), "Waiting for store" (amber), Received (green), Cancelled (struck). */
export function StatusChip({ status, manager = false }: { status: PurchaseStatusValue; manager?: boolean }) {
  const text = manager ? STATUS_TEXT_MANAGER[status] : STATUS_TEXT[status];
  return (
    <Badge tone={STATUS_TONES[status]} dot className={status === 'CANCELLED' ? 'line-through' : ''}>
      {text}
    </Badge>
  );
}

/** O-3: the purchase date and, when back-dated, a "Back-dated" chip with the submit date. */
export function PurchaseDates({ purchasedOn, submittedAt, backDated }: { purchasedOn: string; submittedAt: string | null; backDated: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="tabular-nums">{PURCHASES_TEXT.purchasedOn(formatDay(purchasedOn))}</span>
      {backDated ? (
        <Badge tone="info" className="tabular-nums">
          {PURCHASES_TEXT.backDated}
          {submittedAt ? ` · ${PURCHASES_TEXT.submittedOn(formatDateTime(submittedAt))}` : ''}
        </Badge>
      ) : null}
    </span>
  );
}

export function NoBillBadge() {
  return <Badge tone="danger">{MANAGER_TEXT.noBill}</Badge>;
}

/** A banner (network failure, notices). */
export function Banner({ tone = 'warning', children }: { tone?: 'warning' | 'danger' | 'info'; children: ReactNode }) {
  const classes = {
    warning: 'border-warning-50 bg-warning-50 text-warning-700',
    danger: 'border-danger-50 bg-danger-50 text-danger-700',
    info: 'border-info-50 bg-info-50 text-info-700',
  }[tone];
  return (
    <p role={tone === 'info' ? 'status' : 'alert'} className={`flex items-start gap-2 rounded-control border px-3 py-2 text-[13px] font-medium ${classes}`}>
      <CircleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** One photo from the server (blob URL, 7.5), scaled by CSS; tap opens it large. */
export function PhotoThumb({ id, label, onOpen, size = 'md' }: { id: string; label: string; onOpen?: () => void; size?: 'sm' | 'md' }) {
  const state = usePhotoUrl(id);
  const box = size === 'sm' ? 'h-14 w-14' : 'h-20 w-20';
  const body =
    state.status === 'ready' ? (
      <img src={state.url} alt={label} className="h-full w-full object-cover" />
    ) : state.status === 'error' ? (
      <span className="flex flex-col items-center gap-0.5 px-1 text-center text-[10px] leading-tight text-danger-700">
        <span>{state.message}</span>
        {/* 21, re-check nit: a failed thumbnail can be fetched again. */}
        <button
          type="button"
          onClick={state.retry}
          aria-label={PHOTO_TEXT.retryLoad(label)}
          className="rounded-control px-1.5 py-0.5 text-[11px] font-semibold text-ink underline hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          {PHOTO_TEXT.retry}
        </button>
      </span>
    ) : (
      <Spinner />
    );
  if (!onOpen || state.status !== 'ready') {
    return (
      <span className={`flex ${box} shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-canvas-sunken`} title={label}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className={`flex ${box} shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-canvas-sunken focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus`}
    >
      {body}
    </button>
  );
}

/** Thumbnails of a set of photos; a tap enlarges one (with previous / next). */
export function PhotoStrip({ ids, size = 'md', labelPrefix = 'Bill photo' }: { ids: readonly string[]; size?: 'sm' | 'md'; labelPrefix?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  if (ids.length === 0) return null;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {ids.map((id, index) => (
          <PhotoThumb key={id} id={id} size={size} label={`${labelPrefix} ${index + 1}`} onOpen={() => setOpen(index)} />
        ))}
      </div>
      {open !== null ? <PhotoViewer ids={ids} start={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

export function PhotoViewer({ ids, start, onClose }: { ids: readonly string[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const id = ids[index] ?? ids[0] ?? null;
  const state = usePhotoUrl(id);
  const [zoomedIndex, setZoomedIndex] = useState<number | null>(null);
  const zoomed = zoomedIndex === index;
  const setZoomed = (update: (value: boolean) => boolean) => setZoomedIndex(update(zoomed) ? index : null);
  // 21 (QA note): the Left / Right arrow keys page through the photos, like Previous / Next.
  const count = ids.length;
  useEffect(() => {
    if (count < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ArrowLeft') setIndex(i => Math.max(0, i - 1));
      else if (event.key === 'ArrowRight') setIndex(i => Math.min(count - 1, i + 1));
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [count]);
  return (
    <Modal
      open
      size="xl"
      title={PHOTO_TEXT.photoOf(index + 1, ids.length)}
      onClose={onClose}
      footer={
        ids.length > 1 ? (
          <div className="flex w-full justify-between gap-2">
            <button type="button" className="h-11 rounded-control px-4 text-sm font-semibold text-ink hover:bg-canvas-hover disabled:text-ink-muted" disabled={index === 0} onClick={() => setIndex(i => i - 1)}>
              ← Previous
            </button>
            <button
              type="button"
              className="h-11 rounded-control px-4 text-sm font-semibold text-ink hover:bg-canvas-hover disabled:text-ink-muted"
              disabled={index >= ids.length - 1}
              onClick={() => setIndex(i => i + 1)}
            >
              Next →
            </button>
          </div>
        ) : null
      }
    >
      <div className="flex max-h-[70vh] items-center justify-center overflow-auto">
        {state.status === 'ready' ? (
          <img
            src={state.url}
            alt={PHOTO_TEXT.photoOf(index + 1, ids.length)}
            onClick={() => setZoomed(z => !z)}
            className={zoomed ? 'max-w-none cursor-zoom-out' : 'max-h-[68vh] max-w-full cursor-zoom-in object-contain'}
          />
        ) : state.status === 'error' ? (
          <p role="alert" className="text-sm text-danger-700">
            {state.message}
          </p>
        ) : (
          <Spinner />
        )}
      </div>
    </Modal>
  );
}
